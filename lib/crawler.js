const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');
const {
  collapseWhitespace,
  decodeHtmlEntities,
  extractAttribute,
  extractMetaContent,
  extractTagTexts,
  normalizeForMatch,
  stripHtml,
} = require('./html');

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const SECTION_BOUNDARIES = new Set([
  normalizeForMatch('Course Content'),
  normalizeForMatch('Kandungan Kursus'),
  normalizeForMatch('Course Summary'),
  normalizeForMatch('Ringkasan Kursus'),
  normalizeForMatch('Course Details'),
  normalizeForMatch('Perincian Kursus'),
  normalizeForMatch('Contact'),
  normalizeForMatch('Hubungi'),
  normalizeForMatch('Related Courses'),
  normalizeForMatch('Kursus yang Berkaitan'),
  normalizeForMatch('Register Now'),
  normalizeForMatch('Daftar Sekarang'),
  normalizeForMatch('View Courses'),
  normalizeForMatch('Lihat Kursus'),
]);

const LABELS = {
  trainingMethodology: ['Training Methodology', 'Mod Latihan'],
  skillArea: ['Skill Area', 'Bidang Kemahiran'],
  courseProvider: ['Course Provider', 'Penyedia Kursus'],
  courseType: ['Course Type', 'Jenis Kursus'],
  picName: ['PIC Name', 'Nama Penyelia'],
  contactNumber: ['Contact Number', 'Nombor Telefon'],
  email: ['Email', 'E-mel', 'Emel'],
};

function isFetchAvailable() {
  return typeof fetch === 'function';
}

function normalizeHostname(hostname) {
  return String(hostname || '').toLowerCase().replace(/^www\./, '');
}

function sameSite(a, b) {
  try {
    return normalizeHostname(new URL(a).hostname) === normalizeHostname(new URL(b).hostname);
  } catch (error) {
    return false;
  }
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (error) {
    return false;
  }
}

function normalizeUrl(baseUrl, href) {
  if (!href) {
    return '';
  }
  const cleaned = String(href).trim();
  if (!cleaned || cleaned.startsWith('#') || cleaned.startsWith('javascript:') || cleaned.startsWith('mailto:') || cleaned.startsWith('tel:')) {
    return '';
  }
  try {
    return new URL(cleaned, baseUrl).toString();
  } catch (error) {
    return '';
  }
}

function looksLikeListingUrl(url) {
  const parsed = new URL(url);
  const target = `${parsed.pathname}${parsed.search}`.toLowerCase();
  return /courselist|course-list|course search|coursesearch/.test(target) || /pillarid=|page=|sort=|filter=/.test(target);
}

function looksLikeDetailUrl(url) {
  const parsed = new URL(url);
  const target = `${parsed.pathname}${parsed.search}`.toLowerCase();
  return /coursedetails|indicourse/.test(target) || /courseid=\d+/.test(target);
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeBasic(text) {
  return decodeHtmlEntities(String(text || '').replace(/\s+/g, ' ').trim());
}

function stripScriptsStyles(html) {
  return String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ');
}

function extractHtmlTitle(html) {
  const metaCandidates = [
    extractMetaContent(html, 'og:title'),
    extractMetaContent(html, 'twitter:title', 'name'),
    extractMetaContent(html, 'title', 'name'),
  ].filter(Boolean);
  const titleTag = extractTagTexts(html, 'title')[0];
  const headingTags = [
    ...extractTagTexts(html, 'h1'),
    ...extractTagTexts(html, 'h2'),
    ...extractTagTexts(html, 'h3'),
  ];

  const candidates = [
    ...metaCandidates,
    titleTag,
    ...headingTags,
  ];

  for (const candidate of candidates) {
    const cleaned = cleanTitleCandidate(candidate);
    if (cleaned) {
      return cleaned;
    }
  }

  return '';
}

function cleanTitleCandidate(text) {
  const cleaned = collapseWhitespace(decodeHtmlEntities(text))
    .replace(/\s*[-|]\s*NTW Malaysia$/i, '')
    .replace(/\s*[-|]\s*National Training Week.*$/i, '')
    .trim();
  if (!cleaned) {
    return '';
  }
  const normalized = normalizeForMatch(cleaned);
  if (
    !normalized ||
    normalized === 'ntw malaysia' ||
    normalized === 'national training week' ||
    normalized === 'course details' ||
    normalized === 'course list' ||
    normalized === 'course search' ||
    normalized === 'all courses' ||
    normalized === 'semua kursus'
  ) {
    return '';
  }
  return cleaned;
}

function htmlToLines(html) {
  const text = stripHtml(stripScriptsStyles(html))
    .replace(/\r/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .split('\n')
    .map((line) => collapseWhitespace(line))
    .filter(Boolean);
  return text;
}

function matchesLabel(line, labels) {
  const normalized = normalizeForMatch(line);
  return labels.some((label) => {
    const expected = normalizeForMatch(label);
    return normalized === expected || normalized.startsWith(expected + ' ') || normalized.startsWith(expected);
  });
}

function matchesAnyKnownBoundary(line) {
  const normalized = normalizeForMatch(line);
  return SECTION_BOUNDARIES.has(normalized);
}

function extractValueAfterLabels(lines, labels) {
  for (let i = 0; i < lines.length; i += 1) {
    if (!matchesLabel(lines[i], labels)) {
      continue;
    }

    const valueParts = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const candidate = lines[j];
      if (!candidate) {
        continue;
      }
      if (matchesAnyKnownBoundary(candidate)) {
        break;
      }
      if (Object.values(LABELS).some((group) => matchesLabel(candidate, group))) {
        break;
      }
      valueParts.push(candidate);
      if (valueParts.length >= 3) {
        break;
      }
    }

    return valueParts.join(' ').trim();
  }

  return '';
}

function extractSection(lines, startLabels, endLabels) {
  let startIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (matchesLabel(lines[i], startLabels)) {
      startIndex = i;
      break;
    }
  }
  if (startIndex === -1) {
    return '';
  }

  const collected = [];
  for (let i = startIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) {
      continue;
    }
    if (matchesLabel(line, endLabels) || matchesAnyKnownBoundary(line) && i > startIndex + 1) {
      break;
    }
    collected.push(line);
  }

  return collected.join('\n').trim();
}

function firstPriceLikeLine(lines) {
  for (const line of lines) {
    if (/\b(?:FREE|PERCUMA)\b/i.test(line) || /\bRM\s?\d[\d.,]*/i.test(line)) {
      return line;
    }
  }
  return '';
}

function detectAvailability(text) {
  const normalized = normalizeForMatch(text);
  if (normalized.includes('no slots available') || normalized.includes('tiada slot tersedia') || normalized.includes('tiada slot')) {
    return 'No slots available';
  }
  if (normalized.includes('open to all') || normalized.includes('terbuka')) {
    return 'Open to all';
  }
  return '';
}

function extractCourseIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    const id = parsed.searchParams.get('courseId') || parsed.searchParams.get('courseid');
    return id || '';
  } catch (error) {
    return '';
  }
}

function extractCourseIdsFromHtml(html) {
  const ids = new Set();
  const regexes = [
    /courseId\s*["']?\s*[:=]\s*["']?(\d{1,10})["']?/gi,
    /course_id\s*["']?\s*[:=]\s*["']?(\d{1,10})["']?/gi,
    /courseID\s*["']?\s*[:=]\s*["']?(\d{1,10})["']?/gi,
    /courseDetails\?courseId=(\d{1,10})/gi,
    /indiCourse\?courseId=(\d{1,10})/gi,
  ];

  for (const regex of regexes) {
    let match;
    while ((match = regex.exec(html))) {
      ids.add(match[1]);
    }
  }

  return [...ids];
}

function extractLinks(html, baseUrl) {
  const links = [];
  const anchorRegex = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRegex.exec(html))) {
    const href = normalizeUrl(baseUrl, decodeHtmlEntities(match[1]));
    if (!href) {
      continue;
    }
    const text = collapseWhitespace(stripHtml(match[2]));
    links.push({ href, text });
  }
  return links;
}

function buildDetailUrl(originUrl, courseId, preferencePath) {
  const parsed = new URL(originUrl);
  const basePath = preferencePath || '/courseDetails';
  return new URL(`${basePath}?courseId=${encodeURIComponent(courseId)}`, `${parsed.protocol}//${parsed.host}`).toString();
}

function discoverCandidateUrls(html, pageUrl, preferencePath) {
  const candidates = new Set();
  const links = extractLinks(html, pageUrl);

  for (const link of links) {
    if (sameSite(link.href, pageUrl) && looksLikeDetailUrl(link.href)) {
      candidates.add(link.href);
    }
  }

  for (const id of extractCourseIdsFromHtml(html)) {
    candidates.add(buildDetailUrl(pageUrl, id, preferencePath));
  }

  return [...candidates];
}

async function fetchText(targetUrl, options) {
  const opts = Object.assign({ timeoutMs: 30000, maxRedirects: 5 }, options || {});
  if (isFetchAvailable()) {
    const response = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,ms;q=0.8',
      },
    });
    const text = await response.text();
    return {
      url: response.url || targetUrl,
      status: response.status,
      headers: response.headers,
      text,
    };
  }

  return fetchTextNode(targetUrl, opts, 0);
}

function fetchTextNode(targetUrl, options, redirectCount) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'http:' ? http : https;

    const request = client.request(
      parsed,
      {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,ms;q=0.8',
          'Accept-Encoding': 'identity',
        },
      },
      (response) => {
        const statusCode = response.statusCode || 0;
        const location = response.headers.location;

        if ([301, 302, 303, 307, 308].includes(statusCode) && location) {
          if (redirectCount >= options.maxRedirects) {
            reject(new Error(`Too many redirects for ${targetUrl}`));
            return;
          }
          const nextUrl = new URL(location, targetUrl).toString();
          resolve(fetchTextNode(nextUrl, options, redirectCount + 1));
          return;
        }

        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          let buffer = Buffer.concat(chunks);
          const encoding = String(response.headers['content-encoding'] || '').toLowerCase();
          try {
            if (encoding.includes('gzip')) {
              buffer = zlib.gunzipSync(buffer);
            } else if (encoding.includes('deflate')) {
              buffer = zlib.inflateSync(buffer);
            } else if (encoding.includes('br') && zlib.brotliDecompressSync) {
              buffer = zlib.brotliDecompressSync(buffer);
            }
          } catch (error) {
            reject(error);
            return;
          }

          resolve({
            url: targetUrl,
            status: statusCode,
            headers: response.headers,
            text: buffer.toString('utf8'),
          });
        });
      }
    );

    request.on('error', reject);
    request.setTimeout(options.timeoutMs, () => {
      request.destroy(new Error(`Request timed out after ${options.timeoutMs}ms`));
    });
    request.end();
  });
}

function parseDetailPage(html, pageUrl) {
  const lines = htmlToLines(html);
  const pageId = extractCourseIdFromUrl(pageUrl);
  const title = extractHtmlTitle(html) || (pageId ? `Course ${pageId}` : 'Untitled course');
  const fee = firstPriceLikeLine(lines);
  const availability = detectAvailability(lines.join(' '));

  const courseContent = extractSection(lines, ['Course Content', 'Kandungan Kursus'], ['Course Summary', 'Ringkasan Kursus', 'Course Details', 'Perincian Kursus', 'Contact', 'Hubungi', 'Related Courses', 'Kursus yang Berkaitan']);
  const courseSummary = extractSection(lines, ['Course Summary', 'Ringkasan Kursus'], ['Course Details', 'Perincian Kursus', 'Contact', 'Hubungi', 'Related Courses', 'Kursus yang Berkaitan']);

  const fields = {};
  for (const [key, labels] of Object.entries(LABELS)) {
    fields[key] = extractValueAfterLabels(lines, labels);
  }

  const result = {
    id: pageId || null,
    url: pageUrl,
    title,
    fee: fee || '',
    availability,
    courseContent,
    courseSummary,
    details: {
      trainingMethodology: fields.trainingMethodology || '',
      skillArea: fields.skillArea || '',
      courseProvider: fields.courseProvider || '',
      courseType: fields.courseType || '',
    },
    contact: {
      picName: fields.picName || '',
      contactNumber: fields.contactNumber || '',
      email: fields.email || '',
    },
    rawText: lines.join('\n'),
  };

  return result;
}

async function crawlSite(startUrl, options) {
  const settings = Object.assign(
    {
      maxListingPages: 3,
      maxCourses: 25,
    },
    options || {}
  );

  if (!startUrl || !isHttpUrl(startUrl)) {
    throw new Error('Please provide a valid http or https URL.');
  }

  const startedAt = Date.now();
  const result = {
    startUrl,
    canonicalStartUrl: '',
    fetchedPages: [],
    candidateDetailUrls: [],
    results: [],
    warnings: [],
    durationMs: 0,
  };

  const listingQueue = [startUrl];
  const visitedListings = new Set();
  const candidateDetails = new Set();
  let detailPathPreference = '/courseDetails';

  while (listingQueue.length > 0 && visitedListings.size < settings.maxListingPages) {
    const currentUrl = listingQueue.shift();
    if (visitedListings.has(currentUrl)) {
      continue;
    }
    visitedListings.add(currentUrl);

    const response = await fetchText(currentUrl);
    if (!result.canonicalStartUrl) {
      result.canonicalStartUrl = response.url || currentUrl;
      const parsed = new URL(result.canonicalStartUrl);
      detailPathPreference = /indicourse/i.test(parsed.pathname) ? '/indiCourse' : '/courseDetails';
    }
    result.fetchedPages.push({
      url: response.url || currentUrl,
      status: response.status,
      kind: 'listing',
    });

    const html = response.text || '';
    const links = extractLinks(html, response.url || currentUrl);

    for (const link of links) {
      if (!sameSite(link.href, currentUrl)) {
        continue;
      }
      if (looksLikeDetailUrl(link.href)) {
        candidateDetails.add(link.href);
        continue;
      }
      if (looksLikeListingUrl(link.href) && !visitedListings.has(link.href) && listingQueue.length < settings.maxListingPages) {
        listingQueue.push(link.href);
      }
    }

    for (const candidate of discoverCandidateUrls(html, response.url || currentUrl, detailPathPreference)) {
      candidateDetails.add(candidate);
    }
  }

  if (candidateDetails.size === 0) {
    result.warnings.push('No course detail links were discovered from the listing pages.');
  }

  const detailUrls = [...candidateDetails].slice(0, settings.maxCourses);
  result.candidateDetailUrls = detailUrls;

  for (const detailUrl of detailUrls) {
    try {
      const response = await fetchText(detailUrl);
      result.fetchedPages.push({
        url: response.url || detailUrl,
        status: response.status,
        kind: 'detail',
      });
      const parsed = parseDetailPage(response.text || '', response.url || detailUrl);
      result.results.push(parsed);
    } catch (error) {
      result.warnings.push(`Failed to fetch ${detailUrl}: ${error.message || error}`);
    }
  }

  if (result.results.length === 0) {
    result.warnings.push('No detail pages could be parsed. The portal may rely on client-side rendering or may require a different entry page.');
  }

  result.durationMs = Date.now() - startedAt;
  return result;
}

module.exports = {
  crawlSite,
  discoverCandidateUrls,
  extractCourseIdsFromHtml,
  extractHtmlTitle,
  extractLinks,
  extractSection,
  extractValueAfterLabels,
  fetchText,
  isHttpUrl,
  parseDetailPage,
  sameSite,
  normalizeUrl,
};
