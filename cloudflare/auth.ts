import type { D1Database } from "./db";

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
 * Worker-native password format. New hashes use PBKDF2-SHA256; the legacy
 * Express scrypt format is deliberately not misinterpreted as PBKDF2.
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
  if (parts[0] === "scrypt") return "legacy_reset_required";
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return "invalid";
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 1_000_000) return "invalid";
  try {
    const salt = fromBase64Url(parts[2]);
    const expected = fromBase64Url(parts[3]);
    if (salt.length !== 16 || expected.length !== 32) return "invalid";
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
