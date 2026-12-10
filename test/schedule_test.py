"""Each portal has its own worker; LinkedIn waits do not pause Naukri."""

import importlib.util
import threading
import time
from pathlib import Path

SCRAPE = Path(__file__).resolve().parent.parent / "scrape.py"
spec = importlib.util.spec_from_file_location("tracker_scrape", SCRAPE)
scrape = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scrape)


def _restore_gaps():
    scrape.LINKEDIN_GAP_SECONDS = 60
    scrape.LINKEDIN_LIMIT_SECONDS = 6 * 60
    scrape.NAUKRI_LIMIT_SECONDS = 60
    scrape.SEARCH_GAPS = {"linkedin": 60}


def test_portals_fetch_at_the_same_time():
    scrape.LINKEDIN_GAP_SECONDS = 0
    scrape.SEARCH_GAPS = {"linkedin": 0}
    active = 0
    max_active = 0
    lock = threading.Lock()
    sites_seen = set()

    def fetch(site, term, offset=0):
        nonlocal active, max_active
        with lock:
            active += 1
            max_active = max(max_active, active)
            sites_seen.add(site)
        time.sleep(0.12)
        with lock:
            active -= 1
        return [{"title": term, "site": site}], ""

    try:
        scrape.run_searches(
            ["Head of Engineering", "VP Engineering"],
            ["naukri", "linkedin"],
            fetch,
            [],
            emit_event=lambda event: None,
        )
        assert sites_seen == {"naukri", "linkedin"}
        assert max_active >= 2, max_active
    finally:
        _restore_gaps()


def test_linkedin_rate_limit_leaves_naukri_running():
    scrape.LINKEDIN_GAP_SECONDS = 0
    scrape.SEARCH_GAPS = {"linkedin": 0}
    scrape.LINKEDIN_LIMIT_SECONDS = 0.4
    order = []
    lock = threading.Lock()
    naukri_during_linkedin_wait = {"ok": False}

    def fetch(site, term, offset=0):
        with lock:
            order.append((time.time(), site, term))
        if site == "linkedin" and term == "Head of Engineering":
            seen = sum(1 for _, portal, role in order if portal == "linkedin" and role == term)
            if seen == 1:
                return [], "linkedin"
        if site == "naukri":
            time.sleep(0.05)
        return [{"title": term, "site": site}], ""

    events = []

    def on_event(event):
        events.append(event)
        if (
            event.get("type") == "wait"
            and event.get("site") == "linkedin"
            and event.get("reason") == "limit"
        ):
            # Naukri should still be able to complete while LinkedIn waits.
            time.sleep(0.15)
            with lock:
                naukri_sites = [portal for _, portal, _ in order if portal == "naukri"]
            naukri_during_linkedin_wait["ok"] = len(naukri_sites) >= 1

    try:
        scrape.run_searches(
            ["Head of Engineering", "VP Engineering"],
            ["naukri", "linkedin"],
            fetch,
            [],
            emit_event=on_event,
        )
        portals = {site for _, site, _ in order}
        assert portals == {"naukri", "linkedin"}
        assert naukri_during_linkedin_wait["ok"]
        assert any(
            event.get("type") == "wait"
            and event.get("site") == "linkedin"
            and event.get("reason") == "limit"
            for event in events
        )
    finally:
        _restore_gaps()


def test_linkedin_searches_keep_the_one_minute_gap():
    clock = {"t": 0.0}
    calls = []

    def fetch(site, term, offset=0):
        calls.append(clock["t"])
        return [{"title": term}], ""

    scrape.run_searches(
        ["Head of Engineering", "VP Engineering", "Director Engineering"],
        ["linkedin"],
        fetch,
        [],
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=lambda event: None,
    )
    assert calls == [60.0, 120.0, 180.0]


def test_linkedin_pages_are_separate_requests():
    clock = {"t": 0.0}
    calls = []

    def fetch(site, term, offset=0):
        calls.append((clock["t"], offset))
        count = 10 if offset < 20 else 4
        return [{"job_url": f"https://www.linkedin.com/jobs/view/{offset + n}"} for n in range(count)], ""

    events = []
    jobs = scrape.run_searches(
        ["Head of Engineering"],
        ["linkedin"],
        fetch,
        [],
        results_wanted=40,
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=events.append,
    )
    assert calls == [(60.0, 0), (120.0, 10), (180.0, 20)]
    assert len(jobs) == 24
    progress = [event for event in events if event["type"] == "progress"]
    assert [event.get("partial", False) for event in progress] == [True, True, False]
    assert len(progress[-1]["jobs"]) == 4


def test_one_role_finishes_its_linkedin_pages_before_the_next_role():
    clock = {"t": 0.0}
    calls = []

    def fetch(site, term, offset=0):
        calls.append((clock["t"], term, offset))
        if term == "Head of Engineering" and offset == 0:
            return [{"job_url": f"https://www.linkedin.com/jobs/view/{n}"} for n in range(10)], ""
        return [{"job_url": f"https://www.linkedin.com/jobs/view/{term}-{offset}"}], ""

    scrape.run_searches(
        ["Head of Engineering", "VP Engineering"],
        ["linkedin"],
        fetch,
        [],
        results_wanted=40,
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=lambda event: None,
    )
    assert [(term, offset) for _, term, offset in calls[:3]] == [
        ("Head of Engineering", 0),
        ("Head of Engineering", 10),
        ("VP Engineering", 0),
    ]


def test_rate_limit_uses_linkedin_retry_after():
    clock = {"t": 0.0}
    calls = []

    def fetch(site, term, offset=0):
        calls.append(clock["t"])
        if len(calls) == 1:
            return [], "linkedin:120"
        return [{"title": term}], ""

    scrape.run_searches(
        ["Head of Engineering"],
        ["linkedin"],
        fetch,
        [],
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=lambda event: None,
    )
    assert calls == [60.0, 420.0]


def test_linkedin_honors_a_longer_retry_after():
    clock = {"t": 0.0}
    calls = []

    def fetch(site, term, offset=0):
        calls.append(clock["t"])
        if len(calls) == 1:
            return [], "linkedin:600"
        return [{"title": term}], ""

    scrape.run_searches(
        ["Head of Engineering"],
        ["linkedin"],
        fetch,
        [],
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=lambda event: None,
    )
    assert calls == [60.0, 660.0]


def test_linkedin_limit_wait_names_the_blocked_role():
    clock = {"t": 0.0}
    calls = []
    events = []

    def fetch(site, term, offset=0):
        calls.append(clock["t"])
        if len(calls) == 1:
            return [], "linkedin"
        return [{"title": term}], ""

    scrape.run_searches(
        ["Head of Engineering", "VP Engineering"],
        ["linkedin"],
        fetch,
        [],
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=events.append,
    )
    held = [
        event for event in events
        if event["type"] == "wait" and event.get("holding") and event["reason"] == "limit"
    ]
    assert held[0]["term"] == "Head of Engineering"
    assert held[0]["seconds"] == 360


def test_naukri_miss_does_not_pause_the_next_role():
    clock = {"t": 0.0}
    calls = []

    def fetch(site, term, offset=0):
        calls.append((clock["t"], term))
        if term == "India Engineering Head":
            return [], "naukri-empty"
        return [{"title": term}], ""

    errors = []
    scrape.run_searches(
        ["India Engineering Head", "GCC Head"],
        ["naukri"],
        fetch,
        errors,
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=lambda event: None,
    )
    assert calls == [(0.0, "India Engineering Head"), (0.0, "GCC Head")]
    assert errors == ["Naukri returned no results for India Engineering Head."]


def test_linkedin_page_is_kept_when_the_next_page_is_limited():
    clock = {"t": 0.0}
    calls = []
    events = []

    def fetch(site, term, offset=0):
        calls.append((clock["t"], offset))
        if offset == 0:
            return [{"job_url": f"https://www.linkedin.com/jobs/view/{n}"} for n in range(10)], ""
        return [], "linkedin"

    jobs = scrape.run_searches(
        ["Head of Engineering"],
        ["linkedin"],
        fetch,
        [],
        results_wanted=40,
        sleep=lambda seconds: clock.__setitem__("t", clock["t"] + seconds),
        clock=lambda: clock["t"],
        emit_event=events.append,
    )
    assert calls == [(60.0, 0), (120.0, 10), (480.0, 10)]
    partials = [event for event in events if event["type"] == "progress" and event.get("partial")]
    assert len(partials) == 1 and len(partials[0]["jobs"]) == 10
    assert len(jobs) == 10


if __name__ == "__main__":
    test_portals_fetch_at_the_same_time()
    test_linkedin_rate_limit_leaves_naukri_running()
    test_linkedin_searches_keep_the_one_minute_gap()
    test_linkedin_pages_are_separate_requests()
    test_one_role_finishes_its_linkedin_pages_before_the_next_role()
    test_rate_limit_uses_linkedin_retry_after()
    test_linkedin_honors_a_longer_retry_after()
    test_linkedin_limit_wait_names_the_blocked_role()
    test_naukri_miss_does_not_pause_the_next_role()
    test_linkedin_page_is_kept_when_the_next_page_is_limited()
    print("ok")
