const summary = document.querySelector("#admin-summary");
const statsList = document.querySelector("#admin-stats");
const status = document.querySelector("#admin-status");
const resetButton = document.querySelector("#reset-data");

function formatWhen(iso) {
  if (!iso) return "never";
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

async function loadStats() {
  const response = await fetch("/api/admin/stats");
  if (!response.ok) throw new Error("Could not load admin stats.");
  const stats = await response.json();
  summary.textContent = stats.fetching
    ? "A fetch is running. Stop it on the Jobs page before resetting."
    : "Local JobTracker data on this machine.";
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

resetButton.addEventListener("click", async () => {
  const payload = {
    jobs: document.querySelector("#reset-jobs").checked,
    removed: document.querySelector("#reset-removed").checked,
    termStatus: document.querySelector("#reset-terms").checked,
    lastRun: document.querySelector("#reset-last-run").checked,
  };
  if (!payload.jobs && !payload.removed && !payload.termStatus && !payload.lastRun) {
    status.textContent = "Select at least one item to clear.";
    return;
  }
  const parts = [];
  if (payload.jobs) parts.push("saved jobs");
  if (payload.removed) parts.push("removed blocklist");
  if (payload.termStatus) parts.push("term fetch status");
  if (payload.lastRun) parts.push("last-run summary");
  if (!window.confirm(`Clear ${parts.join(", ")}? This cannot be undone.`)) return;
  resetButton.disabled = true;
  status.textContent = "Resetting…";
  try {
    const response = await fetch("/api/admin/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Reset failed");
    status.textContent = "Selected data was cleared.";
    await loadStats();
  } catch (error) {
    status.textContent = error.message;
    resetButton.disabled = false;
  }
});

loadStats().catch((error) => {
  summary.textContent = error.message;
});
