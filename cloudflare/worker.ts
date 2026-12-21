import type { D1Database } from "./db";
import { handleAuthRequest } from "./auth";
import { handleDeploymentRequest, runDeploymentQueue } from "./deployments";
import { handleKvDeploymentRequest } from "./kv-deployments";
import { handleProjectApi } from "./projects";

interface R2ObjectBody {
  body: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
  httpMetadata?: { contentType?: string; cacheControl?: string };
  size: number;
}
interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | ReadableStream, options?: { httpMetadata?: { contentType?: string; cacheControl?: string } }): Promise<unknown>;
  delete(key: string | string[]): Promise<void>;
}
interface AssetBinding { fetch(request: Request): Promise<Response>; }

interface KVNamespace {
  get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | string): Promise<void>;
  delete(key: string): Promise<void>;
}
interface Env {
  DB: D1Database;
  SITES_KV: KVNamespace;
  SITES: R2Bucket;
  ASSETS: AssetBinding;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  APP_URL?: string;
  ADMIN_PASSCODE_SHA256?: string;
  CF_API_TOKEN?: string;
  CF_ZONE_ID?: string;
  CF_CUSTOM_HOSTNAME_TARGET?: string;
}

interface PublishedFileRow {
  object_key: string;
  data_json: string;
}

function notFound(): Response {
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>404 — Not Found</title><body><h1>404</h1><p>The requested site or asset was not found.</p></body></html>',
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

function safeAssetPath(rawPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (decoded.includes("\\") || decoded.includes("\0")) return null;
  const segments = decoded.split("/").filter(Boolean);
  if (segments.some((part) => part === "." || part === "..")) return null;
  return segments.join("/") || "index.html";
}

function securityHeaders(headers: Headers, contentType: string, isHtml: boolean): Headers {
  headers.set("Content-Type", contentType);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  // User websites are isolated from the dashboard's origin capabilities.
  headers.set("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-popups allow-downloads allow-modals");
  headers.set("Cache-Control", isHtml ? "no-cache, max-age=0, must-revalidate" : "public, max-age=3600");
  return headers;
}

async function servePublishedSite(request: Request, env: Env, slug: string, rawPath: string, version?: number): Promise<Response> {
  const project = await env.DB.prepare(
    "SELECT id, production_deployment_id, data_json FROM projects WHERE slug = ? COLLATE NOCASE LIMIT 1"
  ).bind(slug).first<{ id: string; production_deployment_id: string | null; data_json: string }>();

  if (!project) return notFound();
  if (version === undefined && !project.production_deployment_id) return notFound();

  const deployment = version === undefined
    ? await env.DB.prepare(
        "SELECT id, status FROM deployments WHERE id = ? AND project_id = ? LIMIT 1"
      ).bind(project.production_deployment_id, project.id).first<{ id: string; status: string }>()
    : await env.DB.prepare(
        "SELECT id, status FROM deployments WHERE project_id = ? AND version = ? LIMIT 1"
      ).bind(project.id, version).first<{ id: string; status: string }>();

  if (!deployment || deployment.status !== "published") return notFound();

  let projectData: { spaFallback?: boolean } = {};
  try { projectData = JSON.parse(project.data_json); } catch { return new Response("Project metadata is invalid.", { status: 500 }); }

  let assetPath = safeAssetPath(rawPath);
  if (assetPath === null) return new Response("Invalid asset path.", { status: 400 });

  const findFile = async (path: string) => env.DB.prepare(
    "SELECT object_key, data_json FROM deployment_files WHERE deployment_id = ? AND file_path = ? LIMIT 1"
  ).bind(deployment.id, path).first<PublishedFileRow>();

  let file = await findFile(assetPath);
  // Match the existing Express host behavior for directory URLs: /docs/ -> /docs/index.html.
  if (!file && !assetPath.includes(".")) {
    file = await findFile(`${assetPath}/index.html`);
  }
  // SPA fallback applies only after the directory index lookup has failed.
  if (!file && !assetPath.includes(".") && projectData.spaFallback) {
    assetPath = "index.html";
    file = await findFile(assetPath);
  }
  if (!file) return notFound();

  const bytes = await env.SITES_KV.get(file.object_key, "arrayBuffer");
  if (!bytes) return new Response("Published asset is missing from Cloudflare KV.", { status: 502 });

  let fileData: { contentType?: string } = {};
  try { fileData = JSON.parse(file.data_json); } catch { /* use binary fallback */ }
  const contentType = fileData.contentType || "application/octet-stream";
  const headers = securityHeaders(new Headers(), contentType, contentType.startsWith("text/html"));
  headers.set("Content-Length", String(bytes.byteLength));
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(bytes, { status: 200, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health" && request.method === "GET") {
      try {
        await env.DB.prepare("SELECT 1 AS ok").first<{ok:number}>();
        const queue = await env.DB.prepare(
          "SELECT SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) AS queued, SUM(CASE WHEN status='processing' THEN 1 ELSE 0 END) AS processing FROM deployment_jobs"
        ).first<{queued:number|null;processing:number|null}>();
        return new Response(JSON.stringify({
          status:"ok", database:"ok",
          queue:{queued:queue?.queued||0,processing:queue?.processing||0},
          timestamp:new Date().toISOString()
        }),{status:200,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
      } catch {
        return new Response(JSON.stringify({status:"degraded",database:"unavailable",timestamp:new Date().toISOString()}),
          {status:503,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
      }
    }
    const authResponse = await handleAuthRequest(request, env);
    if (authResponse) return authResponse;
    const kvDeploymentResponse = await handleKvDeploymentRequest(request, env);
    if (kvDeploymentResponse) return kvDeploymentResponse;
    const deploymentResponse = await handleDeploymentRequest(request, env);
    if (deploymentResponse) return deploymentResponse;
    const projectResponse = await handleProjectApi(request, env);
    if (projectResponse) return projectResponse;
    const host = (url.hostname || "").toLowerCase();
    const customDomain = await env.DB.prepare(
      "SELECT p.slug FROM domains d JOIN projects p ON p.id=d.project_id WHERE lower(d.domain)=? AND d.verification_status='verified' AND d.ssl_status='active' LIMIT 1"
    ).bind(host).first<{slug:string}>();
    if (customDomain && !url.pathname.startsWith("/api/") && request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed.", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    if (customDomain) {
      const customPath = url.pathname.replace(/^\/+/, "");
      return servePublishedSite(request, env, customDomain.slug, customPath);
    }
    const versionMatch = url.pathname.match(/^\/sites\/([a-z0-9-]+)\/v\/(\d+)(?:\/(.*))?$/i);
    if (versionMatch) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed.", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      const slug = versionMatch[1].toLowerCase();
      const version = Number(versionMatch[2]);
      const path = versionMatch[3] || "";
      if (!path && !url.pathname.endsWith("/")) {
        url.pathname += "/";
        return Response.redirect(url.toString(), 301);
      }
      return servePublishedSite(request, env, slug, path, version);
    }

    const match = url.pathname.match(/^\/sites\/([a-z0-9-]+)(?:\/(.*))?$/i);

    if (match) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed.", { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      const slug = match[1].toLowerCase();
      const path = match[2] || "";
      if (!path && !url.pathname.endsWith("/")) {
        url.pathname += "/";
        return Response.redirect(url.toString(), 301);
      }
      return servePublishedSite(request, env, slug, path);
    }

    if (url.pathname.startsWith("/api/")) {
      return new Response(JSON.stringify({ error: "API endpoint is not migrated yet." }), {
        status: 404,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    return env.ASSETS.fetch(request);
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    await runDeploymentQueue(env);
  },
};
