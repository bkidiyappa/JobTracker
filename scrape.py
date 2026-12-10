"""Run JobTracker board scrapes and print JSON to stdout."""

from __future__ import annotations

import json
import logging
import math
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from email.utils import parsedate_to_datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(REPO_ROOT))

from jobspy import scrape_jobs  # noqa: E402

COLUMNS = [
    "id",
    "site",
    "job_url",
    "job_url_direct",
    "title",
    "company",
    "location",
    "date_posted",
    "job_type",
    "is_remote",
    "interval",
    "min_amount",
    "max_amount",
    "currency",
    "experience_range",
    "job_level",
    "company_industry",
    "search_term",
]


def clean(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and math.isnan(value):
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if hasattr(value, "isoformat"):
        return value.isoformat()[:10]
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, (int, float)):
        return str(value)
    text = str(value).strip()
    if text.lower() == "nan":
        return ""
    return text


class _Notes(logging.Handler):
    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []
        self._lock = threading.Lock()

    def emit(self, record: logging.LogRecord) -> None:
        with self._lock:
            self.messages.append(record.getMessage())

    def mark(self) -> int:
        with self._lock:
            return len(self.messages)

    def since(self, start: int) -> list[str]:
        with self._lock:
            return list(self.messages[start:])


def retry_after_seconds(messages: list[str]) -> int | None:
    """Seconds from LinkedIn's Retry-After header, when the 429 included one."""
    match = re.search(r"retry_after=(\S+)", " ".join(messages))
    if not match:
        return None
    raw = match.group(1).strip()
    if raw.isdigit():
        return int(raw)
    try:
        when = parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError, OverflowError):
        return None
    if when is None:
        return None
    return max(0, int(when.timestamp() - time.time()))


def note_problem(site: str, messages: list[str]) -> str:
    text = " ".join(messages)
    if site == "linkedin" and "429" in text:
        seconds = retry_after_seconds(messages)
        return f"linkedin:{seconds}" if seconds else "linkedin"
    if site == "naukri" and "406" in text:
        return "naukri"
    # A missing count is this search, not a pause for every other Naukri role.
    if site == "naukri" and ("no job count" in text or "noOfJobs" in text):
        return "naukri-empty"
    return ""


def classify_problem(problem: str) -> tuple[str, int | None]:
    if problem.startswith("linkedin:"):
        kind, _, seconds = problem.partition(":")
        try:
            return kind, max(1, int(seconds))
        except ValueError:
            return "linkedin", None
    return problem, None


# One LinkedIn guest search page. Asking for more makes the scraper request
# the next pages a few seconds apart, which is the burst LinkedIn answers with 429.
LINKEDIN_PAGE_SIZE = 10


def fetch_batch(site, term, location, results_wanted, hours_old_days, country, notes, errors, offset=0):
    kwargs = {
        "site_name": [site],
        "search_term": term,
        "location": location,
        "results_wanted": results_wanted,
        "country_indeed": country,
        "verbose": 0,
    }
    if site == "linkedin":
        remaining = results_wanted - offset
        if remaining <= 0:
            return [], ""
        kwargs["offset"] = offset
        kwargs["results_wanted"] = min(LINKEDIN_PAGE_SIZE, remaining)
    # Naukri uses jobAge (no freshness sort) so keyword ranking stays intact.
    if hours_old_days > 0:
        kwargs["hours_old"] = hours_old_days * 24
    start = notes.mark() if hasattr(notes, "mark") else len(notes.messages)
    try:
        frame = scrape_jobs(**kwargs)
    except Exception as exc:  # one board failing should not drop the rest
        logged = notes.since(start) if hasattr(notes, "since") else notes.messages[start:]
        problem = note_problem(site, logged + [str(exc)])
        if not problem:
            errors.append(f"{site} / {term}: {str(exc)[:160]}")
        return [], problem or "error"
    logged = notes.since(start) if hasattr(notes, "since") else notes.messages[start:]
    problem = note_problem(site, logged)
    batch: list[dict] = []
    if frame is not None and not frame.empty:
        for record in frame.to_dict(orient="records"):
            record["search_term"] = term
            cleaned = {column: clean(record.get(column)) for column in COLUMNS}
            batch.append(cleaned)
    return batch, problem


# One minute between successful LinkedIn pages. A 429 with no Retry-After
# stayed blocked at 1 minute and at 3 minutes, and cleared after 6 minutes
# with no further calls. Other sites keep running during that pause.
LINKEDIN_GAP_SECONDS = 60
LINKEDIN_LIMIT_SECONDS = 6 * 60
NAUKRI_LIMIT_SECONDS = 60
SEARCH_GAPS = {"linkedin": LINKEDIN_GAP_SECONDS}
LIMIT_RETRIES = {"linkedin": 1, "naukri": 1}
PROBLEM_TEXT = {
    "linkedin": "LinkedIn is rate limiting. Wait a few minutes, then fetch again.",
    "naukri": "Naukri did not return results. Try again in a few minutes.",
}


def rate_limited(problem: str) -> bool:
    return problem in PROBLEM_TEXT


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def limit_wait(site: str, retry_after: int | None) -> int:
    floor = LINKEDIN_LIMIT_SECONDS if site == "linkedin" else NAUKRI_LIMIT_SECONDS
    return max(floor, retry_after or 0)


def site_wait_delay(queue: list[dict], pending: list[dict], next_allowed: float, now: float):
    """How long this site's worker should sleep, and which role that wait is for."""
    ranked = []
    for index, item in enumerate(pending):
        ranked.append((item["ready_at"] - now, 0, index, "pending", "limit"))
    for index, item in enumerate(queue):
        reason = "limit" if item.get("attempt") else "gap"
        ranked.append((next_allowed - now, 1, index, "queue", reason))
    if not ranked:
        return 0.0, None, "gap"
    delay, _priority, index, kind, reason = min(ranked)
    item = pending[index] if kind == "pending" else queue[index]
    return max(0.0, delay), item, reason


def run_site_searches(
    site: str,
    terms,
    fetch,
    errors,
    results_wanted=15,
    sleep=time.sleep,
    clock=time.time,
    emit_event=emit,
    error_lock: threading.Lock | None = None,
) -> list[dict]:
    """Run every search term for one portal. Rate limits only pause this portal."""
    queue = [
        {"term": term, "site": site, "attempt": 0, "jobs": [], "offset": 0}
        for term in terms
    ]
    pending: list[dict] = []
    next_allowed = clock() + LINKEDIN_GAP_SECONDS if site == "linkedin" else 0.0
    collected: list[dict] = []

    def note_error(message: str) -> None:
        if error_lock is None:
            errors.append(message)
            return
        with error_lock:
            errors.append(message)

    while queue or pending:
        now = clock()
        due = [item for item in pending if item["ready_at"] <= now]
        pending = [item for item in pending if item["ready_at"] > now]
        queue = due + queue
        if not queue:
            wait_for, upcoming, reason = site_wait_delay(queue, pending, next_allowed, now)
            if upcoming is None or wait_for <= 0:
                continue
            emit_event({
                "type": "wait",
                "term": upcoming["term"],
                "site": site,
                "seconds": int(math.ceil(wait_for)),
                "reason": reason,
                "holding": True,
            })
            sleep(wait_for)
            continue
        if next_allowed > now:
            wait_for, upcoming, reason = site_wait_delay(queue, pending, next_allowed, now)
            if upcoming is not None and wait_for > 0:
                emit_event({
                    "type": "wait",
                    "term": upcoming["term"],
                    "site": site,
                    "seconds": int(math.ceil(wait_for)),
                    "reason": reason,
                    "holding": True,
                })
                sleep(wait_for)
            continue
        item = queue.pop(0)
        emit_event({"type": "start", "term": item["term"], "site": site})
        found, problem = fetch(site, item["term"], item["offset"])
        problem, retry_after = classify_problem(problem)
        finished = clock()
        gap = SEARCH_GAPS.get(site, 0)
        if gap:
            next_allowed = max(next_allowed, finished + gap)

        def finish(page_jobs):
            collected.extend(item["jobs"])
            emit_event({
                "type": "progress",
                "term": item["term"],
                "site": site,
                "jobs": page_jobs,
            })

        if problem == "naukri-empty":
            note_error(f"Naukri returned no results for {item['term']}.")
            finish([])
            continue
        if rate_limited(problem) and item["attempt"] < LIMIT_RETRIES.get(site, 1):
            wait = limit_wait(site, retry_after)
            ready = finished + wait
            next_allowed = max(next_allowed, ready)
            item["attempt"] += 1
            item["ready_at"] = ready
            pending.append(item)
            emit_event({
                "type": "wait",
                "term": item["term"],
                "site": site,
                "seconds": wait,
                "reason": "limit",
                "holding": True,
            })
            continue
        if rate_limited(problem):
            note_error(PROBLEM_TEXT[problem])
            finish([])
            continue
        seen = {job.get("job_url") for job in item["jobs"]}
        fresh = []
        for job in found:
            url = job.get("job_url")
            if url and url in seen:
                continue
            item["jobs"].append(job)
            if url:
                seen.add(url)
            fresh.append(job)
        requested = min(LINKEDIN_PAGE_SIZE, max(0, results_wanted - item["offset"]))
        more = (
            site == "linkedin"
            and len(found) >= requested
            and item["offset"] + requested < results_wanted
        )
        item["offset"] += requested
        if more:
            # Save this page now. A later 429 must not hide jobs already fetched.
            if fresh:
                emit_event({
                    "type": "progress",
                    "term": item["term"],
                    "site": site,
                    "jobs": fresh,
                    "partial": True,
                })
            queue.insert(0, item)
            continue
        finish(fresh)
    return collected


def run_searches(
    terms,
    sites,
    fetch,
    errors,
    results_wanted=15,
    sleep=time.sleep,
    clock=time.time,
    emit_event=emit,
) -> list[dict]:
    """One worker per portal so LinkedIn waits never pause Naukri, and the reverse."""
    sites = [site for site in sites if site]
    if not sites:
        return []
    emit_lock = threading.Lock()
    error_lock = threading.Lock()

    def safe_emit(payload: dict) -> None:
        with emit_lock:
            emit_event(payload)

    if len(sites) == 1:
        return run_site_searches(
            sites[0],
            terms,
            fetch,
            errors,
            results_wanted=results_wanted,
            sleep=sleep,
            clock=clock,
            emit_event=safe_emit,
            error_lock=error_lock,
        )

    collected: list[dict] = []
    with ThreadPoolExecutor(max_workers=len(sites), thread_name_prefix="portal") as pool:
        futures = {
            pool.submit(
                run_site_searches,
                site,
                terms,
                fetch,
                errors,
                results_wanted,
                sleep,
                clock,
                safe_emit,
                error_lock,
            ): site
            for site in sites
        }
        for future in as_completed(futures):
            site = futures[future]
            try:
                collected.extend(future.result())
            except Exception as exc:  # one portal failing should not drop the other
                with error_lock:
                    errors.append(f"{site}: {str(exc)[:160]}")
    return collected


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    request = json.loads(sys.stdin.read() or "{}")
    sites = request.get("sites") or []
    terms = [term.strip() for term in request.get("searchTerms") or [] if term.strip()]
    location = (request.get("location") or "").strip() or None
    results_wanted = int(request.get("resultsWanted") or 15)
    hours_old_days = int(request.get("hoursOldDays") or 0)
    country = request.get("country") or "India"

    errors: list[str] = []
    notes = _Notes()
    for name in ("JobSpy:LinkedIn", "JobSpy:Naukri"):
        logging.getLogger(name).addHandler(notes)

    def fetch(site, term, offset=0):
        return fetch_batch(
            site, term, location, results_wanted, hours_old_days, country, notes, errors, offset
        )

    jobs = run_searches(terms, sites, fetch, errors, results_wanted=results_wanted)
    emit({"type": "result", "jobs": jobs, "errors": list(dict.fromkeys(errors))})


if __name__ == "__main__":
    main()
