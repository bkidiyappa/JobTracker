import { meetsMinExperience } from "/experience.js";

const STATUS_OPTIONS = [
  ["new", "New"],
  ["applied", "Applied"],
  ["interviewing", "Interviewing"],
  ["rejected", "Rejected"],
  ["offer", "Offer"],
  ["skipped", "Skip"],
];

const PORTAL_LABELS = {
  naukri: "Naukri",
  linkedin: "LinkedIn",
  indeed: "Indeed",
  glassdoor: "Glassdoor",
  zip_recruiter: "ZipRecruiter",
  bayt: "Bayt",
  bdjobs: "BDJobs",
  hellowork: "HelloWork",
};

const state = { jobs: [], config: null, sort: "newest", termStatus: {}, termLive: {}, fetching: false, runAdded: {} };

const summary = document.querySelector("#summary");
const scheduleNote = document.querySelector("#schedule-note");
const form = document.querySelector("#fetch-form");
const fetchButton = document.querySelector("#fetch");
const stopButton = document.querySelector("#stop-fetch");
const fetchProgress = document.querySelector("#fetch-progress");
const fetchProgressLabel = document.querySelector("#fetch-progress-label");
const fetchLog = document.querySelector("#fetch-log");
const fetchStatus = document.querySelector("#fetch-status");
const rows = document.querySelector("#rows");
const termRows = document.querySelector("#term-rows");
const termsModal = document.querySelector("#terms-modal");
const empty = document.querySelector("#empty");

function summarize(errors) {
  const notes = [];
  const text = (errors || []).join(" ");
  if (text.includes("429") || text.includes("rate limiting")) {
    notes.push("LinkedIn is rate limiting. Wait a few minutes, then fetch again.");
  }
  if (
    text.includes("noOfJobs") ||
    text.includes("no job count") ||
    text.includes("Naukri did not return")
  ) {
    notes.push("Naukri did not return results. Try again in a few minutes.");
  }
  const plain = (errors || []).filter((item) => {
    const value = String(item);
    return (
      value.length < 240 &&
      !value.includes("ERROR -") &&
      !value.includes("429") &&
      !value.includes("noOfJobs") &&
      !value.includes("rate limiting") &&
      !value.includes("Naukri did not return")
    );
  });
  const combined = [...new Set([...notes, ...plain])];
  return combined.join(" ") || "The fetch failed. Try again in a few minutes.";
}

function portalLabel(site) {
  return PORTAL_LABELS[site] || site;
}

function clearFetchLog() {
  fetchLog.replaceChildren();
  fetchLog.hidden = true;
}

function addFetchLine(text) {
  const item = document.createElement("li");
  item.textContent = text;
  fetchLog.append(item);
  fetchLog.hidden = false;
  fetchLog.scrollTop = fetchLog.scrollHeight;
}

async function readEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const flush = async (block) => {
    const data = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (data) await onEvent(JSON.parse(data));
  };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split = buffer.indexOf("\n\n");
    while (split >= 0) {
      await flush(buffer.slice(0, split));
      buffer = buffer.slice(split + 2);
      split = buffer.indexOf("\n\n");
    }
  }
  if (buffer.trim()) await flush(buffer);
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch {
    /* ignore malformed portal links */
  }
  return "";
}

function pay(job) {
  const min = Number(job.min_amount);
  const max = Number(job.max_amount);
  if (!min && !max) return "";
  const currency = (job.currency || "").toUpperCase();
  const format = (amount) => {
    if (!amount) return "";
    if (currency === "INR" && amount >= 100000) return `${Math.round(amount / 100000)}`;
    return amount >= 1000 ? amount.toLocaleString("en-IN") : String(amount);
  };
  const left = format(min);
  const right = format(max);
  const range = left && right && left !== right ? `${left}–${right}` : left || right;
  if (currency === "INR" && ((min && min >= 100000) || (max && max >= 100000))) {
    return `${range} LPA`;
  }
  return [range, currency, job.interval].filter(Boolean).join(" ");
}

function counts() {
  const tally = Object.fromEntries(STATUS_OPTIONS.map(([value]) => [value, 0]));
  for (const job of state.jobs) {
    const status = tally[job.application_status] === undefined ? "new" : job.application_status;
    tally[status] += 1;
  }
  return tally;
}

function renderSummary() {
  const tally = counts();
  summary.textContent = `${state.jobs.length} saved · ${tally.new} new · ${tally.applied} applied · ${tally.interviewing} interviewing`;
}

function postedDay(job) {
  const value = String(job.date_posted || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function filteredJobs() {
  const text = document.querySelector("#filter-text").value.trim().toLowerCase();
  const site = document.querySelector("#filter-site").value;
  const status = document.querySelector("#filter-status").value;
  const from = document.querySelector("#posted-from").value;
  const to = document.querySelector("#posted-to").value;
  return state.jobs.filter((job) => {
    if (site && job.site !== site) return false;
    if (status && (job.application_status || "new") !== status) return false;
    const posted = postedDay(job);
    if ((from || to) && !posted) return false;
    if (from && posted < from) return false;
    if (to && posted > to) return false;
    const minimum = Number(document.querySelector("#min-experience").value) || 0;
    const acted = ["applied", "interviewing", "offer"].includes(job.application_status);
    if (minimum > 0 && !acted && !meetsMinExperience(job, minimum)) return false;
    if (!text) return true;
    return `${job.title} ${job.company} ${job.search_term}`.toLowerCase().includes(text);
  });
}

function renderRows() {
  const header = document.querySelector("#sort-posted-header");
  header.textContent = state.sort === "oldest" ? "Posted ↑" : "Posted ↓";
  rows.replaceChildren();
  const jobs = filteredJobs().sort((a, b) => {
    const left = postedDay(a);
    const right = postedDay(b);
    if (left && right && left !== right) {
      return state.sort === "oldest" ? left.localeCompare(right) : right.localeCompare(left);
    }
    if (left && !right) return -1;
    if (!left && right) return 1;
    return String(b.first_seen_at).localeCompare(String(a.first_seen_at));
  });
  empty.hidden = jobs.length > 0;
  for (const job of jobs) {
    const tr = document.createElement("tr");
    const title = document.createElement("td");
    const href = safeUrl(job.job_url);
    if (href) {
      const link = document.createElement("a");
      link.className = "title-link";
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = job.title || "Open listing";
      title.append(link);
    } else {
      title.textContent = job.title || "Untitled";
    }
    if (job.search_term) {
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `Found by: ${job.search_term}`;
      title.append(meta);
    }

    const company = document.createElement("td");
    company.textContent = job.company || "";
    const people = Array.isArray(job.connections) ? job.connections : [];
    if (people.length) {
      tr.classList.add("has-connection");
      const meta = document.createElement("span");
      meta.className = "meta connection-note";
      meta.textContent = people.length === 1 ? "1 connection" : `${people.length} connections`;
      meta.title = people
        .map((person) => (person.position ? `${person.name} — ${person.position}` : person.name))
        .join("\n");
      company.append(meta);
    }
    const location = document.createElement("td");
    location.textContent = job.location || "";
    if (job.experience_range) {
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = job.experience_range;
      location.append(meta);
    }
    const portal = document.createElement("td");
    portal.textContent = PORTAL_LABELS[job.site] || job.site || "";
    const posted = document.createElement("td");
    posted.textContent = job.date_posted || job.first_seen_at || "";
    const salary = document.createElement("td");
    salary.textContent = pay(job);

    const statusCell = document.createElement("td");
    const select = document.createElement("select");
    select.className = "status";
    const current = job.application_status || "new";
    select.dataset.status = current;
    for (const [value, label] of STATUS_OPTIONS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      option.selected = value === current;
      select.append(option);
    }
    select.addEventListener("change", () => updateStatus(job, select));
    statusCell.append(select);

    const removeCell = document.createElement("td");
    removeCell.className = "no-print";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "ghost";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => removeTrackedJob(job, remove));
    removeCell.append(remove);

    const statusLabel = document.createElement("span");
    statusLabel.className = "print-only status-print";
    statusLabel.textContent = STATUS_OPTIONS.find(([value]) => value === current)?.[1] || current;
    statusCell.append(statusLabel);

    tr.append(title, company, location, portal, posted, salary, statusCell, removeCell);
    rows.append(tr);
  }
}

async function removeTrackedJob(job, button) {
  const label = job.title || "this job";
  if (!window.confirm(`Stop tracking “${label}”? It will not be added on the next fetch.`)) return;
  button.disabled = true;
  try {
    const response = await fetch("/api/jobs", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobUrl: job.job_url }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not remove job");
    state.jobs = state.jobs.filter((item) => item.job_url !== job.job_url);
    renderSummary();
    renderRows();
  } catch (error) {
    fetchStatus.textContent = error.message;
    button.disabled = false;
  }
}

async function updateStatus(job, select) {
  const previous = job.application_status || "new";
  select.disabled = true;
  try {
    const response = await fetch("/api/jobs", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobUrl: job.job_url, applicationStatus: select.value }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not update status");
    job.application_status = select.value;
    job.status_updated_at = new Date().toISOString().slice(0, 10);
    select.dataset.status = select.value;
    renderSummary();
  } catch (error) {
    select.value = previous;
    select.dataset.status = previous;
    fetchStatus.textContent = error.message;
  } finally {
    select.disabled = false;
  }
}

function fillFilters() {
  const siteSelect = document.querySelector("#filter-site");
  const statusSelect = document.querySelector("#filter-status");
  const siteValue = siteSelect.value;
  const statusValue = statusSelect.value;
  siteSelect.replaceChildren();
  statusSelect.replaceChildren();
  const allSites = document.createElement("option");
  allSites.value = "";
  allSites.textContent = "All portals";
  siteSelect.append(allSites);
  for (const site of [...new Set(state.jobs.map((job) => job.site).filter(Boolean))]) {
    const option = document.createElement("option");
    option.value = site;
    option.textContent = PORTAL_LABELS[site] || site;
    siteSelect.append(option);
  }
  const allStatus = document.createElement("option");
  allStatus.value = "";
  allStatus.textContent = "All statuses";
  statusSelect.append(allStatus);
  for (const [value, label] of STATUS_OPTIONS) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    statusSelect.append(option);
  }
  siteSelect.value = [...siteSelect.options].some((option) => option.value === siteValue) ? siteValue : "";
  statusSelect.value = statusValue;
}

function render() {
  renderSummary();
  fillFilters();
  renderRows();
  renderTerms();
  const config = state.config;
  if (!config) return;
  scheduleNote.textContent = config.scheduleEnabled
    ? `Next automatic fetch at ${config.dailyAt} IST`
    : "Automatic daily fetch is off";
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

function keepTermStatus(saved) {
  const merged = {};
  for (const [term, status] of Object.entries(saved || {})) {
    merged[term] = normalizeTermEntry(status);
  }
  for (const [term, status] of Object.entries(state.termStatus || {})) {
    const current = normalizeTermEntry(merged[term]);
    for (const [site, entry] of Object.entries(normalizeTermEntry(status).sites)) {
      const existing = current.sites[site];
      if (!existing || String(entry.at) > String(existing.at)) current.sites[site] = entry;
    }
    merged[term] = current;
  }
  state.termStatus = merged;
}

function formatAgo(iso) {
  const when = new Date(iso).getTime();
  if (!Number.isFinite(when)) return "unknown";
  const seconds = Math.max(0, Math.round((Date.now() - when) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function formatDuration(ms, { minimumSeconds = 1 } = {}) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return "";
  const seconds = Math.max(minimumSeconds, Math.round(value / 1000));
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (rest === 0) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `${minutes} minute${minutes === 1 ? "" : "s"} ${rest} second${rest === 1 ? "" : "s"}`;
}

function formatTiming(entry) {
  const parts = [];
  if (Number.isFinite(Number(entry.tookMs)) && Number(entry.tookMs) >= 0) {
    parts.push(`took ${formatDuration(entry.tookMs)}`);
  }
  if (Number(entry.waitMs) > 0) {
    const label = entry.waitLimit && entry.waitGap
      ? "rate limit + gap wait"
      : entry.waitLimit
        ? "rate limit wait"
        : entry.waitGap
          ? "gap wait"
          : "wait";
    parts.push(`${label} ${formatDuration(entry.waitMs)}`);
  }
  return parts.join(", ");
}

function termStatusText(term) {
  if (state.termLive[term]) return state.termLive[term];
  const saved = normalizeTermEntry(state.termStatus[term]);
  const preferred = state.config?.sites || Object.keys(PORTAL_LABELS);
  const order = [
    ...preferred.filter((site) => saved.sites[site]),
    ...Object.keys(saved.sites).filter((site) => !preferred.includes(site)),
  ];
  if (!order.length) return "Not fetched yet";
  return order
    .map((site) => {
      const entry = saved.sites[site];
      const timing = formatTiming(entry);
      return timing
        ? `${portalLabel(site)} last fetch ${formatAgo(entry.at)} (${timing})`
        : `${portalLabel(site)} last fetch ${formatAgo(entry.at)}`;
    })
    .join(", ");
}

function renderTerms() {
  const terms = state.config?.searchTerms || [];
  termRows.replaceChildren();
  if (!terms.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.textContent = "No search terms yet. Use Edit Search Terms.";
    row.append(cell);
    termRows.append(row);
    return;
  }
  for (const term of terms) {
    const row = document.createElement("tr");
    const name = document.createElement("td");
    name.textContent = term;
    const action = document.createElement("td");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Fetch";
    button.dataset.term = term;
    button.disabled = state.fetching;
    action.append(button);
    const status = document.createElement("td");
    status.textContent = termStatusText(term);
    row.append(name, action, status);
    termRows.append(row);
  }
}

function readForm() {
  return {
    location: document.querySelector("#location").value.trim(),
    hoursOldDays: Number(document.querySelector("#hours-old").value),
    minExperience: Number(document.querySelector("#min-experience").value) || 0,
    resultsWanted: Number(document.querySelector("#results").value),
    searchTerms: [...(state.config?.searchTerms || [])],
    sites: selectedSites(),
  };
}

function selectedSites() {
  const picked = [...document.querySelectorAll("#portals input:checked")].map((input) => input.value);
  return picked.length ? picked : [...(state.config?.sites || [])];
}

function fillForm(config) {
  document.querySelector("#location").value = config.location || "";
  document.querySelector("#hours-old").value = config.hoursOldDays || 1;
  document.querySelector("#min-experience").value = config.minExperience || 0;
  document.querySelector("#results").value = config.resultsWanted || 15;
  const portals = document.querySelector("#portals");
  portals.replaceChildren();
  const selected = new Set(config.sites || []);
  const available = config.sitesAvailable || Object.keys(PORTAL_LABELS);
  for (const site of available) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = site;
    input.checked = selected.has(site);
    label.append(input, ` ${PORTAL_LABELS[site] || site}`);
    portals.append(label);
  }
}

function showAccount(me) {
  const label = me.name && me.name !== me.email ? `${me.name} · ${me.email}` : me.email;
  document.querySelector("#account").textContent = label;
  document.querySelector("#sign-out").hidden = false;
}

document.querySelector("#sign-out").addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  location.replace("/login");
});

async function load() {
  const meResponse = await fetch("/api/me");
  if (meResponse.status === 401) {
    location.replace("/login");
    return;
  }
  if (!meResponse.ok) throw new Error("Could not load your account.");
  showAccount(await meResponse.json());
  const [jobsResponse, configResponse, lastResponse, termResponse] = await Promise.all([
    fetch("/api/jobs"),
    fetch("/api/config"),
    fetch("/api/last-run"),
    fetch("/api/term-status"),
  ]);
  state.jobs = await jobsResponse.json();
  state.config = await configResponse.json();
  keepTermStatus(await termResponse.json());
  fillForm(state.config);
  const savedFilter = localStorage.getItem("jobspy-filter-text");
  if (savedFilter) document.querySelector("#filter-text").value = savedFilter;
  const last = await lastResponse.json();
  if (last?.at) {
    const when = new Date(last.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
    const stopped = last.stopped ? " Stopped before it finished." : "";
    fetchStatus.textContent = `Last fetch ${when}: ${last.added} new, ${last.already} already saved.${stopped}`;
    if (last.errors?.length) fetchStatus.textContent += ` ${summarize(last.errors)}`;
  }
  render();
  try {
    await resumeFetch();
  } catch (error) {
    fetchStatus.textContent = summarize([error.message]);
    hideRunningFetch();
  }
}

function showRunningFetch() {
  state.fetching = true;
  fetchButton.disabled = true;
  stopButton.hidden = false;
  stopButton.disabled = false;
  fetchProgress.hidden = false;
  fetchProgressLabel.textContent = "Fetch in progress...";
  renderTerms();
}

function hideRunningFetch() {
  state.fetching = false;
  fetchButton.disabled = false;
  stopButton.hidden = true;
  stopButton.disabled = false;
  fetchProgress.hidden = true;
  renderTerms();
}

function describeDone(done) {
  if (done.stopped || done.type === "stopped") {
    addFetchLine("Fetch stopped");
    fetchStatus.textContent = "Fetch stopped. Jobs already found are saved.";
    return;
  }
  addFetchLine("all fetch completed");
  const parts = [`Added ${done.added} new jobs.`, `${done.already} were already saved.`];
  if (done.ignored) parts.push(`${done.ignored} non-software listings were left out.`);
  if (done.belowExperience) parts.push(`${done.belowExperience} listings were below the experience filter.`);
  if (done.blocked) parts.push(`${done.blocked} previously removed listings were skipped.`);
  fetchStatus.textContent = parts.join(" ");
  if (done.errors?.length) fetchStatus.textContent += ` ${summarize(done.errors)}`;
}

function clearStaleSearching(activeTerm) {
  for (const [term, text] of Object.entries(state.termLive)) {
    if (term !== activeTerm && text.startsWith("Searching ")) delete state.termLive[term];
  }
}

async function applyScrapeEvent(event, { replay = false } = {}) {
  if (event.type === "start" || event.type === "wait") clearStaleSearching(event.term);
  if (event.type === "start") {
    fetchProgressLabel.textContent = `Searching ${event.term} on ${portalLabel(event.site)}...`;
    noteTerm(event.term, `Searching ${portalLabel(event.site)}...`);
  } else if (event.type === "wait") {
    const seconds = Number(event.seconds) || 0;
    const label = portalLabel(event.site);
    const minutes = Math.max(1, Math.round(seconds / 60));
    const text = event.reason === "gap"
      ? `Next ${label} search in ${seconds}s, so searches stay far enough apart.`
      : event.holding
        ? `${label} is rate limiting. Waiting ${minutes} minute(s) before retrying ${event.term}.`
        : `${label} is rate limiting. ${event.term} retries in ${minutes} minute(s). Other searches continue.`;
    if (event.holding) {
      for (const [term, live] of Object.entries(state.termLive)) {
        if (term !== event.term && live.includes("Other searches continue")) delete state.termLive[term];
      }
    }
    fetchProgressLabel.textContent = text;
    noteTerm(event.term, text);
  } else if (event.type === "progress") {
    const added = Number(event.added) || 0;
    const runKey = `${event.term}\0${event.site || ""}`;
    state.runAdded[runKey] = (state.runAdded[runKey] || 0) + added;
    const current = normalizeTermEntry(state.termStatus[event.term]);
    if (event.site) {
      const entry = {
        at: new Date().toISOString(),
        added: state.runAdded[runKey],
      };
      const tookMs = Number(event.tookMs);
      if (Number.isFinite(tookMs) && tookMs >= 0) entry.tookMs = Math.round(tookMs);
      const waitMs = Number(event.waitMs);
      if (Number.isFinite(waitMs) && waitMs > 0) entry.waitMs = Math.round(waitMs);
      if (event.waitGap) entry.waitGap = true;
      if (event.waitLimit) entry.waitLimit = true;
      current.sites[event.site] = entry;
    }
    state.termStatus[event.term] = current;
    if (event.partial) {
      renderTerms();
      if (replay) return;
      const jobsResponse = await fetch("/api/jobs");
      if (jobsResponse.ok) {
        state.jobs = await jobsResponse.json();
        render();
      }
      return;
    }
    noteTerm(event.term, "");
    const found = state.runAdded[runKey] || 0;
    addFetchLine(
      `${event.term} search completed for ${portalLabel(event.site)}, found ${found} new addition(s)`,
    );
    if (replay) return;
    const jobsResponse = await fetch("/api/jobs");
    if (jobsResponse.ok) {
      state.jobs = await jobsResponse.json();
      render();
    }
  }
}

async function followScrape(response) {
  let done = null;
  await readEvents(response, async (event) => {
    if (event.type === "error") throw new Error(summarize([event.error || "Fetch failed"]));
    if (event.type === "done" || event.type === "stopped") {
      done = event;
      return;
    }
    await applyScrapeEvent(event);
  });
  return done;
}

async function resumeFetch() {
  const statusResponse = await fetch("/api/scrape/status");
  if (!statusResponse.ok) return;
  const status = await statusResponse.json();
  if (!status.running && !status.events?.length) return;
  clearFetchLog();
  state.runAdded = {};
  state.termLive = {};
  if (status.running) {
    showRunningFetch();
    fetchStatus.textContent = "";
  }
  let done = null;
  for (const event of status.events) {
    if (event.type === "error") throw new Error(summarize([event.error || "Fetch failed"]));
    if (event.type === "done" || event.type === "stopped") done = event;
    else await applyScrapeEvent(event, { replay: true });
  }
  if (status.running) {
    const follow = await fetch(`/api/scrape/events?after=${status.events.length}`);
    if (!follow.ok || !follow.body) throw new Error("The fetch failed. Try again in a few minutes.");
    done = (await followScrape(follow)) || done;
  }
  if (!done && status.running) throw new Error("The fetch failed. Try again in a few minutes.");
  if (done) describeDone(done);
  const [jobsResponse, termResponse] = await Promise.all([
    fetch("/api/jobs"),
    fetch("/api/term-status"),
  ]);
  if (jobsResponse.ok) state.jobs = await jobsResponse.json();
  if (termResponse.ok) keepTermStatus(await termResponse.json());
  state.termLive = {};
  render();
  hideRunningFetch();
}

function noteTerm(term, text) {
  if (text) state.termLive[term] = text;
  else delete state.termLive[term];
  renderTerms();
}

async function runFetch(searchTerms, { save = true } = {}) {
  const payload = { ...readForm(), searchTerms, save };
  if (!payload.sites.length) {
    fetchStatus.textContent = "Select at least one portal.";
    return;
  }
  if (!searchTerms.length) {
    fetchStatus.textContent = "Add at least one search term.";
    return;
  }
  showRunningFetch();
  state.runAdded = {};
  state.termLive = {};
  fetchStatus.textContent = "";
  clearFetchLog();
  try {
    const response = await fetch("/api/scrape", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (response.status === 409) {
      await resumeFetch();
      return;
    }
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => ({}));
      throw new Error(summarize([body.error || "Fetch failed"]));
    }
    const done = await followScrape(response);
    if (!done) throw new Error("The fetch failed. Try again in a few minutes.");
    describeDone(done);
    if (save) state.config = { ...state.config, ...payload };
    const [jobsResponse, termResponse] = await Promise.all([
      fetch("/api/jobs"),
      fetch("/api/term-status"),
    ]);
    state.jobs = await jobsResponse.json();
    keepTermStatus(await termResponse.json());
    state.termLive = {};
    render();
  } catch (error) {
    fetchStatus.textContent = summarize([error.message]);
  } finally {
    hideRunningFetch();
  }
}

stopButton.addEventListener("click", async () => {
  stopButton.disabled = true;
  fetchProgressLabel.textContent = "Stopping...";
  try {
    await fetch("/api/scrape/stop", { method: "POST" });
  } catch {
    fetchStatus.textContent = "Could not stop the fetch.";
    stopButton.disabled = false;
  }
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runFetch(readForm().searchTerms, { save: true });
});

document.querySelector("#edit-terms").addEventListener("click", () => {
  document.querySelector("#terms").value = (state.config?.searchTerms || []).join("\n");
  document.querySelector("#terms-error").textContent = "";
  termsModal.showModal();
});

document.querySelector("#terms-cancel").addEventListener("click", () => {
  termsModal.close();
});

document.querySelector("#terms-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const searchTerms = document.querySelector("#terms").value.split("\n").map((term) => term.trim()).filter(Boolean);
  const error = document.querySelector("#terms-error");
  if (!searchTerms.length) {
    error.textContent = "Enter at least one search term.";
    return;
  }
  const button = document.querySelector("#terms-save");
  button.disabled = true;
  try {
    const response = await fetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...readForm(), searchTerms }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not save search terms");
    state.config = { ...body, sitesAvailable: state.config?.sitesAvailable };
    termsModal.close();
    fetchStatus.textContent = `Saved ${body.searchTerms.length} search terms.`;
    render();
  } catch (saveError) {
    error.textContent = saveError.message;
  } finally {
    button.disabled = false;
  }
});

termRows.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-term]");
  if (!button || state.fetching) return;
  runFetch([button.dataset.term], { save: false });
});

document.querySelector("#portals").addEventListener("change", async () => {
  const sites = [...document.querySelectorAll("#portals input:checked")].map((input) => input.value);
  if (!sites.length) {
    fillForm(state.config);
    fetchStatus.textContent = "Select at least one portal.";
    return;
  }
  const response = await fetch("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sites }),
  });
  if (!response.ok) return;
  const body = await response.json();
  state.config = { ...body, sitesAvailable: state.config?.sitesAvailable };
});

const experienceInput = document.querySelector("#min-experience");
experienceInput.addEventListener("input", () => renderRows());
experienceInput.addEventListener("change", async () => {
  const response = await fetch("/api/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(readForm()),
  });
  if (!response.ok) return;
  const body = await response.json();
  state.config = { ...body, sitesAvailable: state.config?.sitesAvailable };
});

for (const id of ["#filter-text", "#filter-site", "#filter-status", "#posted-from", "#posted-to", "#sort-posted"]) {
  document.querySelector(id).addEventListener("input", () => {
    if (id === "#filter-text") localStorage.setItem("jobspy-filter-text", document.querySelector(id).value);
    state.sort = document.querySelector("#sort-posted").value;
    renderRows();
  });
}

document.querySelector("#sort-posted-header").addEventListener("click", () => {
  state.sort = state.sort === "newest" ? "oldest" : "newest";
  document.querySelector("#sort-posted").value = state.sort;
  renderRows();
});

document.querySelector("#export-pdf").addEventListener("click", () => {
  document.body.classList.add("printing-jobs");
  const cleanup = () => document.body.classList.remove("printing-jobs");
  window.addEventListener("afterprint", cleanup, { once: true });
  window.print();
  setTimeout(cleanup, 1000);
});

setInterval(() => {
  if (!state.fetching) renderTerms();
}, 30_000);

load().catch((error) => {
  summary.textContent = error.message;
});
