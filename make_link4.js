const fs = require('fs');
const https = require('https');
const path = require('path');

const WORKSPACE = __dirname;
const LIST_URL = 'https://www.nationaltrainingweek.gov.my/api/api/v1/courses_list_by_category';
const DETAIL_URL = 'https://www.nationaltrainingweek.gov.my/api/api/v1/homeCourseShow';
const OUTPUT_CSV = path.join(WORKSPACE, 'link4.csv');
const LOG_FILE = path.join(WORKSPACE, '109c.log');
const AGENT = new https.Agent({
  keepAlive: true,
  maxSockets: 24,
  maxFreeSockets: 24,
});

function requestJson(url, body) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: 'POST',
        rejectUnauthorized: false,
        agent: AGENT,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          try {
            resolve({
              statusCode: res.statusCode || 0,
              body: text ? JSON.parse(text) : null,
              rawText: text,
            });
          } catch (error) {
            reject(new Error(`Failed to parse JSON response: ${error.message}`));
          }
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.setTimeout(60000);
    req.write(payload);
    req.end();
  });
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ');
}

function escapeCsv(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsv(rows, headers) {
  const lines = [headers.map(escapeCsv).join(',')];
  for (const row of rows) {
    lines.push(headers.map((header) => escapeCsv(row[header] ?? '')).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function translateAudience(type) {
  switch (String(type || '').toLowerCase()) {
    case 'adult':
      return 'Dewasa / Pelajar Universiti';
    case 'graduates':
      return 'Graduan';
    case 'kids':
      return 'Kanak-kanak Pra-Sekolah';
    case 'professionals':
      return 'Profesional';
    case 'seniors':
      return 'Warga Emas';
    case 'teenagers':
      return 'Remaja';
    default:
      return normalizeText(type);
  }
}

function translateMode(mode) {
  switch (normalizeText(mode)) {
    case 'Classroom':
      return 'Bilik darjah';
    case 'ROT_Virtual_Training':
      return 'Latihan Dalam Talian';
    case 'e-Learning':
      return 'e-Pembelajaran';
    case 'Blended / Hybrid':
      return 'Pembelajaran Teradun/ Hibrid';
    case 'Coaching':
      return 'Kejurulatihan';
    default:
      return normalizeText(mode);
  }
}

function formatDuration(detail) {
  const session = detail?.courseSessions?.[0];
  const hours = Number(session?.duration);
  return Number.isFinite(hours) && hours > 0 ? `${hours} Jam` : '';
}

function formatSlots(detail, fallbackRow) {
  const participant = Number(detail?.participant ?? fallbackRow?.participant ?? 0);
  const applicants = Number(detail?.applicants ?? fallbackRow?.applicants ?? 0);
  const remaining = Math.max(participant - applicants, 0);
  return `${remaining} Tempat Tersedia`;
}

function toOutputRow(detail, fallbackRow, cardNo) {
  const courseId = detail?.id ?? fallbackRow?.id ?? '';
  const title = normalizeText(detail?.courseName || fallbackRow?.name || '');
  return {
    title,
    card_no: String(cardNo),
    category: normalizeText(detail?.skillAreasMy || fallbackRow?.skillAreasMy || fallbackRow?.skillAreas || ''),
    provider: normalizeText(detail?.trainingProvider || fallbackRow?.trainingProvider || ''),
    audience: translateAudience(detail?.trainingType || fallbackRow?.trainingType || ''),
    duration: formatDuration(detail || fallbackRow),
    slots: formatSlots(detail, fallbackRow),
    mode: translateMode(detail?.trainingMode || fallbackRow?.trainingMode || ''),
    price: 'PERCUMA',
    url: courseId ? `https://www.nationaltrainingweek.gov.my/courseDetails?courseId=${courseId}` : '',
  };
}

async function fetchDetail(courseId) {
  const response = await requestJson(DETAIL_URL, { provider: 'jobseekers', id: courseId });
  const detail = response?.body?.data?.data?.courses?.[0];
  if (!detail) {
    throw new Error(`No course detail found for ${courseId}`);
  }
  return detail;
}

async function fetchDetailWithRetry(courseId, retries = 2) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fetchDetail(courseId);
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

async function mapPool(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.max(1, limit) }, async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        break;
      }
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  const listResponse = await requestJson(LIST_URL, { provider: 'jobseekers' });
  if (listResponse.statusCode !== 200) {
    throw new Error(`List API failed with status ${listResponse.statusCode}`);
  }
  const rawRows = listResponse?.body?.data?.data || [];
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new Error('List API returned no courses.');
  }

  const uniqueRows = [];
  const seenIds = new Set();
  for (const row of rawRows) {
    const id = Number(row?.id);
    if (!id || seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    uniqueRows.push(row);
  }

  console.log(`Fetched ${rawRows.length} raw courses; ${uniqueRows.length} unique ids.`);
  console.log('Fetching course details...');

  let completed = 0;
  const fullRows = await mapPool(uniqueRows, 10, async (row, index) => {
    let detail = null;
    try {
      detail = await fetchDetailWithRetry(row.id, 2);
    } catch (error) {
      detail = null;
    }

    const output = toOutputRow(detail, row, index + 1);
    completed += 1;
    if (completed % 100 === 0 || completed === uniqueRows.length) {
      console.log(`Processed ${completed}/${uniqueRows.length}`);
    }
    return output;
  });

  const headers = ['title', 'card_no', 'category', 'provider', 'audience', 'duration', 'slots', 'mode', 'price', 'url'];
  fs.writeFileSync(OUTPUT_CSV, toCsv(fullRows, headers), 'utf8');

  const logLines = [];
  logLines.push(`[${new Date().toISOString()}] full extract -> link4.csv`);
  logLines.push(`List API: ${LIST_URL}`);
  logLines.push(`Detail API: ${DETAIL_URL}`);
  logLines.push(`Rows: ${fullRows.length}`);
  for (const row of fullRows) {
    logLines.push(`- ${row.card_no} | ${row.title} => ${row.url} | ${row.slots}`);
  }
  fs.appendFileSync(LOG_FILE, `${logLines.join('\n')}\n\n`, 'utf8');

  AGENT.destroy();

  console.log(`Wrote ${fullRows.length} rows to ${OUTPUT_CSV}`);
  console.log(`Appended full conversion log to ${LOG_FILE}`);
}

main().catch((error) => {
  AGENT.destroy();
  console.error(error);
  process.exitCode = 1;
});
