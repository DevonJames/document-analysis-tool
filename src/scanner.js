/**
 * Directory Scanner Module
 * Scans directories for supported document files
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getAllSupportedExtensions, getFileType } = require('../config');

/**
 * Calculate SHA256 hash of file content
 * @param {string} filePath - Path to the file
 * @returns {string} - SHA256 hash (first 16 chars for shorter IDs)
 */
function calculateFileHash(filePath) {
  const fileBuffer = fs.readFileSync(filePath);
  const fullHash = crypto.createHash('sha256')
    .update(fileBuffer)
    .digest('hex');
  
  // Return first 16 characters - enough for uniqueness while being readable
  return fullHash.substring(0, 16);
}

/**
 * Generate a document ID from file content hash
 * Uses the actual file content to create a unique identifier
 * @param {string} filePath - Path to the file
 * @returns {string} - Unique document identifier based on content hash
 */
function generateDocumentId(filePath) {
  return calculateFileHash(filePath);
}

/**
 * Generate a legacy document ID from file path (for backwards compatibility)
 * @param {string} filePath - Path to the file
 * @returns {string} - Document identifier based on filename
 */
function generateLegacyDocumentId(filePath) {
  const fileName = path.basename(filePath, path.extname(filePath));
  
  // Sanitize the filename for use as an ID
  let sanitized = fileName
    .replace(/[\s()[\]{}.,;:'"\/\\<>|?*+=#&%@!^~`$]/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  
  // If the name is too long or empty, use a hash
  if (sanitized.length > 50 || sanitized.length === 0) {
    const hash = crypto.createHash('sha256')
      .update(filePath)
      .digest('hex')
      .substring(0, 10);
    sanitized = sanitized.substring(0, 40) + '_' + hash;
  }
  
  return sanitized;
}

/**
 * Scan a directory for supported document files
 * @param {string} inputDir - Directory to scan
 * @param {object} options - Scan options
 * @returns {Promise<object[]>} - Array of file info objects
 */
async function scanDirectory(inputDir, options = {}) {
  const {
    recursive = true,
    extensions = getAllSupportedExtensions(),
    onProgress = () => {}
  } = options;
  
  const resolvedDir = path.resolve(inputDir);
  
  // Verify directory exists
  if (!fs.existsSync(resolvedDir)) {
    throw new Error(`Directory not found: ${resolvedDir}`);
  }
  
  const stats = fs.statSync(resolvedDir);
  if (!stats.isDirectory()) {
    // If it's a file, return it if it's a supported type
    const ext = path.extname(resolvedDir).toLowerCase();
    if (extensions.includes(ext)) {
      return [createFileInfo(resolvedDir)];
    }
    throw new Error(`Not a supported file type: ${resolvedDir}`);
  }
  
  onProgress({ status: 'scanning', message: `Scanning directory: ${resolvedDir}` });
  
  const files = [];
  await scanDirectoryRecursive(resolvedDir, files, extensions, recursive, onProgress);
  
  onProgress({ 
    status: 'scan_complete', 
    message: `Found ${files.length} document(s)`,
    fileCount: files.length 
  });
  
  return files;
}

/**
 * Recursively scan directory
 */
async function scanDirectoryRecursive(dir, files, extensions, recursive, onProgress) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    
    // Skip hidden files and directories
    if (entry.name.startsWith('.')) {
      continue;
    }
    
    if (entry.isDirectory()) {
      if (recursive) {
        await scanDirectoryRecursive(fullPath, files, extensions, recursive, onProgress);
      }
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (extensions.includes(ext)) {
        files.push(createFileInfo(fullPath));
        onProgress({ 
          status: 'file_found', 
          message: `Found: ${entry.name}`,
          filePath: fullPath 
        });
      }
    }
  }
}

/**
 * Create file info object
 */
function createFileInfo(filePath) {
  const stats = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  
  return {
    path: filePath,
    name: path.basename(filePath),
    extension: ext,
    type: getFileType(filePath),
    size: stats.size,
    sizeFormatted: formatFileSize(stats.size),
    modified: stats.mtime,
    documentId: generateDocumentId(filePath)
  };
}

/**
 * Format file size for display
 */
function formatFileSize(bytes) {
  if (bytes === 0) return '0 Bytes';
  
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

/**
 * Check if a file has already been processed
 * Uses content hash to detect duplicates even with different filenames
 * @param {string} filePath - Path to the file
 * @param {string} outputDir - Output directory to check
 * @returns {object|null} - Existing metadata or null
 */
function checkExistingProcessing(filePath, outputDir) {
  // First check by content hash (primary method)
  const existing = checkExistingByHash(filePath, outputDir);
  if (existing) {
    return existing;
  }
  
  // Fallback: check by new hash-based document ID
  const documentId = generateDocumentId(filePath);
  const metadataPath = path.join(outputDir, 'analysis', `${documentId}-metadata.json`);
  
  if (!fs.existsSync(metadataPath)) {
    return null;
  }
  
  try {
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
    return {
      documentId,
      hash: documentId,
      metadataPath,
      processedAt: metadata.processedAt,
      pageCount: metadata.pageCount
    };
  } catch (error) {
    return null;
  }
}

/**
 * Filter files to only those not yet processed
 * Uses content hashing to detect duplicates
 * @param {object[]} files - Array of file info objects
 * @param {string} outputDir - Output directory
 * @param {object} options - Filter options
 * @returns {object[]} - Filtered files
 */
function filterUnprocessed(files, outputDir, options = {}) {
  const { force = false, onProgress = null } = options;
  
  if (force) {
    return files;
  }
  
  const skipped = [];
  const toProcess = files.filter(file => {
    const existing = checkExistingProcessing(file.path, outputDir);
    if (existing) {
      const manifestEntry = existing.manifestEntry;
      let skipMessage;
      let skipReason;
      
      if (manifestEntry && manifestEntry.fileName !== file.name) {
        // Same content but different filename - show both names
        skipMessage = `Skipping duplicate content: ${file.name} (Same as: ${manifestEntry.fileName})`;
        skipReason = 'duplicate_content';
        console.log(`Skipping duplicate content: ${file.name}`);
        console.log(`  (Same as: ${manifestEntry.fileName}, processed at ${existing.processedAt})`);
      } else {
        skipMessage = `Skipping already processed: ${file.name}`;
        skipReason = 'already_processed';
        console.log(`Skipping already processed: ${file.name} (processed at ${existing.processedAt})`);
      }
      
      skipped.push({
        file: file.name,
        path: file.path,
        reason: skipReason,
        processedAt: existing.processedAt
      });
      
      // Send progress update if callback provided
      if (onProgress) {
        onProgress({
          status: 'file_skipped',
          message: skipMessage,
          file: file.name,
          reason: skipReason,
          processedAt: existing.processedAt
        });
      }
      
      return false;
    }
    return true;
  });
  
  return toProcess;
}

/**
 * Validate a single file path
 * @param {string} filePath - Path to validate
 * @returns {object} - Validation result
 */
function validateFile(filePath) {
  const resolvedPath = path.resolve(filePath);
  
  if (!fs.existsSync(resolvedPath)) {
    return {
      valid: false,
      error: `File not found: ${resolvedPath}`
    };
  }
  
  const stats = fs.statSync(resolvedPath);
  
  if (stats.isDirectory()) {
    return {
      valid: false,
      error: `Path is a directory, not a file: ${resolvedPath}`,
      isDirectory: true
    };
  }
  
  const fileType = getFileType(resolvedPath);
  
  if (!fileType) {
    return {
      valid: false,
      error: `Unsupported file type: ${path.extname(resolvedPath)}`
    };
  }
  
  return {
    valid: true,
    fileInfo: createFileInfo(resolvedPath)
  };
}

/**
 * Prepare output directory structure for a document
 * @param {string} outputDir - Base output directory
 * @param {string} documentId - Document identifier
 * @returns {object} - Paths object
 */
function prepareOutputPaths(outputDir, documentId) {
  const paths = {
    base: outputDir,
    images: path.join(outputDir, 'images', documentId),
    analysis: path.join(outputDir, 'analysis'),
    pageAnalysis: path.join(outputDir, 'analysis', documentId),
    metadata: path.join(outputDir, 'analysis', `${documentId}-metadata.json`),
    fullText: path.join(outputDir, 'analysis', `${documentId}-fulltext.txt`)
  };
  
  // Create directories
  for (const key of ['images', 'analysis', 'pageAnalysis']) {
    if (!fs.existsSync(paths[key])) {
      fs.mkdirSync(paths[key], { recursive: true });
    }
  }
  
  return paths;
}

/**
 * Check for existing converted images for a document
 * @param {string} outputDir - Base output directory
 * @param {string} documentId - Document identifier
 * @returns {object|null} - Object with image paths or null if none exist
 */
function checkExistingImages(outputDir, documentId) {
  const imagesDir = path.join(outputDir, 'images', documentId);
  
  if (!fs.existsSync(imagesDir)) {
    return null;
  }
  
  try {
    const files = fs.readdirSync(imagesDir);
    // Match both page-1.png and page-01.png formats
    const imageFiles = files.filter(f => 
      /^page-\d+\.(png|jpg|jpeg)$/i.test(f)
    );
    
    if (imageFiles.length === 0) {
      return null;
    }
    
    // Sort by page number (handles both 1 and 01 formats)
    imageFiles.sort((a, b) => {
      const numA = parseInt(a.match(/page-0*(\d+)/)?.[1] || '0', 10);
      const numB = parseInt(b.match(/page-0*(\d+)/)?.[1] || '0', 10);
      return numA - numB;
    });
    
    const imagePaths = imageFiles.map(f => path.join(imagesDir, f));
    
    // Verify all files exist and have non-zero size
    const validPaths = imagePaths.filter(p => {
      try {
        const stats = fs.statSync(p);
        return stats.size > 0;
      } catch {
        return false;
      }
    });
    
    if (validPaths.length === 0) {
      return null;
    }
    
    return {
      imagesDir,
      images: validPaths,
      pageCount: validPaths.length
    };
  } catch (error) {
    console.warn(`Error checking existing images for ${documentId}:`, error.message);
    return null;
  }
}

// ============================================
// Document Manifest System
// ============================================

const MANIFEST_FILENAME = 'document-manifest.json';

/**
 * Load the document manifest
 * @param {string} outputDir - Output directory
 * @returns {object} - Manifest object with documents array
 */
function loadManifest(outputDir) {
  const manifestPath = path.join(outputDir, 'analysis', MANIFEST_FILENAME);
  
  if (!fs.existsSync(manifestPath)) {
    return {
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      documents: []
    };
  }
  
  try {
    const content = fs.readFileSync(manifestPath, 'utf-8');
    return JSON.parse(content);
  } catch (error) {
    console.warn(`Error loading manifest: ${error.message}`);
    return {
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      documents: []
    };
  }
}

/**
 * Save the document manifest
 * @param {object} manifest - Manifest object
 * @param {string} outputDir - Output directory
 */
function saveManifest(manifest, outputDir) {
  const analysisDir = path.join(outputDir, 'analysis');
  
  if (!fs.existsSync(analysisDir)) {
    fs.mkdirSync(analysisDir, { recursive: true });
  }
  
  const manifestPath = path.join(analysisDir, MANIFEST_FILENAME);
  manifest.updatedAt = new Date().toISOString();
  
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

/**
 * Add or update a document entry in the manifest
 * @param {string} outputDir - Output directory
 * @param {object} entry - Document entry to add/update
 * @param {string} entry.hash - Content hash (document ID)
 * @param {string} entry.originalPath - Original file path
 * @param {string} entry.fileName - Original filename
 * @param {number} entry.fileSize - File size in bytes
 * @param {string} entry.processedAt - Processing timestamp
 */
function addToManifest(outputDir, entry) {
  const manifest = loadManifest(outputDir);
  
  // Check if document already exists (by hash)
  const existingIndex = manifest.documents.findIndex(d => d.hash === entry.hash);
  
  if (existingIndex >= 0) {
    // Update existing entry, preserving source history
    const existing = manifest.documents[existingIndex];
    
    // Track all source files that have this content
    if (!existing.sourceFiles) {
      existing.sourceFiles = [{
        path: existing.originalPath,
        fileName: existing.fileName,
        addedAt: existing.processedAt
      }];
    }
    
    // Add new source if not already tracked
    const sourceExists = existing.sourceFiles.some(s => s.path === entry.originalPath);
    if (!sourceExists) {
      existing.sourceFiles.push({
        path: entry.originalPath,
        fileName: entry.fileName,
        addedAt: new Date().toISOString()
      });
    }
    
    // Update main fields
    existing.originalPath = entry.originalPath;
    existing.fileName = entry.fileName;
    existing.fileSize = entry.fileSize;
    existing.lastProcessedAt = new Date().toISOString();
    
    manifest.documents[existingIndex] = existing;
  } else {
    // Add new entry
    manifest.documents.push({
      hash: entry.hash,
      originalPath: entry.originalPath,
      fileName: entry.fileName,
      fileSize: entry.fileSize,
      processedAt: entry.processedAt || new Date().toISOString(),
      sourceFiles: [{
        path: entry.originalPath,
        fileName: entry.fileName,
        addedAt: new Date().toISOString()
      }]
    });
  }
  
  saveManifest(manifest, outputDir);
}

/**
 * Find a document in the manifest by hash
 * @param {string} outputDir - Output directory
 * @param {string} hash - Document hash to find
 * @returns {object|null} - Document entry or null
 */
function findInManifestByHash(outputDir, hash) {
  const manifest = loadManifest(outputDir);
  return manifest.documents.find(d => d.hash === hash) || null;
}

/**
 * Find a document in the manifest by source path
 * @param {string} outputDir - Output directory
 * @param {string} sourcePath - Source file path to find
 * @returns {object|null} - Document entry or null
 */
function findInManifestByPath(outputDir, sourcePath) {
  const manifest = loadManifest(outputDir);
  const resolvedPath = path.resolve(sourcePath);
  
  return manifest.documents.find(d => {
    // Check main path
    if (path.resolve(d.originalPath) === resolvedPath) return true;
    
    // Check source files array
    if (d.sourceFiles) {
      return d.sourceFiles.some(s => path.resolve(s.path) === resolvedPath);
    }
    
    return false;
  }) || null;
}

/**
 * Check if a file's content has already been processed (by hash)
 * @param {string} filePath - Path to the file
 * @param {string} outputDir - Output directory
 * @returns {object|null} - Existing document info or null
 */
function checkExistingByHash(filePath, outputDir) {
  const hash = calculateFileHash(filePath);
  const manifestEntry = findInManifestByHash(outputDir, hash);
  
  if (!manifestEntry) {
    return null;
  }
  
  // Verify the metadata file exists
  const metadataPath = path.join(outputDir, 'analysis', `${hash}-metadata.json`);
  if (!fs.existsSync(metadataPath)) {
    return null;
  }
  
  return {
    hash,
    documentId: hash,
    metadataPath,
    manifestEntry,
    processedAt: manifestEntry.processedAt
  };
}

module.exports = {
  generateDocumentId,
  generateLegacyDocumentId,
  calculateFileHash,
  scanDirectory,
  createFileInfo,
  checkExistingProcessing,
  checkExistingByHash,
  checkExistingImages,
  filterUnprocessed,
  validateFile,
  prepareOutputPaths,
  formatFileSize,
  // Manifest functions
  loadManifest,
  saveManifest,
  addToManifest,
  findInManifestByHash,
  findInManifestByPath
};
