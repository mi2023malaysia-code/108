# NTW Crawl Studio

Small self-contained web app for extracting course information from the NTW Malaysia portal.

## What it does

- Starts from a course list URL such as `https://www.nationaltrainingweek.gov.my/courselist`
- Discovers course detail links or embedded course IDs
- Extracts structured fields from each course page
- Exports the crawl as JSON or CSV

## Run locally

```bash
npm start
```

Then open:

```text
http://localhost:3000
```

## Test the parser

```bash
npm test
```

## Notes

- The crawler is server-side, so it avoids browser CORS issues.
- It uses lightweight HTML heuristics instead of external parsing packages.
- If the NTW portal changes markup, update the label lists and link discovery rules in `lib/crawler.js`.
