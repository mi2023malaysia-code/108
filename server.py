from __future__ import annotations

import csv
import html
import time
from dataclasses import dataclass
from concurrent.futures import ThreadPoolExecutor, as_completed
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, HTTPServer
from json import dumps, loads
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urljoin, urlsplit
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent
INDEX_PATH = ROOT / "index.html"
LINK_CSV_PATH = ROOT / "link.csv"
HOST = "127.0.0.1"
PORT = 3000
DEFAULT_URL = "https://www.nationaltrainingweek.gov.my/courseList"
NTW_HOST_SUFFIX = "nationaltrainingweek.gov.my"
NTW_COURSE_LIST_API = "https://www.nationaltrainingweek.gov.my/api/api/v1/homeCourseCount"
REQUEST_TIMEOUT = 20
MAX_BYTES = 5 * 1024 * 1024
NTW_PAGE_MAX_WORKERS = 4
NTW_PAGE_RETRIES = 2
NTW_RETRY_DELAY = 0.6
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0.0.0 Safari/537.36"
)
CLICKABLE_TAGS = {"a", "area"}


@dataclass(frozen=True)
class LinkRecord:
    raw_url: str
    tag: str
    attribute: str


class LinkExtractor(HTMLParser):
    def __init__(self, page_url: str) -> None:
        super().__init__(convert_charrefs=True)
        self.page_url = page_url
        self.base_href = ""
        self.title_parts: list[str] = []
        self._in_title = False
        self._records: list[LinkRecord] = []

    @property
    def records(self) -> list[LinkRecord]:
        return self._records

    @property
    def title(self) -> str:
        return "".join(self.title_parts).strip()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {name.lower(): value for name, value in attrs if value is not None}
        tag_name = tag.lower()

        if tag_name == "title":
            self._in_title = True

        if tag_name == "base" and not self.base_href:
            base_href = attr_map.get("href")
            if base_href:
                self.base_href = base_href.strip()

        if tag_name in CLICKABLE_TAGS:
            href = attr_map.get("href")
            if href:
                self._add_candidate(href, tag_name, "href")

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title_parts.append(data)

    def _add_candidate(self, raw_value: str, tag: str, attribute: str) -> None:
        value = html.unescape(raw_value).strip()
        if not value or value.startswith("#"):
            return

        lowered = value.lower()
        if lowered.startswith(("javascript:", "data:")):
            return

        self._records.append(LinkRecord(raw_url=value, tag=tag, attribute=attribute))


def _write_links_csv(link_rows: list[dict]) -> None:
    with LINK_CSV_PATH.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=("url", "tag", "attribute"))
        writer.writeheader()
        for row in link_rows:
            writer.writerow({field: row.get(field, "") for field in writer.fieldnames})


def _decode_body(body: bytes, headers) -> str:
    charset = headers.get_content_charset() or "utf-8"
    try:
        return body.decode(charset, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


def _post_json(url: str, payload: dict) -> dict:
    request = Request(
        url,
        data=dumps(payload).encode("utf-8"),
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json",
        },
        method="POST",
    )

    with urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        body = response.read(MAX_BYTES + 1)
        if len(body) > MAX_BYTES:
            raise ValueError("The page data is too large to inspect safely.")
        text = _decode_body(body, response.headers)

    return loads(text)


def _post_json_with_retry(url: str, payload: dict, retries: int = NTW_PAGE_RETRIES) -> dict:
    last_error: Exception | None = None

    for attempt in range(retries + 1):
        try:
            return _post_json(url, payload)
        except HTTPError as exc:
            last_error = exc
            should_retry = exc.code >= 500 or exc.code in {408, 425, 429}
            if not should_retry or attempt >= retries:
                raise
        except URLError as exc:
            last_error = exc
            if attempt >= retries:
                raise

        time.sleep(NTW_RETRY_DELAY * (attempt + 1))

    if last_error is not None:
        raise last_error
    raise RuntimeError("NTW request retry loop ended unexpectedly.")


def _ntw_course_detail_url(page_url: str, course_id: int | str) -> str:
    parsed = urlsplit(page_url)
    route = "/platform/courseDetails" if "/platform/" in parsed.path else "/courseDetails"
    return urljoin(page_url, f"{route}?courseId={course_id}")


def _ntw_registration_url(page_url: str) -> str:
    parsed = urlsplit(page_url)
    route = "/platform/individualSignup" if "/platform/" in parsed.path else "/individualSignup"
    return urljoin(page_url, route)


def _is_ntw_course_list_url(page_url: str) -> bool:
    parsed = urlsplit(page_url)
    return parsed.netloc.endswith(NTW_HOST_SUFFIX) and parsed.path.rstrip("/").endswith("/courseList")


def _collect_clickable_links(
    parser: LinkExtractor, base_url: str
) -> tuple[int, list[dict], set[str]]:
    unique_links: list[dict] = []
    seen_links: set[str] = set()
    raw_count = 0

    for record in parser.records:
        resolved = urljoin(base_url, record.raw_url)
        if not urlsplit(resolved).scheme:
            continue
        raw_count += 1
        if resolved in seen_links:
            continue
        seen_links.add(resolved)
        unique_links.append(
            {
                "url": resolved,
                "tag": record.tag,
                "attribute": record.attribute,
            }
        )

    return raw_count, unique_links, seen_links


def _fetch_ntw_page_items(page_number: int, payload: dict) -> tuple[int, list[dict]]:
    page_payload = dict(payload)
    page_payload["page"] = page_number

    response = _post_json_with_retry(NTW_COURSE_LIST_API, page_payload)
    if response.get("statusCode") != 200:
        error_text = response.get("message") or response.get("Error") or "Unknown API error."
        raise ValueError(str(error_text))

    courses = response.get("data", {}).get("data", {}).get("courses", {})
    return page_number, courses.get("data") or []


def _fetch_ntw_course_list(page_url: str, page_title: str) -> dict:
    payload = {
        "provider": "jobseekers",
        "flag": "",
        "filter": "",
        "sort_by": "",
        "menu": "",
        "page": 1,
        "keyskill": "",
        "mode": "",
        "value": "",
        "location": "",
        "keyword": "",
        "fromDate": "",
        "toDate": "",
        "coursetype": "",
        "pillar": "",
        "training_provider": "",
        "is_satellite_event": 0,
    }

    first_response = _post_json(NTW_COURSE_LIST_API, payload)
    if first_response.get("statusCode") != 200:
        error_text = first_response.get("message") or first_response.get("Error") or "Unknown API error."
        raise ValueError(str(error_text))

    first_courses = first_response.get("data", {}).get("data", {}).get("courses", {})
    first_items = first_courses.get("data") or []
    total_count = int(first_courses.get("total") or len(first_items) or 0)
    page_size = len(first_items) or 12
    total_pages = max(1, (total_count + page_size - 1) // page_size) if total_count else 1

    page_results: dict[int, list[dict]] = {1: first_items}

    if total_pages > 1:
        max_workers = min(NTW_PAGE_MAX_WORKERS, total_pages - 1)
        failed_pages: list[int] = []
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = {}
            for page_number in range(2, total_pages + 1):
                futures[executor.submit(_fetch_ntw_page_items, page_number, payload)] = page_number

            for future in as_completed(futures):
                page_number = futures[future]
                try:
                    _, items = future.result()
                except Exception:
                    failed_pages.append(page_number)
                    continue
                page_results[page_number] = items

        for page_number in failed_pages:
            try:
                _, items = _fetch_ntw_page_items(page_number, payload)
            except Exception:
                page_results[page_number] = []
            else:
                page_results[page_number] = items

    unique_links: list[dict] = []
    seen_course_ids: set[str] = set()
    raw_count = 0

    for page_number in range(1, total_pages + 1):
        items = page_results.get(page_number, [])
        raw_count += len(items)
        for course in items:
            course_id = course.get("id")
            if course_id is None:
                continue
            course_id_str = str(course_id)
            if course_id_str in seen_course_ids:
                continue
            seen_course_ids.add(course_id_str)
            unique_links.append(
                {
                    "url": _ntw_course_detail_url(page_url, course_id_str),
                    "tag": "course-card",
                    "attribute": "courseId",
                }
            )

    unique_links.append(
        {
            "url": _ntw_registration_url(page_url),
            "tag": "button",
            "attribute": "route",
        }
    )

    raw_count += 1

    return {
        "inputUrl": page_url,
        "pageUrl": page_url,
        "pageTitle": page_title,
        "rawCount": raw_count,
        "uniqueCount": len(unique_links),
        "links": unique_links,
    }


def extract_links(page_url: str) -> dict:
    parsed = urlsplit(page_url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("Enter a valid http or https URL.")

    request = Request(
        page_url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )

    with urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        final_url = response.geturl()
        body = response.read(MAX_BYTES + 1)
        if len(body) > MAX_BYTES:
            raise ValueError("The page is too large to inspect safely.")
        html_text = _decode_body(body, response.headers)

    parser = LinkExtractor(final_url)
    parser.feed(html_text)

    base_url = parser.base_href or final_url
    html_raw_count, unique_links, seen = _collect_clickable_links(parser, base_url)
    page_title = parser.title
    raw_count = html_raw_count

    if _is_ntw_course_list_url(final_url):
        ntw_payload = _fetch_ntw_course_list(final_url, parser.title or "National Training Week")
        raw_count += ntw_payload.get("rawCount", 0)
        page_title = ntw_payload.get("pageTitle") or page_title

        for link in ntw_payload.get("links", []):
            link_url = link.get("url", "")
            if not link_url or link_url in seen:
                continue
            seen.add(link_url)
            unique_links.append(link)

    return {
        "inputUrl": page_url,
        "pageUrl": final_url,
        "pageTitle": page_title,
        "rawCount": raw_count,
        "uniqueCount": len(unique_links),
        "links": unique_links,
    }


class LinkExtractorHandler(BaseHTTPRequestHandler):
    def _send(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, status: int, payload: dict) -> None:
        body = dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, "application/json; charset=utf-8", body)

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler signature
        path = urlsplit(self.path).path

        if path in {"/", "/index.html"}:
            body = INDEX_PATH.read_bytes()
            self._send(200, "text/html; charset=utf-8", body)
            return

        if path == "/api/extract":
            query = parse_qs(urlsplit(self.path).query)
            target_url = query.get("url", [""])[0].strip()

            if not target_url:
                self._send_json(
                    400,
                    {
                        "error": "Missing url parameter.",
                        "example": DEFAULT_URL,
                    },
                )
                return

            try:
                payload = extract_links(target_url)
                _write_links_csv(payload.get("links", []))
                payload["csvPath"] = str(LINK_CSV_PATH)
            except ValueError as exc:
                self._send_json(400, {"error": str(exc)})
                return
            except HTTPError as exc:
                self._send_json(
                    502,
                    {
                        "error": f"Upstream server returned HTTP {exc.code}.",
                        "details": str(exc),
                    },
                )
                return
            except URLError as exc:
                self._send_json(
                    502,
                    {
                        "error": "Could not reach the page.",
                        "details": getattr(exc, "reason", str(exc)),
                    },
                )
                return
            except Exception as exc:  # noqa: BLE001 - keep endpoint resilient
                self._send_json(500, {"error": "Unexpected server error.", "details": str(exc)})
                return

            self._send_json(200, payload)
            return

        self._send(404, "text/plain; charset=utf-8", b"Not found")

    def log_message(self, format: str, *args) -> None:  # noqa: A003 - stdlib signature
        return


def main() -> None:
    server = HTTPServer((HOST, PORT), LinkExtractorHandler)
    print(f"Serving on http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
