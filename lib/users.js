import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "./config.js";
import { readJobs } from "./store.js";

export function userIdFromSub(sub) {
  const id = String(sub || "").replace(/[^a-zA-Z0-9_-]/g, "");
  if (!id) throw new Error("Invalid account");
  return id;
}

export function emailList(value) {
  const source = Array.isArray(value) ? value : String(value || "").split(/[\s,;]+/);
  return [...new Set(source.map((item) => String(item || "").trim().toLowerCase()).filter((item) => item.includes("@")))];
}

export function readUsers(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  return Array.isArray(parsed?.users) ? parsed.users : [];
}

export function writeUsers(filePath, users) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify({ users }, null, 2)}\n`, "utf8");
}

export function findUser(filePath, id) {
  return readUsers(filePath).find((user) => user.id === id) || null;
}

export function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    picture: user.picture || "",
    role: user.role,
    disabled: Boolean(user.disabled),
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || "",
  };
}

export function upsertGoogleUser(filePath, profile, { adminEmails }) {
  const email = String(profile.email || "").trim().toLowerCase();
  const id = userIdFromSub(profile.sub);
  const users = readUsers(filePath);
  let user = users.find((item) => item.id === id);
  const now = new Date().toISOString();
  if (user?.disabled) return { user, disabled: true };
  if (!user) {
    user = {
      id,
      email,
      name: profile.name || email,
      picture: profile.picture || "",
      role: adminEmails.includes(email) ? "admin" : "user",
      disabled: false,
      createdAt: now,
      lastLoginAt: now,
      sessionId: crypto.randomBytes(16).toString("base64url"),
    };
    users.push(user);
  } else {
    user.email = email;
    user.name = profile.name || user.name || email;
    user.picture = profile.picture || user.picture || "";
    user.lastLoginAt = now;
    user.sessionId = crypto.randomBytes(16).toString("base64url");
    if (adminEmails.includes(email)) user.role = "admin";
  }
  writeUsers(filePath, users);
  return { user, disabled: false };
}

export function clearSession(filePath, id) {
  const users = readUsers(filePath);
  const user = users.find((item) => item.id === id);
  if (!user) return;
  user.sessionId = "";
  writeUsers(filePath, users);
}

export function updateUser(filePath, id, patch, { actorId }) {
  const users = readUsers(filePath);
  const user = users.find((item) => item.id === id);
  if (!user) return null;
  const nextRole = patch.role === undefined ? user.role : patch.role;
  const nextDisabled = patch.disabled === undefined ? Boolean(user.disabled) : Boolean(patch.disabled);
  if (nextRole !== "admin" && nextRole !== "user") {
    throw Object.assign(new Error("Role must be admin or user."), { status: 400 });
  }
  if (nextDisabled && id === actorId) {
    throw Object.assign(new Error("You cannot disable your own account."), { status: 400 });
  }
  const losingAdmin = user.role === "admin" && !user.disabled && (nextRole !== "admin" || nextDisabled);
  if (losingAdmin) {
    const otherAdmin = users.some((item) => item.id !== id && item.role === "admin" && !item.disabled);
    if (!otherAdmin) {
      throw Object.assign(new Error("Keep at least one active admin."), { status: 400 });
    }
  }
  user.role = nextRole;
  user.disabled = nextDisabled;
  writeUsers(filePath, users);
  return user;
}

export function userPaths(dataDir, userId) {
  const id = userIdFromSub(userId);
  const dir = path.join(dataDir, "users", id);
  return {
    dir,
    config: path.join(dir, "config.json"),
    jobs: path.join(dir, "jobs.csv"),
    removed: path.join(dir, "removed.json"),
    lastRun: path.join(dir, "last-run.json"),
    termStatus: path.join(dir, "term-status.json"),
    connections: path.join(dir, "connections.csv"),
  };
}

export function ensureAccount(dataDir, user) {
  const paths = userPaths(dataDir, user.id);
  fs.mkdirSync(paths.dir, { recursive: true });
  if (!fs.existsSync(paths.config)) {
    saveConfig(paths.config, { searchTerms: [] });
  }
  return paths;
}

export function accountStats(paths) {
  const jobs = fs.existsSync(paths.jobs) ? readJobs(paths.jobs) : [];
  let removed = 0;
  if (fs.existsSync(paths.removed)) {
    const parsed = JSON.parse(fs.readFileSync(paths.removed, "utf8"));
    const keys = Array.isArray(parsed) ? parsed : parsed.keys;
    removed = Array.isArray(keys) ? keys.length : 0;
  }
  let terms = 0;
  if (fs.existsSync(paths.termStatus)) {
    const parsed = JSON.parse(fs.readFileSync(paths.termStatus, "utf8"));
    terms = parsed && typeof parsed === "object" ? Object.keys(parsed).length : 0;
  }
  let lastRun = null;
  if (fs.existsSync(paths.lastRun)) lastRun = JSON.parse(fs.readFileSync(paths.lastRun, "utf8"));
  return { jobs: jobs.length, removed, terms, lastRun };
}
