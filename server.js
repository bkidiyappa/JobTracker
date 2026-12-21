import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import express from "express";
import cron from "node-cron";
import { googleReady, loadAuthSettings } from "./lib/auth-settings.js";
import { cronFromDailyAt, loadConfig, saveConfig } from "./lib/config.js";
import { connectionSummary, saveConnections, withConnections } from "./lib/connections.js";
import { exchangeGoogleCode, googleAuthUrl } from "./lib/google-auth.js";
import { expectScrape, scrapeJobs, stopScrape } from "./lib/scrape.js";
import { createRunLog, isTerminalEvent } from "./lib/run-log.js";
import { meetsMinExperience } from "./lib/experience.js";
import { isSoftwareRole } from "./lib/software.js";
import {
  clearCookie,
  oauthCookie,
  OAUTH_COOKIE,
  openSeal,
  readCookies,
  SESSION_COOKIE,
  sessionCookie,
} from "./lib/session.js";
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
import {
  accountStats,
  clearSession,
  ensureAccount,
  findUser,
  publicUser,
  readUsers,
  updateUser,
  upsertGoogleUser,
  userIdFromSub,
  userPaths,
} from "./lib/users.js";

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const configPath = path.join(appRoot, "config.json");
const dataDir = path.join(appRoot, "data");
const authPath = path.join(appRoot, "auth.json");
const usersPath = path.join(dataDir, "users.json");
const KEPT_STATUSES = new Set(["applied", "interviewing", "offer"]);

function rootPaths(dir = dataDir, sharedConfig = configPath) {
  return {
    dir,
    config: sharedConfig,
    jobs: path.join(dir, "jobs.csv"),
    removed: path.join(dir, "removed.json"),
    lastRun: path.join(dir, "last-run.json"),
    termStatus: path.join(dir, "term-status.json"),
  };
}

function pruneSavedJobs(csvPath) {
  if (!fs.existsSync(csvPath)) return 0;
  const jobs = readJobs(csvPath);
  const kept = jobs.filter(
    (job) => isSoftwareRole(job) || KEPT_STATUSES.has(job.application_status),
  );
  const dropped = jobs.length - kept.length;
  if (dropped > 0) writeJobs(csvPath, kept);
  return dropped;
}

function pruneAll(dir) {
  let dropped = pruneSavedJobs(path.join(dir, "jobs.csv"));
  const usersDir = path.join(dir, "users");
  if (!fs.existsSync(usersDir)) return dropped;
  for (const entry of fs.readdirSync(usersDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    dropped += pruneSavedJobs(path.join(usersDir, entry.name, "jobs.csv"));
  }
  return dropped;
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

function siteKey(term, site) {
  return `${term}\0${site || ""}`;
}

function createWorkspace(key, paths, { schedule = true } = {}) {
  const fetchLog = createRunLog();
  let chain = Promise.resolve();
  let scrapeChain = Promise.resolve();
  let dailyTask = null;

  function locked(work) {
    const run = chain.then(work, work);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function readLastRun() {
    if (!fs.existsSync(paths.lastRun)) return null;
    return JSON.parse(fs.readFileSync(paths.lastRun, "utf8"));
  }

  function readTermStatus() {
    if (!fs.existsSync(paths.termStatus)) return {};
    const parsed = JSON.parse(fs.readFileSync(paths.termStatus, "utf8"));
    if (!parsed || typeof parsed !== "object") return {};
    const status = {};
    for (const [term, value] of Object.entries(parsed)) {
      status[term] = normalizeTermEntry(value);
    }
    return status;
  }

  function writeTermStatus(status) {
    fs.mkdirSync(paths.dir, { recursive: true });
    const clean = {};
    for (const [term, value] of Object.entries(status || {})) {
      clean[term] = normalizeTermEntry(value);
    }
    fs.writeFileSync(paths.termStatus, `${JSON.stringify(clean, null, 2)}\n`, "utf8");
  }

  async function runScrapeNow(config, onProgress) {
    expectScrape(key);
    const totals = { added: 0, already: 0, blocked: 0, ignored: 0, belowExperience: 0, fetched: 0 };
    const termAdded = new Map();
    const searchStarted = new Map();
    const searchElapsed = new Map();
    const waitPending = new Map();
    const waitElapsed = new Map();
    const waitHadGap = new Map();
    const waitHadLimit = new Map();
    const closeSearchSegment = (term, site) => {
      const id = siteKey(term, site);
      const started = searchStarted.get(id);
      if (started == null) return;
      searchElapsed.set(id, (searchElapsed.get(id) || 0) + (Date.now() - started));
      searchStarted.delete(id);
    };
    const commitPendingWait = (term, site) => {
      const id = siteKey(term, site);
      const pending = waitPending.get(id);
      if (!pending) return;
      waitElapsed.set(id, (waitElapsed.get(id) || 0) + pending.ms);
      if (pending.gap) waitHadGap.set(id, true);
      if (pending.limit) waitHadLimit.set(id, true);
      waitPending.delete(id);
    };
    const noteWait = (term, site, reason, seconds) => {
      const id = siteKey(term, site);
      const waitMs = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
      const pending = waitPending.get(id) || { ms: 0, gap: false, limit: false };
      pending.ms = Math.max(pending.ms, waitMs);
      if (reason === "limit") pending.limit = true;
      else pending.gap = true;
      waitPending.set(id, pending);
    };
    const timingFor = (id) => {
      const timing = {
        tookMs: Math.max(0, Math.round(searchElapsed.get(id) || 0)),
      };
      const waitMs = Math.max(0, Math.round(waitElapsed.get(id) || 0));
      if (waitMs > 0) timing.waitMs = waitMs;
      if (waitHadGap.get(id)) timing.waitGap = true;
      if (waitHadLimit.get(id)) timing.waitLimit = true;
      return timing;
    };
    const clearTiming = (id) => {
      searchElapsed.delete(id);
      waitElapsed.delete(id);
      waitHadGap.delete(id);
      waitHadLimit.delete(id);
      waitPending.delete(id);
    };
    const scraped = await scrapeJobs(config, async (event) => {
      if (event.type === "start") {
        const id = siteKey(event.term, event.site);
        commitPendingWait(event.term, event.site);
        searchStarted.set(id, Date.now());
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
      const id = siteKey(event.term, event.site);
      const timing = timingFor(id);
      if (!event.partial) clearTiming(id);
      const batch = Array.isArray(event.jobs) ? event.jobs : [];
      const added = await locked(() => {
        const software = batch.filter((job) => isSoftwareRole(job));
        const kept = software.filter((job) => meetsMinExperience(job, config.minExperience));
        const merged = mergeJobs(readJobs(paths.jobs), kept, new Date(), readRemoved(paths.removed));
        if (merged.added || merged.already) writeJobs(paths.jobs, merged.jobs);
        totals.added += merged.added;
        totals.already += merged.already;
        totals.blocked += merged.blocked;
        totals.ignored += batch.length - software.length;
        totals.belowExperience += software.length - kept.length;
        totals.fetched += batch.length;
        const soFar = (termAdded.get(id) || 0) + merged.added;
        termAdded.set(id, soFar);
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
    }, key);
    const summary = {
      ...totals,
      errors: scraped.errors,
      stopped: Boolean(scraped.stopped),
      at: new Date().toISOString(),
    };
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.lastRun, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
    return summary;
  }

  function runScrape(config, onProgress) {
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

  function applySchedule(config) {
    if (dailyTask) dailyTask.stop();
    dailyTask = null;
    if (!schedule || !config.scheduleEnabled) return;
    const expression = cronFromDailyAt(config.dailyAt);
    dailyTask = cron.schedule(
      expression,
      () => {
        const saved = loadConfig(paths.config);
        runScrape({ ...saved, sites: saved.scheduleSites }, (event) => {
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

  function stop() {
    return stopScrape(key);
  }

  function resetData(body) {
    const clearJobs = body.jobs !== false;
    const clearRemoved = body.removed !== false;
    const clearTerms = body.termStatus !== false;
    const clearLastRun = body.lastRun !== false;
    fs.mkdirSync(paths.dir, { recursive: true });
    if (clearJobs) writeJobs(paths.jobs, []);
    if (clearRemoved) writeRemoved(paths.removed, new Set());
    if (clearTerms) writeTermStatus({});
    if (clearLastRun && fs.existsSync(paths.lastRun)) fs.unlinkSync(paths.lastRun);
    fetchLog.clearHistory();
    return {
      jobs: clearJobs,
      removed: clearRemoved,
      termStatus: clearTerms,
      lastRun: clearLastRun,
    };
  }

  return {
    key,
    paths,
    fetchLog,
    locked,
    readLastRun,
    readTermStatus,
    runScrape,
    applySchedule,
    stop,
    resetData,
  };
}

function openFetchStream(log, req, res, after = 0) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  let closed = false;
  const snapshot = log.snapshot();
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
  unsubscribe = log.subscribe((event, index) => {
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
  if (!log.isRunning()) end();
}

function runningAsCli() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

export function createApp(options = {}) {
  const storeDir = options.dataDir || dataDir;
  const accountFile = options.usersPath || path.join(storeDir, "users.json");
  const settings = options.auth || loadAuthSettings(options.authPath || authPath, {
    persistSecret: options.persistSecret === true,
  });
  const exchange = options.exchangeGoogleCode || exchangeGoogleCode;
  const enableSchedule = options.schedule !== false;
  const workspaces = new Map();

  function workspaceFor(userId) {
    const id = userIdFromSub(userId);
    let workspace = workspaces.get(id);
    if (!workspace) {
      workspace = createWorkspace(id, userPaths(storeDir, id), { schedule: enableSchedule });
      workspaces.set(id, workspace);
    }
    return workspace;
  }

  function scheduleUser(user) {
    if (!enableSchedule || user.disabled) return;
    const workspace = workspaceFor(user.id);
    workspace.applySchedule(loadConfig(workspace.paths.config));
  }

  if (enableSchedule) {
    for (const user of readUsers(accountFile)) scheduleUser(user);
  }

  const secureCookie = settings.publicUrl.startsWith("https://");

  function redirectUri(req) {
    if (settings.publicUrl) return `${settings.publicUrl}/auth/google/callback`;
    return `${req.protocol}://${req.get("host")}/auth/google/callback`;
  }

  function attachUser(req, _res, next) {
    req.user = null;
    req.workspace = null;
    if (!settings.sessionSecret) return next();
    const cookies = readCookies(req.headers.cookie);
    const payload = openSeal(cookies[SESSION_COOKIE], settings.sessionSecret);
    if (!payload?.uid) return next();
    const user = findUser(accountFile, payload.uid);
    if (!user || user.disabled || !payload.sid || payload.sid !== user.sessionId) return next();
    req.user = user;
    next();
  }

  function requireUser(req, res, next) {
    if (!req.user) {
      res.status(401).json({ error: "Sign in required." });
      return;
    }
    req.workspace = workspaceFor(req.user.id);
    next();
  }

  function requireAdmin(req, res, next) {
    if (req.user?.role !== "admin") {
      res.status(403).json({ error: "Admin only." });
      return;
    }
    next();
  }

  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(attachUser);

  app.get("/login", (req, res) => {
    if (req.user) {
      res.redirect("/");
      return;
    }
    res.sendFile(path.join(appRoot, "public", "login.html"));
  });

  app.get("/auth/google", (req, res) => {
    if (!googleReady(settings)) {
      res.redirect("/login?error=not_configured");
      return;
    }
    const state = crypto.randomBytes(16).toString("base64url");
    res.setHeader("Set-Cookie", oauthCookie(state, settings.sessionSecret, secureCookie));
    res.redirect(googleAuthUrl({
      clientId: settings.clientId,
      redirectUri: redirectUri(req),
      state,
    }));
  });

  app.get("/auth/google/callback", async (req, res) => {
    if (!googleReady(settings)) {
      res.redirect("/login?error=not_configured");
      return;
    }
    const cookies = readCookies(req.headers.cookie);
    const pending = openSeal(cookies[OAUTH_COOKIE], settings.sessionSecret);
    const code = String(req.query.code || "");
    const state = String(req.query.state || "");
    const clearOauth = clearCookie(OAUTH_COOKIE, secureCookie);
    const fail = (error) => {
      res.setHeader("Set-Cookie", clearOauth);
      res.redirect(`/login?error=${error}`);
    };
    if (!code || !pending?.state || pending.state !== state || req.query.error) {
      fail("denied");
      return;
    }
    try {
      const profile = await exchange({
        clientId: settings.clientId,
        clientSecret: settings.clientSecret,
        code,
        redirectUri: redirectUri(req),
      });
      if (!profile.email || !profile.emailVerified || !profile.sub) {
        fail("unverified");
        return;
      }
      const result = upsertGoogleUser(accountFile, profile, { adminEmails: settings.adminEmails });
      if (result.disabled) {
        fail("disabled");
        return;
      }
      ensureAccount(storeDir, result.user);
      scheduleUser(result.user);
      res.setHeader("Set-Cookie", [
        clearOauth,
        sessionCookie(result.user.id, result.user.sessionId, settings.sessionSecret, secureCookie),
      ]);
      res.redirect("/");
    } catch (error) {
      console.error("Google sign-in failed:", error.message);
      fail("failed");
    }
  });

  app.get("/api/me", (req, res) => {
    if (!req.user) {
      res.status(401).json({ error: "Sign in required." });
      return;
    }
    res.json(publicUser(req.user));
  });

  app.post("/api/logout", (req, res) => {
    if (req.user) clearSession(accountFile, req.user.id);
    res.setHeader("Set-Cookie", clearCookie(SESSION_COOKIE, secureCookie));
    res.json({ ok: true });
  });

  app.use("/api", requireUser);

  app.get("/api/config", (req, res) => {
    res.json({ ...loadConfig(req.workspace.paths.config), sitesAvailable: SITES });
  });

  app.put("/api/config", (req, res) => {
    const config = saveConfig(req.workspace.paths.config, {
      ...loadConfig(req.workspace.paths.config),
      ...req.body,
    });
    req.workspace.applySchedule(config);
    res.json(config);
  });

  app.get("/api/jobs", (req, res) => {
    const workspace = req.workspace;
    workspace.locked(() => {
      const jobs = readJobs(workspace.paths.jobs);
      let annotated = jobs;
      try {
        annotated = withConnections(jobs, workspace.paths.connections);
      } catch (error) {
        console.error("Could not read connections:", error.message);
      }
      res.json(annotated);
    }).catch((error) => {
      res.status(500).json({ error: error.message });
    });
  });

  app.get("/api/connections", (req, res) => {
    try {
      res.json(connectionSummary(req.workspace.paths.connections));
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  app.put(
    "/api/connections",
    express.text({ type: ["text/csv", "text/plain"], limit: "5mb" }),
    (req, res) => {
      if (typeof req.body !== "string" || !req.body.trim()) {
        res.status(400).json({ error: "Upload a LinkedIn Connections.csv file." });
        return;
      }
      try {
        saveConnections(req.workspace.paths.connections, req.body);
        res.json(connectionSummary(req.workspace.paths.connections));
      } catch (error) {
        res.status(400).json({ error: error.message });
      }
    },
  );

  app.delete("/api/connections", (req, res) => {
    const file = req.workspace.paths.connections;
    if (fs.existsSync(file)) fs.unlinkSync(file);
    res.json({ uploaded: false });
  });

  app.get("/api/last-run", (req, res) => {
    res.json(req.workspace.readLastRun());
  });

  app.get("/api/term-status", (req, res) => {
    res.json(req.workspace.readTermStatus());
  });

  app.delete("/api/jobs", (req, res) => {
    const workspace = req.workspace;
    const jobUrl = req.body?.jobUrl;
    workspace.locked(() => {
      const result = removeJob(readJobs(workspace.paths.jobs), jobUrl);
      if (!result) {
        res.status(404).json({ error: "Job not found" });
        return;
      }
      const removed = readRemoved(workspace.paths.removed);
      removed.add(result.key);
      writeRemoved(workspace.paths.removed, removed);
      writeJobs(workspace.paths.jobs, result.jobs);
      res.json({ ok: true });
    }).catch((error) => {
      if (!res.headersSent) res.status(500).json({ error: error.message });
    });
  });

  app.patch("/api/jobs", (req, res) => {
    const workspace = req.workspace;
    const { jobUrl, applicationStatus } = req.body || {};
    workspace.locked(() => {
      const jobs = readJobs(workspace.paths.jobs);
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
      writeJobs(workspace.paths.jobs, updated);
      res.json({ ok: true });
    }).catch((error) => {
      if (!res.headersSent) res.status(500).json({ error: error.message });
    });
  });

  app.get("/api/scrape/status", (req, res) => {
    res.json(req.workspace.fetchLog.snapshot());
  });

  app.get("/api/scrape/events", (req, res) => {
    openFetchStream(req.workspace.fetchLog, req, res, Number(req.query.after) || 0);
  });

  app.post("/api/scrape/stop", (req, res) => {
    res.json({ ok: true, stopped: req.workspace.stop() });
  });

  app.get("/api/account/stats", (req, res) => {
    const workspace = req.workspace;
    workspace.locked(() => {
      const stats = accountStats(workspace.paths);
      res.json({ ...stats, fetching: workspace.fetchLog.isRunning() });
    }).catch((error) => {
      res.status(500).json({ error: error.message });
    });
  });

  app.post("/api/account/reset", (req, res) => {
    const workspace = req.workspace;
    if (workspace.fetchLog.isRunning()) {
      res.status(409).json({ error: "Stop the running fetch before resetting." });
      return;
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    workspace.locked(() => {
      res.json({ ok: true, cleared: workspace.resetData(body) });
    }).catch((error) => {
      if (!res.headersSent) res.status(500).json({ error: error.message });
    });
  });

  app.get("/api/admin/users", requireAdmin, (req, res) => {
    const users = readUsers(accountFile).map((user) => publicUser(user));
    users.sort((a, b) => a.email.localeCompare(b.email));
    res.json(users);
  });

  app.patch("/api/admin/users/:id", requireAdmin, (req, res) => {
    try {
      const user = updateUser(accountFile, req.params.id, req.body || {}, { actorId: req.user.id });
      if (!user) {
        res.status(404).json({ error: "Account not found" });
        return;
      }
      const workspace = workspaces.get(user.id);
      if (user.disabled) {
        workspace?.stop();
        workspace?.applySchedule({ scheduleEnabled: false, timezone: "Asia/Kolkata" });
      } else if (workspace) {
        workspace.applySchedule(loadConfig(workspace.paths.config));
      }
      res.json(publicUser(user));
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message });
    }
  });

  app.post("/api/scrape", async (req, res) => {
    const workspace = req.workspace;
    if (!workspace.fetchLog.reserve()) {
      res.status(409).json({ error: "A fetch is already running." });
      return;
    }
    openFetchStream(workspace.fetchLog, req, res, 0);
    try {
      const config = req.body?.save === false
        ? loadConfig(workspace.paths.config)
        : saveConfig(workspace.paths.config, { ...loadConfig(workspace.paths.config), ...req.body });
      if (req.body?.save !== false) workspace.applySchedule(config);
      const override = req.body?.save === false ? { ...config, ...req.body } : config;
      const summary = await workspace.runScrape(override, (event) => workspace.fetchLog.record(event));
      workspace.fetchLog.record({ type: summary.stopped ? "stopped" : "done", ...summary });
    } catch (error) {
      workspace.fetchLog.record({ type: "error", error: error.message });
    }
  });

  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const page = req.path === "/" || req.path === "/index.html" || req.path === "/admin.html";
    if (page && !req.user) {
      res.redirect("/login");
      return;
    }
    next();
  });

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

  return app;
}

export function runScrape(config, onProgress) {
  const workspace = createWorkspace("cli", rootPaths(), { schedule: false });
  return workspace.runScrape(config, onProgress);
}

if (runningAsCli()) {
  const scrapeOnce = process.argv.includes("--scrape-once");
  if (scrapeOnce) {
    const summary = await runScrape(loadConfig(configPath));
    console.log(JSON.stringify(summary, null, 2));
    process.exit(0);
  }

  const dropped = pruneAll(dataDir);
  if (dropped) console.log(`Removed ${dropped} non-software jobs from the saved list`);
  const settings = loadAuthSettings(authPath, { persistSecret: true });
  const port = Number(process.env.PORT) || 3000;
  createApp({ auth: settings, persistSecret: false }).listen(port, () => {
    console.log(`JobTracker http://localhost:${port}`);
    if (googleReady(settings)) {
      const base = settings.publicUrl || `http://localhost:${port}`;
      console.log(`Google sign-in redirect: ${base}/auth/google/callback`);
    } else {
      console.log("Google sign-in is not configured. Add credentials to auth.json.");
    }
  });
}
