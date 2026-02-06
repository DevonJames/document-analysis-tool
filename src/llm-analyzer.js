/**
 * LLM-based Content Analyzer
 * Uses LLMs to extract entities and analyze document content
 * Works with text extracted from local OCR backends
 */
const axios = require('axios');

/**
 * Validate if a string is a valid date
 * Accepts: full dates (7/8/2024, July 8, 2024), year only (2024), month/year (July 2024)
 * Rejects: malformed dates (0/2022, /024, etc.)
 */
function isValidDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return false;
  
  const trimmed = dateStr.trim();
  if (trimmed.length === 0) return false;
  
  // Reject if starts or ends with / or has double slashes
  if (/^\/|\/\/|\/\s*$/.test(trimmed)) return false;
  
  // Reject if has month 0 or day 0 (like 0/2022)
  if (/\b0\//.test(trimmed) || /\/0\//.test(trimmed)) return false;
  
  // Year only (1900-2099)
  if (/^(19|20)\d{2}$/.test(trimmed)) return true;
  
  // Month name + year (e.g., "July 2024", "Jan 2024")
  if (/^[A-Za-z]+\.?\s+(19|20)\d{2}$/.test(trimmed)) return true;
  
  // Full date with month name (e.g., "July 8, 2024", "8 July 2024")
  if (/^[A-Za-z]+\.?\s+\d{1,2},?\s+(19|20)\d{2}$/.test(trimmed)) return true;
  if (/^\d{1,2}\s+[A-Za-z]+\.?,?\s+(19|20)\d{2}$/.test(trimmed)) return true;
  
  // Numeric date formats (MM/DD/YYYY, M/D/YYYY, DD/MM/YYYY, YYYY-MM-DD, etc.)
  // Must have valid month (1-12) and day (1-31) ranges
  const numericPatterns = [
    /^(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/(19|20)\d{2}$/, // M/D/YYYY or MM/DD/YYYY
    /^(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])\/(19|20)\d{2}$/, // D/M/YYYY or DD/MM/YYYY
    /^(19|20)\d{2}-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])$/,   // YYYY-MM-DD
    /^(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])-(19|20)\d{2}$/,   // MM-DD-YYYY
  ];
  
  for (const pattern of numericPatterns) {
    if (pattern.test(trimmed)) return true;
  }
  
  // Month/Year only (e.g., "07/2024", "7/2024")
  if (/^(0?[1-9]|1[0-2])\/(19|20)\d{2}$/.test(trimmed)) return true;
  
  return false;
}

/**
 * Filter and validate dates array
 */
function filterValidDates(dates) {
  if (!Array.isArray(dates)) return [];
  return dates.filter(d => isValidDate(d));
}

/**
 * Available LLM providers
 */
const LLM_PROVIDERS = {
  grok: {
    name: 'Grok',
    envKey: 'XAI_API_KEY',
    url: 'https://api.x.ai/v1/chat/completions',
    model: 'grok-3-mini'
  },
  openai: {
    name: 'OpenAI',
    envKey: 'OPENAI_API_KEY',
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini'
  },
  anthropic: {
    name: 'Anthropic',
    envKey: 'ANTHROPIC_API_KEY',
    url: 'https://api.anthropic.com/v1/messages',
    model: 'claude-3-5-sonnet-20241022'
  }
};

/**
 * Build the analysis prompt for extracting entities from text
 */
function buildAnalysisPrompt(text, pageNumber = null) {
  const pageContext = pageNumber ? `This is page ${pageNumber} of a document.` : 'This is document text.';
  
  return `${pageContext}

Analyze the following text and extract structured information. Be precise and only extract actual entities that are clearly present in the text.

TEXT TO ANALYZE:
---
${text}
---

Extract the following and return as JSON:
1. "summary": A brief 2-3 sentence summary of the content
2. "documentType": The type of document (e.g., "letter", "email", "memo", "report", "form", "article", "invoice", "contract", "receipt", "other")
3. "isCorrespondence": Boolean - true if this is correspondence (letter, email, memo, fax, etc.) with a sender and recipient
4. "from": If isCorrespondence is true, object with sender info: {"name": "...", "organization": "...", "address": "...", "email": "..."} (include only fields that are present)
5. "to": If isCorrespondence is true, object with recipient info: {"name": "...", "organization": "...", "address": "...", "email": "..."} (include only fields that are present)
6. "names": Array of person names and organization names mentioned (only actual names, not descriptions)
7. "dates": Array of dates mentioned (in their original format)
8. "places": Array of locations, cities, countries, addresses mentioned
9. "objects": Array of specific objects, documents, or items mentioned
10. "topics": Array of main topics/themes discussed
11. "handwrittenNotes": Array of any handwritten annotations if mentioned
12. "keyPoints": Array of 3-5 key points from the text

Return ONLY valid JSON with these fields. Do not include any explanation or markdown formatting.

Example format for correspondence:
{
  "summary": "A letter from John Smith requesting information about...",
  "documentType": "letter",
  "isCorrespondence": true,
  "from": {"name": "John Smith", "organization": "Acme Corp", "address": "123 Main St, NYC"},
  "to": {"name": "Jane Doe", "organization": "XYZ Inc"},
  "names": ["John Smith", "Jane Doe", "Acme Corp"],
  "dates": ["January 15, 2024"],
  "places": ["New York", "123 Main St"],
  "objects": ["contract", "report"],
  "topics": ["business", "finance"],
  "handwrittenNotes": [],
  "keyPoints": ["Point 1", "Point 2"]
}

Example format for non-correspondence:
{
  "summary": "An article discussing...",
  "documentType": "article",
  "isCorrespondence": false,
  "from": null,
  "to": null,
  "names": ["John Smith"],
  "dates": ["2024"],
  "places": ["Washington DC"],
  "objects": [],
  "topics": ["politics"],
  "handwrittenNotes": [],
  "keyPoints": ["Point 1", "Point 2"]
}`;
}

/**
 * Analyze text using Grok API
 */
async function analyzeWithGrok(text, apiKey, options = {}) {
  const { pageNumber, onProgress = () => {} } = options;
  
  onProgress({ status: 'llm_analyzing', message: 'Analyzing with Grok...' });
  
  const prompt = buildAnalysisPrompt(text, pageNumber);
  
  try {
    const response = await axios.post(
      LLM_PROVIDERS.grok.url,
      {
        model: LLM_PROVIDERS.grok.model,
        messages: [
          {
            role: 'system',
            content: 'You are a document analysis assistant. Extract structured information from text and return only valid JSON.'
          },
          {
            role: 'user',
            content: prompt
          }
        ],
        temperature: 0.1
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        timeout: 60000
      }
    );
    
    const responseText = response.data.choices[0].message.content;
    return parseJsonResponse(responseText);
    
  } catch (error) {
    if (error.response) {
      console.error(`Grok API error details:`, {
        status: error.response.status,
        data: JSON.stringify(error.response.data, null, 2),
        textLength: text?.length || 0
      });
      throw new Error(`Grok API error: ${error.response.status} - ${error.response.data?.error?.message || JSON.stringify(error.response.data) || 'Unknown error'}`);
    }
    throw error;
  }
}

/**
 * Analyze text using OpenAI API
 */
async function analyzeWithOpenAI(text, apiKey, options = {}) {
  const { pageNumber, onProgress = () => {} } = options;
  
  onProgress({ status: 'llm_analyzing', message: 'Analyzing with OpenAI...' });
  
  const prompt = buildAnalysisPrompt(text, pageNumber);
  
  try {
    const response = await axios.post(
      LLM_PROVIDERS.openai.url,
      {
        model: LLM_PROVIDERS.openai.model,
        messages: [
          {
            role: 'system',
            content: 'You are a document analysis assistant. Extract structured information from text and return only valid JSON.'
          },
          {
            role: 'user',
            content: prompt
          }
        ],
        temperature: 0.1,
        response_format: { type: 'json_object' }
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        timeout: 60000
      }
    );
    
    const responseText = response.data.choices[0].message.content;
    return parseJsonResponse(responseText);
    
  } catch (error) {
    if (error.response) {
      console.error(`OpenAI API error details:`, {
        status: error.response.status,
        data: JSON.stringify(error.response.data, null, 2),
        textLength: text?.length || 0
      });
      throw new Error(`OpenAI API error: ${error.response.status} - ${error.response.data?.error?.message || JSON.stringify(error.response.data) || 'Unknown error'}`);
    }
    throw error;
  }
}

/**
 * Analyze text using Anthropic API
 */
async function analyzeWithAnthropic(text, apiKey, options = {}) {
  const { pageNumber, onProgress = () => {} } = options;
  
  onProgress({ status: 'llm_analyzing', message: 'Analyzing with Claude...' });
  
  const prompt = buildAnalysisPrompt(text, pageNumber);
  
  try {
    const response = await axios.post(
      LLM_PROVIDERS.anthropic.url,
      {
        model: LLM_PROVIDERS.anthropic.model,
        max_tokens: 4096,
        messages: [
          {
            role: 'user',
            content: prompt
          }
        ]
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        timeout: 60000
      }
    );
    
    const responseText = response.data.content[0].text;
    return parseJsonResponse(responseText);
    
  } catch (error) {
    if (error.response) {
      console.error(`Anthropic API error details:`, {
        status: error.response.status,
        data: JSON.stringify(error.response.data, null, 2),
        textLength: text?.length || 0
      });
      throw new Error(`Anthropic API error: ${error.response.status} - ${error.response.data?.error?.message || JSON.stringify(error.response.data) || 'Unknown error'}`);
    }
    throw error;
  }
}

/**
 * Parse JSON from LLM response
 */
function parseJsonResponse(text) {
  const defaultStructure = {
    summary: text.substring(0, 500),
    documentType: 'unknown',
    isCorrespondence: false,
    from: null,
    to: null,
    names: [],
    dates: [],
    places: [],
    objects: [],
    topics: [],
    handwrittenNotes: [],
    keyPoints: [],
    parseError: 'Failed to parse LLM response as JSON'
  };
  
  try {
    // Try direct parse first
    return JSON.parse(text);
  } catch (e) {
    // Try to extract JSON from markdown code blocks
    const jsonMatch = text.match(/```(?:json)?\n?([\s\S]*?)\n?```/) ||
                     text.match(/\{[\s\S]*\}/);
    
    if (jsonMatch) {
      try {
        return JSON.parse(jsonMatch[1] || jsonMatch[0]);
      } catch (e2) {
        // Return default structure if parsing fails
        return defaultStructure;
      }
    }
    
    return defaultStructure;
  }
}

/**
 * Normalize LLM analysis result to standard format
 */
function normalizeResult(llmResult, originalOcrResult) {
  const result = {
    // Keep OCR data
    fullText: originalOcrResult.fullText || '',
    confidence: originalOcrResult.confidence || null,
    wordCount: originalOcrResult.wordCount || 0,
    
    // Use LLM analysis
    summary: llmResult.summary || originalOcrResult.summary || '',
    documentType: llmResult.documentType || 'unknown',
    isCorrespondence: llmResult.isCorrespondence === true,
    
    // Entity extraction
    names: Array.isArray(llmResult.names) ? llmResult.names : [],
    dates: filterValidDates(llmResult.dates),
    places: Array.isArray(llmResult.places) ? llmResult.places : [],
    objects: Array.isArray(llmResult.objects) ? llmResult.objects : [],
    topics: Array.isArray(llmResult.topics) ? llmResult.topics : [],
    keyPoints: Array.isArray(llmResult.keyPoints) ? llmResult.keyPoints : [],
    
    // Handwritten notes - merge OCR detection with LLM analysis
    handwrittenNotes: [
      ...(originalOcrResult.handwrittenNotes || []),
      ...(Array.isArray(llmResult.handwrittenNotes) ? llmResult.handwrittenNotes.map(n => ({ content: n })) : [])
    ],
    
    stamps: originalOcrResult.stamps || [],
    redactions: originalOcrResult.redactions || [],
    
    // Metadata
    analyzedWithLLM: true
  };
  
  // Add correspondence fields if applicable
  if (result.isCorrespondence) {
    result.from = llmResult.from || null;
    result.to = llmResult.to || null;
  }
  
  return result;
}

/**
 * Main function to analyze OCR results with an LLM
 * @param {object} ocrResult - Result from OCR processing (must have fullText)
 * @param {object} options - Analysis options
 * @returns {Promise<object>} - Enhanced result with LLM-extracted entities
 */
async function analyzeWithLLM(ocrResult, options = {}) {
  const {
    provider = 'grok',
    apiKey,
    pageNumber,
    onProgress = () => {}
  } = options;
  
  const text = ocrResult.fullText || '';
  
  if (!text || text.trim().length < 10) {
    return {
      ...ocrResult,
      summary: 'No text content to analyze',
      documentType: 'unknown',
      isCorrespondence: false,
      from: null,
      to: null,
      names: [],
      dates: [],
      places: [],
      objects: [],
      topics: [],
      keyPoints: [],
      analyzedWithLLM: false,
      llmSkipped: 'Insufficient text content'
    };
  }
  
  // Truncate very long text to avoid token limits
  const maxChars = 15000;
  const truncatedText = text.length > maxChars 
    ? text.substring(0, maxChars) + '\n\n[Text truncated for analysis...]'
    : text;
  
  let llmResult;
  
  switch (provider) {
    case 'grok':
      llmResult = await analyzeWithGrok(truncatedText, apiKey, { pageNumber, onProgress });
      break;
    case 'openai':
      llmResult = await analyzeWithOpenAI(truncatedText, apiKey, { pageNumber, onProgress });
      break;
    case 'anthropic':
      llmResult = await analyzeWithAnthropic(truncatedText, apiKey, { pageNumber, onProgress });
      break;
    default:
      throw new Error(`Unknown LLM provider: ${provider}. Use: grok, openai, or anthropic`);
  }
  
  return normalizeResult(llmResult, ocrResult);
}

/**
 * Analyze multiple page results with LLM
 */
async function analyzePageResultsWithLLM(pageResults, options = {}) {
  const {
    provider = 'grok',
    apiKey,
    onProgress = () => {}
  } = options;
  
  const analyzedResults = [];
  
  for (let i = 0; i < pageResults.length; i++) {
    const result = pageResults[i];
    const pageNum = result.pageNumber || i + 1;
    
    onProgress({
      status: 'llm_page_start',
      message: `Analyzing page ${pageNum} with ${LLM_PROVIDERS[provider]?.name || provider}...`,
      page: pageNum,
      totalPages: pageResults.length
    });
    
    try {
      const analyzed = await analyzeWithLLM(result, {
        provider,
        apiKey,
        pageNumber: pageNum,
        onProgress
      });
      
      analyzedResults.push({
        ...analyzed,
        pageNumber: pageNum,
        imagePath: result.imagePath
      });
      
      onProgress({
        status: 'llm_page_complete',
        message: `Page ${pageNum} analysis complete`,
        page: pageNum,
        totalPages: pageResults.length,
        progress: Math.round((pageNum / pageResults.length) * 100)
      });
      
    } catch (error) {
      console.error(`LLM analysis failed for page ${pageNum}:`, error.message);
      
      // Keep original OCR result on failure
      analyzedResults.push({
        ...result,
        pageNumber: pageNum,
        llmError: error.message
      });
      
      onProgress({
        status: 'llm_page_error',
        message: `Page ${pageNum} LLM analysis failed: ${error.message}`,
        page: pageNum,
        error: error.message
      });
    }
  }
  
  return analyzedResults;
}

/**
 * Get API key for a provider from environment or options
 */
function getApiKey(provider, options = {}) {
  if (options.apiKey) return options.apiKey;
  
  const providerInfo = LLM_PROVIDERS[provider];
  if (!providerInfo) return null;
  
  const key = process.env[providerInfo.envKey];
  
  return key || null;
}

/**
 * Check if an LLM provider is available
 */
function checkLLMAvailability(provider) {
  const providerInfo = LLM_PROVIDERS[provider];
  
  if (!providerInfo) {
    return { 
      available: false, 
      reason: `Unknown provider: ${provider}. Use: ${Object.keys(LLM_PROVIDERS).join(', ')}` 
    };
  }
  
  const apiKey = process.env[providerInfo.envKey];
  
  if (!apiKey) {
    return { 
      available: false, 
      reason: `No API key. Set ${providerInfo.envKey} environment variable.` 
    };
  }
  
  return { available: true, provider: providerInfo.name };
}

module.exports = {
  analyzeWithLLM,
  analyzePageResultsWithLLM,
  getApiKey,
  checkLLMAvailability,
  LLM_PROVIDERS
};
