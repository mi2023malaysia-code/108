const fs = require('fs');
const https = require('https');
const path = require('path');

const WORKSPACE = __dirname;
const LIST_URL = 'https://www.nationaltrainingweek.gov.my/api/api/v1/homeCourseCount';
const OUTPUT_CSV = path.join(WORKSPACE, 'link3.csv');
const LOG_FILE = path.join(WORKSPACE, '109c.log');
const AGENT = new https.Agent({
  keepAlive: true,
  maxSockets: 16,
  maxFreeSockets: 16,
});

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
          Origin: 'https://www.nationaltrainingweek.gov.my',
          Referer: 'https://www.nationaltrainingweek.gov.my/courseSearch',
          'X-Requested-With': 'XMLHttpRequest',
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
  const normalized = normalizeText(mode);
  switch (normalized) {
    case 'Classroom':
      return 'Bilik darjah';
    case 'ROT_Virtual_Training':
      return 'Latihan Dalam Talian';
    case 'e-Learning':
      return 'e-Pembelajaran';
    case 'Blended / Hybrid':
    case 'Blended/Hybrid':
      return 'Pembelajaran Teradun/ Hibrid';
    case 'Coaching':
      return 'Kejurulatihan';
    case 'Online Training':
      return 'Latihan Dalam Talian';
    default:
      return normalized;
  }
}

function formatDuration(row) {
  const hours = Number(row?.courseSessions?.[0]?.duration);
  return Number.isFinite(hours) ? `${hours} Jam` : '';
}

function formatSlots(row) {
  const participant = Number(row?.participant ?? 0);
  const appliedCount = Number(row?.appliedCount ?? 0);
  if (participant > 0) {
    return `${Math.max(participant - appliedCount, 0)} Tempat Tersedia`;
  }
  return 'Tersedia Tanpa Had';
}

function toOutputRow(row, cardNo) {
  const id = row?.id ?? '';
  return {
    title: normalizeText(row?.name),
    card_no: String(cardNo),
    category: normalizeText(row?.skillAreasMy || row?.skillAreas),
    provider: normalizeText(row?.trainingProvider),
    audience: translateAudience(row?.trainingType),
    duration: formatDuration(row),
    slots: formatSlots(row),
    mode: translateMode(row?.trainingMode),
    price: 'PERCUMA',
    url: id ? `https://www.nationaltrainingweek.gov.my/courseDetails?courseId=${id}` : '',
  };
}

function listBody(page) {
  return {
    provider: 'jobseekers',
    sortBy: '',
    skillArea: '',
    search: '',
    page,
    level: '1',
    startDate: '',
    toDate: '',
    coursetype: '',
    pillar: '',
  };
}

async function fetchPage(page, retries = 2) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await requestJson(LIST_URL, listBody(page));
      if (response.statusCode !== 200) {
        throw new Error(`Page ${page} failed with status ${response.statusCode}`);
      }
      const courses = response?.body?.data?.data?.courses;
      const rows = Array.isArray(courses?.data) ? courses.data : [];
      if (!courses || rows.length === 0) {
        throw new Error(`Page ${page} returned no rows`);
      }
      return {
        page,
        courses,
        rows,
      };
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
  const first = await fetchPage(1);
  const lastPage = Number(first.courses?.lastPage || 1);
  const total = Number(first.courses?.total || first.rows.length);

  console.log(`Fetched page 1 of ${lastPage}; total courses reported: ${total}`);

  const pageNumbers = Array.from({ length: Math.max(0, lastPage - 1) }, (_, index) => index + 2);
  const remaining = await mapPool(pageNumbers, 6, async (pageNumber) => fetchPage(pageNumber));

  const allPages = [first, ...remaining].sort((a, b) => a.page - b.page);
  const seen = new Set();
  const rawRows = [];

  for (const page of allPages) {
    for (const row of page.rows) {
      const id = Number(row?.id);
      if (id && seen.has(id)) {
        continue;
      }
      if (id) {
        seen.add(id);
      }
      rawRows.push({ ...row, __page: page.page });
    }
    console.log(`Collected page ${page.page}/${lastPage} (${page.rows.length} rows)`);
  }

  const outputRows = rawRows.map((row, index) => toOutputRow(row, index + 1));
  const headers = ['title', 'card_no', 'category', 'provider', 'audience', 'duration', 'slots', 'mode', 'price', 'url'];
  fs.writeFileSync(OUTPUT_CSV, toCsv(outputRows, headers), 'utf8');

  const logLines = [];
  logLines.push(`[${new Date().toISOString()}] full extract -> link3.csv`);
  logLines.push(`Endpoint: ${LIST_URL}`);
  logLines.push(`Pages: ${lastPage}`);
  logLines.push(`Rows: ${outputRows.length}`);
  for (const row of outputRows) {
    logLines.push(`- ${row.card_no} | ${row.title} => ${row.url} | ${row.slots}`);
  }
  fs.appendFileSync(LOG_FILE, `${logLines.join('\n')}\n\n`, 'utf8');

  AGENT.destroy();

  console.log(`Wrote ${outputRows.length} rows to ${OUTPUT_CSV}`);
  console.log(`Appended full conversion log to ${LOG_FILE}`);
}

main().catch((error) => {
  AGENT.destroy();
  console.error(error);
  process.exitCode = 1;
});
