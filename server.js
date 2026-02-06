/**
 * Document Analysis Tool - HTTP API Server
 * Provides REST API and SSE endpoints for document processing
 */
require('dotenv').config();

const express = require('express');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const { loadConfig, validateConfig, getFileType } = require('./config');
const { scanDirectory, filterUnprocessed, validateFile, prepareOutputPaths, generateDocumentId, addToManifest } = require('./src/scanner');
const { convertDocument } = require('./src/converter');
const { processImages, checkBackendAvailability, getBackendInfo } = require('./src/ocr');
const { analyzeContent } = require('./src/analyzer');
const { generateMetadata, saveMetadata, savePageResults, listProcessedDocuments, loadMetadata, searchDocuments } = require('./src/metadata');
const { analyzePageResultsWithLLM, getApiKey, checkLLMAvailability } = require('./src/llm-analyzer');
const { spawn } = require('child_process');

/**
 * Extract text from PDF pages for false redaction detection
 */
async function extractPdfTextPerPage(pdfPath, pythonPath = 'python3') {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, 'scripts', 'extract_pdf_text.py');
    
    const proc = spawn(pythonPath, [scriptPath, pdfPath]);
    
    let stdout = '';
    let stderr = '';
    
    proc.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    proc.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    proc.on('close', (code) => {
      if (code === 0) {
        try {
          const result = JSON.parse(stdout);
          if (result.success) {
            resolve({
              pages: result.pages || [],
              totalWordCount: result.totalWordCount || 0
            });
          } else {
            reject(new Error(result.error || 'PDF text extraction failed'));
          }
        } catch (e) {
          reject(new Error(`Failed to parse PDF extraction result: ${e.message}`));
        }
      } else {
        reject(new Error(`PDF text extraction failed: ${stderr || stdout}`));
      }
    });
    
    proc.on('error', (err) => {
      reject(new Error(`Failed to start PDF extraction process: ${err.message}`));
    });
  });
}

/**
 * Normalize text for comparison
 */
function normalizeTextForComparison(text) {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract words from text
 */
function extractWords(text) {
  const normalized = normalizeTextForComparison(text);
  if (!normalized) return new Set();
  return new Set(normalized.split(' ').filter(w => w.length > 1));
}

/**
 * Find false redactions by comparing PDF text vs OCR text
 */
function findFalseRedactionsInPage(pdfText, ocrText) {
  const pdfWords = extractWords(pdfText);
  const ocrWords = extractWords(ocrText);
  
  const hiddenWords = [];
  for (const word of pdfWords) {
    if (!ocrWords.has(word)) {
      hiddenWords.push(word);
    }
  }
  
  const significantHiddenWords = hiddenWords.filter(w => 
    w.length > 2 && 
    !/^\d+$/.test(w) &&
    !/^[ivxlcdm]+$/.test(w)
  );
  
  const hiddenPhrases = [];
  if (significantHiddenWords.length > 0) {
    const sentences = pdfText.split(/[.!?\n]+/).filter(s => s.trim());
    for (const sentence of sentences) {
      const sentenceLower = sentence.toLowerCase();
      const hasHiddenWord = significantHiddenWords.some(w => sentenceLower.includes(w));
      
      if (hasHiddenWord) {
        const sentenceNormalized = normalizeTextForComparison(sentence);
        const ocrNormalized = normalizeTextForComparison(ocrText);
        
        const sentenceWords = sentenceNormalized.split(' ').filter(w => w.length > 2);
        const missingCount = sentenceWords.filter(w => !ocrNormalized.includes(w)).length;
        
        if (sentenceWords.length > 0 && missingCount / sentenceWords.length > 0.3) {
          hiddenPhrases.push(sentence.trim());
        }
      }
    }
  }
  
  return {
    found: significantHiddenWords.length > 0,
    hiddenWordCount: significantHiddenWords.length,
    hiddenWords: significantHiddenWords.slice(0, 50),
    hiddenPhrases: hiddenPhrases.slice(0, 10),
    pdfWordCount: pdfWords.size,
    ocrWordCount: ocrWords.size
  };
}

const app = express();
app.use(express.json());

// CORS middleware - allow requests from localhost:3000
app.use((req, res, next) => {
  const allowedOrigins = ['http://localhost:3000', 'http://127.0.0.1:3000'];
  const origin = req.headers.origin;
  
  if (allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  
  // Handle preflight requests
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  
  next();
});

// Request logging middleware
app.use((req, res, next) => {
  if (req.method === 'POST') {
    console.log(`\n[${new Date().toISOString()}] POST ${req.path}`);
    console.log('  Body:', JSON.stringify(req.body, null, 2));
  }
  next();
});

// Load configuration
const config = loadConfig();

// Active processing jobs (for SSE status tracking)
const activeJobs = new Map();

/**
 * Process a document (used by both single file and directory endpoints)
 */
async function processDocumentAsync(filePath, backend, jobId, onProgress, options = {}) {
  const fileType = getFileType(filePath);
  
  if (!fileType) {
    throw new Error(`Unsupported file type: ${path.extname(filePath)}`);
  }
  
  const documentId = generateDocumentId(filePath);
  const outputPaths = prepareOutputPaths(config.outputDir, documentId);
  
  // Step 0: If convertToDocx is enabled for PDF, convert and extract text
  let docxResult = null;
  let useDocxText = false;
  
  if (options.convertToDocx && fileType === 'pdf') {
    onProgress({ status: 'converting_docx', message: 'Converting PDF to Word document', documentId });
    try {
      docxResult = await convertPdfToDocxServer(filePath, config.outputDir, documentId, true);
      onProgress({ status: 'docx_complete', message: 'Word document created', documentId, docxPath: docxResult.docxPath });
      
      if (docxResult.extractedText && docxResult.wordCount > 0) {
        onProgress({ 
          status: 'docx_text_extracted', 
          message: `Extracted ${docxResult.wordCount} words from PDF`, 
          documentId 
        });
        if (options.analyzeWith) {
          useDocxText = true;
        }
      } else {
        onProgress({ status: 'docx_no_text', message: 'No embedded text found - PDF may be scanned, will use OCR', documentId });
      }
    } catch (err) {
      onProgress({ status: 'docx_error', message: `PDF to DOCX conversion failed: ${err.message}`, documentId });
    }
  } else if (options.convertToDocx && fileType !== 'pdf') {
    onProgress({ status: 'docx_skipped', message: 'DOCX conversion only available for PDF files', documentId });
  }
  
  onProgress({ status: 'converting', message: 'Converting document to images', documentId });
  
  // Step 1: Convert to images (still needed for display/reference)
  const conversionResult = await convertDocument(
    filePath,
    outputPaths.images,
    fileType,
    {
      resolution: config.imageResolution,
      maxWidth: config.imageMaxWidth,
      format: config.imageFormat,
      onProgress
    }
  );
  
  const imagePaths = conversionResult.images || [];
  let preExtractedText = conversionResult.text || '';
  
  if (imagePaths.length === 0 && !preExtractedText && !useDocxText) {
    throw new Error('No images generated and no text extracted');
  }
  
  onProgress({ 
    status: 'images_ready', 
    message: `Converted to ${imagePaths.length} images`,
    imageCount: imagePaths.length,
    documentId 
  });
  
  // Step 2: Get text content - either from DOCX or OCR
  let pageResults = [];
  
  if (useDocxText && docxResult?.extractedText) {
    // Use text extracted from PDF (skip OCR)
    onProgress({ status: 'using_docx_text', message: 'Using text from DOCX conversion (skipping OCR)', documentId });
    pageResults = [{
      pageNumber: 1,
      fullText: docxResult.extractedText,
      wordCount: docxResult.wordCount || docxResult.extractedText.split(/\s+/).length,
      summary: docxResult.extractedText.substring(0, 500),
      names: [],
      dates: [],
      places: [],
      objects: [],
      source: 'pdf-text-extraction'
    }];
  } else if (imagePaths.length > 0) {
    onProgress({ status: 'ocr_starting', message: `Running OCR with ${backend}`, documentId });
    
    pageResults = await processImages(imagePaths, {
      backend,
      apiKey: config.grokApiKey,
      pythonPath: config.pythonPath,
      onProgress
    });
    
    // Analyze for additional entities (regex-based fallback)
    pageResults = pageResults.map(result => analyzeContent(result));
  } else if (preExtractedText) {
    pageResults = [{
      pageNumber: 1,
      fullText: preExtractedText,
      summary: preExtractedText.substring(0, 500),
      names: [],
      dates: [],
      places: [],
      objects: []
    }];
    pageResults[0] = analyzeContent(pageResults[0]);
  }
  
  // Step 3: Run LLM analysis if requested
  let analyzerUsed = 'regex';
  const analyzeWith = options.analyzeWith;
  
  if (analyzeWith) {
    onProgress({ status: 'llm_analysis', message: `Running LLM analysis with ${analyzeWith}`, documentId });
    
    const apiKey = getApiKey(analyzeWith);
    if (!apiKey) {
      onProgress({ 
        status: 'llm_skipped', 
        message: `No API key found for ${analyzeWith}, using regex analysis`, 
        documentId 
      });
    } else {
      try {
        pageResults = await analyzePageResultsWithLLM(pageResults, {
          provider: analyzeWith,
          apiKey,
          onProgress: (progress) => {
            onProgress({ ...progress, documentId });
          }
        });
        analyzerUsed = analyzeWith;
      } catch (error) {
        onProgress({ 
          status: 'llm_error', 
          message: `LLM analysis failed: ${error.message}, using regex analysis`, 
          documentId 
        });
      }
    }
  }
  
  // Step 3.5: Find false redactions if requested (PDF only)
  let documentFalseRedactions = [];
  
  if (options.findFalseRedactions && fileType === 'pdf' && pageResults.length > 0) {
    onProgress({ status: 'checking_redactions', message: 'Checking for false redactions', documentId });
    try {
      const pdfTextResult = await extractPdfTextPerPage(filePath, config.pythonPath);
      
      if (pdfTextResult.pages && pdfTextResult.pages.length > 0) {
        for (let i = 0; i < pageResults.length; i++) {
          const pageResult = pageResults[i];
          const pdfPage = pdfTextResult.pages[i];
          
          if (pdfPage && pdfPage.text) {
            const ocrText = pageResult.fullText || '';
            const redactionResult = findFalseRedactionsInPage(pdfPage.text, ocrText);
            
            if (redactionResult.found) {
              pageResult.falseRedactions = {
                found: true,
                hiddenWordCount: redactionResult.hiddenWordCount,
                hiddenWords: redactionResult.hiddenWords,
                hiddenPhrases: redactionResult.hiddenPhrases,
                pdfWordCount: redactionResult.pdfWordCount,
                ocrWordCount: redactionResult.ocrWordCount
              };
              
              documentFalseRedactions.push({
                pageNumber: pageResult.pageNumber,
                hiddenWordCount: redactionResult.hiddenWordCount,
                hiddenWords: redactionResult.hiddenWords,
                hiddenPhrases: redactionResult.hiddenPhrases
              });
              
              onProgress({ 
                status: 'false_redaction_found', 
                message: `Page ${pageResult.pageNumber}: Found ${redactionResult.hiddenWordCount} potentially hidden words`,
                documentId 
              });
            }
          }
        }
        
        if (documentFalseRedactions.length > 0) {
          onProgress({ 
            status: 'redactions_complete', 
            message: `Found false redactions on ${documentFalseRedactions.length} page(s)`,
            documentId 
          });
        } else {
          onProgress({ status: 'redactions_complete', message: 'No false redactions detected', documentId });
        }
      }
    } catch (err) {
      onProgress({ status: 'redaction_error', message: `Could not check for false redactions: ${err.message}`, documentId });
    }
  }
  
  onProgress({ status: 'generating_metadata', message: 'Generating metadata', documentId });
  
  // Step 4: Generate and save metadata
  const metadata = generateMetadata({
    documentId,
    sourceFile: filePath,
    imagePaths,
    pageResults,
    backend: useDocxText ? 'docx-conversion' : backend,
    analyzer: analyzerUsed,
    outputDir: config.outputDir,
    collection: options.collection || null,
    falseRedactions: documentFalseRedactions.length > 0 ? documentFalseRedactions : null
  });
  
  const metadataPath = saveMetadata(metadata, config.outputDir, documentId);
  savePageResults(pageResults, config.outputDir, documentId);
  
  // Add to manifest (maps hash to original filename)
  const fileStats = fs.statSync(filePath);
  addToManifest(config.outputDir, {
    hash: documentId,
    originalPath: filePath,
    fileName: path.basename(filePath),
    fileSize: fileStats.size,
    processedAt: metadata.processedAt
  });
  
  return {
    documentId,
    metadataPath,
    metadata,
    docxPath: docxResult?.docxPath || null
  };
}

/**
 * Convert PDF to Word (.docx) format - extracts text from PDF
 * @param {string} pdfPath - Path to input PDF
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier
 * @param {boolean} extractText - Whether to return extracted text
 * @returns {Promise<{docxPath: string, extractedText?: string, wordCount?: number}>}
 */
async function convertPdfToDocxServer(pdfPath, outputDir, documentId, extractText = false) {
  return new Promise((resolve, reject) => {
    const docxDir = path.join(outputDir, 'docx');
    if (!fs.existsSync(docxDir)) {
      fs.mkdirSync(docxDir, { recursive: true });
    }
    
    const docxPath = path.join(docxDir, `${documentId}.docx`);
    const scriptPath = path.join(__dirname, 'scripts', 'pdf_to_docx.py');
    const pythonPath = config.pythonPath || 'python3';
    
    const args = [scriptPath, pdfPath, docxPath];
    if (extractText) {
      args.push('--extract-text');
    }
    
    const proc = spawn(pythonPath, args);
    
    let stdout = '';
    let stderr = '';
    
    proc.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    proc.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    proc.on('close', (code) => {
      if (code === 0) {
        try {
          const result = JSON.parse(stdout);
          if (result.success) {
            resolve({
              docxPath,
              extractedText: result.extractedText || null,
              wordCount: result.wordCount || 0
            });
          } else {
            reject(new Error(result.error || 'PDF to DOCX conversion failed'));
          }
        } catch (e) {
          resolve({ docxPath });
        }
      } else {
        reject(new Error(`PDF to DOCX conversion failed: ${stderr || stdout}`));
      }
    });
    
    proc.on('error', (err) => {
      reject(new Error(`Failed to start conversion process: ${err.message}`));
    });
  });
}

// ============================================================================
// API Routes
// ============================================================================

/**
 * GET /api/status
 * Server status and configuration
 */
app.get('/api/status', (req, res) => {
  res.json({
    status: 'ok',
    version: require('./package.json').version,
    config: {
      outputDir: config.outputDir,
      defaultBackend: config.defaultBackend,
      supportedFormats: {
        pdf: config.supportedExtensions.pdf,
        image: config.supportedExtensions.image,
        office: config.supportedExtensions.office
      }
    },
    activeJobs: activeJobs.size
  });
});

/**
 * GET /api/backends
 * List available OCR backends and their status
 */
app.get('/api/backends', async (req, res) => {
  try {
    const backends = {};
    
    for (const name of ['doctr', 'trocr', 'grok']) {
      const info = getBackendInfo(name);
      const availability = await checkBackendAvailability(name, {
        apiKey: config.grokApiKey,
        pythonPath: config.pythonPath
      });
      
      backends[name] = {
        ...info,
        available: availability.available,
        version: availability.version || null,
        error: availability.reason || null
      };
    }
    
    res.json({ backends });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/process
 * Process documents from a directory
 */
app.post('/api/process', async (req, res) => {
  try {
    const { 
      inputDir, 
      backend = config.defaultBackend, 
      force = false, 
      collection = null,
      analyzeWith = null,
      recursive = true,
      convertToDocx = false,
      findFalseRedactions = false
    } = req.body;
    
    if (!inputDir) {
      return res.status(400).json({ error: 'inputDir is required' });
    }
    
    // Validate analyzeWith if provided
    if (analyzeWith && !['grok', 'openai', 'anthropic'].includes(analyzeWith)) {
      return res.status(400).json({ 
        error: `Invalid analyzeWith value: ${analyzeWith}. Must be one of: grok, openai, anthropic` 
      });
    }
    
    const resolvedDir = path.resolve(inputDir);
    
    if (!fs.existsSync(resolvedDir)) {
      return res.status(404).json({ error: `Directory not found: ${resolvedDir}` });
    }
    
    // Create job
    const jobId = uuidv4();
    activeJobs.set(jobId, {
      id: jobId,
      status: 'scanning',
      startedAt: new Date().toISOString(),
      inputDir: resolvedDir,
      backend,
      collection,
      analyzeWith,
      recursive,
      progress: [],
      results: []
    });
    
    // Return job ID immediately
    res.json({
      jobId,
      message: 'Processing started',
      statusUrl: `/api/process/status/${jobId}`
    });
    
    // Process in background
    processDirectoryAsync(resolvedDir, backend, force, jobId, { collection, analyzeWith, recursive, convertToDocx, findFalseRedactions });
    
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * Background processing for directory
 */
async function processDirectoryAsync(inputDir, backend, force, jobId, options = {}) {
  const job = activeJobs.get(jobId);
  
  try {
    // Scan directory
    const files = await scanDirectory(inputDir, {
      recursive: options.recursive !== false,
      onProgress: (update) => {
        job.progress.push(update);
      }
    });
    
    if (files.length === 0) {
      job.status = 'complete';
      job.message = 'No supported documents found';
      return;
    }
    
    // Filter already processed (with progress updates for skipped files)
    const toProcess = filterUnprocessed(files, config.outputDir, { 
      force,
      onProgress: (update) => {
        job.progress.push(update);
      }
    });
    
    job.totalFiles = files.length;
    job.filesToProcess = toProcess.length;
    job.skippedFiles = files.length - toProcess.length;
    job.status = 'processing';
    
    // Process each file
    for (let i = 0; i < toProcess.length; i++) {
      const file = toProcess[i];
      job.currentFile = file.name;
      job.currentIndex = i + 1;
      
      try {
        const result = await processDocumentAsync(
          file.path,
          backend,
          jobId,
          (update) => {
            job.progress.push({
              ...update,
              file: file.name,
              index: i + 1,
              total: toProcess.length
            });
          },
          options
        );
        
        job.results.push({
          success: true,
          file: file.name,
          documentId: result.documentId
        });
        
      } catch (error) {
        job.results.push({
          success: false,
          file: file.name,
          error: error.message
        });
      }
    }
    
    job.status = 'complete';
    job.completedAt = new Date().toISOString();
    
  } catch (error) {
    job.status = 'error';
    job.error = error.message;
  }
}

/**
 * POST /api/process/file
 * Process a single file
 */
app.post('/api/process/file', async (req, res) => {
  try {
    const { 
      filePath, 
      backend = config.defaultBackend, 
      collection = null,
      analyzeWith = null,
      force = false,
      convertToDocx = false,
      findFalseRedactions = false
    } = req.body;
    
    if (!filePath) {
      return res.status(400).json({ error: 'filePath is required' });
    }
    
    // Validate analyzeWith if provided
    if (analyzeWith && !['grok', 'openai', 'anthropic'].includes(analyzeWith)) {
      return res.status(400).json({ 
        error: `Invalid analyzeWith value: ${analyzeWith}. Must be one of: grok, openai, anthropic` 
      });
    }
    
    const resolvedPath = path.resolve(filePath);
    
    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: `File not found: ${resolvedPath}` });
    }
    
    const fileType = getFileType(resolvedPath);
    if (!fileType) {
      return res.status(400).json({ error: `Unsupported file type: ${path.extname(resolvedPath)}` });
    }
    
    // Create job
    const jobId = uuidv4();
    activeJobs.set(jobId, {
      id: jobId,
      status: 'processing',
      startedAt: new Date().toISOString(),
      filePath: resolvedPath,
      backend,
      collection,
      analyzeWith,
      progress: []
    });
    
    // Return job ID immediately
    res.json({
      jobId,
      message: 'Processing started',
      statusUrl: `/api/process/status/${jobId}`
    });
    
    // Process in background
    processSingleFileAsync(resolvedPath, backend, jobId, { collection, analyzeWith, force, convertToDocx, findFalseRedactions });
    
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * Background processing for single file
 */
async function processSingleFileAsync(filePath, backend, jobId, options = {}) {
  const job = activeJobs.get(jobId);
  
  try {
    const result = await processDocumentAsync(
      filePath,
      backend,
      jobId,
      (update) => {
        job.progress.push(update);
      },
      options
    );
    
    job.status = 'complete';
    job.completedAt = new Date().toISOString();
    job.result = {
      success: true,
      documentId: result.documentId,
      metadataPath: result.metadataPath
    };
    
  } catch (error) {
    job.status = 'error';
    job.error = error.message;
  }
}

/**
 * GET /api/process/status/:jobId
 * Get job status (polling)
 */
app.get('/api/process/status/:jobId', (req, res) => {
  const job = activeJobs.get(req.params.jobId);
  
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  
  res.json(job);
});

/**
 * GET /api/process/status/:jobId/stream
 * Get job status via SSE (streaming)
 */
app.get('/api/process/status/:jobId/stream', (req, res) => {
  const job = activeJobs.get(req.params.jobId);
  
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  
  // Set up SSE
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });
  
  // Send current state
  res.write(`event: status\n`);
  res.write(`data: ${JSON.stringify({ status: job.status, progress: job.progress.length })}\n\n`);
  
  // Set up interval to send updates
  let lastProgressLength = job.progress.length;
  
  const interval = setInterval(() => {
    // Send new progress items
    if (job.progress.length > lastProgressLength) {
      const newItems = job.progress.slice(lastProgressLength);
      for (const item of newItems) {
        res.write(`event: progress\n`);
        res.write(`data: ${JSON.stringify(item)}\n\n`);
      }
      lastProgressLength = job.progress.length;
    }
    
    // Check if complete
    if (job.status === 'complete' || job.status === 'error') {
      res.write(`event: complete\n`);
      res.write(`data: ${JSON.stringify({ status: job.status, result: job.result, error: job.error })}\n\n`);
      clearInterval(interval);
      res.end();
    }
  }, 500);
  
  // Clean up on close
  req.on('close', () => {
    clearInterval(interval);
  });
});

/**
 * GET /api/documents
 * List all processed documents
 */
app.get('/api/documents', (req, res) => {
  try {
    const documents = listProcessedDocuments(config.outputDir);
    res.json({
      count: documents.length,
      documents
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/documents/:id
 * Get document metadata by ID
 */
app.get('/api/documents/:id', (req, res) => {
  try {
    const metadata = loadMetadata(config.outputDir, req.params.id);
    
    if (!metadata) {
      return res.status(404).json({ error: 'Document not found' });
    }
    
    res.json(metadata);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/documents/:id/text
 * Get document full text
 */
app.get('/api/documents/:id/text', (req, res) => {
  try {
    const textPath = path.join(config.outputDir, 'analysis', `${req.params.id}-fulltext.txt`);
    
    if (!fs.existsSync(textPath)) {
      return res.status(404).json({ error: 'Document text not found' });
    }
    
    const text = fs.readFileSync(textPath, 'utf-8');
    res.type('text/plain').send(text);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/documents/:id/images/:page
 * Get document page image
 */
app.get('/api/documents/:id/images/:page', (req, res) => {
  try {
    const imageDir = path.join(config.outputDir, 'images', req.params.id);
    const pageNum = req.params.page;
    
    // Try different naming formats: page-1.png, page-01.png, page-001.png
    const possibleNames = [
      `page-${pageNum}.${config.imageFormat}`,
      `page-${pageNum.padStart(2, '0')}.${config.imageFormat}`,
      `page-${pageNum.padStart(3, '0')}.${config.imageFormat}`
    ];
    
    let imagePath = null;
    for (const name of possibleNames) {
      const testPath = path.join(imageDir, name);
      if (fs.existsSync(testPath)) {
        imagePath = testPath;
        break;
      }
    }
    
    if (!imagePath) {
      return res.status(404).json({ error: 'Image not found' });
    }
    
    res.sendFile(imagePath);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/search
 * Search documents by entities
 */
app.get('/api/search', (req, res) => {
  try {
    const { name, date, place, text, collection } = req.query;
    
    const results = searchDocuments(config.outputDir, {
      name,
      date,
      place,
      text,
      collection
    });
    
    res.json({
      query: { name, date, place, text, collection },
      count: results.length,
      results
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ============================================================================
// Static files (for serving images)
// ============================================================================
app.use('/output', express.static(config.outputDir));

// ============================================================================
// Error handling
// ============================================================================
app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: err.message });
});

// ============================================================================
// Start server
// ============================================================================
const PORT = config.port;
const HOST = config.host;

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Document Analysis API Server`);
    console.log(`  URL: http://${HOST}:${PORT}`);
    console.log(`  Output: ${config.outputDir}`);
    console.log(`  Default backend: ${config.defaultBackend}`);
    console.log('\nEndpoints:');
    console.log('  GET  /api/status              - Server status');
    console.log('  GET  /api/backends            - Available OCR backends');
    console.log('  POST /api/process             - Process directory');
    console.log('  POST /api/process/file        - Process single file');
    console.log('  GET  /api/process/status/:id  - Job status');
    console.log('  GET  /api/documents           - List documents');
    console.log('  GET  /api/documents/:id       - Get document');
    console.log('  GET  /api/search              - Search documents');
  });
}

module.exports = app;
