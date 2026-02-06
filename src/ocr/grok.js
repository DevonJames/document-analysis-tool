/**
 * Grok Vision API OCR Backend
 * Uses xAI's Grok vision model for document analysis
 */
const fs = require('fs');
const axios = require('axios');

const GROK_API_URL = 'https://api.x.ai/v1/chat/completions';
const GROK_MODEL = 'grok-2-vision-latest';

/**
 * Process an image with Grok Vision API
 * @param {string} imagePath - Path to the image file
 * @param {object} options - Processing options
 * @returns {Promise<object>} - Structured analysis results
 */
async function process(imagePath, options = {}) {
  const {
    apiKey,
    onProgress = () => {}
  } = options;
  
  if (!apiKey) {
    throw new Error('Grok API key is required');
  }
  
  onProgress({ status: 'grok_reading', message: 'Reading image file' });
  
  // Read image as base64
  const imageBuffer = fs.readFileSync(imagePath);
  const base64Image = imageBuffer.toString('base64');
  
  // Determine image type from extension
  const ext = imagePath.toLowerCase().split('.').pop();
  const mimeType = ext === 'png' ? 'image/png' : 
                   ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' :
                   ext === 'gif' ? 'image/gif' :
                   ext === 'webp' ? 'image/webp' : 'image/png';
  
  onProgress({ status: 'grok_analyzing', message: 'Sending to Grok Vision API' });
  
  // Build the analysis prompt
  const prompt = `Analyze this document image carefully and extract all information.

Please provide:
1. A detailed summary of what you see on this page
2. All handwritten notes and their locations
3. Any stamps, markings, or annotations with dates
4. Names of people or organizations mentioned
5. Dates mentioned in the document
6. Places mentioned (cities, countries, buildings, addresses)
7. Objects mentioned (physical items, documents referenced)
8. Any redacted or obscured sections

After your analysis, provide a structured JSON output with the following format:
{
  "summary": "brief description of page content",
  "fullText": "complete transcription of all readable text",
  "handwrittenNotes": [
    {"content": "text of note", "location": "approximate location"}
  ],
  "stamps": [
    {"type": "stamp type", "date": "date if present", "text": "text content"}
  ],
  "names": ["list of names found"],
  "dates": ["list of dates mentioned"],
  "places": ["list of places mentioned"],
  "objects": ["list of objects mentioned"],
  "redactions": ["descriptions of redacted areas"]
}`;

  try {
    const response = await axios.post(
      GROK_API_URL,
      {
        model: GROK_MODEL,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mimeType};base64,${base64Image}`,
                  detail: 'high'
                }
              },
              {
                type: 'text',
                text: prompt
              }
            ]
          }
        ],
        temperature: 0.2
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        timeout: 120000 // 2 minute timeout
      }
    );
    
    onProgress({ status: 'grok_parsing', message: 'Parsing Grok response' });
    
    // Extract the response text
    const analysisText = response.data.choices[0].message.content;
    
    // Try to parse JSON from the response
    let jsonData = parseJsonFromResponse(analysisText);
    
    // Ensure all required fields exist
    return normalizeResult(jsonData, analysisText);
    
  } catch (error) {
    if (error.response) {
      throw new Error(`Grok API error: ${error.response.status} - ${error.response.data?.error?.message || 'Unknown error'}`);
    }
    throw new Error(`Grok API request failed: ${error.message}`);
  }
}

/**
 * Try to parse JSON from the API response
 */
function parseJsonFromResponse(text) {
  try {
    // Try to find JSON block in response
    const jsonMatch = text.match(/```json\n([\s\S]*?)\n```/) || 
                     text.match(/```\n([\s\S]*?)\n```/) ||
                     text.match(/{[\s\S]*}/);
    
    if (jsonMatch) {
      const jsonString = jsonMatch[1] || jsonMatch[0];
      return JSON.parse(jsonString.replace(/```json\n|```\n|```/g, ''));
    }
    
    // Try parsing the entire response as JSON
    return JSON.parse(text);
  } catch (error) {
    // Return a basic structure with the raw text
    return {
      rawAnalysis: text,
      parseError: 'Could not parse structured JSON from response'
    };
  }
}

/**
 * Normalize the result to ensure all expected fields exist
 */
function normalizeResult(data, rawText = '') {
  return {
    summary: data.summary || data.rawAnalysis?.substring(0, 500) || 'No summary available',
    fullText: data.fullText || data.rawAnalysis || rawText || '',
    handwrittenNotes: Array.isArray(data.handwrittenNotes) ? data.handwrittenNotes : [],
    stamps: Array.isArray(data.stamps) ? data.stamps : [],
    names: Array.isArray(data.names) ? data.names : [],
    dates: Array.isArray(data.dates) ? data.dates : [],
    places: Array.isArray(data.places) ? data.places : [],
    objects: Array.isArray(data.objects) ? data.objects : [],
    redactions: Array.isArray(data.redactions) ? data.redactions : [],
    rawAnalysis: data.rawAnalysis || null
  };
}

/**
 * Check if Grok backend is available
 */
async function checkAvailability(options = {}) {
  const { apiKey } = options;
  
  if (!apiKey) {
    return { 
      available: false, 
      reason: 'No API key provided. Set XAI_API_KEY environment variable.' 
    };
  }
  
  try {
    // Make a simple API call to check if the key is valid
    // We'll use a minimal request just to verify authentication
    const response = await axios.post(
      GROK_API_URL,
      {
        model: GROK_MODEL,
        messages: [{ role: 'user', content: 'test' }],
        max_tokens: 1
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        timeout: 10000
      }
    );
    
    return { available: true };
  } catch (error) {
    if (error.response?.status === 401) {
      return { available: false, reason: 'Invalid API key' };
    }
    // Other errors might just be rate limiting, etc.
    return { available: true, warning: error.message };
  }
}

module.exports = {
  process,
  checkAvailability
};
