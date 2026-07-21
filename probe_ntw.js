const https = require('https');

function fetchJson(url, body) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = https.request(
      url,
      {
        method: 'POST',
        rejectUnauthorized: false,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        let text = '';
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () => {
          try {
            resolve({
              statusCode: response.statusCode || 0,
              body: text ? JSON.parse(text) : null,
              rawText: text,
            });
          } catch (error) {
            reject(new Error(`Failed to parse JSON response: ${error.message}`));
          }
        });
      }
    );

    request.on('error', reject);
    request.write(payload);
    request.end();
  });
}

async function main() {
  const url = 'https://www.nationaltrainingweek.gov.my/api/api/v1/courses_list_by_category';
  const response = await fetchJson(url, { provider: 'jobseekers' });
  console.log('STATUS', response.statusCode);
  console.log('TOP_KEYS', Object.keys(response.body || {}));
  const data = response.body?.data;
  console.log('DATA_KEYS', data ? Object.keys(data) : []);
  const rows = Array.isArray(data?.data) ? data.data : [];
  console.log('ROWS', rows.length);
  console.log('SAMPLE_KEYS', rows[0] ? Object.keys(rows[0]) : []);
  console.log('FIRST', rows[0] ? JSON.stringify(rows[0], null, 2).slice(0, 2000) : '');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
