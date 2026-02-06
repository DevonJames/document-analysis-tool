#!/usr/bin/env node
/**
 * Document Analysis Tool - CLI Interface
 * Analyzes documents using OCR and extracts metadata, entities, and text
 */
require('dotenv').config();

const { program } = require('commander');
const path = require('path');
const fs = require('fs');

const { loadConfig, validateConfig, getFileType } = require('./config');
const { scanDirectory, filterUnprocessed, validateFile, prepareOutputPaths, checkExistingImages, checkExistingProcessing, addToManifest, calculateFileHash, findInManifestByHash } = require('./src/scanner');
const { convertDocument } = require('./src/converter');
const { processImages, checkBackendAvailability, getBackendInfo } = require('./src/ocr');
const { analyzeContent } = require('./src/analyzer');
const { generateMetadata, saveMetadata, savePageResults, listProcessedDocuments, saveOcrCheckpoint, loadOcrCheckpoint, clearCheckpoints } = require('./src/metadata');
const { analyzePageResultsWithLLM, getApiKey, checkLLMAvailability, LLM_PROVIDERS } = require('./src/llm-analyzer');
const { spawn } = require('child_process');

// Package info
const packageJson = require('./package.json');

/**
 * Convert PDF to Word (.docx) format - extracts text from PDF
 * @param {string} pdfPath - Path to input PDF file
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier
 * @param {object} config - Configuration object with pythonPath
 * @param {boolean} extractText - Whether to return extracted text
 * @returns {Promise<{docxPath: string, extractedText?: string, wordCount?: number}>}
 */
async function convertPdfToDocx(pdfPath, outputDir, documentId, config, extractText = false) {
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

/**
 * Extract text from PDF pages for false redaction detection
 * @param {string} pdfPath - Path to PDF file
 * @param {object} config - Configuration object
 * @returns {Promise<{pages: Array, totalWordCount: number}>}
 */
async function extractPdfTextPerPage(pdfPath, config) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, 'scripts', 'extract_pdf_text.py');
    const pythonPath = config.pythonPath || 'python3';
    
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
 * Normalize text for comparison (lowercase, remove extra whitespace, punctuation)
 */
function normalizeTextForComparison(text) {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')  // Remove punctuation
    .replace(/\s+/g, ' ')      // Normalize whitespace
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
 * @param {string} pdfText - Text extracted directly from PDF
 * @param {string} ocrText - Text from OCR
 * @returns {object} - False redaction info
 */
function detectFalseRedactions(pdfText, ocrText) {
  const pdfWords = extractWords(pdfText);
  const ocrWords = extractWords(ocrText);
  
  // Find words in PDF that are not in OCR (potentially redacted visually)
  const hiddenWords = [];
  for (const word of pdfWords) {
    if (!ocrWords.has(word)) {
      hiddenWords.push(word);
    }
  }
  
  // Filter out common false positives (very short words, numbers only, etc.)
  const significantHiddenWords = hiddenWords.filter(w => 
    w.length > 2 && 
    !/^\d+$/.test(w) &&  // Not just numbers
    !/^[ivxlcdm]+$/.test(w)  // Not roman numerals
  );
  
  // Try to find the hidden text in context from the original PDF text
  const hiddenPhrases = [];
  if (significantHiddenWords.length > 0) {
    // Look for sequences of hidden words that appear together in the PDF
    const pdfTextLower = pdfText.toLowerCase();
    const ocrTextLower = ocrText.toLowerCase();
    
    // Simple approach: find sentences/phrases containing hidden words
    const sentences = pdfText.split(/[.!?\n]+/).filter(s => s.trim());
    for (const sentence of sentences) {
      const sentenceLower = sentence.toLowerCase();
      const hasHiddenWord = significantHiddenWords.some(w => sentenceLower.includes(w));
      
      // Check if this sentence (or significant part) is missing from OCR
      if (hasHiddenWord) {
        const sentenceNormalized = normalizeTextForComparison(sentence);
        const ocrNormalized = normalizeTextForComparison(ocrText);
        
        // If less than 50% of the sentence words appear in OCR, it's likely redacted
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
    hiddenWords: significantHiddenWords.slice(0, 50), // Limit to 50 words
    hiddenPhrases: hiddenPhrases.slice(0, 10), // Limit to 10 phrases
    pdfWordCount: pdfWords.size,
    ocrWordCount: ocrWords.size
  };
}

/**
 * Process a single document
 */
async function processDocument(filePath, options, config) {
  const { verbose, force, collection, convertToDocx, findFalseRedactions } = options;
  const backend = options.backend || config.defaultBackend;
  const analyzeWith = options.analyzeWith || null;
  
  // Validate file
  const validation = validateFile(filePath);
  if (!validation.valid) {
    if (validation.isDirectory) {
      // Process as directory
      return processDirectory(filePath, options, config);
    }
    throw new Error(validation.error);
  }
  
  const fileInfo = validation.fileInfo;
  const documentId = fileInfo.documentId;
  
  // Check if already processed (by content hash) unless force flag is set
  if (!force) {
    const existing = checkExistingProcessing(filePath, config.outputDir);
    if (existing) {
      const manifestEntry = existing.manifestEntry;
      if (manifestEntry && manifestEntry.fileName !== fileInfo.name) {
        console.log(`\nSkipping duplicate content: ${fileInfo.name}`);
        console.log(`  Content Hash: ${documentId}`);
        console.log(`  Same content as: ${manifestEntry.fileName}`);
        console.log(`  Previously processed at: ${existing.processedAt}`);
      } else {
        console.log(`\nSkipping already processed: ${fileInfo.name}`);
        console.log(`  Content Hash: ${documentId}`);
        console.log(`  Processed at: ${existing.processedAt}`);
      }
      console.log(`  Use --force to reprocess\n`);
      return {
        success: true,
        skipped: true,
        documentId,
        reason: 'already_processed'
      };
    }
  }
  
  console.log(`\nProcessing: ${fileInfo.name}`);
  console.log(`  Content Hash: ${documentId}`);
  console.log(`  File type: ${fileInfo.type}`);
  console.log(`  Size: ${fileInfo.sizeFormatted}`);
  console.log(`  OCR Backend: ${backend}`);
  if (analyzeWith) {
    console.log(`  LLM Analysis: ${analyzeWith}`);
  }
  
  // Prepare output paths
  const outputPaths = prepareOutputPaths(config.outputDir, documentId);
  
  // Progress callback
  const onProgress = (update) => {
    if (verbose) {
      console.log(`  [${update.status}] ${update.message || ''}`);
    }
  };
  
  try {
    // Step 0: If convertToDocx is enabled for PDF, convert and extract text
    let docxResult = null;
    let useDocxText = false;
    
    if (convertToDocx && fileInfo.type === 'pdf') {
      console.log('  Converting PDF to Word document...');
      try {
        docxResult = await convertPdfToDocx(filePath, config.outputDir, documentId, config, true);
        console.log(`  Word document saved: ${docxResult.docxPath}`);
        
        if (docxResult.extractedText && docxResult.wordCount > 0) {
          console.log(`  Extracted ${docxResult.wordCount} words from PDF`);
          if (analyzeWith) {
            console.log('  Will use extracted text for LLM analysis');
            useDocxText = true;
          }
        } else {
          console.log('  No embedded text found - PDF may be scanned, will use OCR');
        }
      } catch (err) {
        console.log(`  Warning: PDF to DOCX conversion failed: ${err.message}`);
      }
    }
    
    // Step 1: Check for existing converted images (checkpoint)
    let imagePaths = [];
    let preExtractedText = '';
    const existingImages = checkExistingImages(config.outputDir, documentId);
    
    if (existingImages && !force) {
      console.log(`  Using existing images (${existingImages.pageCount} pages found)`);
      imagePaths = existingImages.images;
    } else {
      // Convert document to images (still needed for display/reference)
      console.log('  Converting to images...');
      const conversionResult = await convertDocument(
        filePath,
        outputPaths.images,
        fileInfo.type,
        {
          resolution: config.imageResolution,
          maxWidth: config.imageMaxWidth,
          format: config.imageFormat,
          onProgress
        }
      );
      
      imagePaths = conversionResult.images || [];
      preExtractedText = conversionResult.text || '';
      
      if (imagePaths.length === 0 && !preExtractedText && !useDocxText) {
        throw new Error('No images generated and no text extracted from document');
      }
      
      console.log(`  Converted to ${imagePaths.length} page image(s)`);
    }
    
    // Step 2: Get text content - either from DOCX or OCR
    let pageResults = [];
    
    if (useDocxText && docxResult?.extractedText) {
      // Use text extracted from PDF (skip OCR)
      console.log('  Using text from DOCX conversion (skipping OCR)...');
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
    } else {
      // Check for existing OCR results (checkpoint)
      const existingOcr = loadOcrCheckpoint(config.outputDir, documentId);
      
      if (existingOcr && !force && existingOcr.backend === backend) {
        console.log(`  Using existing OCR results (${existingOcr.pageCount} pages, backend: ${existingOcr.backend})`);
        pageResults = existingOcr.results;
      } else if (imagePaths.length > 0) {
        // Run OCR on images
        console.log(`  Running OCR (${backend})...`);
        
        pageResults = await processImages(imagePaths, {
          backend,
          apiKey: config.grokApiKey,
          pythonPath: config.pythonPath,
          onProgress
        });
        
        console.log(`  OCR complete: ${pageResults.filter(p => !p.error).length}/${pageResults.length} pages successful`);
        
        // Save OCR checkpoint (before LLM analysis)
        saveOcrCheckpoint(pageResults, config.outputDir, documentId, backend);
        console.log('  OCR checkpoint saved');
      } else if (preExtractedText) {
        // Handle office documents that only returned text
        pageResults = [{
          pageNumber: 1,
          fullText: preExtractedText,
          summary: preExtractedText.substring(0, 500),
          names: [],
          dates: [],
          places: [],
          objects: []
        }];
      }
    }
    
    // Step 3: Analyze with LLM if requested, otherwise use regex-based analysis
    let analyzerUsed = 'regex';
    
    if (pageResults.length > 0 && analyzeWith) {
      const llmApiKey = getApiKey(analyzeWith, { apiKey: config.grokApiKey });
      
      if (!llmApiKey) {
        console.error(`  Error: No API key for ${analyzeWith}. Set ${LLM_PROVIDERS[analyzeWith]?.envKey || 'API_KEY'} environment variable.`);
        // Fall back to regex analysis
        pageResults = pageResults.map(result => analyzeContent(result));
      } else {
        console.log(`  Running LLM analysis with ${analyzeWith}...`);
        pageResults = await analyzePageResultsWithLLM(pageResults, {
          provider: analyzeWith,
          apiKey: llmApiKey,
          onProgress
        });
        analyzerUsed = analyzeWith;
        console.log(`  LLM analysis complete`);
      }
    } else if (pageResults.length > 0) {
      // Use basic regex-based analysis (less accurate)
      pageResults = pageResults.map(result => analyzeContent(result));
    }
    
    // Step 3.5: Find false redactions if requested (PDF only)
    let documentFalseRedactions = [];
    
    if (findFalseRedactions && fileInfo.type === 'pdf' && pageResults.length > 0) {
      console.log('  Checking for false redactions...');
      try {
        const pdfTextResult = await extractPdfTextPerPage(filePath, config);
        
        if (pdfTextResult.pages && pdfTextResult.pages.length > 0) {
          for (let i = 0; i < pageResults.length; i++) {
            const pageResult = pageResults[i];
            const pdfPage = pdfTextResult.pages[i];
            
            if (pdfPage && pdfPage.text) {
              const ocrText = pageResult.fullText || '';
              const redactionResult = detectFalseRedactions(pdfPage.text, ocrText);
              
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
                
                console.log(`    Page ${pageResult.pageNumber}: Found ${redactionResult.hiddenWordCount} potentially hidden words`);
              }
            }
          }
          
          if (documentFalseRedactions.length > 0) {
            console.log(`  Found false redactions on ${documentFalseRedactions.length} page(s)`);
          } else {
            console.log('  No false redactions detected');
          }
        }
      } catch (err) {
        console.log(`  Warning: Could not check for false redactions: ${err.message}`);
      }
    }
    
    // Step 4: Generate and save metadata
    console.log('  Generating metadata...');
    
    const metadata = generateMetadata({
      documentId,
      sourceFile: filePath,
      imagePaths,
      pageResults,
      backend,
      analyzer: analyzerUsed,
      outputDir: config.outputDir,
      collection: collection || null,
      falseRedactions: documentFalseRedactions.length > 0 ? documentFalseRedactions : null
    });
    
    const metadataPath = saveMetadata(metadata, config.outputDir, documentId);
    savePageResults(pageResults, config.outputDir, documentId);
    
    // Add to manifest (maps hash to original filename)
    addToManifest(config.outputDir, {
      hash: documentId,
      originalPath: filePath,
      fileName: fileInfo.name,
      fileSize: fileInfo.size,
      processedAt: metadata.processedAt
    });
    
    // Clear checkpoints after successful completion
    clearCheckpoints(config.outputDir, documentId);
    
    // Note about DOCX conversion for non-PDF files
    if (convertToDocx && fileInfo.type !== 'pdf') {
      console.log('  Note: DOCX conversion only applies to PDF files');
    }
    
    console.log(`  Metadata saved: ${metadataPath}`);
    
    // Summary
    console.log('\n  Results:');
    console.log(`    Pages: ${metadata.pageCount}`);
    console.log(`    Words: ${metadata.totalWordCount}`);
    console.log(`    Names found: ${metadata.entities.names.length}`);
    console.log(`    Dates found: ${metadata.entities.dates.length}`);
    console.log(`    Places found: ${metadata.entities.places.length}`);
    
    return {
      success: true,
      documentId,
      metadataPath,
      metadata
    };
    
  } catch (error) {
    console.error(`  Error: ${error.message}`);
    return {
      success: false,
      documentId,
      error: error.message
    };
  }
}

/**
 * Process all documents in a directory
 */
async function processDirectory(inputDir, options, config) {
  const { verbose, force, recursive } = options;
  const backend = options.backend || config.defaultBackend;
  
  console.log(`\nScanning directory: ${inputDir}`);
  
  // Scan for documents
  const files = await scanDirectory(inputDir, {
    recursive: recursive !== false,
    onProgress: verbose ? (u) => console.log(`  [${u.status}] ${u.message}`) : () => {}
  });
  
  if (files.length === 0) {
    console.log('No supported documents found.');
    return { success: true, processed: 0, failed: 0 };
  }
  
  console.log(`Found ${files.length} document(s)`);
  
  // Filter already processed (unless force)
  const toProcess = filterUnprocessed(files, config.outputDir, { force });
  
  if (toProcess.length === 0) {
    console.log('All documents already processed. Use --force to reprocess.');
    return { success: true, processed: 0, skipped: files.length };
  }
  
  console.log(`Processing ${toProcess.length} document(s)...\n`);
  
  // Process each file
  const results = {
    success: true,
    processed: 0,
    failed: 0,
    skipped: files.length - toProcess.length,
    documents: []
  };
  
  for (let i = 0; i < toProcess.length; i++) {
    const file = toProcess[i];
    console.log(`\n[${i + 1}/${toProcess.length}] ${file.name}`);
    
    const result = await processDocument(file.path, options, config);
    results.documents.push(result);
    
    if (result.success) {
      results.processed++;
    } else {
      results.failed++;
    }
  }
  
  // Summary
  console.log('\n' + '='.repeat(50));
  console.log('Processing Complete');
  console.log('='.repeat(50));
  console.log(`  Processed: ${results.processed}`);
  console.log(`  Failed: ${results.failed}`);
  console.log(`  Skipped: ${results.skipped}`);
  console.log(`  Output: ${config.outputDir}`);
  
  return results;
}

/**
 * List processed documents
 */
function listDocuments(options, config) {
  const documents = listProcessedDocuments(config.outputDir);
  
  if (documents.length === 0) {
    console.log('No processed documents found.');
    return;
  }
  
  console.log(`\nProcessed Documents (${documents.length}):\n`);
  
  for (const doc of documents) {
    console.log(`  ${doc.documentId}`);
    console.log(`    File: ${doc.fileName || 'Unknown'}`);
    console.log(`    Processed: ${doc.processedAt || 'Unknown'}`);
    console.log(`    Pages: ${doc.pageCount || 0}`);
    console.log(`    Backend: ${doc.ocrBackend || 'Unknown'}`);
    if (doc.entityCounts) {
      console.log(`    Entities: ${doc.entityCounts.names} names, ${doc.entityCounts.dates} dates, ${doc.entityCounts.places} places`);
    }
    console.log('');
  }
}

/**
 * Check OCR backend availability
 */
async function checkBackends(options, config) {
  console.log('\nOCR Backend Status:\n');
  
  const backends = ['doctr', 'trocr', 'grok'];
  
  for (const backend of backends) {
    const info = getBackendInfo(backend);
    const availability = await checkBackendAvailability(backend, {
      apiKey: config.grokApiKey,
      pythonPath: config.pythonPath
    });
    
    const status = availability.available ? '✓' : '✗';
    const statusColor = availability.available ? '\x1b[32m' : '\x1b[31m';
    const resetColor = '\x1b[0m';
    
    console.log(`  ${statusColor}${status}${resetColor} ${info.name} (${backend})`);
    console.log(`    ${info.description}`);
    console.log(`    Local: ${info.local ? 'Yes' : 'No (requires API key)'}`);
    console.log(`    Speed: ${info.speed}`);
    console.log(`    Handwriting: ${info.handwriting}`);
    
    if (!availability.available) {
      console.log(`    ${statusColor}Issue: ${availability.reason}${resetColor}`);
    } else if (availability.version) {
      console.log(`    Version: ${availability.version}`);
    }
    console.log('');
  }
  
  console.log('LLM Analysis Providers (for --analyze-with):\n');
  
  const llmProviders = ['grok', 'openai', 'anthropic'];
  
  for (const provider of llmProviders) {
    const availability = checkLLMAvailability(provider);
    const providerInfo = LLM_PROVIDERS[provider];
    
    const status = availability.available ? '✓' : '✗';
    const statusColor = availability.available ? '\x1b[32m' : '\x1b[31m';
    const resetColor = '\x1b[0m';
    
    console.log(`  ${statusColor}${status}${resetColor} ${providerInfo.name} (${provider})`);
    console.log(`    Model: ${providerInfo.model}`);
    console.log(`    Env var: ${providerInfo.envKey}`);
    
    if (!availability.available) {
      console.log(`    ${statusColor}Issue: ${availability.reason}${resetColor}`);
    }
    console.log('');
  }
}

// CLI Setup
program
  .name('doc-analyze')
  .description('Document Analysis Tool - Extract text and metadata from documents using OCR')
  .version(packageJson.version);

// Main process command
program
  .command('process <input>')
  .description('Process document(s) from file or directory')
  .option('-o, --output <dir>', 'Output directory', './output')
  .option('-b, --backend <name>', 'OCR backend (doctr, trocr, grok)', 'doctr')
  .option('-a, --analyze-with <provider>', 'Use LLM for entity analysis (grok, openai, anthropic)')
  .option('-c, --collection <name>', 'Tag documents with a collection name')
  .option('-f, --force', 'Force reprocessing of already processed documents')
  .option('-r, --recursive', 'Recursively scan directories', true)
  .option('--no-recursive', 'Do not recursively scan directories')
  .option('--convert-to-docx', 'Convert documents to Word (.docx) format with extracted text')
  .option('--find-false-redactions', 'Detect false redactions by comparing PDF text vs OCR results')
  .option('-v, --verbose', 'Verbose output')
  .action(async (input, options) => {
    try {
      const config = loadConfig({
        outputDir: options.output,
        defaultBackend: options.backend
      });
      
      // Validate config
      const validation = validateConfig(config);
      if (!validation.valid) {
        console.error('Configuration errors:');
        validation.errors.forEach(e => console.error(`  - ${e}`));
        process.exit(1);
      }
      
      // Determine if input is file or directory
      const resolvedInput = path.resolve(input);
      
      if (!fs.existsSync(resolvedInput)) {
        console.error(`Input not found: ${resolvedInput}`);
        process.exit(1);
      }
      
      const stats = fs.statSync(resolvedInput);
      
      if (stats.isDirectory()) {
        await processDirectory(resolvedInput, options, config);
      } else {
        await processDocument(resolvedInput, options, config);
      }
      
    } catch (error) {
      console.error(`Error: ${error.message}`);
      if (options.verbose) {
        console.error(error.stack);
      }
      process.exit(1);
    }
  });

// List command
program
  .command('list')
  .description('List processed documents')
  .option('-o, --output <dir>', 'Output directory to check', './output')
  .action((options) => {
    const config = loadConfig({ outputDir: options.output });
    listDocuments(options, config);
  });

// Check backends command
program
  .command('check')
  .description('Check OCR backend availability')
  .action(async (options) => {
    const config = loadConfig();
    await checkBackends(options, config);
  });

// Rebuild manifest command
program
  .command('rebuild-manifest')
  .description('Rebuild document manifest from existing metadata files')
  .option('-o, --output <dir>', 'Output directory to scan', './output')
  .action((options) => {
    const config = loadConfig({ outputDir: options.output });
    rebuildManifest(config);
  });

/**
 * Rebuild manifest from existing metadata files
 */
function rebuildManifest(config) {
  const analysisDir = path.join(config.outputDir, 'analysis');
  const manifestPath = path.join(analysisDir, 'document-manifest.json');
  
  console.log('Scanning for existing metadata files...');
  console.log(`  Directory: ${analysisDir}\n`);
  
  if (!fs.existsSync(analysisDir)) {
    console.log('No analysis directory found. Nothing to rebuild.');
    return;
  }
  
  // Find all metadata files
  const files = fs.readdirSync(analysisDir);
  const metadataFiles = files.filter(f => f.endsWith('-metadata.json'));
  
  if (metadataFiles.length === 0) {
    console.log('No metadata files found. Nothing to rebuild.');
    return;
  }
  
  console.log(`Found ${metadataFiles.length} metadata file(s)\n`);
  
  // Load existing manifest if it exists
  let manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    documents: []
  };
  
  const existingHashes = new Set();
  
  if (fs.existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      manifest = existing;
      manifest.documents.forEach(doc => existingHashes.add(doc.hash));
      console.log(`Existing manifest has ${manifest.documents.length} document(s)\n`);
    } catch (e) {
      console.log('Could not read existing manifest, creating new one.\n');
    }
  }
  
  let added = 0;
  let skipped = 0;
  
  for (const file of metadataFiles) {
    const hash = file.replace('-metadata.json', '');
    
    if (existingHashes.has(hash)) {
      console.log(`  [skip] ${hash} - already in manifest`);
      skipped++;
      continue;
    }
    
    try {
      const metadataPath = path.join(analysisDir, file);
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
      
      // Get file size if source file still exists
      let fileSize = 0;
      if (metadata.sourceFile && fs.existsSync(metadata.sourceFile)) {
        fileSize = fs.statSync(metadata.sourceFile).size;
      }
      
      // Add to manifest
      manifest.documents.push({
        hash: hash,
        originalPath: metadata.sourceFile || 'unknown',
        fileName: metadata.fileName || 'unknown',
        fileSize: fileSize,
        processedAt: metadata.processedAt || new Date().toISOString(),
        sourceFiles: [{
          path: metadata.sourceFile || 'unknown',
          fileName: metadata.fileName || 'unknown',
          addedAt: metadata.processedAt || new Date().toISOString()
        }],
        lastProcessedAt: metadata.processedAt || new Date().toISOString()
      });
      
      existingHashes.add(hash);
      console.log(`  [added] ${hash} - ${metadata.fileName || 'unknown'}`);
      added++;
      
    } catch (e) {
      console.log(`  [error] ${hash} - ${e.message}`);
    }
  }
  
  // Save updated manifest
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  
  console.log(`\nManifest rebuilt:`);
  console.log(`  Added: ${added}`);
  console.log(`  Skipped: ${skipped}`);
  console.log(`  Total documents: ${manifest.documents.length}`);
  console.log(`  Saved to: ${manifestPath}`);
}

// Parse arguments and show help if no command given
program.parse();

// If no command was executed, show help
if (!process.argv.slice(2).length || 
    (process.argv.length === 3 && !['process', 'list', 'check', 'rebuild-manifest'].includes(process.argv[2]))) {
  // User provided a file path without 'process' command - give helpful message
  if (process.argv.length === 3 && fs.existsSync(process.argv[2])) {
    console.log(`\nTip: Use 'process' command to analyze a file:`);
    console.log(`  node index.js process "${process.argv[2]}" --analyze-with grok\n`);
  }
}
