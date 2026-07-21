const form = document.getElementById('crawl-form');
const urlInput = document.getElementById('url');
const maxListingPagesInput = document.getElementById('maxListingPages');
const maxCoursesInput = document.getElementById('maxCourses');
const statusEl = document.getElementById('status');
const summaryEl = document.getElementById('summary');
const warningsEl = document.getElementById('warnings');
const cardsEl = document.getElementById('cards');
const rawEl = document.getElementById('raw');
const crawlBtn = document.getElementById('crawl-btn');
const downloadJsonBtn = document.getElementById('download-json');
const downloadCsvBtn = document.getElementById('download-csv');

let latestPayload = null;

function setLoading(isLoading) {
  crawlBtn.disabled = isLoading;
  urlInput.disabled = isLoading;
  maxListingPagesInput.disabled = isLoading;
  maxCoursesInput.disabled = isLoading;
  crawlBtn.innerHTML = isLoading ? '<span class="spinner"></span> Crawling...' : 'Run crawl';
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderSummary(payload) {
  const items = [
    { label: 'Detail pages', value: payload.results.length },
    { label: 'Visited pages', value: payload.fetchedPages.length },
    { label: 'Warnings', value: payload.warnings.length },
    { label: 'Duration', value: `${Math.max(0, payload.durationMs || 0)} ms` },
  ];
  summaryEl.innerHTML = items
    .map(
      (item) => `
        <div class="summary-item">
          <span>${escapeHtml(item.label)}</span>
          <strong>${escapeHtml(item.value)}</strong>
        </div>
      `
    )
    .join('');
}

function renderWarnings(payload) {
  if (!payload.warnings || payload.warnings.length === 0) {
    warningsEl.innerHTML = '';
    return;
  }
  warningsEl.innerHTML = payload.warnings
    .map((warning) => `<div class="warning">${escapeHtml(warning)}</div>`)
    .join('');
}

function renderCards(payload) {
  if (!payload.results || payload.results.length === 0) {
    cardsEl.innerHTML = '<div class="empty-state">No course records were extracted. Try a different listing page or increase the listing page limit.</div>';
    return;
  }

  cardsEl.innerHTML = payload.results
    .map((item, index) => {
      const fee = item.fee ? `<span class="pill">${escapeHtml(item.fee)}</span>` : '';
      const availability = item.availability ? `<span class="pill warn">${escapeHtml(item.availability)}</span>` : '';
      const courseType = item.details?.courseType ? `<span class="pill soft">${escapeHtml(item.details.courseType)}</span>` : '';
      const provider = item.details?.courseProvider ? `<div><strong>Provider:</strong> ${escapeHtml(item.details.courseProvider)}</div>` : '';
      const skillArea = item.details?.skillArea ? `<div><strong>Skill area:</strong> ${escapeHtml(item.details.skillArea)}</div>` : '';
      const methodology = item.details?.trainingMethodology ? `<div><strong>Method:</strong> ${escapeHtml(item.details.trainingMethodology)}</div>` : '';
      const contactName = item.contact?.picName ? `<div><strong>Contact:</strong> ${escapeHtml(item.contact.picName)}</div>` : '';
      const phone = item.contact?.contactNumber ? `<div><strong>Phone:</strong> ${escapeHtml(item.contact.contactNumber)}</div>` : '';
      const email = item.contact?.email ? `<div><strong>Email:</strong> ${escapeHtml(item.contact.email)}</div>` : '';
      const content = item.courseContent ? `<p>${escapeHtml(item.courseContent)}</p>` : '<p class="muted">No course content text was extracted.</p>';
      const summary = item.courseSummary ? `<p>${escapeHtml(item.courseSummary)}</p>` : '';
      const title = item.title || `Course ${item.id || index + 1}`;
      return `
        <article class="course-card" style="animation-delay:${Math.min(index * 60, 420)}ms">
          <div class="course-top">
            <div>
              <h3 class="course-title">${escapeHtml(title)}</h3>
              <div class="pill-row">${fee}${availability}${courseType}</div>
            </div>
            ${item.id ? `<span class="pill soft">#${escapeHtml(item.id)}</span>` : ''}
          </div>
          <div class="course-meta">
            <a class="course-link" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">${escapeHtml(item.url)}</a>
            ${provider}
            ${skillArea}
            ${methodology}
            ${contactName}
            ${phone}
            ${email}
          </div>
          <div class="course-section">
            <h3>Course content</h3>
            ${content}
          </div>
          ${summary ? `<div class="course-section"><h3>Course summary</h3>${summary}</div>` : ''}
          <details class="course-section">
            <summary>Raw record</summary>
            <pre>${escapeHtml(JSON.stringify(item, null, 2))}</pre>
          </details>
        </article>
      `;
    })
    .join('');
}

function renderPayload(payload) {
  latestPayload = payload;
  rawEl.textContent = JSON.stringify(payload, null, 2);
  downloadJsonBtn.disabled = false;
  downloadCsvBtn.disabled = !payload.results || payload.results.length === 0;
  renderSummary(payload);
  renderWarnings(payload);
  renderCards(payload);
  statusEl.textContent = `Crawl finished in ${payload.durationMs} ms.`;
}

function toCsv(rows) {
  const headers = [
    'id',
    'title',
    'url',
    'fee',
    'availability',
    'courseContent',
    'courseSummary',
    'trainingMethodology',
    'skillArea',
    'courseProvider',
    'courseType',
    'picName',
    'contactNumber',
    'email',
  ];

  const escapeCsv = (value) => {
    const stringValue = value == null ? '' : String(value);
    if (/[",\n]/.test(stringValue)) {
      return `"${stringValue.replace(/"/g, '""')}"`;
    }
    return stringValue;
  };

  const lines = [headers.join(',')];
  rows.forEach((row) => {
    lines.push(
      headers
        .map((header) => {
          if (header === 'trainingMethodology') return escapeCsv(row.details?.trainingMethodology || '');
          if (header === 'skillArea') return escapeCsv(row.details?.skillArea || '');
          if (header === 'courseProvider') return escapeCsv(row.details?.courseProvider || '');
          if (header === 'courseType') return escapeCsv(row.details?.courseType || '');
          if (header === 'picName') return escapeCsv(row.contact?.picName || '');
          if (header === 'contactNumber') return escapeCsv(row.contact?.contactNumber || '');
          if (header === 'email') return escapeCsv(row.contact?.email || '');
          return escapeCsv(row[header] || '');
        })
        .join(',')
    );
  });

  return lines.join('\n');
}

function download(filename, text, mimeType) {
  const blob = new Blob([text], { type: mimeType });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  setLoading(true);
  statusEl.textContent = 'Crawling the NTW portal...';
  warningsEl.innerHTML = '';
  summaryEl.innerHTML = '';
  cardsEl.innerHTML = '';
  rawEl.textContent = '';
  downloadJsonBtn.disabled = true;
  downloadCsvBtn.disabled = true;

  try {
    const response = await fetch('/api/crawl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: urlInput.value.trim(),
        maxListingPages: Number(maxListingPagesInput.value || 3),
        maxCourses: Number(maxCoursesInput.value || 25),
      }),
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || 'Crawl failed');
    }
    renderPayload(payload);
  } catch (error) {
    statusEl.textContent = `Crawl failed: ${error.message || error}`;
    warningsEl.innerHTML = `<div class="warning">${escapeHtml(error.message || error)}</div>`;
  } finally {
    setLoading(false);
  }
});

downloadJsonBtn.addEventListener('click', () => {
  if (!latestPayload) return;
  download('ntw-crawl-results.json', JSON.stringify(latestPayload, null, 2), 'application/json');
});

downloadCsvBtn.addEventListener('click', () => {
  if (!latestPayload || !latestPayload.results) return;
  download('ntw-crawl-results.csv', toCsv(latestPayload.results), 'text/csv');
});

statusEl.textContent = 'Ready to crawl the NTW course list.';
