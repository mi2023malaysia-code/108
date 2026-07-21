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
  const baseUrl = 'https://www.nationaltrainingweek.gov.my';
  const html = await get(`${baseUrl}/courselist`);
  const scripts = [...html.matchAll(/<script\b[^>]*src="([^"]+)"/gi)].map((match) => new URL(match[1], baseUrl).toString());
  const firstParty = scripts.filter((src) => src.startsWith(`${baseUrl}/js/`));
  const terms = ['searchCoursesForDashboard(', '.searchCoursesForDashboard(', 'getCoursesById(', '.getCoursesById(', 'getCourseDetails(', '.getCourseDetails(', 'homeCourseShow', 'courses_list_by_category', 'courseDetails?courseId=', 'participant', 'applicants', 'skillAreasMy'];

  for (const scriptUrl of firstParty) {
    const text = await get(scriptUrl);
    let matched = false;
    for (const term of terms) {
      let index = text.indexOf(term);
      while (index !== -1) {
        if (!matched) {
          console.log(`SCRIPT=${scriptUrl}`);
          matched = true;
        }
        console.log(`TERM=${term} INDEX=${index}`);
        const start = Math.max(0, index - 220);
        const end = Math.min(text.length, index + term.length + 500);
        console.log(text.slice(start, end));
        console.log('---');
        index = text.indexOf(term, index + term.length);
      }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
