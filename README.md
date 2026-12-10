# JobTracker

Crawl and track jobs from Naukri, LinkedIn, and other boards. One local app: web UI, fetch workers, and the JobSpy-compatible scrapers in this same repo.

## Features

- Search-term table with per-term fetch and last-fetch timing (including waits)
- Parallel portal workers (Naukri and LinkedIn do not block each other)
- LinkedIn guest pacing and rate-limit queue
- Experience filter (empty `experience_range` is kept; stated ranges must be above the cutoff)
- Software-role filter
- Application statuses: new, applied, interviewing, rejected, offer, skipped
- Removed jobs stay blocklisted
- Admin page to reset local data
- Export PDF via the browser print dialog (jobs table + links)

## Layout

```
├── server.js / public / lib   # web app
├── scrape.py                  # fetch orchestration (calls jobspy)
├── jobspy/                    # board scrapers (vendored / adapted JobSpy)
├── config.example.json
└── data/                      # local only (gitignored)
```

## Requirements

- Node.js 18+
- Python 3.10+

## Setup

```bash
# from repo root
pip install -e .
copy config.example.json config.json   # Windows
# cp config.example.json config.json   # macOS / Linux
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000).

One-shot scrape without the UI:

```bash
npm run scrape
```

## Configuration

Edit `config.json` (from `config.example.json`): location, portals, search terms, daily schedule, experience filter. The UI can edit most of these. `config.json` is gitignored.

## Data (local only)

Under `data/` (gitignored):

| File | Purpose |
|------|---------|
| `jobs.csv` | Saved listings and application status |
| `removed.json` | Blocklist of removed jobs |
| `term-status.json` | Per-term / per-portal last fetch |
| `last-run.json` | Last fetch summary |

## Admin

Open **Admin** (top right) to clear selected local data. Search terms in `config.json` are kept. Stop any running fetch first.

## Export PDF

On the Jobs page, set filters, then **Export PDF**. Use the browser print dialog → Save as PDF.

## Tests

```bash
npm test
python test/schedule_test.py
```

## Notes

- LinkedIn uses the public guest jobs API. Guest rate limits (429) are expected under heavy use; LinkedIn is paced while Naukri keeps running.
- Daily fetch runs only while `npm start` is running (default `08:00` `Asia/Kolkata`).
- `jobspy/` is adapted from [JobSpy](https://github.com/speedyapply/JobSpy) (MIT); see `jobspy/LICENSE`. The app itself is Apache-2.0.
