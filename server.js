const http = require('http');
const fs = require('fs');
const path = require('path');
const { crawlSite } = require('./lib/crawler');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

function send(res, statusCode, body, headers) {
  res.writeHead(statusCode, Object.assign({
    'Cache-Control': 'no-store',
  }, headers || {}));
  res.end(body);
}

function sendJson(res, statusCode, payload) {
  send(res, statusCode, JSON.stringify(payload, null, 2), {
    'Content-Type': 'application/json; charset=utf-8',
  });
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
      return 'application/javascript; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    default:
      return 'application/octet-stream';
  }
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    send(res, 403, 'Forbidden', { 'Content-Type': 'text/plain; charset=utf-8' });
    return true;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return false;
  }
  const body = fs.readFileSync(filePath);
  send(res, 200, body, { 'Content-Type': contentTypeFor(filePath) });
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const { pathname } = requestUrl;

    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, time: new Date().toISOString() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/crawl') {
      const raw = await readBody(req, 1024 * 1024);
      const body = raw ? JSON.parse(raw) : {};
      const startUrl = String(body.url || body.startUrl || '').trim();
      const maxListingPages = Math.max(1, Math.min(10, Number(body.maxListingPages || 3)));
      const maxCourses = Math.max(1, Math.min(100, Number(body.maxCourses || 25)));

      const result = await crawlSite(startUrl, { maxListingPages, maxCourses });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'GET') {
      const served = await serveStatic(req, res, pathname);
      if (served) {
        return;
      }
    }

    send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  } catch (error) {
    sendJson(res, 500, {
      error: error.message || String(error),
    });
  }
});

server.listen(PORT, () => {
  console.log(`NTW crawler running on http://localhost:${PORT}`);
});
