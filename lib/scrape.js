import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

function friendlyFailure(log) {
  const text = String(log || "");
  const notes = [];
  if (text.includes("429")) {
    notes.push("LinkedIn is rate limiting. Wait a few minutes, then fetch again.");
  }
  if (text.includes("noOfJobs") || text.includes("no job count") || text.includes("Naukri")) {
    notes.push("Naukri did not return results. Try again in a few minutes.");
  }
  if (!notes.length) notes.push("The fetch failed. Try again in a few minutes.");
  return notes.join(" ");
}

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = appRoot;

const lanes = new Map();

function lane(key = "default") {
  let slot = lanes.get(key);
  if (!slot) {
    slot = { active: null, pendingCancel: 0, waiting: 0 };
    lanes.set(key, slot);
  }
  return slot;
}

export function expectScrape(key = "default") {
  lane(key).waiting += 1;
}

function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (process.platform === "win32" && child.pid) {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  child.kill("SIGKILL");
}

export function beginScrape(child, key = "default") {
  const slot = lane(key);
  let stopped = false;
  const abort = () => {
    stopped = true;
    killChild(child);
  };
  const record = { abort };
  slot.active = record;
  child.once("close", () => {
    if (slot.active === record) slot.active = null;
  });
  return {
    aborted: () => stopped,
    clear() {
      if (slot.active === record) slot.active = null;
      return stopped;
    },
  };
}

export function stopScrape(key = "default") {
  const slot = lane(key);
  if (slot.active) {
    slot.active.abort();
    return true;
  }
  if (slot.waiting > 0) {
    slot.pendingCancel += 1;
    return true;
  }
  return false;
}

export function acceptScrapeLine(line, onProgress) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { stray: trimmed };
  }
  if (parsed?.type === "start" || parsed?.type === "progress" || parsed?.type === "wait") {
    onProgress?.(parsed);
    return { event: parsed };
  }
  if (parsed?.type === "result") return { result: parsed };
  return { stray: trimmed };
}

function jobsFromResult(parsed) {
  return {
    jobs: Array.isArray(parsed?.jobs) ? parsed.jobs : [],
    errors: [...new Set(Array.isArray(parsed?.errors) ? parsed.errors : [])],
  };
}

export function scrapeJobs(config, onProgress, key = "default") {
  const slot = lane(key);
  if (slot.waiting > 0) slot.waiting -= 1;
  if (slot.pendingCancel > 0) {
    slot.pendingCancel -= 1;
    return Promise.resolve({ jobs: [], errors: [], stopped: true });
  }
  return new Promise((resolve, reject) => {
    const child = spawn("python", [path.join(appRoot, "scrape.py")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PYTHONPATH: repoRoot,
        PYTHONIOENCODING: "utf-8",
        PYTHONUNBUFFERED: "1",
      },
    });
    let pending = "";
    let stray = "";
    let result = null;
    let err = "";
    let failure = null;
    let processing = Promise.resolve();
    const scrape = beginScrape(child, key);
    const timer = setTimeout(() => killChild(child), 6 * 60 * 60 * 1000);
    const takeLine = async (line) => {
      if (failure) return;
      const accepted = acceptScrapeLine(line, null);
      if (!accepted) return;
      if (accepted.result) result = accepted.result;
      else if (accepted.stray) stray += accepted.stray;
      else if (accepted.event) {
        try {
          await onProgress?.(accepted.event);
        } catch (error) {
          failure = error;
          killChild(child);
        }
      }
    };
    const enqueue = (line) => {
      processing = processing.then(() => takeLine(line), () => takeLine(line));
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      pending += chunk;
      let split = pending.indexOf("\n");
      while (split >= 0) {
        enqueue(pending.slice(0, split));
        pending = pending.slice(split + 1);
        split = pending.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      scrape.clear();
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (pending.trim()) enqueue(pending);
      pending = "";
      processing.then(() => {
      const stopped = scrape.clear();
      if (stopped) {
        resolve({ jobs: [], errors: [], stopped: true });
        return;
      }
      if (failure) {
        reject(failure);
        return;
      }
      if (code !== 0 && !result) {
        console.error(err.trim());
        reject(new Error(friendlyFailure(err)));
        return;
      }
      if (!result && stray) {
        try {
          result = JSON.parse(stray);
        } catch {
          console.error(err.trim());
          console.error(stray.slice(0, 500));
          reject(new Error(friendlyFailure(`${err}\n${stray}`)));
          return;
        }
      }
      resolve(jobsFromResult(result));
      });
    });
    child.stdin.write(JSON.stringify(config));
    child.stdin.end();
  });
}
