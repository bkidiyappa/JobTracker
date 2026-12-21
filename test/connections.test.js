import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { companyKey, parseConnections, saveConnections, withConnections } from "../lib/connections.js";

const SAMPLE = [
  "First Name,Last Name,URL,Company,Position,Connected On",
  'Deepa,Murthy,https://www.linkedin.com/in/deepa,MillerKnoll,Senior Quality Engineer,16-Nov-26',
  'Niraj,Singh,https://www.linkedin.com/in/niraj,SnapWork Technologies,"SVP - Sales, GCCs",14-Nov-26',
  "Nobody,Here,https://www.linkedin.com/in/nobody,,,01-Nov-26",
].join("\n");

test("company keys ignore case, punctuation and legal suffixes", () => {
  assert.equal(companyKey("SnapWork Technologies Pvt. Ltd."), companyKey("Snapwork"));
  assert.equal(companyKey("Infosys Limited"), companyKey("INFOSYS"));
  assert.equal(companyKey("Johnson & Johnson"), companyKey("Johnson and Johnson"));
  assert.notEqual(companyKey("Tech Mahindra"), companyKey("Mahindra"));
  assert.equal(companyKey("Technologies"), "technologies");
  assert.equal(companyKey(""), "");
});

test("parses LinkedIn exports, including the notes preamble", () => {
  const withNotes = `Notes:\n"Some emails may be hidden."\n\n${SAMPLE}`;
  const rows = parseConnections(withNotes);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], {
    name: "Niraj Singh",
    url: "https://www.linkedin.com/in/niraj",
    company: "SnapWork Technologies",
    position: "SVP - Sales, GCCs",
  });
  assert.throws(() => parseConnections("title,company\nA,B"), /Connections\.csv/);
});

test("annotates only jobs at a company with a connection", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobtracker-conn-"));
  const file = path.join(dir, "connections.csv");
  try {
    const jobs = [
      { job_url: "https://a", company: "Snapwork Technologies Private Limited" },
      { job_url: "https://b", company: "Acme" },
    ];
    assert.deepEqual(withConnections(jobs, file), jobs);
    saveConnections(file, SAMPLE);
    const [matched, other] = withConnections(jobs, file);
    assert.equal(matched.connections.length, 1);
    assert.equal(matched.connections[0].name, "Niraj Singh");
    assert.equal(other.connections, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
