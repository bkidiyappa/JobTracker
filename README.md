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
- LinkedIn 1st-degree connections upload (highlights matching company listings in light purple)
- Admin page for daily run settings, LinkedIn connections, and resetting local data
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
copy auth.example.json auth.json       # Windows
# cp config.example.json config.json   # macOS / Linux
# cp auth.example.json auth.json
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000) and sign in with Google.

In `auth.json`, set `googleClientId`, `googleClientSecret`, and `adminEmails`. In the Google Cloud console, create an OAuth client (Web application) and add this redirect URI:

`http://localhost:3000/auth/google/callback`

Addresses in `adminEmails` become admins the first time they sign in. Everyone else gets their own jobs and settings.

One-shot scrape without the UI:

```bash
npm run scrape
```

## Configuration

Each signed-in person has their own search terms, portals, schedule, and saved jobs. A new account starts empty. `config.json` is only the one-shot `npm run scrape` setup. `config.json` and `auth.json` are gitignored.

## Data (local only)

Under `data/` (gitignored):

| File | Purpose |
|------|---------|
| `users.json` | Google accounts and who is an admin |
| `users/<id>/` | That person's jobs, blocklist, fetch status, settings, and optional `connections.csv` |
| `jobs.csv` | Older list used only by `npm run scrape`, not by signed-in accounts |

## Admin

Open **Admin** (top right) to configure your daily scheduled run, upload your LinkedIn connections, or clear your own saved data. Admins also see every account and can change roles or disable accounts. Search terms are kept when resetting data. Stop any running fetch first.

### LinkedIn connections

Export `Connections.csv` from LinkedIn (**Settings → Data privacy → Get a copy of your data → Connections**) and upload it under **Admin → LinkedIn connections**.

- Stored per user at `data/users/<id>/connections.csv` (not shared with other accounts and not cleared by **Reset selected data**).
- On the Jobs page, any listing whose company matches a 1st-degree connection is highlighted in light purple with a connection count under the company name (hover for names and positions).
- Company matching ignores case, punctuation, and common trailing suffixes (`Inc`, `Ltd`, `Pvt`, `Technologies`, etc.). You can replace or remove the file at any time.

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
