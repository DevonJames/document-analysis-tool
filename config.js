/**
 * Configuration management for Document Analysis Tool
 */
const path = require('path');
const fs = require('fs');

// Default configuration
const defaults = {
  // Directory settings
  inputDir: './documents',
  outputDir: './output',
  
  // OCR backend settings
  defaultBackend: 'doctr',  // 'doctr', 'trocr', or 'grok'
  
  // Grok API settings (for cloud-based analysis)
  grokApiKey: process.env.XAI_API_KEY || '',
  grokModel: 'grok-2-vision-latest',
  grokApiUrl: 'https://api.x.ai/v1/chat/completions',
  
  // Python executable (for docTR and TrOCR)
  // Uses virtual environment by default if it exists
  pythonPath: process.env.PYTHON_PATH || (
    require('fs').existsSync(require('path').join(__dirname, '.venv/bin/python3'))
      ? require('path').join(__dirname, '.venv/bin/python3')
      : 'python3'
  ),
  
  // Image conversion settings
  imageResolution: 300,  // DPI for PDF to image conversion
  imageMaxWidth: 1200,   // Max width for converted images
  imageFormat: 'png',    // Output format for page images
  
  // Processing settings
  concurrentPages: 1,    // Number of pages to process concurrently
  timeout: 300000,       // 5 minutes timeout per page
  
  // Server settings
  port: process.env.PORT || 3001,
  host: process.env.HOST || 'localhost',
  
  // Supported file extensions
  supportedExtensions: {
    pdf: ['.pdf'],
    image: ['.jpg', '.jpeg', '.png', '.tiff', '.tif', '.gif', '.webp', '.bmp'],
    office: ['.docx', '.doc', '.odt', '.rtf']
  }
};

/**
 * Load configuration from environment and merge with defaults
 */
function loadConfig(overrides = {}) {
  const config = { ...defaults };
  
  // Override from environment variables
  if (process.env.INPUT_DIR) config.inputDir = process.env.INPUT_DIR;
  if (process.env.OUTPUT_DIR) config.outputDir = process.env.OUTPUT_DIR;
  if (process.env.DEFAULT_BACKEND) config.defaultBackend = process.env.DEFAULT_BACKEND;
  if (process.env.IMAGE_RESOLUTION) config.imageResolution = parseInt(process.env.IMAGE_RESOLUTION, 10);
  if (process.env.CONCURRENT_PAGES) config.concurrentPages = parseInt(process.env.CONCURRENT_PAGES, 10);
  
  // Apply any direct overrides
  Object.assign(config, overrides);
  
  // Resolve paths to absolute
  config.inputDir = path.resolve(config.inputDir);
  config.outputDir = path.resolve(config.outputDir);
  
  // Create output directories if they don't exist
  const outputSubDirs = ['images', 'analysis', 'temp'];
  outputSubDirs.forEach(subDir => {
    const dirPath = path.join(config.outputDir, subDir);
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  });
  
  return config;
}

/**
 * Get all supported file extensions as a flat array
 */
function getAllSupportedExtensions(config = defaults) {
  return [
    ...config.supportedExtensions.pdf,
    ...config.supportedExtensions.image,
    ...config.supportedExtensions.office
  ];
}

/**
 * Determine file type from extension
 */
function getFileType(filePath, config = defaults) {
  const ext = path.extname(filePath).toLowerCase();
  
  if (config.supportedExtensions.pdf.includes(ext)) return 'pdf';
  if (config.supportedExtensions.image.includes(ext)) return 'image';
  if (config.supportedExtensions.office.includes(ext)) return 'office';
  
  return null;
}

/**
 * Validate configuration
 */
function validateConfig(config) {
  const errors = [];
  
  // Check if backend is valid
  const validBackends = ['doctr', 'trocr', 'grok'];
  if (!validBackends.includes(config.defaultBackend)) {
    errors.push(`Invalid backend: ${config.defaultBackend}. Must be one of: ${validBackends.join(', ')}`);
  }
  
  // Check if Grok API key is set when using Grok backend
  if (config.defaultBackend === 'grok' && !config.grokApiKey) {
    errors.push('Grok API key (XAI_API_KEY) is required when using the grok backend');
  }
  
  // Check image resolution
  if (config.imageResolution < 72 || config.imageResolution > 600) {
    errors.push('Image resolution must be between 72 and 600 DPI');
  }
  
  return {
    valid: errors.length === 0,
    errors
  };
}

module.exports = {
  defaults,
  loadConfig,
  getAllSupportedExtensions,
  getFileType,
  validateConfig
};
