/**
 * TrOCR OCR Backend
 * Uses Microsoft's TrOCR (Transformer-based OCR) via Python subprocess
 * Specialized for handwriting recognition - slower but more accurate for handwritten text
 */
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const path = require('path');
const fs = require('fs');

const SCRIPT_PATH = path.join(__dirname, '../../scripts/trocr_process.py');

/**
 * Process an image with TrOCR
 * @param {string} imagePath - Path to the image file
 * @param {object} options - Processing options
 * @returns {Promise<object>} - OCR results
 */
async function process(imagePath, options = {}) {
  const {
    pythonPath = 'python3',
    modelSize = 'base', // 'small', 'base', or 'large'
    onProgress = () => {}
  } = options;
  
  // Verify the Python script exists
  if (!fs.existsSync(SCRIPT_PATH)) {
    throw new Error(`TrOCR script not found at ${SCRIPT_PATH}. Run setup first.`);
  }
  
  // Verify the image exists
  if (!fs.existsSync(imagePath)) {
    throw new Error(`Image not found: ${imagePath}`);
  }
  
  onProgress({ status: 'trocr_processing', message: 'Running TrOCR (handwriting mode)' });
  
  try {
    // Run the Python script with model size option
    const { stdout, stderr } = await execAsync(
      `"${pythonPath}" "${SCRIPT_PATH}" "${imagePath}" --model-size ${modelSize}`,
      {
        maxBuffer: 50 * 1024 * 1024, // 50MB buffer
        timeout: 600000 // 10 minute timeout (TrOCR can be slow)
      }
    );
    
    if (stderr && !stderr.includes('Warning') && !stderr.includes('Some weights')) {
      console.warn('TrOCR stderr:', stderr);
    }
    
    onProgress({ status: 'trocr_parsing', message: 'Parsing TrOCR results' });
    
    // Parse the JSON output
    let result;
    try {
      result = JSON.parse(stdout);
    } catch (parseError) {
      console.error('Failed to parse TrOCR output:', stdout.substring(0, 500));
      throw new Error(`Failed to parse TrOCR output: ${parseError.message}`);
    }
    
    // Check for errors from the Python script
    if (result.error) {
      throw new Error(result.error);
    }
    
    // Normalize the result
    return normalizeTrocrResult(result);
    
  } catch (error) {
    // Check for common installation issues
    if (error.message.includes('No module named')) {
      throw new Error('TrOCR dependencies not installed. Run: pip install transformers torch pillow');
    }
    if (error.message.includes('command not found') || error.message.includes('ENOENT')) {
      throw new Error(`Python not found at ${pythonPath}. Install Python 3.8+ or set PYTHON_PATH.`);
    }
    if (error.message.includes('CUDA out of memory')) {
      throw new Error('GPU out of memory. Try using --model-size small or process smaller images.');
    }
    throw error;
  }
}

/**
 * Normalize TrOCR results to standard format
 */
function normalizeTrocrResult(result) {
  const fullText = result.text || result.fullText || '';
  
  // TrOCR is specifically good at handwriting, so we treat all extracted text
  // as potentially handwritten
  const handwrittenNotes = [];
  
  if (result.lines && Array.isArray(result.lines)) {
    result.lines.forEach((line, idx) => {
      if (line.text && line.text.trim()) {
        handwrittenNotes.push({
          content: line.text,
          location: line.bbox ? `Region ${idx + 1}` : `Line ${idx + 1}`,
          confidence: line.confidence || null
        });
      }
    });
  } else if (fullText.trim()) {
    // If no line-level data, treat all text as a single handwritten note
    handwrittenNotes.push({
      content: fullText,
      location: 'Full page',
      confidence: result.confidence || null
    });
  }
  
  // Extract basic entities
  const entities = extractBasicEntities(fullText);
  
  return {
    fullText,
    summary: generateSummary(fullText),
    names: entities.names,
    dates: entities.dates,
    places: entities.places,
    objects: [],
    handwrittenNotes,
    stamps: [],
    redactions: [],
    confidence: result.confidence || null,
    wordCount: fullText.split(/\s+/).filter(w => w).length,
    isHandwritten: true // Flag indicating this was processed as handwriting
  };
}

/**
 * Generate a simple summary from text
 */
function generateSummary(text, maxLength = 500) {
  if (!text) return 'No text extracted';
  
  const cleaned = text.trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  
  // Take first portion
  return cleaned.substring(0, maxLength) + '...';
}

/**
 * Extract basic entities using regex patterns
 */
function extractBasicEntities(text) {
  const entities = {
    names: [],
    dates: [],
    places: []
  };
  
  if (!text) return entities;
  
  // Date patterns
  const datePatterns = [
    /\b\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}\b/g,
    /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/gi,
    /\b\d{4}[-\/]\d{1,2}[-\/]\d{1,2}\b/g
  ];
  
  for (const pattern of datePatterns) {
    const matches = text.match(pattern);
    if (matches) {
      entities.dates.push(...matches);
    }
  }
  
  entities.dates = [...new Set(entities.dates)];
  
  return entities;
}

/**
 * Check if TrOCR is available
 */
async function checkAvailability(options = {}) {
  const { pythonPath = 'python3' } = options;
  
  try {
    // Check if Python is available
    await execAsync(`"${pythonPath}" --version`);
    
    // Check if transformers is installed
    const { stdout } = await execAsync(
      `"${pythonPath}" -c "import transformers; print(transformers.__version__)"`,
      { timeout: 30000 }
    );
    
    // Also check for torch
    await execAsync(
      `"${pythonPath}" -c "import torch; print('torch ok')"`,
      { timeout: 30000 }
    );
    
    return { 
      available: true, 
      version: stdout.trim() 
    };
  } catch (error) {
    if (error.message.includes('No module named transformers')) {
      return { 
        available: false, 
        reason: 'Transformers not installed. Run: pip install transformers torch' 
      };
    }
    if (error.message.includes('No module named torch')) {
      return { 
        available: false, 
        reason: 'PyTorch not installed. Run: pip install torch' 
      };
    }
    if (error.message.includes('command not found') || error.message.includes('ENOENT')) {
      return { 
        available: false, 
        reason: `Python not found at ${pythonPath}` 
      };
    }
    return { 
      available: false, 
      reason: error.message 
    };
  }
}

module.exports = {
  process,
  checkAvailability
};
