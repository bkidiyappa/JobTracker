import crypto from "node:crypto";
import fs from "node:fs";
import { emailList } from "./users.js";

function readFile(authPath) {
  if (!fs.existsSync(authPath)) return {};
  const parsed = JSON.parse(fs.readFileSync(authPath, "utf8"));
  return parsed && typeof parsed === "object" ? parsed : {};
}

export function loadAuthSettings(authPath, { persistSecret = false } = {}) {
  const file = readFile(authPath);
  const settings = {
    clientId: process.env.GOOGLE_CLIENT_ID || file.googleClientId || "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || file.googleClientSecret || "",
    sessionSecret: process.env.SESSION_SECRET || file.sessionSecret || "",
    adminEmails: emailList(process.env.ADMIN_EMAILS || file.adminEmails),
    publicUrl: String(process.env.PUBLIC_URL || file.publicUrl || "").replace(/\/$/, ""),
  };
  if (!settings.sessionSecret && persistSecret) {
    settings.sessionSecret = crypto.randomBytes(32).toString("hex");
    const next = {
      ...file,
      googleClientId: file.googleClientId || "",
      googleClientSecret: file.googleClientSecret || "",
      sessionSecret: settings.sessionSecret,
      publicUrl: file.publicUrl || settings.publicUrl || "http://localhost:3000",
      adminEmails: Array.isArray(file.adminEmails) ? file.adminEmails : settings.adminEmails,
    };
    fs.writeFileSync(authPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  }
  return settings;
}

export function googleReady(settings) {
  return Boolean(settings.clientId && settings.clientSecret && settings.sessionSecret);
}
