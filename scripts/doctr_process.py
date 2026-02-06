#!/usr/bin/env python3
"""
docTR Document Processing Script
Processes images using docTR for OCR and outputs JSON results
"""
import sys
import json
import os

def check_dependencies():
    """Check if required dependencies are installed"""
    missing = []
    
    try:
        import doctr
    except ImportError:
        missing.append('python-doctr')
    
    try:
        from PIL import Image
    except ImportError:
        missing.append('pillow')
    
    if missing:
        print(json.dumps({
            'error': f'Missing dependencies: {", ".join(missing)}',
            'install': 'pip install python-doctr[tf] pillow'
        }))
        sys.exit(1)

def process_image(image_path):
    """Process a single image with docTR"""
    from doctr.io import DocumentFile
    from doctr.models import ocr_predictor
    from PIL import Image
    
    # Verify image exists
    if not os.path.exists(image_path):
        return {'error': f'Image not found: {image_path}'}
    
    # Load the OCR model (uses CPU by default, GPU if available)
    # Using pretrained=True downloads the model on first run
    try:
        model = ocr_predictor(pretrained=True)
    except Exception as e:
        return {'error': f'Failed to load model: {str(e)}'}
    
    # Load and process the image
    try:
        doc = DocumentFile.from_images(image_path)
        result = model(doc)
    except Exception as e:
        return {'error': f'Failed to process image: {str(e)}'}
    
    # Export results to structured format
    output = result.export()
    
    # Also compute total text and confidence
    full_text = []
    total_confidence = 0
    word_count = 0
    
    for page in output.get('pages', []):
        for block in page.get('blocks', []):
            for line in block.get('lines', []):
                line_words = []
                for word in line.get('words', []):
                    word_text = word.get('value', '')
                    word_conf = word.get('confidence', 0)
                    line_words.append(word_text)
                    total_confidence += word_conf
                    word_count += 1
                full_text.append(' '.join(line_words))
    
    output['text'] = '\n'.join(full_text)
    output['wordCount'] = word_count
    output['confidence'] = total_confidence / word_count if word_count > 0 else 0
    
    return output

def main():
    if len(sys.argv) < 2:
        print(json.dumps({'error': 'No image path provided'}))
        sys.exit(1)
    
    image_path = sys.argv[1]
    
    # Check dependencies first
    check_dependencies()
    
    # Process the image
    result = process_image(image_path)
    
    # Output as JSON
    print(json.dumps(result, ensure_ascii=False))

if __name__ == '__main__':
    main()
