import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cron from "node-cron";
import { cronFromDailyAt, loadConfig, saveConfig } from "./lib/config.js";
import { expectScrape, scrapeJobs, stopScrape } from "./lib/scrape.js";
import { createRunLog, isTerminalEvent } from "./lib/run-log.js";
import { meetsMinExperience } from "./lib/experience.js";
import { isSoftwareRole } from "./lib/software.js";
import {
  applyStatus,
  mergeJobs,
  readJobs,
  readRemoved,
  removeJob,
  SITES,
  writeJobs,
  writeRemoved,
} from "./lib/store.js";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(appRoot, "config.json");
const dataDir = path.join(appRoot, "data");
const csvPath = path.join(dataDir, "jobs.csv");
const removedPath = path.join(dataDir, "removed.json");
const lastRunPath = path.join(dataDir, "last-run.json");
const termStatusPath = path.join(dataDir, "term-status.json");
const KEPT_STATUSES = new Set(["applied", "interviewing", "offer"]);

let chain = Promise.resolve();
function locked(work) {
  const run = chain.then(work, work);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

let scrapeChain = Promise.resolve();
const fetchLog = createRunLog();

function openFetchStream(req, res, after = 0) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  let closed = false;
  const snapshot = fetchLog.snapshot();
  let seen = snapshot.events.length;
  let replaying = true;
  const queued = [];
  let unsubscribe = () => {};
  const end = () => {
    if (closed) return;
    closed = true;
    unsubscribe();
    try {
      if (!res.writableEnded) res.end();
    } catch {
      /* The browser already went away. The fetch keeps running. */
    }
  };
  const write = (event) => {
    if (closed) return;
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      end();
    }
  };
  const deliver = (event) => {
    write(event);
    if (isTerminalEvent(event)) end();
  };
  unsubscribe = fetchLog.subscribe((event, index) => {
    if (closed || index < seen) return;
    seen = index + 1;
    if (replaying) queued.push(event);
    else deliver(event);
  });
  res.on("close", end);
  res.on("error", end);
  for (let index = Math.max(0, after); index < snapshot.events.length; index += 1) {
    deliver(snapshot.events[index]);
    if (closed) return;
  }
  replaying = false;
  for (const event of queued) {
    deliver(event);
    if (closed) return;
  }
  if (!fetchLog.isRunning()) end();
}

function readLastRun() {
  if (!fs.existsSync(lastRunPath)) return null;
  return JSON.parse(fs.readFileSync(lastRunPath, "utf8"));
}

function normalizeSiteEntry(entry) {
  if (!entry?.at) return null;
  const normalized = {
    at: String(entry.at),
    added: Number(entry.added) || 0,
  };
  const tookMs = Number(entry.tookMs);
  if (Number.isFinite(tookMs) && tookMs >= 0) normalized.tookMs = Math.round(tookMs);
  const waitMs = Number(entry.waitMs);
  if (Number.isFinite(waitMs) && waitMs > 0) normalized.waitMs = Math.round(waitMs);
  if (entry.waitGap) normalized.waitGap = true;
  if (entry.waitLimit) normalized.waitLimit = true;
  return normalized;
}

function normalizeTermEntry(value) {
  if (!value || typeof value !== "object") return { sites: {} };
  if (value.sites && typeof value.sites === "object") {
    const sites = {};
    for (const [site, entry] of Object.entries(value.sites)) {
      const normalized = normalizeSiteEntry(entry);
      if (normalized) sites[site] = normalized;
    }
    return { sites };
  }
  if (!value.at) return { sites: {} };
  const sites = {};
  if (value.site) {
    const normalized = normalizeSiteEntry(value);
    if (normalized) sites[String(value.site)] = normalized;
  }
  return { sites };
}

function readTermStatus() {
  if (!fs.existsSync(termStatusPath)) return {};
  const parsed = JSON.parse(fs.readFileSync(termStatusPath, "utf8"));
  if (!parsed || typeof parsed !== "object") return {};
  const status = {};
  for (const [term, value] of Object.entries(parsed)) {
    status[term] = normalizeTermEntry(value);
  }
  return status;
}

function writeTermStatus(status) {
  fs.mkdirSync(dataDir, { recursive: true });
  const clean = {};
  for (const [term, value] of Object.entries(status || {})) {
    clean[term] = normalizeTermEntry(value);
  }
  fs.writeFileSync(termStatusPath, `${JSON.stringify(clean, null, 2)}\n`, "utf8");
}

function pruneSavedJobs() {
  if (!fs.existsSync(csvPath)) return 0;
  const jobs = readJobs(csvPath);
  const kept = jobs.filter(
    (job) => isSoftwareRole(job) || KEPT_STATUSES.has(job.application_status),
  );
  const dropped = jobs.length - kept.length;
  if (dropped > 0) writeJobs(csvPath, kept);
  return dropped;
}

function siteKey(term, site) {
  return `${term}\0${site || ""}`;
}

async function runScrapeNow(config, onProgress) {
  expectScrape();
  const totals = { added: 0, already: 0, blocked: 0, ignored: 0, belowExperience: 0, fetched: 0 };
  const termAdded = new Map();
  const searchStarted = new Map();
  const searchElapsed = new Map();
  const waitPending = new Map();
  const waitElapsed = new Map();
  const waitHadGap = new Map();
  const waitHadLimit = new Map();
  const closeSearchSegment = (term, site) => {
    const key = siteKey(term, site);
    const started = searchStarted.get(key);
    if (started == null) return;
    searchElapsed.set(key, (searchElapsed.get(key) || 0) + (Date.now() - started));
    searchStarted.delete(key);
  };
  const commitPendingWait = (term, site) => {
    const key = siteKey(term, site);
    const pending = waitPending.get(key);
    if (!pending) return;
    waitElapsed.set(key, (waitElapsed.get(key) || 0) + pending.ms);
    if (pending.gap) waitHadGap.set(key, true);
    if (pending.limit) waitHadLimit.set(key, true);
    waitPending.delete(key);
  };
  const noteWait = (term, site, reason, seconds) => {
    const key = siteKey(term, site);
    const waitMs = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
    const pending = waitPending.get(key) || { ms: 0, gap: false, limit: false };
    // Same pause can emit a queued wait and then a holding wait; keep the larger figure once.
    pending.ms = Math.max(pending.ms, waitMs);
    if (reason === "limit") pending.limit = true;
    else pending.gap = true;
    waitPending.set(key, pending);
  };
  const timingFor = (key) => {
    const timing = {
      tookMs: Math.max(0, Math.round(searchElapsed.get(key) || 0)),
    };
    const waitMs = Math.max(0, Math.round(waitElapsed.get(key) || 0));
    if (waitMs > 0) timing.waitMs = waitMs;
    if (waitHadGap.get(key)) timing.waitGap = true;
    if (waitHadLimit.get(key)) timing.waitLimit = true;
    return timing;
  };
  const clearTiming = (key) => {
    searchElapsed.delete(key);
    waitElapsed.delete(key);
    waitHadGap.delete(key);
    waitHadLimit.delete(key);
    waitPending.delete(key);
  };
  const scraped = await scrapeJobs(config, async (event) => {
    if (event.type === "start") {
      const key = siteKey(event.term, event.site);
      commitPendingWait(event.term, event.site);
      searchStarted.set(key, Date.now());
      onProgress?.(event);
      return;
    }
    if (event.type === "wait") {
      closeSearchSegment(event.term, event.site);
      noteWait(event.term, event.site, event.reason, event.seconds);
      onProgress?.(event);
      return;
    }
    if (event.type !== "progress") return;
    closeSearchSegment(event.term, event.site);
    commitPendingWait(event.term, event.site);
    const key = siteKey(event.term, event.site);
    const timing = timingFor(key);
    if (!event.partial) clearTiming(key);
    const batch = Array.isArray(event.jobs) ? event.jobs : [];
    const added = await locked(() => {
      const software = batch.filter((job) => isSoftwareRole(job));
      const kept = software.filter((job) => meetsMinExperience(job, config.minExperience));
      const merged = mergeJobs(readJobs(csvPath), kept, new Date(), readRemoved(removedPath));
      if (merged.added || merged.already) writeJobs(csvPath, merged.jobs);
      totals.added += merged.added;
      totals.already += merged.already;
      totals.blocked += merged.blocked;
      totals.ignored += batch.length - software.length;
      totals.belowExperience += software.length - kept.length;
      totals.fetched += batch.length;
      const soFar = (termAdded.get(key) || 0) + merged.added;
      termAdded.set(key, soFar);
      const termStatus = readTermStatus();
      const current = normalizeTermEntry(termStatus[event.term]);
      if (event.site) {
        current.sites[event.site] = {
          at: new Date().toISOString(),
          added: soFar,
          ...timing,
        };
      }
      termStatus[event.term] = current;
      writeTermStatus(termStatus);
      return merged.added;
    });
    onProgress?.({
      type: "progress",
      term: event.term,
      site: event.site,
      added,
      ...timing,
      partial: Boolean(event.partial),
    });
  });
  const summary = {
    ...totals,
    errors: scraped.errors,
    stopped: Boolean(scraped.stopped),
    at: new Date().toISOString(),
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(lastRunPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  return summary;
}

export function runScrape(config, onProgress) {
  const run = scrapeChain.then(
    () => runScrapeNow(config, onProgress),
    () => runScrapeNow(config, onProgress),
  );
  scrapeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

let dailyTask = null;
function applySchedule(config) {
  if (dailyTask) dailyTask.stop();
  dailyTask = null;
  if (!config.scheduleEnabled) return;
  const expression = cronFromDailyAt(config.dailyAt);
  dailyTask = cron.schedule(
    expression,
    () => {
      runScrape(loadConfig(configPath), (event) => {
        if (!fetchLog.isRunning()) fetchLog.reset();
        fetchLog.record(event);
      }).then((summary) => {
        fetchLog.record({ type: summary.stopped ? "stopped" : "done", ...summary });
      }).catch((error) => {
        fetchLog.record({ type: "error", error: error.message });
        console.error("Daily fetch failed:", error.message);
      });
    },
    { timezone: config.timezone },
  );
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.get("/experience.js", (_req, res) => {
    res.type("application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(appRoot, "lib", "experience.js"));
  });
  app.use(express.static(path.join(appRoot, "public"), {
    etag: true,
    maxAge: 0,
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-cache");
    },
  }));

  app.get("/api/config", (_req, res) => {
    res.json({ ...loadConfig(configPath), sitesAvailable: SITES });
  });

  app.put("/api/config", (req, res) => {
    const config = saveConfig(configPath, req.body);
    applySchedule(config);
    res.json(config);
  });

  app.get("/api/jobs", (_req, res) => {
    locked(() => res.json(readJobs(csvPath))).catch((error) => {
      res.status(500).json({ error: error.message });
    });
  });

  app.get("/api/last-run", (_req, res) => {
    res.json(readLastRun());
  });

  app.get("/api/term-status", (_req, res) => {
    res.json(readTermStatus());
  });

  app.delete("/api/jobs", (req, res) => {
    const jobUrl = req.body?.jobUrl;
    locked(() => {
      const result = removeJob(readJobs(csvPath), jobUrl);
      if (!result) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      const removed = readRemoved(removedPath);
      removed.add(result.key);
      writeRemoved(removedPath, removed);
      writeJobs(csvPath, result.jobs);
      res.json({ ok: true });
    }).catch((error) => {
      if (!res.headersSent) res.status(500).json({ error: error.message });
    });
  });

  app.patch("/api/jobs", (req, res) => {
    const { jobUrl, applicationStatus } = req.body || {};
    locked(() => {
      const jobs = readJobs(csvPath);
      let updated;
      try {
        updated = applyStatus(jobs, jobUrl, applicationStatus);
      } catch (error) {
        res.status(400).json({ error: error.message });
        return;
      }
      if (!updated) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      writeJobs(csvPath, updated);
      res.json({ ok: true });
    }).catch((error) => {
      if (!res.headersSent) res.status(500).json({ error: error.message });
    });
  });

  app.get("/api/scrape/status", (_req, res) => {
    res.json(fetchLog.snapshot());
  });

  app.get("/api/scrape/events", (req, res) => {
    openFetchStream(req, res, Number(req.query.after) || 0);
  });

  app.post("/api/scrape/stop", (_req, res) => {
    res.json({ ok: true, stopped: stopScrape() });
  });

  app.get("/api/admin/stats", (_req, res) => {
    locked(() => {
      const jobs = fs.existsSync(csvPath) ? readJobs(csvPath) : [];
      const removed = fs.existsSync(removedPath) ? readRemoved(removedPath) : new Set();
      const terms = readTermStatus();
      res.json({
        jobs: jobs.length,
        removed: removed.size,
        terms: Object.keys(terms).length,
        lastRun: readLastRun(),
        fetching: fetchLog.isRunning(),
      });
    }).catch((error) => {
      res.status(500).json({ error: error.message });
    });
  });

  app.post("/api/admin/reset", (req, res) => {
    if (fetchLog.isRunning()) {
      res.status(409).json({ error: "Stop the running fetch before resetting." });
      return;
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const clearJobs = body.jobs !== false;
    const clearRemoved = body.removed !== false;
    const clearTerms = body.termStatus !== false;
    const clearLastRun = body.lastRun !== false;
    locked(() => {
      fs.mkdirSync(dataDir, { recursive: true });
      if (clearJobs) writeJobs(csvPath, []);
      if (clearRemoved) writeRemoved(removedPath, new Set());
      if (clearTerms) writeTermStatus({});
      if (clearLastRun && fs.existsSync(lastRunPath)) fs.unlinkSync(lastRunPath);
      fetchLog.clearHistory();
      res.json({
        ok: true,
        cleared: {
          jobs: clearJobs,
          removed: clearRemoved,
          termStatus: clearTerms,
          lastRun: clearLastRun,
        },
      });
    }).catch((error) => {
      if (!res.headersSent) res.status(500).json({ error: error.message });
    });
  });

  app.post("/api/scrape", async (req, res) => {
    if (!fetchLog.reserve()) {
      res.status(409).json({ error: "A fetch is already running." });
      return;
    }
    openFetchStream(req, res, 0);
    try {
      const config = req.body?.save === false
        ? loadConfig(configPath)
        : saveConfig(configPath, { ...loadConfig(configPath), ...req.body });
      if (req.body?.save !== false) applySchedule(config);
      const override = req.body?.save === false ? { ...config, ...req.body } : config;
      const summary = await runScrape(override, (event) => fetchLog.record(event));
      fetchLog.record({ type: summary.stopped ? "stopped" : "done", ...summary });
    } catch (error) {
      fetchLog.record({ type: "error", error: error.message });
    }
  });

  return app;
}

const scrapeOnce = process.argv.includes("--scrape-once");
if (scrapeOnce) {
  const summary = await runScrape(loadConfig(configPath));
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

const dropped = pruneSavedJobs();
if (dropped) console.log(`Removed ${dropped} non-software jobs from the saved list`);
const config = loadConfig(configPath);
applySchedule(config);
const port = Number(process.env.PORT) || 3000;
createApp().listen(port, () => {
  console.log(`JobTracker http://localhost:${port}`);
  if (config.scheduleEnabled) {
    console.log(`Daily fetch at ${config.dailyAt} ${config.timezone}`);
  }
});
