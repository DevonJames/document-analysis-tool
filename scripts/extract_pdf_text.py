#!/usr/bin/env python3
"""
Extract text from PDF pages using pdfplumber.
Returns text for each page separately for comparison with OCR results.
"""
import sys
import json
import os

def extract_text_per_page(pdf_path):
    """
    Extract text from each page of a PDF file.
    Returns a list of page texts.
    """
    import pdfplumber
    
    pages = []
    
    with pdfplumber.open(pdf_path) as pdf:
        for page_num, page in enumerate(pdf.pages):
            text = page.extract_text() or ""
            pages.append({
                "pageNumber": page_num + 1,
                "text": text.strip(),
                "wordCount": len(text.split()) if text else 0
            })
    
    return pages

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({
            "success": False,
            "error": "Usage: extract_pdf_text.py <input.pdf>"
        }))
        sys.exit(1)
    
    pdf_path = sys.argv[1]
    
    if not os.path.exists(pdf_path):
        print(json.dumps({
            "success": False,
            "error": f"Input file not found: {pdf_path}"
        }))
        sys.exit(1)
    
    try:
        pages = extract_text_per_page(pdf_path)
        total_words = sum(p['wordCount'] for p in pages)
        
        print(json.dumps({
            "success": True,
            "pageCount": len(pages),
            "totalWordCount": total_words,
            "pages": pages
        }))
        sys.exit(0)
    except Exception as e:
        print(json.dumps({
            "success": False,
            "error": str(e)
        }))
        sys.exit(1)
