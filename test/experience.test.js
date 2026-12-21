import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeConfig } from "../lib/config.js";
import { meetsMinExperience, statedMinimumYears } from "../lib/experience.js";

test("experience text uses the low end of a range", () => {
  assert.equal(statedMinimumYears("15-20 Yrs"), 15);
  assert.equal(statedMinimumYears("10+ yrs"), 10);
  assert.equal(statedMinimumYears("12 to 18 years"), 12);
  assert.equal(statedMinimumYears("Agentic AI [T500-31183]"), null);
  assert.equal(statedMinimumYears(""), null);
});

test("empty experience_range is kept; stated ranges are compared", () => {
  assert.equal(meetsMinExperience({ experience_range: "15-20 Yrs" }, 12), true);
  assert.equal(meetsMinExperience({ experience_range: "12-17 Yrs" }, 12), false);
  assert.equal(meetsMinExperience({ experience_range: "10-15 Yrs" }, 12), false);
  assert.equal(meetsMinExperience({ experience_range: "" }, 12), true);
  assert.equal(meetsMinExperience({ experience_range: "   " }, 12), true);
  assert.equal(meetsMinExperience({ title: "Head of Engineering 10+ yrs" }, 12), true);
  assert.equal(meetsMinExperience({}, 12), true);
  assert.equal(meetsMinExperience({ experience_range: "10-15 Yrs" }, 0), true);
});

test("the experience filter is stored with the other fetch settings", () => {
  const clean = sanitizeConfig({ minExperience: 12, searchTerms: ["Head of Engineering"] });
  assert.equal(clean.minExperience, 12);
  assert.equal(sanitizeConfig({ minExperience: 0 }).minExperience, 0);
});

test("a manual fetch and the daily run keep separate portal lists", () => {
  const clean = sanitizeConfig({ sites: ["linkedin"], scheduleSites: ["naukri"] });
  assert.deepEqual(clean.sites, ["linkedin"]);
  assert.deepEqual(clean.scheduleSites, ["naukri"]);
  assert.deepEqual(sanitizeConfig({ sites: ["linkedin"] }).scheduleSites, ["linkedin"]);
});
