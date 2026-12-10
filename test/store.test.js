import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyStatus, jobKey, mergeJobs, readJobs, removeJob, writeJobs } from "../lib/store.js";

test("same listing is not added twice and status is kept", () => {
  const first = mergeJobs([], [
    { job_url: "https://www.naukri.com/job-listings-director-bengaluru", title: "Director", company: "Okta", site: "naukri" },
    { job_url: "https://www.naukri.com/job-listings-director-bengaluru", title: "Director", company: "Okta", site: "naukri" },
  ], new Date("2026-10-25T10:00:00"));
  assert.equal(first.added, 1);
  assert.equal(first.jobs[0].application_status, "new");

  const marked = applyStatus(first.jobs, first.jobs[0].job_url, "applied", new Date("2026-10-26T10:00:00"));
  const second = mergeJobs(marked, [
    { job_url: "https://www.naukri.com/job-listings-director-bengaluru?utm_source=share", title: "Director of Engineering", company: "Okta", site: "naukri" },
  ], new Date("2026-10-27T10:00:00"));
  assert.equal(second.added, 0);
  assert.equal(second.already, 1);
  assert.equal(second.jobs.length, 1);
  assert.equal(second.jobs[0].application_status, "applied");
  assert.equal(second.jobs[0].status_updated_at, "2026-10-26");
  assert.equal(second.jobs[0].title, "Director of Engineering");
});

test("later searches keep the original search term and add the new one", () => {
  const url = "https://www.linkedin.com/jobs/view/999";
  const first = mergeJobs([], [
    { job_url: url, title: "Director of Engineering", search_term: "Director of Engineering", site: "linkedin" },
    { job_url: url, title: "Director of Engineering", search_term: "Head of Engineering", site: "linkedin" },
  ]);
  assert.equal(first.added, 1);
  assert.equal(first.jobs[0].search_term, "Director of Engineering, Head of Engineering");

  const second = mergeJobs(first.jobs, [
    { job_url: url, title: "Director of Engineering", search_term: "VP Engineering", site: "linkedin" },
  ]);
  assert.equal(second.already, 1);
  assert.equal(second.jobs[0].search_term, "Director of Engineering, Head of Engineering, VP Engineering");
});

test("a removed listing is not added again", () => {
  const url = "https://www.naukri.com/job-listings-fleet-engineer";
  const first = mergeJobs([], [{ job_url: url, title: "Fleet Engineer", site: "naukri" }]);
  const removed = removeJob(first.jobs, url);
  assert.ok(removed);
  const second = mergeJobs(removed.jobs, [{ job_url: url, title: "Fleet Engineer", site: "naukri" }], new Date(), new Set([removed.key]));
  assert.equal(second.added, 0);
  assert.equal(second.blocked, 1);
  assert.equal(second.jobs.length, 0);
});

test("csv round trip keeps application status", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobspy-"));
  const csvPath = path.join(dir, "jobs.csv");
  const merged = mergeJobs([], [
    { job_url: "https://www.linkedin.com/jobs/view/123", title: "CTO, Bengaluru", company: "Noora Health", site: "linkedin" },
  ]);
  const updated = applyStatus(merged.jobs, merged.jobs[0].job_url, "interviewing");
  writeJobs(csvPath, updated);
  const loaded = readJobs(csvPath);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].application_status, "interviewing");
  assert.equal(loaded[0].company, "Noora Health");
  assert.equal(jobKey(loaded[0].job_url), "https://www.linkedin.com/jobs/view/123");
});
