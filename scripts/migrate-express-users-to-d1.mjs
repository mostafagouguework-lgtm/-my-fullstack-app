#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

function sql(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function requiredString(value, label, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error("Invalid or missing " + label + ".");
  }
  return value.trim();
}

const inputPath = path.resolve(process.argv[2] || "./data/db.json");
const outputPath = path.resolve(process.argv[3] || "./express-users-import.sql");
if (inputPath === outputPath) throw new Error("Input and output paths must be different.");
if (fs.existsSync(outputPath)) throw new Error("Refusing to overwrite an existing SQL export: " + outputPath);
if (!fs.existsSync(inputPath)) throw new Error("Express database JSON was not found: " + inputPath);

const legacy = JSON.parse(fs.readFileSync(inputPath, "utf8"));
if (!legacy || !Array.isArray(legacy.users)) throw new Error("The selected file is not a valid Express GOG Deploy database export.");

const statements = [
  "-- Generated locally from the legacy Express db.json. Contains password HASHES, never plaintext passwords.",
  "-- Review the target D1 database before running this file. Existing IDs/emails are left unchanged.",
  "-- Sessions and one-time tokens are intentionally not imported; users must sign in again.",
];

for (const plan of Array.isArray(legacy.plans) ? legacy.plans : []) {
  const id = requiredString(plan.id, "plan.id", 128);
  const slug = requiredString(plan.slug, "plan.slug", 64).toLowerCase();
  const updatedAt = typeof plan.updatedAt === "string" ? plan.updatedAt : new Date().toISOString();
  statements.push(
    "INSERT OR IGNORE INTO plans (id,slug,data_json,updated_at) VALUES (" +
    [id, slug, JSON.stringify(plan), updatedAt].map(sql).join(",") + ");"
  );
}

const importedPlanIds = new Set((Array.isArray(legacy.plans) ? legacy.plans : []).map(plan => plan.id));
for (const id of ["plan_free","plan_pro","plan_business"]) importedPlanIds.add(id);

let imported = 0;
const seenIds = new Set();
const seenEmails = new Set();
for (const user of legacy.users) {
  const id = requiredString(user.id, "user.id", 128);
  const email = requiredString(user.email, "user.email", 160).toLowerCase();
  if (seenIds.has(id) || seenEmails.has(email)) throw new Error("Duplicate legacy user ID or email: " + email + ".");
  seenIds.add(id);
  seenEmails.add(email);
  const role = user.role === "admin" ? "admin" : user.role === "user" ? "user" : null;
  const status = user.status === "suspended" ? "suspended" : user.status === "active" ? "active" : null;
  if (!role || !status) throw new Error("Unsupported role/status for legacy user " + id + ".");
  const passwordHash = requiredString(user.passwordHash, "passwordHash for " + email, 512);
  if (!/^(scrypt:[a-f0-9]{32}:[a-f0-9]{128}|pbkdf2-sha256:(?:[1-9][0-9]{5}|1000000):[A-Za-z0-9_-]+:[A-Za-z0-9_-]+)$/i.test(passwordHash)) {
    throw new Error("Unrecognized password hash format for " + email + "; refusing to import it.");
  }
  const planId = requiredString(user.planId || "plan_free", "planId for " + email, 128);
  if (!importedPlanIds.has(planId)) throw new Error("Missing legacy plan " + planId + " for " + email + "; export the complete Express database.");
  const createdAt = typeof user.createdAt === "string" ? user.createdAt : new Date().toISOString();
  const updatedAt = typeof user.updatedAt === "string" ? user.updatedAt : createdAt;
  const data = {
    displayName: typeof user.displayName === "string" ? user.displayName : email.split("@")[0],
    passwordHash,
    emailVerified: user.emailVerified === true,
    avatarUrl: typeof user.avatarUrl === "string" ? user.avatarUrl : null,
    bio: typeof user.bio === "string" ? user.bio : "",
    lastLoginAt: typeof user.lastLoginAt === "string" ? user.lastLoginAt : null
  };
  statements.push(
    "INSERT OR IGNORE INTO users (id,email,role,status,plan_id,data_json,created_at,updated_at) VALUES (" +
    [id,email,role,status,planId,JSON.stringify(data),createdAt,updatedAt].map(sql).join(",") + ");"
  );
  imported++;
}

if (!imported) throw new Error("No users were found; no SQL file was written.");
fs.writeFileSync(outputPath, statements.join("\n") + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
console.log("Created " + outputPath);
console.log("Users prepared: " + imported);
console.log("Only password hashes are included. Sessions and reset/verification tokens are not imported.");
console.log("Run against a dedicated staging D1 database first; do not run against production until staging is accepted.");
