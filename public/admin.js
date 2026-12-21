const summary = document.querySelector("#admin-summary");
const statsList = document.querySelector("#admin-stats");
const status = document.querySelector("#admin-status");
const resetButton = document.querySelector("#reset-data");
const peoplePanel = document.querySelector("#people-panel");
const peopleRows = document.querySelector("#people-rows");
const peopleStatus = document.querySelector("#people-status");
const runStatus = document.querySelector("#run-status");
const saveRun = document.querySelector("#save-run");
let me = null;
let runConfig = null;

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

function formatWhen(iso) {
  if (!iso) return "never";
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

function showAccount(account) {
  const label = account.name && account.name !== account.email ? `${account.name} · ${account.email}` : account.email;
  document.querySelector("#account").textContent = label;
  document.querySelector("#sign-out").hidden = false;
}

document.querySelector("#sign-out").addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  location.replace("/login");
});

function fillRunSettings(config) {
  runConfig = config;
  saveRun.disabled = false;
  document.querySelector("#daily-at").value = config.dailyAt || "08:00";
  document.querySelector("#schedule-enabled").checked = config.scheduleEnabled !== false;
  const portals = document.querySelector("#portals");
  portals.replaceChildren();
  const selected = new Set(config.scheduleSites || config.sites || []);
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

async function loadRunSettings() {
  const response = await fetch("/api/config");
  if (response.status === 401) {
    location.replace("/login");
    return;
  }
  if (!response.ok) throw new Error("Could not load your run settings.");
  fillRunSettings(await response.json());
}

document.querySelector("#run-settings").addEventListener("submit", async (event) => {
  event.preventDefault();
  const scheduleSites = [...document.querySelectorAll("#portals input:checked")].map((input) => input.value);
  if (!runConfig) return;
  if (!scheduleSites.length) {
    runStatus.textContent = "Select at least one portal.";
    return;
  }
  saveRun.disabled = true;
  runStatus.textContent = "Saving…";
  try {
    const response = await fetch("/api/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dailyAt: document.querySelector("#daily-at").value,
        scheduleEnabled: document.querySelector("#schedule-enabled").checked,
        scheduleSites,
      }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not save");
    fillRunSettings({ ...body, sitesAvailable: runConfig?.sitesAvailable });
    runStatus.textContent = body.scheduleEnabled
      ? `Saved. Your daily fetch runs at ${body.dailyAt} IST.`
      : "Saved. Your daily fetch is off.";
  } catch (error) {
    runStatus.textContent = error.message;
  } finally {
    saveRun.disabled = false;
  }
});

async function loadStats() {
  const response = await fetch("/api/account/stats");
  if (response.status === 401) {
    location.replace("/login");
    return;
  }
  if (!response.ok) throw new Error("Could not load your data.");
  const stats = await response.json();
  summary.textContent = stats.fetching
    ? "A fetch is running. Stop it on the Jobs page before resetting."
    : "Your JobTracker data on this machine.";
  statsList.replaceChildren();
  const rows = [
    ["Saved jobs", String(stats.jobs)],
    ["Removed (blocklisted)", String(stats.removed)],
    ["Terms with fetch status", String(stats.terms)],
    ["Last run", stats.lastRun?.at ? formatWhen(stats.lastRun.at) : "none"],
    ["Fetch running", stats.fetching ? "yes" : "no"],
  ];
  for (const [label, value] of rows) {
    const item = document.createElement("li");
    item.textContent = `${label}: ${value}`;
    statsList.append(item);
  }
  resetButton.disabled = Boolean(stats.fetching);
}

const connectionsSummary = document.querySelector("#connections-summary");
const connectionsStatus = document.querySelector("#connections-status");
const connectionsFile = document.querySelector("#connections-file");
const connectionsUpload = document.querySelector("#connections-upload");
const connectionsRemove = document.querySelector("#connections-remove");

function showConnections(info) {
  connectionsRemove.hidden = !info.uploaded;
  connectionsSummary.textContent = info.uploaded
    ? `${info.count.toLocaleString("en-IN")} connections across ${info.companies.toLocaleString("en-IN")} companies. Uploaded ${formatWhen(info.uploadedAt)}.`
    : "No connections file uploaded.";
}

async function loadConnections() {
  const response = await fetch("/api/connections");
  if (!response.ok) throw new Error("Could not load your connections.");
  showConnections(await response.json());
}

connectionsUpload.addEventListener("click", async () => {
  const file = connectionsFile.files[0];
  if (!file) {
    connectionsStatus.textContent = "Choose your Connections.csv first.";
    return;
  }
  connectionsUpload.disabled = true;
  connectionsStatus.textContent = "Uploading…";
  try {
    const response = await fetch("/api/connections", {
      method: "PUT",
      headers: { "Content-Type": "text/csv" },
      body: await file.text(),
    });
    const text = await response.text();
    let body = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(
        response.status === 404
          ? "Upload endpoint not found — restart the JobTracker server and try again."
          : `Upload failed (${response.status}).`,
      );
    }
    if (!response.ok) throw new Error(body.error || "Upload failed");
    showConnections(body);
    connectionsFile.value = "";
    connectionsStatus.textContent = "Saved. Matching jobs are now highlighted on the Jobs page.";
  } catch (error) {
    connectionsStatus.textContent = error.message;
  } finally {
    connectionsUpload.disabled = false;
  }
});

connectionsRemove.addEventListener("click", async () => {
  if (!window.confirm("Remove your uploaded connections file?")) return;
  connectionsRemove.disabled = true;
  try {
    const response = await fetch("/api/connections", { method: "DELETE" });
    if (!response.ok) throw new Error("Could not remove the file.");
    showConnections(await response.json());
    connectionsStatus.textContent = "Removed.";
  } catch (error) {
    connectionsStatus.textContent = error.message;
  } finally {
    connectionsRemove.disabled = false;
  }
});

function resetPayload() {
  return {
    jobs: document.querySelector("#reset-jobs").checked,
    removed: document.querySelector("#reset-removed").checked,
    termStatus: document.querySelector("#reset-terms").checked,
    lastRun: document.querySelector("#reset-last-run").checked,
  };
}

resetButton.addEventListener("click", async () => {
  const payload = resetPayload();
  if (!payload.jobs && !payload.removed && !payload.termStatus && !payload.lastRun) {
    status.textContent = "Select at least one item to clear.";
    return;
  }
  if (!window.confirm("Clear the selected data from your account? This cannot be undone.")) return;
  resetButton.disabled = true;
  status.textContent = "Resetting…";
  try {
    const response = await fetch("/api/account/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Reset failed");
    status.textContent = "Selected data was cleared.";
    await loadStats();
    if (me?.role === "admin") await loadPeople();
  } catch (error) {
    status.textContent = error.message;
    resetButton.disabled = false;
  }
});

function personButton(label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost";
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

async function changePerson(id, patch, button) {
  button.disabled = true;
  peopleStatus.textContent = "";
  try {
    const response = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not update that account");
    await loadPeople();
  } catch (error) {
    peopleStatus.textContent = error.message;
    button.disabled = false;
  }
}

async function loadPeople() {
  const response = await fetch("/api/admin/users");
  if (response.status === 403) {
    peoplePanel.hidden = true;
    return;
  }
  if (!response.ok) throw new Error("Could not load accounts.");
  const people = await response.json();
  peoplePanel.hidden = false;
  peopleRows.replaceChildren();
  for (const person of people) {
    const row = document.createElement("tr");
    const name = document.createElement("td");
    name.textContent = person.name || person.email;
    const email = document.createElement("td");
    email.textContent = person.email;
    const role = document.createElement("td");
    role.textContent = person.disabled ? `${person.role}, disabled` : person.role;
    const seen = document.createElement("td");
    seen.textContent = person.lastLoginAt ? formatWhen(person.lastLoginAt) : "never";
    const actions = document.createElement("td");
    actions.className = "people-actions";
    const self = person.id === me.id;
    if (!self) {
      actions.append(personButton(person.role === "admin" ? "Make user" : "Make admin", (event) => {
        changePerson(person.id, { role: person.role === "admin" ? "user" : "admin" }, event.currentTarget);
      }));
      actions.append(personButton(person.disabled ? "Enable" : "Disable", (event) => {
        changePerson(person.id, { disabled: !person.disabled }, event.currentTarget);
      }));
    }
    row.append(name, email, role, seen, actions);
    peopleRows.append(row);
  }
}

const meResponse = await fetch("/api/me");
if (meResponse.status === 401) {
  location.replace("/login");
} else if (!meResponse.ok) {
  summary.textContent = "Could not load your account.";
} else {
  me = await meResponse.json();
  showAccount(me);
  loadRunSettings().catch((error) => {
    runStatus.textContent = error.message;
  });
  loadStats().catch((error) => {
    summary.textContent = error.message;
  });
  loadConnections().catch((error) => {
    connectionsSummary.textContent = error.message;
  });
  if (me.role === "admin") {
    loadPeople().catch((error) => {
      peopleStatus.textContent = error.message;
    });
  }
}
