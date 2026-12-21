import fs from "node:fs";
import { SITES } from "./store.js";

const DEFAULTS = {
  location: "Bengaluru",
  country: "India",
  resultsWanted: 15,
  hoursOldDays: 1,
  minExperience: 0,
  dailyAt: "08:00",
  scheduleEnabled: true,
  timezone: "Asia/Kolkata",
  searchTerms: [
    "Director of Engineering",
    "Head of Engineering",
    "VP Engineering",
    "Chief Technology Officer",
  ],
  sites: ["naukri", "linkedin"],
  scheduleSites: ["naukri", "linkedin"],
};

export function cronFromDailyAt(dailyAt) {
  const match = /^(\d{2}):(\d{2})$/.exec(dailyAt || "");
  if (!match) return "0 8 * * *";
  return `${Number(match[2])} ${Number(match[1])} * * *`;
}

export function sanitizeConfig(input) {
  const source = input && typeof input === "object" ? input : {};
  const searchTerms = (Array.isArray(source.searchTerms) ? source.searchTerms : DEFAULTS.searchTerms)
    .map((term) => String(term || "").trim())
    .filter(Boolean);
  const normalizeSites = (value, fallback) => {
    const picked = (Array.isArray(value) ? value : fallback)
      .map((site) => String(site || "").trim().toLowerCase())
      .filter((site) => SITES.includes(site));
    const unique = [...new Set(picked)];
    return unique.length ? unique : [...fallback];
  };
  const sites = normalizeSites(source.sites, DEFAULTS.sites);
  const scheduleSites = normalizeSites(source.scheduleSites, sites);
  const resultsWanted = Math.min(1000, Math.max(1, Number(source.resultsWanted) || DEFAULTS.resultsWanted));
  const hoursOldDays = Math.min(30, Math.max(1, Number(source.hoursOldDays) || DEFAULTS.hoursOldDays));
  const minExperience = Math.min(40, Math.max(0, Math.round(Number(source.minExperience) || 0)));
  const dailyAt = /^(\d{2}):(\d{2})$/.test(source.dailyAt || "") ? source.dailyAt : DEFAULTS.dailyAt;
  return {
    location: String(source.location ?? DEFAULTS.location).trim() || DEFAULTS.location,
    country: String(source.country ?? DEFAULTS.country).trim() || DEFAULTS.country,
    resultsWanted,
    hoursOldDays,
    minExperience,
    dailyAt,
    scheduleEnabled: source.scheduleEnabled !== false && source.scheduleEnabled !== "false",
    timezone: "Asia/Kolkata",
    searchTerms,
    sites,
    scheduleSites,
  };
}

export function loadConfig(configPath) {
  if (!fs.existsSync(configPath)) return sanitizeConfig(DEFAULTS);
  return sanitizeConfig(JSON.parse(fs.readFileSync(configPath, "utf8")));
}

export function saveConfig(configPath, config) {
  const clean = sanitizeConfig(config);
  fs.writeFileSync(configPath, `${JSON.stringify(clean, null, 2)}\n`, "utf8");
  return clean;
}
