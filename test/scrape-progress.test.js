import assert from "node:assert/strict";
import test from "node:test";
import { acceptScrapeLine } from "../lib/scrape.js";

test("progress events are reported one search at a time", () => {
  const seen = [];
  const first = acceptScrapeLine(
    JSON.stringify({ type: "start", term: "Head of Engineering", site: "naukri" }),
    (event) => seen.push(event),
  );
  const second = acceptScrapeLine(
    JSON.stringify({ type: "progress", term: "Head of Engineering", site: "naukri" }),
    (event) => seen.push(event),
  );
  assert.equal(first.event.type, "start");
  assert.equal(second.event.site, "naukri");
  assert.deepEqual(
    seen.map((event) => event.type),
    ["start", "progress"],
  );
});

test("the final line is the result, not another progress update", () => {
  const accepted = acceptScrapeLine(
    JSON.stringify({ type: "result", jobs: [{ title: "Director" }], errors: ["LinkedIn is rate limiting. Wait a few minutes, then fetch again.", "LinkedIn is rate limiting. Wait a few minutes, then fetch again."] }),
  );
  assert.equal(accepted.result.jobs.length, 1);
  assert.equal(accepted.event, undefined);
});
