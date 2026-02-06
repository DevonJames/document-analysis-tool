# Document Analysis Tool

A standalone document analysis application that extracts text, metadata, and entities from documents using multiple OCR backends. Supports PDFs, images, and office documents.

## Features

- **Multiple OCR Backends**
  - **docTR** (default) - Fast local OCR using document text recognition
  - **TrOCR** - Transformer-based OCR specialized for handwriting recognition
  - **Grok Vision API** - Cloud-based vision model for document understanding

- **Entity Extraction**
  - Names and organizations
  - Dates in various formats
  - Places and addresses
  - Objects and document references
  - Handwritten notes
  - Stamps and annotations

- **Supported Formats**
  - PDF documents
  - Images (JPG, PNG, TIFF, GIF, WebP, BMP)
  - Office documents (DOCX, DOC, ODT, RTF)

- **Interfaces**
  - Command-line interface (CLI)
  - HTTP REST API with SSE streaming

## Installation

### Prerequisites

1. **Node.js 18+**
   ```bash
   node --version  # Should be 18.0.0 or higher
   ```

2. **Poppler Utils** (for PDF conversion)
   ```bash
   # macOS
   brew install poppler
   
   # Ubuntu/Debian
   sudo apt-get install poppler-utils
   
   # Windows
   # Download from https://poppler.freedesktop.org/
   ```

3. **Python 3.8+** (for local OCR backends)
   ```bash
   python3 --version  # Should be 3.8 or higher
   ```

### Install Dependencies

```bash
# Clone the repository
cd document-analysis-tool

# Install Node.js dependencies
npm install

# Install Python dependencies for local OCR
pip install python-doctr[tf] pillow

# For TrOCR (handwriting recognition)
pip install transformers torch pillow
```

### Verify Installation

```bash
# Check OCR backend availability
node index.js check
```

## Quick Start

### CLI Usage

```bash
# Process all documents in a directory
node index.js process ./documents

# Process a single file
node index.js process ./documents/report.pdf

# Specify output directory
node index.js process ./documents --output ./results

# Use local OCR + LLM for accurate entity extraction (RECOMMENDED)
export XAI_API_KEY=your_api_key
node index.js process ./documents --backend doctr --analyze-with grok

# Use different LLM providers for analysis
export OPENAI_API_KEY=your_key
node index.js process ./documents --analyze-with openai

export ANTHROPIC_API_KEY=your_key
node index.js process ./documents --analyze-with anthropic

# Use Grok for both OCR and analysis (cloud-based)
node index.js process ./documents --backend grok

# Use TrOCR for handwriting + LLM analysis
node index.js process ./handwritten-notes.jpg --backend trocr --analyze-with grok

# Force reprocessing of already processed files
node index.js process ./documents --force

# Verbose output
node index.js process ./documents --verbose

# List processed documents
node index.js list
```

### API Server

```bash
# Start the server
npm run server

# Or with nodemon for development
npm run dev
```

The server runs on `http://localhost:3000` by default.

## CLI Commands

### `process <input>`

Process document(s) from file or directory.

```bash
node index.js process <input> [options]

Options:
  -o, --output <dir>           Output directory (default: ./output)
  -b, --backend <name>         OCR backend: doctr, trocr, grok (default: doctr)
  -a, --analyze-with <provider> Use LLM for entity analysis: grok, openai, anthropic
  -f, --force                  Force reprocessing of already processed documents
  -r, --recursive              Recursively scan directories (default: true)
  --no-recursive               Do not recursively scan directories
  -v, --verbose                Verbose output
```

**Recommended usage**: Use local OCR (doctr) for fast text extraction, combined with LLM analysis for accurate entity extraction:

```bash
node index.js process ./docs --backend doctr --analyze-with grok
```

### `list`

List all processed documents.

```bash
node index.js list [options]

Options:
  -o, --output <dir>   Output directory to check (default: ./output)
```

### `check`

Check OCR backend availability.

```bash
node index.js check
```

## API Endpoints

### Server Status

```http
GET /api/status
```

Returns server status and configuration.

### List Backends

```http
GET /api/backends
```

Returns available OCR backends and their status.

### Process Directory

```http
POST /api/process
Content-Type: application/json

{
  "inputDir": "/path/to/documents",
  "backend": "doctr",
  "force": false
}
```

Returns a job ID for tracking progress.

### Process Single File

```http
POST /api/process/file
Content-Type: application/json

{
  "filePath": "/path/to/document.pdf",
  "backend": "doctr"
}
```

### Get Job Status

```http
GET /api/process/status/:jobId
```

Returns current job status.

### Stream Job Status (SSE)

```http
GET /api/process/status/:jobId/stream
```

Server-Sent Events stream of processing progress.

### List Documents

```http
GET /api/documents
```

Returns all processed documents.

### Get Document

```http
GET /api/documents/:id
```

Returns document metadata.

### Get Document Text

```http
GET /api/documents/:id/text
```

Returns full extracted text.

### Get Document Page Image

```http
GET /api/documents/:id/images/:page
```

Returns page image.

### Search Documents

```http
GET /api/search?name=John&date=2024&place=New York&text=contract
```

Search documents by entities.

## Output Structure

```
output/
├── images/
│   └── {documentId}/
│       ├── page-1.png
│       ├── page-2.png
│       └── ...
└── analysis/
    ├── {documentId}-metadata.json
    ├── {documentId}-fulltext.txt
    └── {documentId}/
        ├── page-1.json
        ├── page-2.json
        └── ...
```

### Metadata Format

```json
{
  "documentId": "contract-2024",
  "sourceFile": "/path/to/contract.pdf",
  "fileName": "contract.pdf",
  "processedAt": "2026-02-04T12:00:00.000Z",
  "ocrBackend": "doctr",
  "pageCount": 5,
  "totalWordCount": 2500,
  "summary": "This document is a service agreement...",
  "entities": {
    "names": ["John Smith", "Acme Corp"],
    "dates": ["January 15, 2024", "2024-02-01"],
    "places": ["New York", "123 Main Street"],
    "objects": ["contract", "invoice"]
  },
  "handwrittenNotes": [
    {
      "id": 1,
      "content": "Approved - JS",
      "location": "Bottom right corner",
      "pageNumber": 3
    }
  ],
  "pages": [
    {
      "pageNumber": 1,
      "imagePath": "images/contract-2024/page-1.png",
      "fullText": "...",
      "summary": "...",
      "names": [],
      "dates": [],
      "places": [],
      "objects": []
    }
  ]
}
```

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `INPUT_DIR` | Default input directory | `./documents` |
| `OUTPUT_DIR` | Output directory | `./output` |
| `DEFAULT_BACKEND` | Default OCR backend | `doctr` |
| `XAI_API_KEY` | Grok API key | (none) |
| `PYTHON_PATH` | Python executable path | `python3` |
| `IMAGE_RESOLUTION` | DPI for PDF conversion | `300` |
| `PORT` | API server port | `3000` |
| `HOST` | API server host | `localhost` |

### Example .env File

```env
OUTPUT_DIR=./processed
DEFAULT_BACKEND=doctr
XAI_API_KEY=your_api_key_here
PYTHON_PATH=/usr/local/bin/python3
IMAGE_RESOLUTION=300
PORT=3000
```

## OCR Backends

### docTR (Default)

- **Best for**: General document OCR, printed text
- **Speed**: Medium
- **Requirements**: Python, docTR package
- **Installation**: `pip install "python-doctr[torch]" pillow`

### TrOCR

- **Best for**: Handwritten text, notes, signatures
- **Speed**: Slow (uses transformer model)
- **Requirements**: Python, transformers, torch
- **Installation**: `pip install transformers torch pillow`

### Grok Vision API

- **Best for**: Complex document understanding, mixed content
- **Speed**: Fast (cloud-based)
- **Requirements**: API key (XAI_API_KEY)
- **Note**: Requires internet connection and API credits

## LLM Analysis Providers

When using local OCR backends (docTR, TrOCR), the text extraction is accurate but entity extraction (names, dates, places) uses basic regex patterns that may not be accurate. Use the `--analyze-with` option to leverage an LLM for better results.

### Grok

- **Model**: grok-3-mini
- **Env var**: `XAI_API_KEY`
- **Usage**: `--analyze-with grok`

### OpenAI

- **Model**: gpt-4o-mini
- **Env var**: `OPENAI_API_KEY`
- **Usage**: `--analyze-with openai`

### Anthropic (Claude)

- **Model**: claude-3-5-sonnet
- **Env var**: `ANTHROPIC_API_KEY`
- **Usage**: `--analyze-with anthropic`

## Examples

### Process a Directory of PDFs

```bash
node index.js process ./contracts --output ./analyzed-contracts --verbose
```

### Process Handwritten Notes with TrOCR

```bash
node index.js process ./handwritten-notes --backend trocr
```

### Use API to Process Files

```bash
# Start server
npm run server

# In another terminal, submit a job
curl -X POST http://localhost:3000/api/process/file \
  -H "Content-Type: application/json" \
  -d '{"filePath": "./document.pdf", "backend": "doctr"}'

# Check job status
curl http://localhost:3000/api/process/status/{jobId}

# List all processed documents
curl http://localhost:3000/api/documents

# Search for documents mentioning "contract"
curl "http://localhost:3000/api/search?text=contract"
```

## Troubleshooting

### "PDF tools not found"

Install poppler-utils:
```bash
# macOS
brew install poppler

# Ubuntu/Debian
sudo apt-get install poppler-utils
```

### "docTR is not installed"

```bash
pip install python-doctr[tf] pillow
```

### "Transformers not installed" (TrOCR)

```bash
pip install transformers torch pillow
```

### "Grok API key is required"

Set the XAI_API_KEY environment variable:
```bash
export XAI_API_KEY=your_api_key_here
```

### Slow processing

- Use `doctr` backend for faster processing
- Reduce image resolution: `IMAGE_RESOLUTION=200`
- Process fewer pages or smaller documents

### Out of memory errors

- Use `doctr` instead of `trocr`
- Process one file at a time
- Reduce image resolution

## License

MIT
