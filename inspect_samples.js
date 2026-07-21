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

function pick(row) {
  return {
    id: row.id,
    name: row.name,
    trainingType: row.trainingType,
    skillAreas: row.skillAreas,
    trainingMode: row.trainingMode,
    trainingHours: row.trainingHours,
    trainingFee: row.trainingFee,
    applicants: row.applicants,
    sessions: row.courseSessions?.map((session) => ({
      id: session.id,
      duration: session.duration,
      participant: session.participant,
      courseState: session.courseState,
      courseCity: session.courseCity,
    })),
  };
}

async function main() {
  const response = await fetchJson('https://www.nationaltrainingweek.gov.my/api/api/v1/courses_list_by_category', { provider: 'jobseekers' });
  const rows = response?.data?.data || [];
  const titles = [
    'Pengenalan DCS (Distributed Control System)',
    'KURSUS CANVA FOR BUSINESS',
    'KURSUS BUSINESS PROMOTION USING AI (ASAS PENGHASILAN KUIH MUIH TRADISIONAL)',
    'PENGHASILAN VIDEO AI MENGGUNAKAN MENGGUNAKAN GOOGLE FLOW',
    'KURSUS JAWATANKUASA HALAL DALAMAN',
    'KURSUS KESEDARAN HALAL',
    'Document Filing, Cloud Filing & Retrieval Efficiency Training 2026',
    'Why Linux?',
    'Why Git & GitHub?',
    'Why Cloud?',
    'Why Docker?',
    'Why Infrastructure as Code?',
    'Penciptaan Kandungan dengan AI untuk Kerja: Hasilkan Poster dan Video dengan Lebih Pantas',
    'AI Vibe Coding for Work: Make Everyday Tasks Easier',
    'Marketing & Trade Administration Training 2026',
    'Penceritaan Digital dalam Era AI untuk Pendidik (Digital Storytelling in the AI Era for Educators)',
  ];
  for (const title of titles) {
    const row = rows.find((item) => item.name === title);
    console.log(JSON.stringify(pick(row || {}), null, 2));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
