/**
 * Content Analyzer Module
 * Extracts and normalizes entities from OCR results
 */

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
  if (/^[A-Za-z]+\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+(19|20)\d{2}$/.test(trimmed)) return true;
  if (/^\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\.?,?\s+(19|20)\d{2}$/.test(trimmed)) return true;
  
  // Numeric date formats (MM/DD/YYYY, M/D/YYYY, DD/MM/YYYY, YYYY-MM-DD, etc.)
  // Must have valid month (1-12) and day (1-31) ranges
  const numericPatterns = [
    /^(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/(19|20)\d{2}$/, // M/D/YYYY or MM/DD/YYYY
    /^(0?[1-9]|[12]\d|3[01])\/(0?[1-9]|1[0-2])\/(19|20)\d{2}$/, // D/M/YYYY or DD/MM/YYYY
    /^(19|20)\d{2}-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])$/,   // YYYY-MM-DD
    /^(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])-(19|20)\d{2}$/,   // MM-DD-YYYY
    /^(0?[1-9]|1[0-2])[-\/](0?[1-9]|[12]\d|3[01])[-\/]\d{2}$/,  // M/D/YY or MM/DD/YY
  ];
  
  for (const pattern of numericPatterns) {
    if (pattern.test(trimmed)) return true;
  }
  
  // Month/Year only (e.g., "07/2024", "7/2024")
  if (/^(0?[1-9]|1[0-2])\/(19|20)\d{2}$/.test(trimmed)) return true;
  
  return false;
}

/**
 * Analyze OCR results and extract entities
 * @param {object} ocrResult - Result from OCR processing
 * @param {object} options - Analysis options
 * @returns {object} - Enhanced result with extracted entities
 */
function analyzeContent(ocrResult, options = {}) {
  const text = ocrResult.fullText || '';
  
  // Extract entities
  const names = extractNames(text, ocrResult.names || []);
  const dates = extractDates(text, ocrResult.dates || []);
  const places = extractPlaces(text, ocrResult.places || []);
  const objects = extractObjects(text, ocrResult.objects || []);
  
  // Generate or enhance summary
  const summary = ocrResult.summary || generateSummary(text);
  
  return {
    ...ocrResult,
    summary,
    names: deduplicateByCase(names),
    dates: [...new Set(dates)],
    places: deduplicateByCase(places),
    objects: deduplicateByCase(objects)
  };
}

/**
 * Extract names from text using patterns
 */
function extractNames(text, existingNames = []) {
  const names = [...existingNames];
  
  if (!text) return names;
  
  // Pattern for potential names (capitalized words)
  // This is a simple heuristic - more sophisticated NER would use ML models
  const patterns = [
    // Full names: "John Smith", "Dr. Jane Doe"
    /\b(?:Mr\.|Mrs\.|Ms\.|Dr\.|Prof\.)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g,
    // Names after common prefixes
    /\b(?:signed|from|to|by|attn|attention|dear|sincerely)\s*[:\-]?\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)/gi,
    // All caps names (common in documents)
    /\b[A-Z]{2,}\s+[A-Z]{2,}(?:\s+[A-Z]{2,})?\b/g
  ];
  
  for (const pattern of patterns) {
    const matches = text.match(pattern);
    if (matches) {
      matches.forEach(match => {
        // Clean up the match
        const cleaned = match
          .replace(/^(?:signed|from|to|by|attn|attention|dear|sincerely)\s*[:\-]?\s*/i, '')
          .trim();
        if (cleaned.length > 2 && !isCommonWord(cleaned)) {
          names.push(cleaned);
        }
      });
    }
  }
  
  return names;
}

/**
 * Extract dates from text using multiple patterns
 */
function extractDates(text, existingDates = []) {
  const dates = [...existingDates.filter(d => isValidDate(d))];
  
  if (!text) return dates;
  
  const patterns = [
    // MM/DD/YYYY, MM-DD-YYYY, DD/MM/YYYY
    /\b\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}\b/g,
    
    // Month DD, YYYY (January 15, 2024)
    /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}\b/gi,
    
    // DD Month YYYY (15 January 2024)
    /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4}\b/gi,
    
    // YYYY-MM-DD (ISO format)
    /\b\d{4}[-\/]\d{1,2}[-\/]\d{1,2}\b/g,
    
    // Month YYYY (January 2024)
    /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4}\b/gi,
    
    // Year only in context
    /\b(?:in|year|dated?|circa|c\.)\s*(\d{4})\b/gi
  ];
  
  for (const pattern of patterns) {
    const matches = text.match(pattern);
    if (matches) {
      // Only add valid dates
      matches.forEach(m => {
        const trimmed = m.trim();
        if (isValidDate(trimmed)) {
          dates.push(trimmed);
        }
      });
    }
  }
  
  return dates;
}

/**
 * Extract places/locations from text
 */
function extractPlaces(text, existingPlaces = []) {
  const places = [...existingPlaces];
  
  if (!text) return places;
  
  // Common place indicators
  const patterns = [
    // City, State/Country patterns
    /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*,\s*(?:[A-Z]{2}|[A-Z][a-z]+)\b/g,
    
    // Street addresses
    /\b\d+\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Boulevard|Blvd\.?|Drive|Dr\.?|Lane|Ln\.?|Way|Place|Pl\.?|Court|Ct\.?)\b/gi,
    
    // After location keywords
    /\b(?:in|at|from|to|near|located\s+at|address)\s*[:\-]?\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)/gi,
    
    // Building/organization names with location suffixes
    /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\s+(?:Building|Center|Centre|Office|Headquarters|HQ|Campus|Tower|Plaza|Hall|Institute|University|College|Hospital|Airport|Station|Hotel|Embassy)\b/gi
  ];
  
  for (const pattern of patterns) {
    const matches = text.match(pattern);
    if (matches) {
      matches.forEach(match => {
        const cleaned = match
          .replace(/^(?:in|at|from|to|near|located\s+at|address)\s*[:\-]?\s*/i, '')
          .trim();
        if (cleaned.length > 2) {
          places.push(cleaned);
        }
      });
    }
  }
  
  return places;
}

/**
 * Extract objects/items mentioned in text
 */
function extractObjects(text, existingObjects = []) {
  const objects = [...existingObjects];
  
  if (!text) return objects;
  
  // Common document-related objects
  const patterns = [
    // Document types
    /\b(?:document|report|memo|memorandum|letter|contract|agreement|invoice|receipt|certificate|form|application|passport|license|permit|warrant|order|decree|judgment|ruling|filing|brief|petition|complaint|indictment|subpoena)\b/gi,
    
    // Referenced items
    /\b(?:exhibit|attachment|appendix|enclosure|annex)\s+[A-Z0-9]+\b/gi,
    
    // Physical items (common in legal/investigative docs)
    /\b(?:weapon|firearm|gun|pistol|rifle|vehicle|car|automobile|computer|phone|telephone|camera|recording|tape|photograph|photo|image|map|diagram|chart|file|folder|box|container|package|envelope)\b/gi,
    
    // Currency/financial
    /\b\$[\d,]+(?:\.\d{2})?\b/g,
    /\b(?:USD|EUR|GBP|JPY)\s*[\d,]+(?:\.\d{2})?\b/gi
  ];
  
  for (const pattern of patterns) {
    const matches = text.match(pattern);
    if (matches) {
      objects.push(...matches.map(m => m.trim()));
    }
  }
  
  return objects;
}

/**
 * Generate a summary from text
 */
function generateSummary(text, maxLength = 500) {
  if (!text) return 'No text content available';
  
  // Clean up the text
  const cleaned = text
    .replace(/\s+/g, ' ')
    .replace(/\n+/g, ' ')
    .trim();
  
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  
  // Try to break at sentence boundaries
  const sentences = cleaned.split(/(?<=[.!?])\s+/);
  let summary = '';
  
  for (const sentence of sentences) {
    if (summary.length + sentence.length > maxLength) {
      break;
    }
    summary += sentence + ' ';
  }
  
  summary = summary.trim();
  
  if (summary.length === 0) {
    // Fallback: just truncate
    summary = cleaned.substring(0, maxLength);
  }
  
  if (summary.length < cleaned.length) {
    summary += '...';
  }
  
  return summary;
}

/**
 * Deduplicate strings by case (keep preferred casing)
 */
function deduplicateByCase(items) {
  if (!items || !Array.isArray(items)) return [];
  
  const caseMap = new Map();
  
  items.forEach(item => {
    if (typeof item !== 'string') return;
    
    const lowerCase = item.toLowerCase();
    
    if (!caseMap.has(lowerCase)) {
      caseMap.set(lowerCase, item);
    } else {
      const existing = caseMap.get(lowerCase);
      // Prefer Title Case over other formats
      if (isTitleCase(item) && !isTitleCase(existing)) {
        caseMap.set(lowerCase, item);
      }
    }
  });
  
  return Array.from(caseMap.values());
}

/**
 * Check if a string is in title case
 */
function isTitleCase(str) {
  if (!str || str.length === 0) return false;
  
  const words = str.split(/\s+/);
  return words.every(word => {
    if (word.length === 0) return true;
    return word.charAt(0) >= 'A' && word.charAt(0) <= 'Z';
  });
}

/**
 * Check if a word is a common word (not likely a name)
 */
function isCommonWord(word) {
  const commonWords = new Set([
    'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'her',
    'was', 'one', 'our', 'out', 'day', 'had', 'has', 'his', 'how', 'its',
    'may', 'new', 'now', 'old', 'see', 'way', 'who', 'boy', 'did', 'get',
    'let', 'put', 'say', 'she', 'too', 'use', 'from', 'have', 'this', 'that',
    'with', 'they', 'been', 'call', 'will', 'each', 'make', 'like', 'time',
    'just', 'know', 'take', 'come', 'could', 'than', 'first', 'water', 'been',
    'january', 'february', 'march', 'april', 'june', 'july', 'august',
    'september', 'october', 'november', 'december', 'monday', 'tuesday',
    'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'subject', 'date', 'from', 'memo', 'regarding', 'attention', 'reference',
    'page', 'document', 'file', 'copy', 'original'
  ]);
  
  return commonWords.has(word.toLowerCase());
}

/**
 * Merge entities from multiple sources
 */
function mergeEntities(sources) {
  const merged = {
    names: [],
    dates: [],
    places: [],
    objects: [],
    handwrittenNotes: [],
    stamps: [],
    redactions: []
  };
  
  for (const source of sources) {
    if (source.names) merged.names.push(...source.names);
    if (source.dates) merged.dates.push(...source.dates);
    if (source.places) merged.places.push(...source.places);
    if (source.objects) merged.objects.push(...source.objects);
    if (source.handwrittenNotes) merged.handwrittenNotes.push(...source.handwrittenNotes);
    if (source.stamps) merged.stamps.push(...source.stamps);
    if (source.redactions) merged.redactions.push(...source.redactions);
  }
  
  // Deduplicate
  merged.names = deduplicateByCase(merged.names);
  merged.dates = [...new Set(merged.dates)];
  merged.places = deduplicateByCase(merged.places);
  merged.objects = deduplicateByCase(merged.objects);
  
  return merged;
}

module.exports = {
  analyzeContent,
  extractNames,
  extractDates,
  extractPlaces,
  extractObjects,
  generateSummary,
  deduplicateByCase,
  mergeEntities
};
