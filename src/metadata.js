/**
 * Metadata Generator Module
 * Generates document-level metadata from page analysis results
 */
const fs = require('fs');
const path = require('path');
const { mergeEntities, generateSummary } = require('./analyzer');

/**
 * Generate metadata for a document from page analysis results
 * @param {object} options - Generation options
 * @param {string} options.documentId - Unique document identifier
 * @param {string} options.sourceFile - Original source file path
 * @param {string[]} options.imagePaths - Array of page image paths
 * @param {object[]} options.pageResults - Array of page OCR results
 * @param {string} options.backend - OCR backend used
 * @param {string} options.analyzer - Analyzer used (regex or llm provider name)
 * @param {string} options.outputDir - Output directory path
 * @param {string} options.collection - Optional collection name for grouping documents
 * @returns {object} - Complete document metadata
 */
function generateMetadata(options) {
  const {
    documentId,
    sourceFile,
    imagePaths = [],
    pageResults = [],
    backend = 'doctr',
    analyzer = 'regex',
    outputDir = './output',
    collection = null,
    falseRedactions = null
  } = options;
  
  // Build page-level data
  const pages = pageResults.map((result, index) => ({
    pageNumber: result.pageNumber || index + 1,
    imagePath: imagePaths[index] ? path.relative(outputDir, imagePaths[index]) : null,
    fullText: result.fullText || '',
    summary: result.summary || '',
    documentType: result.documentType || 'unknown',
    isCorrespondence: result.isCorrespondence || false,
    from: result.from || null,
    to: result.to || null,
    names: result.names || [],
    dates: result.dates || [],
    places: result.places || [],
    objects: result.objects || [],
    handwrittenNotes: result.handwrittenNotes || [],
    stamps: result.stamps || [],
    redactions: result.redactions || [],
    falseRedactions: result.falseRedactions || null,
    confidence: result.confidence || null,
    error: result.error || null
  }));
  
  // Merge entities from all pages
  const allEntities = mergeEntities(pageResults);
  
  // Generate document-level summary
  const pageSummaries = pages
    .map(p => p.summary)
    .filter(s => s && s !== 'No text extracted')
    .slice(0, 5);
  
  const documentSummary = pageSummaries.length > 0
    ? pageSummaries.join(' ').substring(0, 1000) + (pageSummaries.length > 5 ? '...' : '')
    : 'No text content extracted from document';
  
  // Build full text from all pages
  const fullText = pages
    .map(p => `--- PAGE ${p.pageNumber} ---\n${p.fullText}`)
    .join('\n\n');
  
  // Determine document type and correspondence info
  // Prioritize info from first page (where letterheads/headers usually appear)
  const documentTypes = pages.map(p => p.documentType).filter(t => t && t !== 'unknown');
  const documentType = documentTypes[0] || 'unknown';
  
  // Check if any page indicates correspondence (usually page 1)
  const correspondencePage = pages.find(p => p.isCorrespondence);
  const isCorrespondence = !!correspondencePage;
  
  // Get from/to from the first page that has it
  const correspondenceFrom = pages.find(p => p.from)?.from || null;
  const correspondenceTo = pages.find(p => p.to)?.to || null;
  
  // Calculate statistics
  const successfulPages = pages.filter(p => !p.error).length;
  const failedPages = pages.filter(p => p.error).length;
  const totalWordCount = pages.reduce((sum, p) => {
    const words = (p.fullText || '').split(/\s+/).filter(w => w).length;
    return sum + words;
  }, 0);
  
  // Build metadata object
  const metadata = {
    // Document identification
    documentId,
    sourceFile: sourceFile ? path.resolve(sourceFile) : null,
    fileName: sourceFile ? path.basename(sourceFile) : null,
    
    // Collection (if specified)
    ...(collection && { collection }),
    
    // Processing information
    processedAt: new Date().toISOString(),
    ocrBackend: backend,
    entityAnalyzer: analyzer,
    
    // Document statistics
    pageCount: pages.length,
    successfulPages,
    failedPages,
    totalWordCount,
    
    // Document classification
    documentType,
    isCorrespondence,
    ...(isCorrespondence && {
      from: correspondenceFrom,
      to: correspondenceTo
    }),
    
    // Document-level summary
    summary: documentSummary,
    
    // Aggregated entities
    entities: {
      names: allEntities.names,
      dates: allEntities.dates,
      places: allEntities.places,
      objects: allEntities.objects
    },
    
    // Special content
    handwrittenNotes: allEntities.handwrittenNotes.map((note, idx) => ({
      ...note,
      id: idx + 1
    })),
    stamps: allEntities.stamps,
    redactions: allEntities.redactions,
    
    // False redactions (text hidden under visual redactions)
    ...(falseRedactions && falseRedactions.length > 0 && {
      falseRedactions: {
        found: true,
        pageCount: falseRedactions.length,
        totalHiddenWords: falseRedactions.reduce((sum, p) => sum + p.hiddenWordCount, 0),
        pages: falseRedactions
      }
    }),
    
    // Page-level data
    pages,
    
    // Full document text (optional, can be large)
    fullText
  };
  
  return metadata;
}

/**
 * Save metadata to file
 * @param {object} metadata - Metadata object to save
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier for filename
 * @returns {string} - Path to saved metadata file
 */
function saveMetadata(metadata, outputDir, documentId) {
  const analysisDir = path.join(outputDir, 'analysis');
  
  // Ensure directory exists
  if (!fs.existsSync(analysisDir)) {
    fs.mkdirSync(analysisDir, { recursive: true });
  }
  
  const metadataPath = path.join(analysisDir, `${documentId}-metadata.json`);
  
  // Create a version without the full text for smaller file size
  const compactMetadata = { ...metadata };
  delete compactMetadata.fullText;
  
  // Save compact metadata
  fs.writeFileSync(metadataPath, JSON.stringify(compactMetadata, null, 2));
  
  // Optionally save full text separately
  const fullTextPath = path.join(analysisDir, `${documentId}-fulltext.txt`);
  fs.writeFileSync(fullTextPath, metadata.fullText || '');
  
  return metadataPath;
}

/**
 * Save page-level analysis results
 * @param {object[]} pageResults - Array of page analysis results
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier
 */
function savePageResults(pageResults, outputDir, documentId) {
  const analysisDir = path.join(outputDir, 'analysis', documentId);
  
  // Ensure directory exists
  if (!fs.existsSync(analysisDir)) {
    fs.mkdirSync(analysisDir, { recursive: true });
  }
  
  // Save each page's analysis
  for (const result of pageResults) {
    const pageNum = result.pageNumber || 1;
    const pagePath = path.join(analysisDir, `page-${pageNum}.json`);
    fs.writeFileSync(pagePath, JSON.stringify(result, null, 2));
  }
  
  return analysisDir;
}

/**
 * Save raw OCR results (before LLM analysis) for checkpointing
 * @param {object[]} ocrResults - Array of raw OCR results
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier
 * @param {string} backend - OCR backend used
 */
function saveOcrCheckpoint(ocrResults, outputDir, documentId, backend) {
  const checkpointDir = path.join(outputDir, 'checkpoints');
  
  if (!fs.existsSync(checkpointDir)) {
    fs.mkdirSync(checkpointDir, { recursive: true });
  }
  
  const checkpointPath = path.join(checkpointDir, `${documentId}-ocr.json`);
  const checkpoint = {
    documentId,
    backend,
    savedAt: new Date().toISOString(),
    pageCount: ocrResults.length,
    results: ocrResults
  };
  
  fs.writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2));
  return checkpointPath;
}

/**
 * Load OCR checkpoint if it exists
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier
 * @returns {object|null} - Checkpoint data or null
 */
function loadOcrCheckpoint(outputDir, documentId) {
  const checkpointPath = path.join(outputDir, 'checkpoints', `${documentId}-ocr.json`);
  
  if (!fs.existsSync(checkpointPath)) {
    return null;
  }
  
  try {
    const content = fs.readFileSync(checkpointPath, 'utf-8');
    return JSON.parse(content);
  } catch (error) {
    console.warn(`Error loading OCR checkpoint for ${documentId}:`, error.message);
    return null;
  }
}

/**
 * Clear checkpoints for a document (call after successful completion)
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier
 */
function clearCheckpoints(outputDir, documentId) {
  const checkpointPath = path.join(outputDir, 'checkpoints', `${documentId}-ocr.json`);
  
  if (fs.existsSync(checkpointPath)) {
    fs.unlinkSync(checkpointPath);
  }
}

/**
 * Load existing metadata for a document
 * @param {string} outputDir - Output directory
 * @param {string} documentId - Document identifier
 * @returns {object|null} - Metadata object or null if not found
 */
function loadMetadata(outputDir, documentId) {
  const metadataPath = path.join(outputDir, 'analysis', `${documentId}-metadata.json`);
  
  if (!fs.existsSync(metadataPath)) {
    return null;
  }
  
  try {
    const content = fs.readFileSync(metadataPath, 'utf-8');
    return JSON.parse(content);
  } catch (error) {
    console.error(`Error loading metadata for ${documentId}:`, error.message);
    return null;
  }
}

/**
 * List all processed documents in the output directory
 * @param {string} outputDir - Output directory
 * @returns {object[]} - Array of document summary objects
 */
function listProcessedDocuments(outputDir) {
  const analysisDir = path.join(outputDir, 'analysis');
  
  if (!fs.existsSync(analysisDir)) {
    return [];
  }
  
  const files = fs.readdirSync(analysisDir);
  const metadataFiles = files.filter(f => f.endsWith('-metadata.json'));
  
  const documents = [];
  
  for (const file of metadataFiles) {
    const documentId = file.replace('-metadata.json', '');
    
    try {
      const metadataPath = path.join(analysisDir, file);
      const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
      
      documents.push({
        documentId,
        fileName: metadata.fileName,
        ...(metadata.collection && { collection: metadata.collection }),
        processedAt: metadata.processedAt,
        pageCount: metadata.pageCount,
        ocrBackend: metadata.ocrBackend,
        documentType: metadata.documentType || 'unknown',
        isCorrespondence: metadata.isCorrespondence || false,
        ...(metadata.isCorrespondence && {
          from: metadata.from,
          to: metadata.to
        }),
        summary: metadata.summary?.substring(0, 200) + '...',
        entityCounts: {
          names: metadata.entities?.names?.length || 0,
          dates: metadata.entities?.dates?.length || 0,
          places: metadata.entities?.places?.length || 0,
          objects: metadata.entities?.objects?.length || 0
        }
      });
    } catch (error) {
      console.error(`Error reading metadata for ${documentId}:`, error.message);
      documents.push({
        documentId,
        error: 'Failed to read metadata'
      });
    }
  }
  
  // Sort by processing date (newest first)
  documents.sort((a, b) => {
    const dateA = new Date(a.processedAt || 0);
    const dateB = new Date(b.processedAt || 0);
    return dateB - dateA;
  });
  
  return documents;
}

/**
 * Search documents by entities
 * @param {string} outputDir - Output directory
 * @param {object} query - Search query
 * @returns {object[]} - Matching documents
 */
function searchDocuments(outputDir, query = {}) {
  const allDocuments = listProcessedDocuments(outputDir);
  
  if (Object.keys(query).length === 0) {
    return allDocuments;
  }
  
  return allDocuments.filter(doc => {
    if (doc.error) return false;
    
    const metadata = loadMetadata(outputDir, doc.documentId);
    if (!metadata) return false;
    
    // Search by collection
    if (query.collection) {
      if (!metadata.collection || 
          !metadata.collection.toLowerCase().includes(query.collection.toLowerCase())) {
        return false;
      }
    }
    
    // Search by name
    if (query.name) {
      const nameMatch = metadata.entities?.names?.some(n =>
        n.toLowerCase().includes(query.name.toLowerCase())
      );
      if (!nameMatch) return false;
    }
    
    // Search by date
    if (query.date) {
      const dateMatch = metadata.entities?.dates?.some(d =>
        d.toLowerCase().includes(query.date.toLowerCase())
      );
      if (!dateMatch) return false;
    }
    
    // Search by place
    if (query.place) {
      const placeMatch = metadata.entities?.places?.some(p =>
        p.toLowerCase().includes(query.place.toLowerCase())
      );
      if (!placeMatch) return false;
    }
    
    // Search by text
    if (query.text) {
      const fullTextPath = path.join(outputDir, 'analysis', `${doc.documentId}-fulltext.txt`);
      if (fs.existsSync(fullTextPath)) {
        const fullText = fs.readFileSync(fullTextPath, 'utf-8');
        if (!fullText.toLowerCase().includes(query.text.toLowerCase())) {
          return false;
        }
      } else {
        return false;
      }
    }
    
    return true;
  });
}

module.exports = {
  generateMetadata,
  saveMetadata,
  savePageResults,
  loadMetadata,
  listProcessedDocuments,
  searchDocuments,
  saveOcrCheckpoint,
  loadOcrCheckpoint,
  clearCheckpoints
};
