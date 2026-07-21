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
            resolve(JSON.parse(text));
          } catch (error) {
            reject(error);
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
  const response = await fetchJson('https://www.nationaltrainingweek.gov.my/api/api/v1/courses_list_by_category', { provider: 'jobseekers' });
  const rows = response?.data?.data || [];
  const skillAreas = [...new Set(rows.map((row) => row.skillAreas).filter(Boolean))].sort();
  const trainingTypes = [...new Set(rows.map((row) => row.trainingType).filter(Boolean))].sort();
  const trainingModes = [...new Set(rows.map((row) => row.trainingMode).filter(Boolean))].sort();
  console.log('SKILL_AREAS');
  console.log(skillAreas.join('\n'));
  console.log('TRAINING_TYPES');
  console.log(trainingTypes.join('\n'));
  console.log('TRAINING_MODES');
  console.log(trainingModes.join('\n'));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
