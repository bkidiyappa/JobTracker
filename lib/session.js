import crypto from "node:crypto";

export const SESSION_COOKIE = "jobtracker";
export const OAUTH_COOKIE = "jobtracker_oauth";
const SESSION_MS = 14 * 24 * 60 * 60 * 1000;
const OAUTH_MS = 10 * 60 * 1000;

export function readCookies(header) {
  const cookies = {};
  for (const part of String(header || "").split(";")) {
    const split = part.indexOf("=");
    if (split < 0) continue;
    const name = part.slice(0, split).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(part.slice(split + 1).trim());
    } catch {
      cookies[name] = part.slice(split + 1).trim();
    }
  }
  return cookies;
}

function sign(body, secret) {
  return crypto.createHmac("sha256", secret).update(body).digest("base64url");
}

export function seal(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

export function openSeal(token, secret) {
  const text = String(token || "");
  const split = text.lastIndexOf(".");
  if (split <= 0) return null;
  const body = text.slice(0, split);
  const signature = text.slice(split + 1);
  const expected = sign(body, secret);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload?.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function sessionToken(userId, sessionId, secret, now = Date.now()) {
  return seal({ uid: userId, sid: sessionId, exp: now + SESSION_MS }, secret);
}

export function oauthToken(state, secret, now = Date.now()) {
  return seal({ state, exp: now + OAUTH_MS }, secret);
}

function cookie(name, value, { maxAge, secure }) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function sessionCookie(userId, sessionId, secret, secure) {
  return cookie(SESSION_COOKIE, sessionToken(userId, sessionId, secret), {
    maxAge: Math.floor(SESSION_MS / 1000),
    secure,
  });
}

export function oauthCookie(state, secret, secure) {
  return cookie(OAUTH_COOKIE, oauthToken(state, secret), {
    maxAge: Math.floor(OAUTH_MS / 1000),
    secure,
  });
}

export function clearCookie(name, secure) {
  return cookie(name, "", { maxAge: 0, secure });
}
