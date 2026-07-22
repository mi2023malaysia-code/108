# 108

Clickable link extractor web app with a tiny Python server.

What it does:

- loads `https://www.nationaltrainingweek.gov.my/courseList` by default
- fetches the page HTML from the server side
- extracts unique clickable links from clickable `href` elements
- writes the results to `link.csv` with `url`, `tag`, and `attribute` columns
- can export `course.csv` from `link.csv` with `link`, `title`, `date`, and `time` columns
- lets you copy the extracted URLs or download the same CSV
- can export the first 16 NTW course cards to `list1.csv`
- can export the first NTW course detail to `class1.csv`
- appends timestamped crawler activity to `input.log`

To run it locally on Windows, double-click `run-local.bat` or run:

```bat
python server.py
```

Then open `http://127.0.0.1:3000/`.

Note: the National Training Week page uses a server API behind the scenes, so the app now includes the page's clickable course links and saves them directly into `link.csv`.

To build the course summary CSV from the existing link list, run:

```bat
python server.py --export-courses
```

That writes `course.csv`.

To build the NTW card and detail exports used in this task, run:

```bat
python server.py --export-ntw
```

That writes `list1.csv`, `class1.csv`, and appends to `input.log`.
