/**
 * Document Converter Module
 * Converts PDFs, images, and office documents to processable image format
 */
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const sharp = require('sharp');

/**
 * Check if poppler-utils (pdfinfo, pdftoppm) are installed
 */
async function checkPdfTools() {
  try {
    await execAsync('which pdfinfo pdftoppm');
    return true;
  } catch (error) {
    console.error('PDF tools not found. Please install poppler-utils:');
    console.error('  macOS: brew install poppler');
    console.error('  Ubuntu/Debian: sudo apt-get install poppler-utils');
    console.error('  Windows: Download from https://poppler.freedesktop.org/');
    return false;
  }
}

/**
 * Get PDF page count
 */
async function getPdfPageCount(pdfPath) {
  try {
    const { stdout } = await execAsync(`pdfinfo "${pdfPath}"`);
    const pageCountMatch = stdout.match(/Pages:\s*(\d+)/);
    return pageCountMatch ? parseInt(pageCountMatch[1], 10) : 0;
  } catch (error) {
    throw new Error(`Failed to get PDF page count: ${error.message}`);
  }
}

/**
 * Convert PDF to images using pdftoppm
 * @param {string} pdfPath - Path to the PDF file
 * @param {string} outputDir - Directory to save images
 * @param {object} options - Conversion options
 * @returns {Promise<string[]>} - Array of image paths
 */
async function convertPdfToImages(pdfPath, outputDir, options = {}) {
  const {
    resolution = 300,
    maxWidth = 1200,
    format = 'png',
    onProgress = () => {}
  } = options;
  
  // Check if PDF tools are installed
  const toolsInstalled = await checkPdfTools();
  if (!toolsInstalled) {
    throw new Error('PDF conversion tools (poppler-utils) are not installed');
  }
  
  // Create output directory if it doesn't exist
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  
  // Get page count
  const pageCount = await getPdfPageCount(pdfPath);
  if (pageCount === 0) {
    throw new Error('PDF has no pages or page count could not be determined');
  }
  
  onProgress({ status: 'converting', message: `Converting ${pageCount} pages`, pageCount });
  
  // Convert PDF to images
  const outputPrefix = path.join(outputDir, 'page');
  await execAsync(`pdftoppm -${format} -r ${resolution} -scale-to-x ${maxWidth} -scale-to-y -1 "${pdfPath}" "${outputPrefix}"`);
  
  // Collect and validate generated images
  const files = fs.readdirSync(outputDir);
  const pageFiles = files.filter(file => file.startsWith('page-') && file.endsWith(`.${format}`));
  
  if (pageFiles.length === 0) {
    throw new Error('No page images were generated during conversion');
  }
  
  // Sort by page number
  pageFiles.sort((a, b) => {
    const numA = parseInt(a.match(/page-(\d+)/)?.[1] || '0', 10);
    const numB = parseInt(b.match(/page-(\d+)/)?.[1] || '0', 10);
    return numA - numB;
  });
  
  // Validate and filter images
  const validPaths = [];
  const invalidPaths = [];
  
  for (const file of pageFiles) {
    const imagePath = path.join(outputDir, file);
    try {
      const metadata = await sharp(imagePath).metadata();
      if (metadata.width >= 5 && metadata.height >= 5) {
        validPaths.push(imagePath);
      } else {
        invalidPaths.push(imagePath);
        console.warn(`Skipping image ${file} due to small dimensions (${metadata.width}x${metadata.height})`);
      }
    } catch (error) {
      invalidPaths.push(imagePath);
      console.warn(`Error validating image ${file}: ${error.message}`);
    }
  }
  
  if (validPaths.length === 0) {
    throw new Error('All generated images were invalid or too small for processing');
  }
  
  onProgress({ 
    status: 'complete', 
    message: `Converted ${validPaths.length} pages (${invalidPaths.length} skipped)`,
    validCount: validPaths.length,
    skippedCount: invalidPaths.length
  });
  
  return validPaths;
}

/**
 * Process an image file (copy and optionally resize)
 * @param {string} imagePath - Path to the image file
 * @param {string} outputDir - Directory to save processed image
 * @param {object} options - Processing options
 * @returns {Promise<string[]>} - Array containing single image path
 */
async function processImageFile(imagePath, outputDir, options = {}) {
  const {
    maxWidth = 1200,
    format = 'png',
    onProgress = () => {}
  } = options;
  
  // Create output directory if it doesn't exist
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  
  onProgress({ status: 'processing', message: 'Processing image file' });
  
  const inputFileName = path.basename(imagePath, path.extname(imagePath));
  const outputPath = path.join(outputDir, `page-1.${format}`);
  
  // Read and process the image
  let image = sharp(imagePath);
  const metadata = await image.metadata();
  
  // Resize if wider than maxWidth
  if (metadata.width > maxWidth) {
    image = image.resize(maxWidth, null, { fit: 'inside' });
  }
  
  // Convert to target format
  if (format === 'png') {
    image = image.png();
  } else if (format === 'jpeg' || format === 'jpg') {
    image = image.jpeg({ quality: 90 });
  }
  
  await image.toFile(outputPath);
  
  onProgress({ status: 'complete', message: 'Image processed', validCount: 1 });
  
  return [outputPath];
}

/**
 * Convert Office documents (docx, doc, odt) to images
 * This extracts text and creates a simple image representation
 * For complex layouts, consider using LibreOffice headless
 * @param {string} docPath - Path to the office document
 * @param {string} outputDir - Directory to save images
 * @param {object} options - Conversion options
 * @returns {Promise<{images: string[], text: string}>} - Image paths and extracted text
 */
async function convertOfficeDoc(docPath, outputDir, options = {}) {
  const {
    onProgress = () => {}
  } = options;
  
  // Create output directory if it doesn't exist
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  
  const ext = path.extname(docPath).toLowerCase();
  let extractedText = '';
  
  onProgress({ status: 'converting', message: 'Converting office document' });
  
  if (ext === '.docx') {
    // Use mammoth for docx files
    try {
      const mammoth = require('mammoth');
      const result = await mammoth.extractRawText({ path: docPath });
      extractedText = result.value;
    } catch (error) {
      console.warn(`Mammoth extraction failed: ${error.message}`);
      // Fallback: try to read as text
      extractedText = '[Could not extract text from document]';
    }
  } else if (ext === '.doc' || ext === '.odt' || ext === '.rtf') {
    // For .doc, .odt, .rtf, try using LibreOffice if available
    try {
      // Check if LibreOffice is available
      await execAsync('which soffice');
      
      // Convert to PDF first, then to images
      const tempPdfPath = path.join(outputDir, 'temp.pdf');
      await execAsync(`soffice --headless --convert-to pdf --outdir "${outputDir}" "${docPath}"`);
      
      const pdfName = path.basename(docPath, ext) + '.pdf';
      const actualPdfPath = path.join(outputDir, pdfName);
      
      if (fs.existsSync(actualPdfPath)) {
        // Convert the PDF to images
        const images = await convertPdfToImages(actualPdfPath, outputDir, options);
        
        // Clean up temp PDF
        fs.unlinkSync(actualPdfPath);
        
        onProgress({ status: 'complete', message: 'Office document converted', validCount: images.length });
        return { images, text: '' };
      }
    } catch (error) {
      console.warn(`LibreOffice conversion failed: ${error.message}`);
      console.warn('Install LibreOffice for .doc/.odt/.rtf support: brew install --cask libreoffice');
    }
    
    extractedText = '[Could not convert document - LibreOffice not available]';
  }
  
  // If we only have text (no images), create a simple text file
  // The OCR step will handle this case
  const textPath = path.join(outputDir, 'extracted-text.txt');
  fs.writeFileSync(textPath, extractedText);
  
  onProgress({ status: 'complete', message: 'Text extracted from office document' });
  
  return { images: [], text: extractedText };
}

/**
 * Main conversion function - routes to appropriate converter based on file type
 * @param {string} filePath - Path to the document
 * @param {string} outputDir - Directory to save converted images
 * @param {string} fileType - Type of file ('pdf', 'image', 'office')
 * @param {object} options - Conversion options
 * @returns {Promise<{images: string[], text?: string}>}
 */
async function convertDocument(filePath, outputDir, fileType, options = {}) {
  switch (fileType) {
    case 'pdf':
      const pdfImages = await convertPdfToImages(filePath, outputDir, options);
      return { images: pdfImages };
      
    case 'image':
      const imageFiles = await processImageFile(filePath, outputDir, options);
      return { images: imageFiles };
      
    case 'office':
      return await convertOfficeDoc(filePath, outputDir, options);
      
    default:
      throw new Error(`Unsupported file type: ${fileType}`);
  }
}

/**
 * Get image metadata (dimensions, size)
 */
async function getImageMetadata(imagePath) {
  try {
    const metadata = await sharp(imagePath).metadata();
    const stats = fs.statSync(imagePath);
    
    return {
      width: metadata.width,
      height: metadata.height,
      format: metadata.format,
      size: stats.size
    };
  } catch (error) {
    return {
      width: 0,
      height: 0,
      format: 'unknown',
      size: 0,
      error: error.message
    };
  }
}

module.exports = {
  checkPdfTools,
  getPdfPageCount,
  convertPdfToImages,
  processImageFile,
  convertOfficeDoc,
  convertDocument,
  getImageMetadata
};
