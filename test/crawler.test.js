const assert = require('assert');
const http = require('http');
const {
  crawlSite,
  extractCourseIdsFromHtml,
  extractLinks,
  parseDetailPage,
} = require('../lib/crawler');

const sampleListingHtml = `
  <html>
    <body>
      <a href="/courseDetails?courseId=30449">Course A</a>
      <script>
        window.__STATE__ = { items: [{ courseId: 12345, title: "Hidden course" }] };
      </script>
    </body>
  </html>
`;

const sampleDetailHtml = `
  <html>
    <head>
      <title>Warehouse Safety Basics | NTW Malaysia</title>
    </head>
    <body>
      <h1>Warehouse Safety Basics</h1>
      <div>FREE RM 1,300.00</div>
      <div>NO SLOTS AVAILABLE</div>
      <h2>Course Content</h2>
      <div>No Content</div>
      <h2>Course Summary</h2>
      <div>Intro to safe warehouse handling.</div>
      <h2>Course Details</h2>
      <div>Training Methodology :</div>
      <div>Online</div>
      <div>Skill Area :</div>
      <div>Safety</div>
      <div>Course Provider :</div>
      <div>NTW Academy</div>
      <div>Course Type :</div>
      <div>Open To All</div>
      <h2>Contact</h2>
      <div>PIC Name :</div>
      <div>Lee</div>
      <div>Contact Number :</div>
      <div>+60 12-345 6789</div>
      <div>Email :</div>
      <div>lee@example.com</div>
    </body>
  </html>
`;

const links = extractLinks(sampleListingHtml, 'https://www.nationaltrainingweek.gov.my/courselist');
assert.ok(links.some((link) => link.href.includes('courseDetails?courseId=30449')));

const ids = extractCourseIdsFromHtml(sampleListingHtml);
assert.ok(ids.includes('30449'));
assert.ok(ids.includes('12345'));

const parsed = parseDetailPage(sampleDetailHtml, 'https://www.nationaltrainingweek.gov.my/courseDetails?courseId=30449');
assert.strictEqual(parsed.id, '30449');
assert.strictEqual(parsed.title, 'Warehouse Safety Basics');
assert.strictEqual(parsed.fee, 'FREE RM 1,300.00');
assert.strictEqual(parsed.availability, 'No slots available');
assert.strictEqual(parsed.courseContent, 'No Content');
assert.ok(parsed.courseSummary.includes('Intro to safe warehouse handling.'));
assert.strictEqual(parsed.details.trainingMethodology, 'Online');
assert.strictEqual(parsed.details.skillArea, 'Safety');
assert.strictEqual(parsed.details.courseProvider, 'NTW Academy');
assert.strictEqual(parsed.details.courseType, 'Open To All');
assert.strictEqual(parsed.contact.picName, 'Lee');
assert.strictEqual(parsed.contact.contactNumber, '+60 12-345 6789');
assert.strictEqual(parsed.contact.email, 'lee@example.com');

async function runCrawlIntegrationTest() {
  const server = http.createServer((req, res) => {
    if (req.url === '/courselist') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <html>
          <body>
            <a href="/courseDetails?courseId=9001">First course</a>
            <script>window.state = { courseId: 9002 };</script>
          </body>
        </html>
      `);
      return;
    }

    if (req.url === '/courseDetails?courseId=9001') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <html>
          <body>
            <h1>First course</h1>
            <div>FREE RM 0.00</div>
            <div>Course Type :</div>
            <div>Open To All</div>
          </body>
        </html>
      `);
      return;
    }

    if (req.url === '/courseDetails?courseId=9002') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <html>
          <body>
            <h1>Second course</h1>
            <div>PERCUMA RM 0.00</div>
            <div>Course Type :</div>
            <div>Terbuka</div>
          </body>
        </html>
      `);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const crawl = await crawlSite(`http://127.0.0.1:${port}/courselist`, {
      maxListingPages: 1,
      maxCourses: 10,
    });
    assert.strictEqual(crawl.results.length, 2);
    assert.ok(crawl.results.some((item) => item.title === 'First course'));
    assert.ok(crawl.results.some((item) => item.title === 'Second course'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  await runCrawlIntegrationTest();
  console.log('Crawler tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
