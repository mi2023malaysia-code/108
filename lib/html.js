const ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(parseInt(num, 10)))
    .replace(/&([a-z0-9#]+);/gi, (_, entity) => ENTITY_MAP[entity.toLowerCase()] || `&${entity};`);
}

function stripHtml(html) {
  const source = String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const withBreaks = source
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/th|\/section|\/article|\/header|\/footer|\/ul|\/ol|\/nav|\/main)[^>]*>/gi, '\n')
    .replace(/<(p|div|li|h[1-6]|tr|td|th|section|article|header|footer|ul|ol|nav|main)[^>]*>/gi, '\n');

  return decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ' '))
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function collapseWhitespace(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function normalizeForMatch(text) {
  return collapseWhitespace(decodeHtmlEntities(text))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractTagTexts(html, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const results = [];
  let match;
  while ((match = re.exec(html))) {
    const text = collapseWhitespace(stripHtml(match[1]));
    if (text) {
      results.push(text);
    }
  }
  return results;
}

function extractMetaContent(html, key, attr = 'property') {
  const pattern = new RegExp(`<meta\\b[^>]*${attr}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*content=["']([^"']+)["'][^>]*>`, 'i');
  const match = html.match(pattern);
  if (match && match[1]) {
    return collapseWhitespace(decodeHtmlEntities(match[1]));
  }

  const reverse = new RegExp(`<meta\\b[^>]*content=["']([^"']+)["'][^>]*${attr}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'i');
  const reverseMatch = html.match(reverse);
  if (reverseMatch && reverseMatch[1]) {
    return collapseWhitespace(decodeHtmlEntities(reverseMatch[1]));
  }

  return '';
}

function extractAttribute(html, tagName, attributeName) {
  const pattern = new RegExp(`<${tagName}\\b[^>]*${attributeName}=["']([^"']+)["'][^>]*>`, 'i');
  const match = html.match(pattern);
  return match && match[1] ? decodeHtmlEntities(match[1]) : '';
}

module.exports = {
  collapseWhitespace,
  decodeHtmlEntities,
  extractAttribute,
  extractMetaContent,
  extractTagTexts,
  normalizeForMatch,
  stripHtml,
};
