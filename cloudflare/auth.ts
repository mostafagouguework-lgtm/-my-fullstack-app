import type { D1Database } from "./db";
import scryptPackage from "scrypt-js";

export const SESSION_COOKIE_NAME = "gog_session";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const PBKDF2_ITERATIONS = 310_000;

export interface AuthUser {
  id: string;
  email: string;
  role: "user" | "admin";
  status: "active" | "suspended";
  plan_id: string;
  data_json: string;
  created_at: string;
  updated_at: string;
}

export interface SessionRecord {
  token_hash: string;
  user_id: string;
  expires_at: string;
  data_json: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function randomToken(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return toBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Worker-native password format. New hashes use PBKDF2-SHA256. Legacy Express
 * scrypt hashes are verified with scrypt-js and upgraded after valid login.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
    key,
    256
  );
  return `pbkdf2-sha256:${PBKDF2_ITERATIONS}:${toBase64Url(salt)}:${toBase64Url(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<"valid" | "invalid" | "legacy_reset_required"> {
  const parts = storedHash.split(":");
  if (parts[0] === "scrypt") {
    if (parts.length !== 3 || !/^[a-f0-9]{32}$/i.test(parts[1]) || !/^[a-f0-9]{128}$/i.test(parts[2])) return "invalid";
    try {
      const expected = new Uint8Array(parts[2].match(/.{2}/g)!.map(v => parseInt(v, 16)));
      const derived = await scryptPackage.scrypt(new TextEncoder().encode(password), new TextEncoder().encode(parts[1]), 16384, 8, 1, 64, () => {});
      let diff = 0;
      for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ derived[i];
      return diff === 0 ? "valid" : "invalid";
    } catch { return "invalid"; }
  }
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return "invalid";
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 1_000_000) return "invalid";
  try {
    const decodedSalt = fromBase64Url(parts[2]);
    const expected = fromBase64Url(parts[3]);
    if (decodedSalt.length !== 16 || expected.length !== 32) return "invalid";
    // Give Web Crypto an ArrayBuffer-backed view (not a SharedArrayBuffer-capable view).
    const salt = new Uint8Array(new ArrayBuffer(decodedSalt.length));
    salt.set(decodedSalt);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256
    ));
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= bits[i] ^ expected[i];
    return diff === 0 ? "valid" : "invalid";
  } catch {
    return "invalid";
  }
}

export function sessionCookie(rawToken: string, maxAge = SESSION_TTL_SECONDS): string {
  return [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "Path=/api",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "Secure",
    "SameSite=None",
    "Partitioned",
  ].join("; ");
}

export function clearSessionCookie(): string {
  return [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/api",
    "Max-Age=0",
    "HttpOnly",
    "Secure",
    "SameSite=None",
    "Partitioned",
  ].join("; ");
}

export async function createSession(
  db: D1Database,
  userId: string,
  userAgent = "",
  ttlSeconds = SESSION_TTL_SECONDS
): Promise<{ token: string; tokenHash: string; expiresAt: string }> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const data = JSON.stringify({
    createdAt: new Date().toISOString(),
    userAgent: userAgent.slice(0, 200),
  });
  await db.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at, data_json) VALUES (?, ?, ?, ?)"
  ).bind(tokenHash, userId, expiresAt, data).run();
  return { token, tokenHash, expiresAt };
}

export async function getSessionUser(db: D1Database, rawToken: string): Promise<AuthUser | null> {
  if (!rawToken || rawToken.length < 32 || rawToken.length > 256) return null;
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();
  const row = await db.prepare(
    `SELECT u.id, u.email, u.role, u.status, u.plan_id, u.data_json, u.created_at, u.updated_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? LIMIT 1`
  ).bind(tokenHash, now).first<AuthUser>();
  if (!row || row.status !== "active") return null;
  return row;
}

export async function revokeSession(db: D1Database, rawToken: string): Promise<void> {
  if (!rawToken || rawToken.length < 32 || rawToken.length > 256) return;
  const tokenHash = await sha256Hex(rawToken);
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
}

export async function revokeAllUserSessions(db: D1Database, userId: string): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
}

export async function createOneTimeToken(
  db: D1Database,
  userId: string,
  type: "email_verification" | "password_reset",
  ttlSeconds: number
): Promise<string> {
  const token = randomToken(24);
  const tokenHash = await sha256Hex(token);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const id = randomToken(16);
  const data = JSON.stringify({ createdAt: now });
  await db.prepare(
    "INSERT INTO tokens (id, user_id, token_hash, token_type, expires_at, used_at, data_json) VALUES (?, ?, ?, ?, ?, NULL, ?)"
  ).bind(id, userId, tokenHash, type, expiresAt, data).run();
  return token;
}

export async function consumeOneTimeToken(
  db: D1Database,
  rawToken: string,
  type: "email_verification" | "password_reset"
): Promise<{ userId: string; tokenId: string } | null> {
  if (!rawToken || rawToken.length > 256) return null;
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();
  const record = await db.prepare(
    "SELECT id, user_id FROM tokens WHERE token_hash = ? AND token_type = ? AND used_at IS NULL AND expires_at > ? LIMIT 1"
  ).bind(tokenHash, type, now).first<{ id: string; user_id: string }>();
  if (!record) return null;
  const update = await db.prepare(
    "UPDATE tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?"
  ).bind(now, record.id, now).run();
  if ((update.meta?.changes ?? 0) !== 1) return null;
  return { userId: record.user_id, tokenId: record.id };
}

interface AuthEnv {
  DB: D1Database;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  APP_URL?: string;
  ADMIN_PASSCODE_SHA256?: string;
}
interface StoredUserData {
  displayName?: string;
  passwordHash?: string;
  emailVerified?: boolean;
  avatarUrl?: string | null;
  bio?: string;
  lastLoginAt?: string;
  [key: string]: unknown;
}

async function sendMail(env: AuthEnv, to: string, subject: string, html: string): Promise<boolean> {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return false;
  try {
    const result = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, html }),
    });
    return result.ok;
  } catch { return false; }
}
function htmlPage(title: string, body: string): Response {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;background:#100c20;color:#fff"><h1>${title}</h1>${body}</body></html>`, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
  });
}
function constantTimeHexEqual(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function json(data: unknown, status = 200, headers = new Headers()): Response {
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}

function readCookie(request: Request): string | null {
  const header = request.headers.get("cookie") || "";
  for (const item of header.split(";")) {
    const index = item.indexOf("=");
    if (index < 0 || item.slice(0, index).trim() !== SESSION_COOKIE_NAME) continue;
    try { return decodeURIComponent(item.slice(index + 1).trim()); }
    catch { return null; }
  }
  return null;
}

function bearerToken(request: Request): string | null {
  const value = request.headers.get("authorization") || "";
  if (!value.startsWith("Bearer ")) return null;
  const token = value.slice(7).trim();
  return token.length >= 32 && token.length <= 256 ? token : null;
}

function getToken(request: Request): string | null {
  return bearerToken(request) || readCookie(request);
}

function publicUser(row: AuthUser): Record<string, unknown> {
  const data = JSON.parse(row.data_json) as StoredUserData;
  return {
    id: row.id,
    email: row.email,
    displayName: data.displayName || row.email.split("@")[0],
    role: row.role,
    status: row.status,
    planId: row.plan_id,
    emailVerified: Boolean(data.emailVerified),
    avatarUrl: data.avatarUrl ?? null,
    bio: data.bio || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: data.lastLoginAt || null,
  };
}

async function currentPlatformConfig(db: D1Database): Promise<Record<string, unknown>> {
  const row = await db.prepare("SELECT data_json FROM platform_config WHERE id = 1").first<{ data_json: string }>();
  if (!row) return {};
  try { return JSON.parse(row.data_json) as Record<string, unknown>; } catch { return {}; }
}

async function loadPlan(db: D1Database, planId: string): Promise<unknown> {
  const row = await db.prepare("SELECT data_json FROM plans WHERE id = ? LIMIT 1").bind(planId).first<{ data_json: string }>();
  if (!row) return null;
  try { return JSON.parse(row.data_json); } catch { return null; }
}

function originAllowed(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).host === new URL(request.url).host; }
  catch { return false; }
}


async function enforceAuthRateLimit(request: Request, db: D1Database): Promise<Response | null> {
  const url = new URL(request.url);
  const route = url.pathname.split("/").slice(0, 4).join("/");
  const forwarded = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "unknown";
  const ip = forwarded.split(",")[0].trim().slice(0, 80);
  const bucketKey = await sha256Hex(`${route}:${ip}`);
  const now = new Date();
  const nowIso = now.toISOString();
  const resetIso = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const row = await db.prepare(
    `INSERT INTO auth_rate_limits (bucket_key, count, reset_at)
     VALUES (?, 1, ?)
     ON CONFLICT(bucket_key) DO UPDATE SET
       count = CASE WHEN auth_rate_limits.reset_at <= ? THEN 1 ELSE auth_rate_limits.count + 1 END,
       reset_at = CASE WHEN auth_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE auth_rate_limits.reset_at END
     RETURNING count, reset_at`
  ).bind(bucketKey, resetIso, nowIso, nowIso).first<{ count: number; reset_at: string }>();
  if (!row || row.count <= 20) return null;
  const retryAfter = Math.max(1, Math.ceil((new Date(row.reset_at).getTime() - now.getTime()) / 1000));
  return json({ error: `Too many authentication attempts. Please wait ${retryAfter} seconds and try again.` }, 429, new Headers({ "Retry-After": String(retryAfter) }));
}

export async function handleAuthRequest(request: Request, env: AuthEnv): Promise<Response | null> {
  const db = env.DB;
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/auth/")) return null;
  if (request.method !== "GET" && request.method !== "HEAD" && !originAllowed(request)) {
    return json({ error: "Request origin verification failed. Please refresh and try again." }, 403);
  }
  if (request.method === "POST" && path !== "/api/auth/logout") {
    const limited = await enforceAuthRateLimit(request, db);
    if (limited) return limited;
  }

  if (path === "/api/auth/register" && request.method === "POST") {
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: "Invalid JSON body." }, 400); }
    const email = String(body.email || "").trim().toLowerCase();
    const displayName = String(body.displayName || "").trim();
    const password = String(body.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) return json({ error: "Please enter a valid email address." }, 400);
    if (displayName.length < 2 || displayName.length > 80) return json({ error: "Display name must be between 2 and 80 characters." }, 400);
    if (password.length < 8 || password.length > 128) return json({ error: "Password must be between 8 and 128 characters." }, 400);

    const config = await currentPlatformConfig(db);
    if (config.registrationOpen !== true) return json({ error: "New account registrations are currently closed." }, 403);
    const existing = await db.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE LIMIT 1").bind(email).first<{ id: string }>();
    if (existing) return json({ error: "An account with this email already exists." }, 409);

    const plan = await db.prepare("SELECT id, data_json FROM plans ORDER BY rowid ASC LIMIT 1").first<{ id: string; data_json: string }>();
    const planId = plan?.id || "plan_free";
    const id = `usr_${randomToken(12)}`;
    const now = new Date().toISOString();
    const passwordHash = await hashPassword(password);
    const userData: StoredUserData = {
      displayName, passwordHash, emailVerified: false, avatarUrl: null, bio: "", lastLoginAt: now,
    };
    try {
      await db.prepare(
        "INSERT INTO users (id, email, role, status, plan_id, data_json, created_at, updated_at) VALUES (?, ?, 'user', 'active', ?, ?, ?, ?)"
      ).bind(id, email, planId, JSON.stringify(userData), now, now).run();
    } catch {
      return json({ error: "An account with this email already exists." }, 409);
    }
    const session = await createSession(db, id, request.headers.get("user-agent") || "");
    const headers = new Headers({ "Set-Cookie": sessionCookie(session.token) });
    const verifyToken = await createOneTimeToken(db, id, "email_verification", 86400);
    const appUrl = (env.APP_URL || new URL(request.url).origin).replace(/\/$/, "");
    const verificationUrl = appUrl + "/api/auth/verify-email?token=" + encodeURIComponent(verifyToken);
    const mailSent = await sendMail(env, email, "Verify your GOG Deploy email", "<p>Hello " + displayName.replace(/[&<>"]/g, "") + ",</p><p>Confirm your email address.</p><p><a href=\"" + verificationUrl + "\">Verify email address</a></p><p>This link expires in 24 hours.</p>");
    const response: Record<string, unknown> = {
      user: { id, email, displayName, role: "user", status: "active", planId, emailVerified: false, avatarUrl: null, bio: "", createdAt: now, updatedAt: now, lastLoginAt: now },
      sessionToken: session.token, plan: plan ? JSON.parse(plan.data_json) : null,
      smtpConfigured: Boolean(env.RESEND_API_KEY && env.EMAIL_FROM), verificationEmailSent: mailSent,
    };
    return json(response, 201, headers);
  }

  if (path === "/api/auth/login" && request.method === "POST") {
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: "Invalid JSON body." }, 400); }
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!email || email.length > 160 || !password || password.length > 128) return json({ error: "Invalid credentials." }, 400);
    const row = await db.prepare(
      "SELECT id, email, role, status, plan_id, data_json, created_at, updated_at FROM users WHERE email = ? COLLATE NOCASE LIMIT 1"
    ).bind(email).first<AuthUser>();
    if (!row) return json({ error: "Invalid email or password." }, 401);
    if (row.status === "suspended") return json({ error: "This account is suspended. Contact an administrator for assistance." }, 403);
    let stored: StoredUserData;
    try { stored = JSON.parse(row.data_json) as StoredUserData; } catch { return json({ error: "Account data is invalid." }, 500); }
    const oldHash = String(stored.passwordHash || "");
    const verdict = await verifyPassword(password, oldHash);
    if (verdict !== "valid") return json({ error: "Invalid email or password." }, 401);
    const now = new Date().toISOString();
    if (oldHash.startsWith("scrypt:")) stored.passwordHash = await hashPassword(password);
    stored.lastLoginAt = now;
    await db.prepare("UPDATE users SET data_json = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(stored), now, row.id).run();
    const session = await createSession(db, row.id, request.headers.get("user-agent") || "");
    const headers = new Headers({ "Set-Cookie": sessionCookie(session.token) });
    const refreshed = { ...row, updated_at: now, data_json: JSON.stringify(stored) };
    return json({ user: publicUser(refreshed), sessionToken: session.token, plan: await loadPlan(db, row.plan_id) }, 200, headers);
  }


  if (path === "/api/auth/verify-email" && request.method === "GET") {
    const token = url.searchParams.get("token") || "";
    if (!token || token.length > 256) return htmlPage("Invalid verification link", "<p>This link is invalid or expired.</p>");
    return htmlPage("Verify your email", "<p>Press the button to verify your email address.</p><form method=\"post\" action=\"/api/auth/verify-email\"><input type=\"hidden\" name=\"token\" value=\"" + token.replace(/[^A-Za-z0-9_-]/g, "") + "\"><button>Verify email</button></form>");
  }
  if (path === "/api/auth/verify-email" && request.method === "POST") {
    let body: Record<string, unknown> = {};
    const type = request.headers.get("content-type") || "";
    try { body = type.includes("application/json") ? await request.json() as Record<string, unknown> : Object.fromEntries((await request.formData()).entries()); } catch { return json({ error: "Invalid verification request." }, 400); }
    const consumed = await consumeOneTimeToken(db, String(body.token || ""), "email_verification");
    if (!consumed) return json({ error: "Verification link is invalid, expired, or already used." }, 400);
    const row = await db.prepare("SELECT data_json FROM users WHERE id=?").bind(consumed.userId).first<{data_json:string}>();
    if (!row) return json({ error: "Account not found." }, 404);
    const data = JSON.parse(row.data_json) as StoredUserData; data.emailVerified = true;
    await db.prepare("UPDATE users SET data_json=?,updated_at=? WHERE id=?").bind(JSON.stringify(data), new Date().toISOString(), consumed.userId).run();
    return type.includes("application/json") ? json({ ok: true, message: "Email verified successfully." }) : htmlPage("Email verified", "<p>Your email address has been verified. You can return to GOG Deploy.</p>");
  }
  if (path === "/api/auth/request-verification" && request.method === "POST") {
    const token = getToken(request); const user = token ? await getSessionUser(db, token) : null;
    if (!user) return json({ error: "Authentication required." }, 401);
    const data = JSON.parse(user.data_json) as StoredUserData;
    if (data.emailVerified) return json({ ok: true, message: "Your email is already verified." });
    const raw = await createOneTimeToken(db, user.id, "email_verification", 86400);
    const appUrl = (env.APP_URL || new URL(request.url).origin).replace(/\/$/, "");
    const sent = await sendMail(env, user.email, "Verify your GOG Deploy email", "<p><a href=\"" + appUrl + "/api/auth/verify-email?token=" + encodeURIComponent(raw) + "\">Verify email address</a></p>");
    return json({ ok: true, emailSent: sent, message: sent ? "Verification email sent." : "Email delivery is not configured." }, sent ? 200 : 503);
  }
  if (path === "/api/auth/forgot-password" && request.method === "POST") {
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: "Invalid JSON body." }, 400); }
    const email = String(body.email || "").trim().toLowerCase();
    if (!email || email.length > 160) return json({ error: "Please provide a valid email address." }, 400);
    if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return json({ error: "Password recovery email is not configured on this platform yet. Contact the platform administrator." }, 503);
    const user = await db.prepare("SELECT id,email FROM users WHERE email=? COLLATE NOCASE LIMIT 1").bind(email).first<{id:string;email:string}>();
    if (user) {
      const raw = await createOneTimeToken(db, user.id, "password_reset", 1800);
      const appUrl = (env.APP_URL || new URL(request.url).origin).replace(/\/$/, "");
      const link = appUrl + "/api/auth/reset-password?token=" + encodeURIComponent(raw);
      await sendMail(env, user.email, "Reset your GOG Deploy password", "<p><a href=\"" + link + "\">Reset password</a></p><p>This link expires in 30 minutes.</p>");
    }
    return json({ ok: true, message: "If an account exists for that address, password reset instructions have been sent." });
  }
  if (path === "/api/auth/reset-password" && request.method === "GET") {
    const token = url.searchParams.get("token") || "";
    if (!token || token.length > 256) return htmlPage("Invalid reset link", "<p>This link is invalid or expired.</p>");
    const safeToken = token.replace(/[^A-Za-z0-9_-]/g, "");
    return htmlPage("Reset your password", "<form id=\"reset\"><input type=\"hidden\" name=\"token\" value=\"" + safeToken + "\"><label>New password <input name=\"newPassword\" type=\"password\" minlength=\"8\" required></label><button>Set new password</button><p id=\"result\"></p></form><script>document.getElementById('reset').addEventListener('submit',async e=>{e.preventDefault();const f=new FormData(e.target);const r=await fetch('/api/auth/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(f))});const d=await r.json();document.getElementById('result').textContent=d.message||d.error||'Request failed';});</script>");
  }
  if (path === "/api/auth/reset-password" && request.method === "POST") {
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: "Invalid JSON body." }, 400); }
    const newPassword = String(body.newPassword || "");
    if (newPassword.length < 8 || newPassword.length > 128) return json({ error: "Password must be between 8 and 128 characters." }, 400);
    const consumed = await consumeOneTimeToken(db, String(body.token || ""), "password_reset");
    if (!consumed) return json({ error: "Reset link is invalid, expired, or already used." }, 400);
    const hash = await hashPassword(newPassword), now = new Date().toISOString();
    await db.batch([
      db.prepare("UPDATE users SET data_json=json_set(data_json,'$.passwordHash',?),updated_at=? WHERE id=?").bind(hash, now, consumed.userId),
      db.prepare("DELETE FROM sessions WHERE user_id=?").bind(consumed.userId),
      db.prepare("UPDATE tokens SET used_at=? WHERE user_id=? AND token_type='password_reset' AND used_at IS NULL").bind(now, consumed.userId),
    ]);
    return json({ ok: true, message: "Password updated. Please sign in with your new password." });
  }
  if (path === "/api/auth/claim-admin" && request.method === "POST") {
    if (!env.ADMIN_PASSCODE_SHA256 || !/^[a-f0-9]{64}$/i.test(env.ADMIN_PASSCODE_SHA256)) return json({ error: "Administrator bootstrap is not configured." }, 503);
    const token = getToken(request); const user = token ? await getSessionUser(db, token) : null;
    if (!user) return json({ error: "Sign in to the account you want to promote first." }, 401);
    const claimUserData = JSON.parse(user.data_json) as StoredUserData;
    if (claimUserData.emailVerified !== true) return json({ error: "Verify your email address before claiming administrator access." }, 403);
    let body: Record<string, unknown>;
    try { body = await request.json() as Record<string, unknown>; } catch { return json({ error: "Invalid JSON body." }, 400); }
    const supplied = await sha256Hex(String(body.passcode || ""));
    if (!constantTimeHexEqual(supplied, env.ADMIN_PASSCODE_SHA256)) return json({ error: "Invalid administrator passcode." }, 403);
    const result = await db.prepare("UPDATE users SET role='admin',updated_at=? WHERE id=? AND NOT EXISTS (SELECT 1 FROM users WHERE role='admin')").bind(new Date().toISOString(), user.id).run();
    if ((result.meta?.changes ?? 0) !== 1) return json({ error: "An administrator has already been claimed." }, 409);
    return json({ ok: true, message: "This account is now the first GOG Deploy administrator." });
  }

  if (path === "/api/auth/me" && request.method === "GET") {
    const token = getToken(request);
    if (!token) return json({ error: "Authentication required. Please sign in." }, 401);
    const user = await getSessionUser(db, token);
    if (!user) return json({ error: "Your session has expired. Please sign in again." }, 401, new Headers({ "Set-Cookie": clearSessionCookie() }));
    const storage = await db.prepare("SELECT COALESCE(SUM(size), 0) AS used FROM deployment_files WHERE user_id = ?").bind(user.id).first<{ used: number }>();
    return json({ user: publicUser(user), plan: await loadPlan(db, user.plan_id), storageUsedBytes: storage?.used || 0 });
  }

  if (path === "/api/auth/logout" && request.method === "POST") {
    const token = getToken(request);
    if (token) await revokeSession(db, token);
    return json({ ok: true }, 200, new Headers({ "Set-Cookie": clearSessionCookie() }));
  }

  return json({ error: "This authentication endpoint is not yet available in the Cloudflare migration." }, 501);
}
