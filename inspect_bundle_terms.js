const https = require('https');

function get(url) {
  return new Promise((resolve, reject) => {
    const request = https.request(
      url,
      {
        method: 'GET',
        rejectUnauthorized: false,
        headers: {
          'User-Agent': 'Mozilla/5.0',
        },
      },
      (response) => {
        let text = '';
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () => resolve(text));
      }
    );
    request.on('error', reject);
    request.end();
  });
}

async function main() {
  const url = 'https://www.nationaltrainingweek.gov.my/js/chunk-37d8a909.js';
  const text = await get(url);
  const terms = ['applicants', 'trainingFee', 'trainingMode', 'trainingType', 'skillAreas', 'courseSessions', 'slots', 'PERCUMA', 'FREE', 'courseAvailability', 'courseFee', 'courseTitle', 'courseProvider', 'courseDuration'];
  for (const term of terms) {
    const index = text.indexOf(term);
    console.log(`TERM=${term} INDEX=${index}`);
    if (index !== -1) {
      const start = Math.max(0, index - 250);
      const end = Math.min(text.length, index + term.length + 600);
      console.log(text.slice(start, end));
      console.log('---');
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
