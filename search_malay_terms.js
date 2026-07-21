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
  const url = 'https://www.nationaltrainingweek.gov.my/js/app.f342c2a4.js';
  const text = await get(url);
  const terms = [
    'Dewasa / Pelajar Universiti',
    'Kanak-kanak Pra-Sekolah',
    'Profesional',
    'Latihan Dalam Talian',
    'Bilik darjah',
    'PERCUMA',
    'Pendidukan & Latihan',
    'Pemasaran & Jualan',
    'Komputer & Teknologi Maklumat',
    'Seni Bina Awan',
    'Makanan & Minuman',
  ];
  for (const term of terms) {
    const index = text.indexOf(term);
    console.log(`TERM=${term} INDEX=${index}`);
    if (index !== -1) {
      const start = Math.max(0, index - 220);
      const end = Math.min(text.length, index + term.length + 500);
      console.log(text.slice(start, end));
      console.log('---');
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
