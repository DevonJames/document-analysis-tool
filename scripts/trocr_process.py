#!/usr/bin/env python3
"""
TrOCR Document Processing Script
Processes images using Microsoft's TrOCR model for handwriting recognition
"""
import sys
import json
import os
import argparse

def check_dependencies():
    """Check if required dependencies are installed"""
    missing = []
    
    try:
        import transformers
    except ImportError:
        missing.append('transformers')
    
    try:
        import torch
    except ImportError:
        missing.append('torch')
    
    try:
        from PIL import Image
    except ImportError:
        missing.append('pillow')
    
    if missing:
        print(json.dumps({
            'error': f'Missing dependencies: {", ".join(missing)}',
            'install': 'pip install transformers torch pillow'
        }))
        sys.exit(1)

def get_model_name(size='base'):
    """Get the HuggingFace model name for the given size"""
    models = {
        'small': 'microsoft/trocr-small-handwritten',
        'base': 'microsoft/trocr-base-handwritten',
        'large': 'microsoft/trocr-large-handwritten'
    }
    return models.get(size, models['base'])

def segment_image(image, max_height=384):
    """
    Segment a large image into smaller chunks for processing
    TrOCR works best on line-level images
    """
    from PIL import Image
    import numpy as np
    
    width, height = image.size
    
    # If image is small enough, return as single segment
    if height <= max_height * 2:
        return [image]
    
    # Simple horizontal segmentation
    segments = []
    num_segments = (height // max_height) + 1
    segment_height = height // num_segments
    
    for i in range(num_segments):
        top = i * segment_height
        bottom = min((i + 1) * segment_height + 50, height)  # Add overlap
        
        segment = image.crop((0, top, width, bottom))
        segments.append(segment)
    
    return segments

def process_image(image_path, model_size='base'):
    """Process a single image with TrOCR"""
    from transformers import TrOCRProcessor, VisionEncoderDecoderModel
    from PIL import Image
    import torch
    
    # Verify image exists
    if not os.path.exists(image_path):
        return {'error': f'Image not found: {image_path}'}
    
    # Load model and processor
    model_name = get_model_name(model_size)
    
    try:
        processor = TrOCRProcessor.from_pretrained(model_name)
        model = VisionEncoderDecoderModel.from_pretrained(model_name)
        
        # Move to GPU if available
        device = 'cuda' if torch.cuda.is_available() else 'cpu'
        model = model.to(device)
        model.eval()
    except Exception as e:
        return {'error': f'Failed to load model: {str(e)}'}
    
    # Load and process the image
    try:
        image = Image.open(image_path).convert('RGB')
    except Exception as e:
        return {'error': f'Failed to load image: {str(e)}'}
    
    # Segment the image for better processing
    segments = segment_image(image)
    
    all_text = []
    lines = []
    total_confidence = 0
    
    for idx, segment in enumerate(segments):
        try:
            # Process the segment
            pixel_values = processor(segment, return_tensors='pt').pixel_values
            pixel_values = pixel_values.to(device)
            
            # Generate text
            with torch.no_grad():
                generated_ids = model.generate(
                    pixel_values,
                    max_length=128,
                    num_beams=4,
                    early_stopping=True,
                    return_dict_in_generate=True,
                    output_scores=True
                )
            
            # Decode the generated text
            generated_text = processor.batch_decode(
                generated_ids.sequences, 
                skip_special_tokens=True
            )[0]
            
            # Calculate confidence (approximate from beam scores)
            if hasattr(generated_ids, 'sequences_scores') and generated_ids.sequences_scores is not None:
                confidence = float(torch.exp(generated_ids.sequences_scores[0]).item())
            else:
                confidence = 0.0
            
            if generated_text.strip():
                all_text.append(generated_text)
                lines.append({
                    'text': generated_text,
                    'segment': idx + 1,
                    'confidence': confidence
                })
                total_confidence += confidence
            
        except Exception as e:
            lines.append({
                'text': '',
                'segment': idx + 1,
                'error': str(e)
            })
    
    # Combine results
    full_text = '\n'.join(all_text)
    avg_confidence = total_confidence / len(lines) if lines else 0
    
    return {
        'text': full_text,
        'fullText': full_text,
        'lines': lines,
        'confidence': avg_confidence,
        'modelUsed': model_name,
        'device': device,
        'segmentsProcessed': len(segments)
    }

def main():
    parser = argparse.ArgumentParser(description='Process image with TrOCR')
    parser.add_argument('image_path', help='Path to the image file')
    parser.add_argument('--model-size', choices=['small', 'base', 'large'], 
                        default='base', help='Model size to use')
    
    args = parser.parse_args()
    
    # Check dependencies first
    check_dependencies()
    
    # Process the image
    result = process_image(args.image_path, args.model_size)
    
    # Output as JSON
    print(json.dumps(result, ensure_ascii=False))

if __name__ == '__main__':
    main()
