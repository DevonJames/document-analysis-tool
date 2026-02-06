/**
 * OCR Engine Selector
 * Routes to appropriate OCR backend based on configuration
 */
const path = require('path');

// Lazy load backends to avoid initialization issues
let backends = null;

function loadBackends() {
  if (backends === null) {
    backends = {
      grok: require('./grok'),
      doctr: require('./doctr'),
      trocr: require('./trocr')
    };
  }
  return backends;
}

/**
 * Available OCR backends
 */
const BACKEND_INFO = {
  grok: {
    name: 'Grok Vision API',
    description: 'Cloud-based vision API with strong document understanding',
    requiresApiKey: true,
    speed: 'fast',
    handwriting: 'good',
    local: false
  },
  doctr: {
    name: 'docTR',
    description: 'Local OCR using docTR (default). Good balance of speed and accuracy.',
    requiresApiKey: false,
    speed: 'medium',
    handwriting: 'fair',
    local: true
  },
  trocr: {
    name: 'TrOCR',
    description: 'Transformer-based OCR, specialized for handwriting recognition',
    requiresApiKey: false,
    speed: 'slow',
    handwriting: 'excellent',
    local: true
  }
};

/**
 * Process a single image with the specified backend
 * @param {string} imagePath - Path to the image file
 * @param {object} options - Processing options
 * @param {string} options.backend - OCR backend to use ('grok', 'doctr', 'trocr')
 * @param {string} options.apiKey - API key for Grok backend
 * @param {function} options.onProgress - Progress callback
 * @returns {Promise<object>} - OCR results with text and entities
 */
async function processImage(imagePath, options = {}) {
  const {
    backend = 'doctr',
    apiKey = '',
    pythonPath = 'python3',
    onProgress = () => {}
  } = options;
  
  const backends = loadBackends();
  
  // Validate backend
  if (!backends[backend]) {
    throw new Error(`Invalid OCR backend: ${backend}. Available: ${Object.keys(backends).join(', ')}`);
  }
  
  // Check API key for Grok
  if (backend === 'grok' && !apiKey) {
    throw new Error('Grok API key is required for the grok backend. Set XAI_API_KEY environment variable.');
  }
  
  onProgress({ 
    status: 'ocr_start', 
    message: `Processing with ${BACKEND_INFO[backend].name}`,
    backend 
  });
  
  try {
    const result = await backends[backend].process(imagePath, {
      apiKey,
      pythonPath,
      onProgress
    });
    
    onProgress({ 
      status: 'ocr_complete', 
      message: `OCR complete with ${BACKEND_INFO[backend].name}`,
      backend,
      textLength: result.fullText?.length || 0
    });
    
    return result;
  } catch (error) {
    onProgress({ 
      status: 'ocr_error', 
      message: `OCR failed: ${error.message}`,
      backend,
      error: error.message
    });
    throw error;
  }
}

/**
 * Process multiple images with the specified backend
 * @param {string[]} imagePaths - Array of image paths
 * @param {object} options - Processing options
 * @returns {Promise<object[]>} - Array of OCR results
 */
async function processImages(imagePaths, options = {}) {
  const {
    concurrent = 1,
    onProgress = () => {}
  } = options;
  
  const results = [];
  const total = imagePaths.length;
  
  for (let i = 0; i < imagePaths.length; i++) {
    const imagePath = imagePaths[i];
    const pageNum = i + 1;
    
    onProgress({
      status: 'page_start',
      message: `Processing page ${pageNum} of ${total}`,
      page: pageNum,
      totalPages: total
    });
    
    try {
      const result = await processImage(imagePath, {
        ...options,
        onProgress: (update) => {
          onProgress({
            ...update,
            page: pageNum,
            totalPages: total
          });
        }
      });
      
      results.push({
        pageNumber: pageNum,
        imagePath,
        ...result
      });
      
      onProgress({
        status: 'page_complete',
        message: `Completed page ${pageNum} of ${total}`,
        page: pageNum,
        totalPages: total,
        progress: Math.round((pageNum / total) * 100)
      });
      
    } catch (error) {
      console.error(`Error processing page ${pageNum}:`, error);
      
      results.push({
        pageNumber: pageNum,
        imagePath,
        error: error.message,
        fullText: '',
        summary: 'Error during OCR processing',
        names: [],
        dates: [],
        places: [],
        objects: [],
        handwrittenNotes: [],
        stamps: [],
        redactions: []
      });
      
      onProgress({
        status: 'page_error',
        message: `Error on page ${pageNum}: ${error.message}`,
        page: pageNum,
        totalPages: total,
        error: error.message
      });
    }
  }
  
  return results;
}

/**
 * Get information about available backends
 */
function getBackendInfo(backendName = null) {
  if (backendName) {
    return BACKEND_INFO[backendName] || null;
  }
  return BACKEND_INFO;
}

/**
 * Check if a backend is available/configured
 */
async function checkBackendAvailability(backendName, options = {}) {
  const backends = loadBackends();
  
  if (!backends[backendName]) {
    return { available: false, reason: 'Backend not found' };
  }
  
  try {
    // Each backend has a check function
    if (backends[backendName].checkAvailability) {
      return await backends[backendName].checkAvailability(options);
    }
    return { available: true };
  } catch (error) {
    return { available: false, reason: error.message };
  }
}

module.exports = {
  processImage,
  processImages,
  getBackendInfo,
  checkBackendAvailability,
  BACKEND_INFO
};
