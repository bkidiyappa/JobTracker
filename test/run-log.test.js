import assert from "node:assert/strict";
import test from "node:test";
import { createRunLog } from "../lib/run-log.js";

test("a fetch log stays readable after the listener is gone", () => {
  const log = createRunLog();
  assert.equal(log.reserve(), true);
  assert.equal(log.reserve(), false);
  const seen = [];
  const unsubscribe = log.subscribe((event) => seen.push(event.type));
  log.record({ type: "start", term: "Head of Engineering", site: "naukri" });
  unsubscribe();
  log.record({ type: "progress", term: "Head of Engineering", site: "naukri", added: 1 });
  log.record({ type: "done", added: 1 });
  assert.deepEqual(seen, ["start"]);
  assert.equal(log.isRunning(), false);
  assert.deepEqual(
    log.snapshot().events.map((event) => event.type),
    ["start", "progress", "done"],
  );
});
