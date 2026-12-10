import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import test from "node:test";
import { beginScrape, stopScrape } from "../lib/scrape.js";

test("stop ends the running fetch process", async () => {
  const child = spawn("python", ["-c", "import time; time.sleep(60)"]);
  beginScrape(child);
  assert.equal(stopScrape(), true);
  const [code] = await once(child, "close");
  assert.notEqual(code, 0);
});
