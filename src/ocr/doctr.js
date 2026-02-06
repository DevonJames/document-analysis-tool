/**
 * docTR OCR Backend
 * Uses docTR (Document Text Recognition) via Python subprocess
 * Default local OCR option - good balance of speed and accuracy
 */
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const path = require('path');
const fs = require('fs');

const SCRIPT_PATH = path.join(__dirname, '../../scripts/doctr_process.py');

/**
 * Process an image with docTR
 * @param {string} imagePath - Path to the image file
 * @param {object} options - Processing options
 * @returns {Promise<object>} - OCR results
 */
async function process(imagePath, options = {}) {
  const {
    pythonPath = 'python3',
    onProgress = () => {}
  } = options;
  
  // Verify the Python script exists
  if (!fs.existsSync(SCRIPT_PATH)) {
    throw new Error(`docTR script not found at ${SCRIPT_PATH}. Run setup first.`);
  }
  
  // Verify the image exists
  if (!fs.existsSync(imagePath)) {
    throw new Error(`Image not found: ${imagePath}`);
  }
  
  onProgress({ status: 'doctr_processing', message: 'Running docTR OCR' });
  
  try {
    // Run the Python script
    const { stdout, stderr } = await execAsync(
      `"${pythonPath}" "${SCRIPT_PATH}" "${imagePath}"`,
      {
        maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large outputs
        timeout: 300000 // 5 minute timeout
      }
    );
    
    if (stderr && !stderr.includes('Warning')) {
      console.warn('docTR stderr:', stderr);
    }
    
    onProgress({ status: 'doctr_parsing', message: 'Parsing docTR results' });
    
    // Parse the JSON output from the Python script
    let result;
    try {
      result = JSON.parse(stdout);
    } catch (parseError) {
      console.error('Failed to parse docTR output:', stdout.substring(0, 500));
      throw new Error(`Failed to parse docTR output: ${parseError.message}`);
    }
    
    // Normalize the result
    return normalizeDoctrResult(result);
    
  } catch (error) {
    // Check if it's a Python/docTR installation issue
    if (error.message.includes('No module named')) {
      throw new Error('docTR is not installed. Run: pip install python-doctr[tf]');
    }
    if (error.message.includes('command not found') || error.message.includes('ENOENT')) {
      throw new Error(`Python not found at ${pythonPath}. Install Python 3.8+ or set PYTHON_PATH.`);
    }
    throw error;
  }
}

/**
 * Normalize docTR results to standard format
 */
function normalizeDoctrResult(result) {
  // docTR returns structured output with pages, blocks, lines, words
  // We need to flatten this into our standard format
  
  let fullText = '';
  const lines = [];
  
  if (result.pages && Array.isArray(result.pages)) {
    for (const page of result.pages) {
      if (page.blocks && Array.isArray(page.blocks)) {
        for (const block of page.blocks) {
          if (block.lines && Array.isArray(block.lines)) {
            for (const line of block.lines) {
              if (line.words && Array.isArray(line.words)) {
                const lineText = line.words.map(w => w.value || w.text || '').join(' ');
                lines.push(lineText);
                fullText += lineText + '\n';
              }
            }
          }
        }
      }
    }
  } else if (result.text) {
    // Fallback if result has direct text
    fullText = result.text;
  } else if (typeof result === 'string') {
    fullText = result;
  }
  
  // Clean up the text
  fullText = fullText.trim();
  
  // Extract basic entities from the text
  // Note: For more accurate entity extraction, use the analyzer module
  const entities = extractBasicEntities(fullText);
  
  return {
    fullText,
    summary: generateSummary(fullText),
    names: entities.names,
    dates: entities.dates,
    places: entities.places,
    objects: [],
    handwrittenNotes: [],
    stamps: [],
    redactions: [],
    confidence: result.confidence || null,
    wordCount: result.wordCount || fullText.split(/\s+/).filter(w => w).length
  };
}

/**
 * Generate a simple summary from text
 */
function generateSummary(text, maxLength = 500) {
  if (!text) return 'No text extracted';
  
  // Take first few sentences
  const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 10);
  let summary = '';
  
  for (const sentence of sentences) {
    if (summary.length + sentence.length > maxLength) break;
    summary += sentence.trim() + '. ';
  }
  
  return summary.trim() || text.substring(0, maxLength) + '...';
}

/**
 * Extract basic entities using regex patterns
 * This is a simple extraction - the analyzer module provides more sophisticated extraction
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
    /\b\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}\b/g,  // MM/DD/YYYY, DD-MM-YYYY
    /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4}\b/gi,
    /\b\d{4}[-\/]\d{1,2}[-\/]\d{1,2}\b/g  // YYYY-MM-DD
  ];
  
  for (const pattern of datePatterns) {
    const matches = text.match(pattern);
    if (matches) {
      entities.dates.push(...matches);
    }
  }
  
  // Remove duplicates
  entities.dates = [...new Set(entities.dates)];
  
  // Names are harder to extract without NLP - leave to analyzer
  // Places are also better handled by the analyzer
  
  return entities;
}

/**
 * Check if docTR is available
 */
async function checkAvailability(options = {}) {
  const { pythonPath = 'python3' } = options;
  
  try {
    // Check if Python is available
    await execAsync(`"${pythonPath}" --version`);
    
    // Check if docTR is installed
    const { stdout } = await execAsync(
      `"${pythonPath}" -c "import doctr; print(doctr.__version__)"`,
      { timeout: 30000 }
    );
    
    return { 
      available: true, 
      version: stdout.trim() 
    };
  } catch (error) {
    if (error.message.includes('No module named')) {
      return { 
        available: false, 
        reason: 'docTR not installed. Run: pip install python-doctr[tf]' 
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
