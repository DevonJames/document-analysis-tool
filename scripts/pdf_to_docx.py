#!/usr/bin/env python3
"""
PDF to DOCX converter - extracts text from PDFs and creates text-based DOCX files.
Uses pdfplumber for text extraction and python-docx for DOCX creation.
"""
import sys
import json
import os

def extract_text_from_pdf(pdf_path):
    """
    Extract text from a PDF file using pdfplumber.
    Returns a list of page texts.
    """
    import pdfplumber
    
    pages = []
    
    with pdfplumber.open(pdf_path) as pdf:
        for page_num, page in enumerate(pdf.pages):
            text = page.extract_text() or ""
            pages.append({
                "page_number": page_num + 1,
                "text": text.strip()
            })
    
    return pages

def create_docx_from_pages(pages, output_path):
    """
    Create a DOCX file from page text data.
    """
    from docx import Document
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    
    doc = Document()
    
    # Set default font
    style = doc.styles['Normal']
    font = style.font
    font.name = 'Arial'
    font.size = Pt(11)
    
    for i, page in enumerate(pages):
        # Add page header for multi-page docs
        if len(pages) > 1:
            header = doc.add_paragraph()
            header_run = header.add_run(f"--- Page {page['page_number']} ---")
            header_run.bold = True
            header.alignment = WD_ALIGN_PARAGRAPH.CENTER
        
        # Add the page text
        text = page.get('text', '')
        if text:
            # Split into paragraphs and add each
            paragraphs = text.split('\n\n')
            for para_text in paragraphs:
                if para_text.strip():
                    doc.add_paragraph(para_text.strip())
        else:
            doc.add_paragraph("[No text on this page]")
        
        # Add page break between pages (except for last page)
        if i < len(pages) - 1:
            doc.add_page_break()
    
    # Create output directory if needed
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    
    # Save the document
    doc.save(output_path)

def convert_pdf_to_docx(pdf_path, output_path, return_text=True):
    """
    Convert a PDF file to DOCX format with text extraction.
    """
    try:
        # Extract text from PDF
        pages = extract_text_from_pdf(pdf_path)
        
        # Calculate total text
        full_text = "\n\n".join([p['text'] for p in pages if p['text']])
        word_count = len(full_text.split()) if full_text else 0
        
        # Create DOCX from extracted text
        create_docx_from_pages(pages, output_path)
        
        result = {
            "success": True,
            "outputPath": output_path,
            "pageCount": len(pages),
            "wordCount": word_count,
            "message": "Conversion successful"
        }
        
        if return_text:
            result["extractedText"] = full_text
        
        return result
        
    except Exception as e:
        return {
            "success": False,
            "error": str(e),
            "message": f"Conversion failed: {str(e)}"
        }

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({
            "success": False,
            "error": "Usage: pdf_to_docx.py <input.pdf> <output.docx> [--extract-text]"
        }))
        sys.exit(1)
    
    pdf_path = sys.argv[1]
    output_path = sys.argv[2]
    return_text = "--extract-text" in sys.argv
    
    if not os.path.exists(pdf_path):
        print(json.dumps({
            "success": False,
            "error": f"Input file not found: {pdf_path}"
        }))
        sys.exit(1)
    
    result = convert_pdf_to_docx(pdf_path, output_path, return_text)
    print(json.dumps(result))
    sys.exit(0 if result["success"] else 1)
