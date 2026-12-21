import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";

const SUFFIXES = new Set([
  "inc", "incorporated", "llc", "llp", "ltd", "limited", "pvt", "private", "plc",
  "corp", "corporation", "co", "company", "gmbh", "ag", "sa", "bv", "pte",
  "technologies", "technology", "solutions", "services", "india", "group", "global",
]);

export function companyKey(name) {
  const words = String(name || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  while (words.length > 1 && SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join("");
}

export function parseConnections(text) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*"?First Name"?\s*,/i.test(line));
  if (start < 0) throw new Error("This is not a LinkedIn Connections.csv (no First Name header).");
  const rows = parse(lines.slice(start).join("\n"), {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
  });
  if (rows.length && !("Company" in rows[0])) {
    throw new Error("This file has no Company column.");
  }
  return rows
    .map((row) => ({
      name: [row["First Name"], row["Last Name"]].filter(Boolean).join(" ").trim(),
      url: row.URL || "",
      company: row.Company || "",
      position: row.Position || "",
    }))
    .filter((row) => companyKey(row.company));
}

export function indexConnections(connections) {
  const byCompany = new Map();
  for (const person of connections) {
    const key = companyKey(person.company);
    if (!byCompany.has(key)) byCompany.set(key, []);
    byCompany.get(key).push(person);
  }
  return byCompany;
}

export function readConnections(csvPath) {
  if (!fs.existsSync(csvPath)) return null;
  return parseConnections(fs.readFileSync(csvPath, "utf8"));
}

export function saveConnections(csvPath, text) {
  const connections = parseConnections(text);
  if (!connections.length) throw new Error("No connections with a company were found in this file.");
  fs.mkdirSync(path.dirname(csvPath), { recursive: true });
  const tmp = `${csvPath}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, csvPath);
  return connections;
}

export function connectionSummary(csvPath) {
  const connections = readConnections(csvPath);
  if (!connections) return { uploaded: false };
  return {
    uploaded: true,
    count: connections.length,
    companies: indexConnections(connections).size,
    uploadedAt: fs.statSync(csvPath).mtime.toISOString(),
  };
}

export function withConnections(jobs, csvPath) {
  const connections = readConnections(csvPath);
  if (!connections) return jobs;
  const byCompany = indexConnections(connections);
  return jobs.map((job) => {
    const people = byCompany.get(companyKey(job.company));
    if (!people) return job;
    return {
      ...job,
      connections: people.map(({ name, position, url }) => ({ name, position, url })),
    };
  });
}
