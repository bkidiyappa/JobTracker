import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server.js";
import { writeJobs } from "../lib/store.js";

const profiles = {
  admin: {
    sub: "admin-sub",
    email: "admin@example.com",
    name: "Ada",
    picture: "",
    emailVerified: true,
  },
  user: {
    sub: "user-sub",
    email: "user@example.com",
    name: "Grace",
    picture: "",
    emailVerified: true,
  },
  unverified: {
    sub: "plain",
    email: "plain@example.com",
    name: "Plain",
    picture: "",
    emailVerified: false,
  },
};

function cookiePair(setCookies, name) {
  const raw = (setCookies || []).find((item) => item.startsWith(`${name}=`));
  return raw ? raw.split(";")[0] : "";
}

async function signIn(base, code) {
  const start = await fetch(`${base}/auth/google`, { redirect: "manual" });
  const stateCookie = cookiePair(start.headers.getSetCookie(), "jobtracker_oauth");
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  return fetch(`${base}/auth/google/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    headers: { cookie: stateCookie },
  });
}

test("google sign-in isolates accounts and limits administration", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobtracker-"));
  const configPath = path.join(dir, "config.json");
  fs.writeFileSync(configPath, JSON.stringify({
    location: "Bengaluru",
    searchTerms: ["Head of Engineering"],
    sites: ["naukri"],
  }));
  writeJobs(path.join(dir, "jobs.csv"), [{
    job_url: "https://example.com/legacy",
    title: "Legacy role",
    company: "Old",
  }]);
  const app = createApp({
    dataDir: dir,
    configPath,
    schedule: false,
    auth: {
      clientId: "client",
      clientSecret: "secret",
      sessionSecret: "test-secret",
      adminEmails: ["admin@example.com"],
      publicUrl: "",
    },
    exchangeGoogleCode: async ({ code }) => {
      const profile = profiles[code];
      if (!profile) throw new Error("Google sign-in failed.");
      return profile;
    },
  });
  const server = app.listen(0);
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const anon = await fetch(`${base}/api/jobs`);
    assert.equal(anon.status, 401);
    const page = await fetch(`${base}/`, { redirect: "manual" });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get("location"), "/login");

    const adminBack = await signIn(base, "admin");
    assert.equal(adminBack.status, 302);
    assert.equal(adminBack.headers.get("location"), "/");
    const adminCookie = cookiePair(adminBack.headers.getSetCookie(), "jobtracker");
    assert.ok(adminCookie);
    const adminHeaders = { cookie: adminCookie };
    const adminJobs = await (await fetch(`${base}/api/jobs`, { headers: adminHeaders })).json();
    assert.deepEqual(adminJobs, []);
    const adminConfig = await (await fetch(`${base}/api/config`, { headers: adminHeaders })).json();
    assert.deepEqual(adminConfig.searchTerms, []);
    assert.equal(fs.existsSync(path.join(dir, "jobs.csv")), true);

    const userBack = await signIn(base, "user");
    const userCookie = cookiePair(userBack.headers.getSetCookie(), "jobtracker");
    const userHeaders = { cookie: userCookie };
    assert.deepEqual(await (await fetch(`${base}/api/jobs`, { headers: userHeaders })).json(), []);
    const userConfig = await (await fetch(`${base}/api/config`, { headers: userHeaders })).json();
    assert.deepEqual(userConfig.searchTerms, []);
    const saved = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { ...userHeaders, "content-type": "application/json" },
      body: JSON.stringify({ location: "Mumbai" }),
    });
    assert.equal(saved.status, 200);
    const adminAfter = await (await fetch(`${base}/api/config`, { headers: adminHeaders })).json();
    assert.equal(adminAfter.location, "Bengaluru");
    assert.deepEqual(adminAfter.searchTerms, []);

    assert.equal((await fetch(`${base}/api/admin/users`, { headers: userHeaders })).status, 403);
    const people = await (await fetch(`${base}/api/admin/users`, { headers: adminHeaders })).json();
    assert.equal(people.length, 2);
    assert.equal(people.find((person) => person.email === "admin@example.com").role, "admin");
    assert.equal(people.find((person) => person.email === "admin@example.com").jobs, undefined);

    const disableSelf = await fetch(`${base}/api/admin/users/admin-sub`, {
      method: "PATCH",
      headers: { ...adminHeaders, "content-type": "application/json" },
      body: JSON.stringify({ disabled: true }),
    });
    assert.equal(disableSelf.status, 400);

    writeJobs(path.join(dir, "users", "user-sub", "jobs.csv"), [
      { job_url: "https://example.com/match", title: "QE Lead", company: "Acme Technologies Pvt Ltd" },
      { job_url: "https://example.com/other", title: "QE Lead", company: "Other" },
    ]);
    const badUpload = await fetch(`${base}/api/connections`, {
      method: "PUT",
      headers: { ...userHeaders, "content-type": "text/csv" },
      body: "title,company\nA,B",
    });
    assert.equal(badUpload.status, 400);
    const upload = await fetch(`${base}/api/connections`, {
      method: "PUT",
      headers: { ...userHeaders, "content-type": "text/csv" },
      body: "First Name,Last Name,URL,Company,Position,Connected On\nAsha,Rao,https://x,Acme,Engineer,01-Dec-26\n",
    });
    assert.equal(upload.status, 200);
    assert.equal((await upload.json()).count, 1);
    assert.equal(fs.existsSync(path.join(dir, "users", "user-sub", "connections.csv")), true);
    const marked = await (await fetch(`${base}/api/jobs`, { headers: userHeaders })).json();
    assert.equal(marked.find((job) => job.company.startsWith("Acme")).connections[0].name, "Asha Rao");
    assert.equal(marked.find((job) => job.company === "Other").connections, undefined);
    const adminConnections = await (await fetch(`${base}/api/connections`, { headers: adminHeaders })).json();
    assert.equal(adminConnections.uploaded, false);

    const loggedOut = await fetch(`${base}/api/logout`, { method: "POST", headers: userHeaders });
    assert.equal(loggedOut.status, 200);
    assert.equal((await fetch(`${base}/api/me`, { headers: userHeaders })).status, 401);

    const unverified = await signIn(base, "unverified");
    assert.equal(unverified.headers.get("location"), "/login?error=unverified");

    const tampered = await fetch(`${base}/api/me`, { headers: { cookie: `${adminCookie}x` } });
    assert.equal(tampered.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
