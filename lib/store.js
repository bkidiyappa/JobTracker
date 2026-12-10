import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";

export const STATUSES = [
  "new",
  "applied",
  "interviewing",
  "rejected",
  "offer",
  "skipped",
];

export const SITES = [
  "naukri",
  "linkedin",
  "indeed",
  "glassdoor",
  "zip_recruiter",
  "bayt",
  "bdjobs",
  "hellowork",
];

export const COLUMNS = [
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
  "application_status",
  "status_updated_at",
  "first_seen_at",
];

export function jobKey(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    parsed.hash = "";
    for (const name of ["trk", "trackingId", "refId", "utm_source", "utm_medium"]) {
      parsed.searchParams.delete(name);
    }
    const query = parsed.searchParams.toString();
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, "")}${query ? `?${query}` : ""}`;
  } catch {
    return raw;
  }
}

export function dayStamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function retainSearchTerms(...values) {
  const terms = [];
  for (const value of values) {
    for (const part of String(value || "").split(",")) {
      const term = part.trim();
      if (term && !terms.includes(term)) terms.push(term);
    }
  }
  return terms.join(", ");
}

function blankJob(raw) {
  const job = {};
  for (const column of COLUMNS) job[column] = raw?.[column] ?? "";
  return job;
}

export function mergeJobs(existing, incoming, now = new Date(), removed = new Set()) {
  const byKey = new Map();
  for (const job of existing) {
    const key = jobKey(job.job_url);
    if (key) byKey.set(key, blankJob(job));
  }

  let added = 0;
  let already = 0;
  let blocked = 0;
  const seen = new Set();
  for (const raw of incoming) {
    const key = jobKey(raw.job_url);
    if (!key) continue;
    if (removed.has(key)) {
      if (!seen.has(key)) blocked += 1;
      seen.add(key);
      continue;
    }
    const prior = byKey.get(key);
    if (seen.has(key) && prior) {
      prior.search_term = retainSearchTerms(prior.search_term, raw.search_term);
      continue;
    }
    seen.add(key);
    if (prior) {
      already += 1;
      const fresh = blankJob(raw);
      fresh.application_status = prior.application_status || "new";
      fresh.status_updated_at = prior.status_updated_at || "";
      fresh.first_seen_at = prior.first_seen_at || dayStamp(now);
      fresh.search_term = retainSearchTerms(prior.search_term, fresh.search_term);
      fresh.job_url = prior.job_url || fresh.job_url;
      byKey.set(key, fresh);
    } else {
      added += 1;
      const created = blankJob(raw);
      created.application_status = "new";
      created.status_updated_at = "";
      created.first_seen_at = dayStamp(now);
      byKey.set(key, created);
    }
  }

  return { jobs: [...byKey.values()], added, already, blocked };
}

export function removeJob(jobs, jobUrl) {
  const key = jobKey(jobUrl);
  if (!key) return null;
  const next = jobs.filter((job) => jobKey(job.job_url) !== key);
  return next.length === jobs.length ? null : { jobs: next, key };
}

export function readRemoved(filePath) {
  if (!fs.existsSync(filePath)) return new Set();
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const keys = Array.isArray(parsed) ? parsed : parsed.keys;
  return new Set((keys || []).map((key) => String(key)));
}

export function writeRemoved(filePath, keys) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const body = `${JSON.stringify({ keys: [...keys].sort() }, null, 2)}\n`;
  fs.writeFileSync(filePath, body, "utf8");
}

export function applyStatus(jobs, jobUrl, status, now = new Date()) {
  if (!STATUSES.includes(status)) {
    throw new Error(`Status must be one of: ${STATUSES.join(", ")}`);
  }
  const key = jobKey(jobUrl);
  let found = false;
  const next = jobs.map((job) => {
    if (jobKey(job.job_url) !== key) return job;
    found = true;
    return {
      ...blankJob(job),
      application_status: status,
      status_updated_at: dayStamp(now),
    };
  });
  return found ? next : null;
}

export function readJobs(csvPath) {
  if (!fs.existsSync(csvPath)) return [];
  const text = fs.readFileSync(csvPath, "utf8");
  if (!text.trim()) return [];
  return parse(text, {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
  }).map((row) => blankJob(row));
}

export function writeJobs(csvPath, jobs) {
  fs.mkdirSync(path.dirname(csvPath), { recursive: true });
  const body = stringify(
    jobs.map((job) => blankJob(job)),
    { header: true, columns: COLUMNS, quoted: true },
  );
  const tmp = `${csvPath}.tmp`;
  fs.writeFileSync(tmp, `\uFEFF${body}`, "utf8");
  fs.renameSync(tmp, csvPath);
}
