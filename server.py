from __future__ import annotations

import argparse
import calendar
import csv
import html
import time
from datetime import datetime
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
COURSE_CSV_PATH = ROOT / "course.csv"
LIST1_CSV_PATH = ROOT / "list1.csv"
CLASS1_CSV_PATH = ROOT / "class1.csv"
INPUT_LOG_PATH = ROOT / "input.log"
HOST = "127.0.0.1"
PORT = 3000
DEFAULT_URL = "https://www.nationaltrainingweek.gov.my/courseList"
NTW_HOST_SUFFIX = "nationaltrainingweek.gov.my"
NTW_COURSE_LIST_API = "https://www.nationaltrainingweek.gov.my/api/api/v1/homeCourseCount"
NTW_COURSE_SHOW_API = "https://www.nationaltrainingweek.gov.my/api/api/v1/homeCourseShow"
NTW_EXPORT_LIMIT = 16
NTW_LIST1_FIELDS = (
    "course_id",
    "program_id",
    "tp_mycoid",
    "title",
    "training_hours",
    "skill_areas",
    "skill_areas_my",
    "pillar",
    "pillar_id",
    "participant",
    "training_type",
    "training_state",
    "status",
    "training_fee",
    "training_provider",
    "training_mode",
    "agency_name",
    "trainer_count",
    "rating",
    "applied_count",
    "user_type",
    "custom_rating",
    "applicants",
    "available_seats",
    "url",
    "course_start_date",
    "course_end_date",
    "course_schedule_time",
    "course_duration",
    "course_state",
    "course_city",
)
NTW_CLASS1_FIELDS = (
    "course_id",
    "program_id",
    "tp_mycoid",
    "title",
    "url",
    "training_start_date",
    "training_end_date",
    "training_fee",
    "training_provider",
    "training_mode",
    "training_type",
    "training_state",
    "training_certification",
    "agency_name",
    "skill_areas",
    "skill_areas_my",
    "pillar",
    "pillar_id",
    "participant",
    "applied_count",
    "applicants",
    "rating",
    "summary",
    "content",
    "key_skill_id",
    "pic_name",
    "pic_email",
    "pic_phone",
    "tp_name",
    "tp_email",
    "tp_mobile",
    "tp_poc",
    "is_satellite_event",
    "first_session_start_date",
    "first_session_end_date",
    "first_session_schedule_time",
    "first_session_duration",
    "first_session_course_state",
    "first_session_course_city",
    "trainer_names",
    "course_sessions_json",
    "course_trainers_json",
    "course_venue_json",
    "course_attachments_json",
)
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


def _write_courses_csv(course_rows: list[dict]) -> None:
    with COURSE_CSV_PATH.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=("link", "title", "date", "time"))
        writer.writeheader()
        for row in course_rows:
            writer.writerow({field: row.get(field, "") for field in writer.fieldnames})


def _write_ntw_csv(csv_path: Path, rows: list[dict], fieldnames: tuple[str, ...]) -> None:
    with csv_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for row in rows:
            writer.writerow({field: row.get(field, "") for field in writer.fieldnames})


def _append_input_log(message: str) -> None:
    timestamp = datetime.now().astimezone().isoformat(timespec="seconds")
    with INPUT_LOG_PATH.open("a", encoding="utf-8") as handle:
        handle.write(f"{timestamp} | {message}\n")


def _normalize_whitespace(value: object) -> str:
    return " ".join(str(value).split()).strip()


def _extract_course_id(page_url: str) -> str:
    parsed = urlsplit(page_url)
    query = parse_qs(parsed.query)
    for key in ("courseId", "courseid", "id"):
        values = query.get(key)
        if values and values[0].strip():
            return values[0].strip()
    return ""


def _format_ntw_date(date_value: str | None) -> str:
    if not date_value:
        return ""

    try:
        parsed = datetime.fromisoformat(str(date_value).strip())
    except ValueError:
        return _normalize_whitespace(date_value)

    return f"{parsed.day} {calendar.month_abbr[parsed.month]} {parsed.year}"


def _format_ntw_time(time_value: str | None) -> str:
    if not time_value:
        return ""

    try:
        parsed = datetime.strptime(str(time_value).strip(), "%H:%M:%S")
    except ValueError:
        return _normalize_whitespace(time_value)

    hour = parsed.hour % 12 or 12
    suffix = "AM" if parsed.hour < 12 else "PM"
    return f"{hour}:{parsed.minute:02d} {suffix}"


def _format_ntw_date_range(start_date: str | None, end_date: str | None) -> str:
    start_text = _format_ntw_date(start_date)
    end_text = _format_ntw_date(end_date)

    if start_text and end_text:
        return f"{start_text} - {end_text}"

    return start_text or end_text


def _dedupe_preserve_order(values: list[str]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []

    for value in values:
        normalized = _normalize_whitespace(value)
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        ordered.append(normalized)

    return ordered


def _extract_ntw_course_row(link_url: str, course: dict | None) -> dict:
    if not course:
        return {"link": link_url, "title": "", "date": "", "time": ""}

    title = _normalize_whitespace(course.get("courseName", ""))
    sessions = course.get("courseSessions") or []
    session_dates: list[str] = []
    session_times: list[str] = []

    for session in sessions:
        if not isinstance(session, dict):
            continue

        date_text = _format_ntw_date_range(session.get("startDate"), session.get("endDate"))
        if date_text:
            session_dates.append(date_text)

        schedule_time = _format_ntw_time(session.get("scheduleTime"))
        duration = session.get("duration")
        if schedule_time:
            time_text = f"Tempoh : {schedule_time}"
            if duration not in (None, ""):
                time_text += f" | {duration} Jam"
            session_times.append(time_text)

    if not session_dates:
        fallback_date = _format_ntw_date_range(course.get("trainingStartDate"), course.get("trainingEndDate"))
        if fallback_date:
            session_dates.append(fallback_date)

    return {
        "link": link_url,
        "title": title,
        "date": "; ".join(_dedupe_preserve_order(session_dates)),
        "time": "; ".join(_dedupe_preserve_order(session_times)),
    }


def _first_ntw_course(response: dict) -> dict | None:
    courses = response.get("data", {}).get("data", {}).get("courses", [])

    if isinstance(courses, list):
        return courses[0] if courses else None

    if isinstance(courses, dict):
        return courses

    return None


def _fetch_ntw_course_show(course_id: str) -> dict:
    payload = {"provider": "jobseekers", "id": str(course_id)}
    return _post_json_with_retry(NTW_COURSE_SHOW_API, payload)


def _json_cell(value: object) -> str:
    if value in (None, "", [], {}):
        return ""
    return dumps(value, ensure_ascii=False, separators=(",", ":"))


def _first_ntw_session(course: dict | None) -> dict:
    if not course:
        return {}

    sessions = course.get("courseSessions") or []
    if isinstance(sessions, list) and sessions:
        first = sessions[0]
        if isinstance(first, dict):
            return first
    return {}


def _available_seats(course: dict | None) -> str:
    if not course:
        return ""

    participant = course.get("participant")
    applied = course.get("appliedCount")

    try:
        participant_value = int(participant)
        applied_value = int(applied)
    except (TypeError, ValueError):
        return ""

    if participant_value <= 0:
        return "Unlimited"

    return str(max(participant_value - applied_value, 0))


def _trainer_names(course: dict | None) -> str:
    if not course:
        return ""

    names: list[str] = []

    for trainer in course.get("courseTrainers") or []:
        if not isinstance(trainer, dict):
            continue
        name = (
            trainer.get("trainerName")
            or trainer.get("name")
            or trainer.get("fullName")
            or trainer.get("trainer_name")
        )
        if name:
            names.append(_normalize_whitespace(name))

    for session in course.get("courseSessions") or []:
        if not isinstance(session, dict):
            continue
        for trainer in session.get("courseSessionsTrainers") or []:
            if not isinstance(trainer, dict):
                continue
            name = (
                trainer.get("trainerName")
                or trainer.get("name")
                or trainer.get("fullName")
                or trainer.get("trainer_name")
            )
            if name:
                names.append(_normalize_whitespace(name))

    return "; ".join(_dedupe_preserve_order(names))


def _filtered_attachments(course: dict | None) -> list[dict]:
    if not course:
        return []

    filtered: list[dict] = []
    for attachment in course.get("courseAttachments") or []:
        if not isinstance(attachment, dict):
            continue
        file_type = _normalize_whitespace(attachment.get("fileType", "")).lower()
        if any(term in file_type for term in ("banner", "image", "ocr")):
            continue
        filtered.append(attachment)

    return filtered


def _ntw_detail_url_from_course_id(course_id: object) -> str:
    return f"https://www.nationaltrainingweek.gov.my/courseDetails?courseId={course_id}"


def _ntw_list_row(course: dict) -> dict:
    session = _first_ntw_session(course)
    course_id = course.get("id", "")
    return {
        "course_id": course_id,
        "program_id": course.get("programId", ""),
        "tp_mycoid": course.get("tpMycoid", ""),
        "title": course.get("name", ""),
        "training_hours": course.get("trainingHours", ""),
        "skill_areas": course.get("skillAreas", ""),
        "skill_areas_my": course.get("skillAreasMy", ""),
        "pillar": course.get("pillar", ""),
        "pillar_id": course.get("pillarId", ""),
        "participant": course.get("participant", ""),
        "training_type": course.get("trainingType", ""),
        "training_state": course.get("trainingState", ""),
        "status": course.get("status", ""),
        "training_fee": course.get("trainingFee", ""),
        "training_provider": course.get("trainingProvider", ""),
        "training_mode": course.get("trainingMode", ""),
        "agency_name": course.get("agencyName", ""),
        "trainer_count": course.get("trainerCount", ""),
        "rating": course.get("rating", ""),
        "applied_count": course.get("appliedCount", ""),
        "user_type": course.get("userType", ""),
        "custom_rating": course.get("customRating", ""),
        "applicants": course.get("applicants", ""),
        "available_seats": _available_seats(course),
        "url": _ntw_detail_url_from_course_id(course_id),
        "course_start_date": session.get("startDate", ""),
        "course_end_date": session.get("endDate", ""),
        "course_schedule_time": session.get("scheduleTime", ""),
        "course_duration": session.get("duration", ""),
        "course_state": session.get("courseState", ""),
        "course_city": session.get("courseCity", ""),
    }


def _ntw_detail_row(course: dict, source_url: str) -> dict:
    session = _first_ntw_session(course)
    course_id = course.get("id", "")
    return {
        "course_id": course_id,
        "program_id": course.get("programId", ""),
        "tp_mycoid": course.get("tpMycoid", ""),
        "title": course.get("courseName", course.get("name", "")),
        "url": source_url,
        "training_start_date": course.get("trainingStartDate", ""),
        "training_end_date": course.get("trainingEndDate", ""),
        "training_fee": course.get("trainingFee", ""),
        "training_provider": course.get("trainingProvider", ""),
        "training_mode": course.get("trainingMode", ""),
        "training_type": course.get("trainingType", ""),
        "training_state": course.get("trainingState", ""),
        "training_certification": course.get("trainingCertification", ""),
        "agency_name": course.get("agencyName", ""),
        "skill_areas": course.get("skillAreas", ""),
        "skill_areas_my": course.get("skillAreasMy", ""),
        "pillar": course.get("pillar", ""),
        "pillar_id": course.get("pillarId", ""),
        "participant": course.get("participant", ""),
        "applied_count": course.get("appliedCount", ""),
        "applicants": course.get("applicants", ""),
        "rating": course.get("rating", ""),
        "summary": course.get("summary", ""),
        "content": course.get("content", ""),
        "key_skill_id": course.get("keySkillId", ""),
        "pic_name": course.get("picName", ""),
        "pic_email": course.get("picEmail", ""),
        "pic_phone": course.get("picPhone", ""),
        "tp_name": course.get("tpName", ""),
        "tp_email": course.get("tpEmail", ""),
        "tp_mobile": course.get("tpMobile", ""),
        "tp_poc": course.get("tpPoc", ""),
        "is_satellite_event": course.get("isSatelliteEvent", ""),
        "first_session_start_date": session.get("startDate", ""),
        "first_session_end_date": session.get("endDate", ""),
        "first_session_schedule_time": session.get("scheduleTime", ""),
        "first_session_duration": session.get("duration", ""),
        "first_session_course_state": session.get("courseState", ""),
        "first_session_course_city": session.get("courseCity", ""),
        "trainer_names": _trainer_names(course),
        "course_sessions_json": _json_cell(course.get("courseSessions") or []),
        "course_trainers_json": _json_cell(course.get("courseTrainers") or []),
        "course_venue_json": _json_cell(course.get("courseVenue") or []),
        "course_attachments_json": _json_cell(_filtered_attachments(course)),
    }


def _fetch_ntw_first_courses(limit: int) -> list[dict]:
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

    collected: list[dict] = []
    seen_ids: set[str] = set()
    page = 1

    while len(collected) < limit:
        _, items = _fetch_ntw_page_items(page, payload)
        _append_input_log(f"ntw list fetch page={page} count={len(items)}")
        if not items:
            break

        for course in items:
            if not isinstance(course, dict):
                continue
            course_id = course.get("id")
            if course_id is None:
                continue
            course_id_str = str(course_id)
            if course_id_str in seen_ids:
                continue
            seen_ids.add(course_id_str)
            collected.append(course)
            if len(collected) >= limit:
                break

        page += 1

    return collected[:limit]


def export_ntw_summary_csvs(limit: int = NTW_EXPORT_LIMIT) -> None:
    _append_input_log("instruction: scrape the first 16 NTW course cards into list1.csv")
    _append_input_log("instruction: fetch the first NTW course detail into class1.csv")
    _append_input_log("instruction: keep a timestamped action log in input.log")

    courses = _fetch_ntw_first_courses(limit)
    list_rows = [_ntw_list_row(course) for course in courses]
    _write_ntw_csv(LIST1_CSV_PATH, list_rows, NTW_LIST1_FIELDS)
    _append_input_log(f"wrote list1.csv rows={len(list_rows)}")

    if not courses:
        _write_ntw_csv(CLASS1_CSV_PATH, [], NTW_CLASS1_FIELDS)
        _append_input_log("wrote class1.csv rows=0")
        return

    first_course = courses[0]
    course_id = first_course.get("id", "")
    detail_url = _ntw_detail_url_from_course_id(course_id)
    detail_response = _fetch_ntw_course_show(str(course_id))
    detail_course = _first_ntw_course(detail_response)

    if detail_course is None:
        class_rows: list[dict] = []
    else:
        class_rows = [_ntw_detail_row(detail_course, detail_url)]

    _write_ntw_csv(CLASS1_CSV_PATH, class_rows, NTW_CLASS1_FIELDS)
    if detail_course is None:
        _append_input_log(f"course detail missing for course_id={course_id}")
        _append_input_log("wrote class1.csv rows=0")
    else:
        _append_input_log(f"wrote class1.csv rows=1 course_id={course_id}")


def _read_link_rows() -> list[dict]:
    with LINK_CSV_PATH.open("r", newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def export_course_csv_from_link_csv() -> None:
    link_rows = _read_link_rows()
    course_rows: list[dict | None] = [None] * len(link_rows)
    indexed_ids: dict[str, list[tuple[int, str]]] = {}

    for index, row in enumerate(link_rows):
        link_url = _normalize_whitespace(row.get("url", ""))
        course_id = _extract_course_id(link_url)

        if not course_id:
            course_rows[index] = {"link": link_url, "title": "", "date": "", "time": ""}
            continue

        indexed_ids.setdefault(course_id, []).append((index, link_url))

    if indexed_ids:
        max_workers = min(NTW_PAGE_MAX_WORKERS, len(indexed_ids))
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            futures = {
                executor.submit(_fetch_ntw_course_show, course_id): course_id
                for course_id in indexed_ids
            }

            for future in as_completed(futures):
                course_id = futures[future]
                link_refs = indexed_ids.get(course_id, [])

                try:
                    payload = future.result()
                    course = _first_ntw_course(payload)
                    row_template = _extract_ntw_course_row(link_refs[0][1], course) if link_refs else {"link": "", "title": "", "date": "", "time": ""}
                except Exception:
                    row_template = {"link": link_refs[0][1] if link_refs else "", "title": "", "date": "", "time": ""}

                for index, link_url in link_refs:
                    course_rows[index] = {
                        "link": link_url,
                        "title": row_template.get("title", ""),
                        "date": row_template.get("date", ""),
                        "time": row_template.get("time", ""),
                    }

    for index, row in enumerate(course_rows):
        if row is None:
            link_url = _normalize_whitespace(link_rows[index].get("url", ""))
            course_rows[index] = {"link": link_url, "title": "", "date": "", "time": ""}

    _write_courses_csv([row for row in course_rows if row is not None])
    print(f"Wrote {len(link_rows)} rows to {COURSE_CSV_PATH}")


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


def cli() -> None:
    parser = argparse.ArgumentParser(description="Run the link extractor server or export course CSVs from NTW data.")
    parser.add_argument(
        "--export-courses",
        action="store_true",
        help="Read link.csv, fetch course details, and write course.csv.",
    )
    parser.add_argument(
        "--export-ntw",
        action="store_true",
        help="Fetch the first 16 NTW course cards and the first course detail, then write list1.csv and class1.csv.",
    )
    args = parser.parse_args()

    if args.export_courses:
        export_course_csv_from_link_csv()
        return

    if args.export_ntw:
        export_ntw_summary_csvs()
        return

    main()


if __name__ == "__main__":
    cli()
