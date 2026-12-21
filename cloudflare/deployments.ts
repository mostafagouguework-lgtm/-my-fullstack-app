import JSZip from "jszip";

declare const FixedLengthStream: new (length: number) => {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};
import type { D1Database } from "./db";
import { getSessionUser, type AuthUser } from "./auth";
import {
  claimNextDeploymentJob, failDeploymentJob,
  extendDeploymentLease, type DeploymentJob,
} from "./deployment-queue";

interface R2ObjectBody {
  body: ReadableStream<Uint8Array>;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | ReadableStream, options?: { httpMetadata?: { contentType?: string; cacheControl?: string } }): Promise<unknown>;
  delete(key: string | string[]): Promise<void>;
}
interface Env { DB: D1Database; SITES: R2Bucket; }

interface ProjectRow {
  id: string; user_id: string; slug: string; production_deployment_id: string | null;
  data_json: string; created_at: string; updated_at: string;
}
interface PlanData {
  name?: string; projectLimit?: number; maxUploadBytes?: number; maxFilesPerDeployment?: number;
  maxUploadBytesDefault?: number; storageLimitBytes?: number; maxExpandedBytesPerDeployment?: number; deploymentLimitMonthly?: number;
}
interface DeploymentData {
  publicUrl: string | null; versionUrl: string | null; sourceFileName: string;
  sourceArchiveBytes: number; fileCount: number; storageSize: number;
  errorMessage: string | null; logs: Array<{timestamp:string;level:string;stage:string;message:string}>;
  createdAt: string; startedAt: string | null; publishedAt: string | null; finishedAt: string | null;
}
interface ValidFile { path: string; bytes: Uint8Array; contentType: string; }

function response(data: unknown, status = 200, headers = new Headers()): Response {
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}
function id(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return prefix + "_" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}
function slugify(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-").slice(0,48);
}
function validSlug(value: string): boolean {
  return value.length >= 3 && value.length <= 48 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value) &&
    !new Set(["www","api","admin","app","dashboard","sites","static","cdn","mail","auth","login","signup","register","support","health","assets"]).has(value);
}
function mime(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() || "";
  const types: Record<string,string> = {
    html:"text/html; charset=utf-8", htm:"text/html; charset=utf-8", css:"text/css; charset=utf-8",
    js:"text/javascript; charset=utf-8", mjs:"text/javascript; charset=utf-8", cjs:"text/javascript; charset=utf-8", json:"application/json", map:"application/json", webmanifest:"application/manifest+json; charset=utf-8",
    svg:"image/svg+xml", png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", gif:"image/gif",
    webp:"image/webp", avif:"image/avif", bmp:"image/bmp", ico:"image/x-icon", txt:"text/plain; charset=utf-8", xml:"application/xml", csv:"text/csv; charset=utf-8", md:"text/markdown; charset=utf-8",
    pdf:"application/pdf", woff:"font/woff", woff2:"font/woff2", ttf:"font/ttf", otf:"font/otf",
    mp4:"video/mp4", webm:"video/webm", mp3:"audio/mpeg", wav:"audio/wav", ogg:"audio/ogg", wasm:"application/wasm"
  };
  return types[ext] || "application/octet-stream";
}
export function cleanZipPath(name: string): string | null {
  if (!name || name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[a-z]:/i.test(name)) return null;
  const parts = name.normalize("NFC").split("/").filter(Boolean);
  if (parts.some(p => p === "." || p === ".." || p.includes(":") || p.length > 180)) return null;
  const normalized = parts.join("/");
  if (!normalized || normalized.length > 500) return null;
  const blockedDirectories = new Set([".git",".svn",".hg",".ssh",".aws",".azure","__macosx","node_modules"]);
  if (parts.some(part => blockedDirectories.has(part.toLowerCase()) || part.toLowerCase().startsWith(".env"))) return null;
  const base = parts[parts.length - 1].toLowerCase();
  if (base === ".ds_store") return null;
  if (base.startsWith(".env") || [".gitignore",".npmrc",".htaccess",".htpasswd","wrangler.toml","package.json","package-lock.json","web.config","id_rsa","id_ed25519"].includes(base)) return null;
  if (/\.(php[0-9]?|phtml|phar|asp|aspx|jsp|jspx|cgi|pl|py|rb|sh|bash|zsh|ps1|bat|cmd|exe|dll|so|dylib|bin|msi|dmg|jar|war|pem|key|crt|p12|pfx|wasm-server)$/i.test(base)) return null;
  return normalized;
}

function inspectRawZipNames(data: Uint8Array, maxEntries: number): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const minOffset = Math.max(0, data.length - 22 - 65535);
  let eocd = -1;
  for (let offset = data.length - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      const commentLength = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLength === data.length) { eocd = offset; break; }
    }
  }
  if (eocd < 0) throw new Error("ZIP end-of-central-directory record is missing or malformed.");
  const disk = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const diskEntries = view.getUint16(eocd + 8, true);
  const totalEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) throw new Error("Multi-disk ZIP archives are not supported.");
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw new Error("ZIP64 archives are not supported by this deployment tier.");
  if (totalEntries === 0 || totalEntries > maxEntries) throw new Error("ZIP archive contains too many entries.");
  if (centralOffset + centralSize > eocd || centralOffset > data.length) throw new Error("ZIP central directory is outside the archive bounds.");
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const seenNames = new Set<string>();
  let offset = centralOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (offset + 46 > centralOffset + centralSize || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("Malformed ZIP central directory entry.");
    }
    const flags = view.getUint16(offset + 8, true);
    const compressionMethod = view.getUint16(offset + 10, true);
    const versionMadeBy = view.getUint16(offset + 4, true);
    const externalAttributes = view.getUint32(offset + 38, true);
    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) throw new Error("Encrypted ZIP entries are not supported.");
    if (compressionMethod !== 0 && compressionMethod !== 8) throw new Error("ZIP uses an unsupported compression method.");
    const creatorOs = versionMadeBy >>> 8;
    const unixMode = externalAttributes >>> 16;
    if (creatorOs === 3) {
      const fileType = unixMode & 0xf000;
      if (fileType !== 0 && fileType !== 0x8000 && fileType !== 0x4000) throw new Error("ZIP contains a symbolic link or special filesystem entry.");
    }
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const recordEnd = offset + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > centralOffset + centralSize) throw new Error("ZIP central directory entry exceeds its declared bounds.");
    const rawName = decoder.decode(data.subarray(offset + 46, offset + 46 + nameLength));
    const cleanName = cleanZipPath(rawName);
    if (!cleanName) throw new Error(`Unsafe ZIP entry path: ${rawName.slice(0,120)}`);
    const foldedName = cleanName.toLocaleLowerCase("en-US");
    if (seenNames.has(foldedName)) throw new Error(`Duplicate or case-colliding ZIP entry: ${rawName.slice(0,120)}`);
    seenNames.add(foldedName);
    offset = recordEnd;
  }
  if (offset !== centralOffset + centralSize) throw new Error("ZIP central directory size does not match its entries.");
  if (totalEntries === 0) throw new Error("The ZIP archive contains no entries.");
}

export async function extractArchive(bytes: ArrayBuffer, maxFiles: number, maxExpanded: number): Promise<ValidFile[]> {
  const data = new Uint8Array(bytes);
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) throw new Error("Invalid ZIP archive.");
  inspectRawZipNames(data, Math.max(100, maxFiles * 2 + 100));
  const zip = await JSZip.loadAsync(data, { checkCRC32: false });
  const entries: Array<{ raw: string; file: JSZip.JSZipObject }> = [];
  for (const [raw, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    const path = cleanZipPath(raw);
    if (!path) throw new Error(`Unsafe or restricted path in ZIP: ${raw.slice(0,120)}`);
    const unix = (file as unknown as { unixPermissions?: number }).unixPermissions;
    if (typeof unix === "number" && (unix & 0o170000) === 0o120000) throw new Error("Symbolic links are not allowed in uploaded archives.");
    entries.push({ raw, file });
    if (entries.length > maxFiles) throw new Error(`Archive contains more than ${maxFiles} files.`);
  }
  if (!entries.length) throw new Error("The ZIP archive contains no website files.");
  const rootIndex = entries.some(e => cleanZipPath(e.raw)?.toLowerCase() === "index.html");
  let prefix = "";
  if (!rootIndex) {
    const roots = new Set(entries.map(e => cleanZipPath(e.raw)!.split("/")[0]));
    if (roots.size === 1) {
      const candidate = [...roots][0] + "/";
      if (entries.some(e => cleanZipPath(e.raw)?.slice(candidate.length).toLowerCase() === "index.html")) prefix = candidate;
    }
  }
  const output: ValidFile[] = [];
  const seen = new Set<string>();
  const normalizedPaths = entries.map(entry => {
    const normalized = cleanZipPath(entry.raw)!;
    return prefix ? normalized.slice(prefix.length) : normalized;
  });
  const foldedPaths = normalizedPaths.map(path => path.toLocaleLowerCase("en-US"));
  for (let i = 0; i < foldedPaths.length; i++) {
    for (let j = i + 1; j < foldedPaths.length; j++) {
      if (foldedPaths[i] === foldedPaths[j]) throw new Error(`Duplicate or case-colliding ZIP paths: ${normalizedPaths[i]} and ${normalizedPaths[j]}.`);
      if (foldedPaths[i].startsWith(foldedPaths[j] + "/") || foldedPaths[j].startsWith(foldedPaths[i] + "/")) {
        throw new Error(`ZIP file/directory path collision: ${normalizedPaths[i]} and ${normalizedPaths[j]}.`);
      }
    }
  }
  let total = 0;
  for (const entry of entries) {
    const normalized = cleanZipPath(entry.raw)!;
    let filePath = prefix ? normalized.slice(prefix.length) : normalized;
    if (!filePath) continue;
    const foldedPath = filePath.toLocaleLowerCase("en-US");
    if (seen.has(foldedPath)) throw new Error(`Duplicate ZIP path: ${filePath}.`);
    seen.add(foldedPath);
    if (filePath.toLowerCase() === "index.html") filePath = "index.html";
    const privateData = (entry.file as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } })._data;
    if ((privateData?.uncompressedSize || 0) > maxExpanded) throw new Error(`File exceeds expanded-size limit: ${filePath}`);
    if ((privateData?.uncompressedSize || 0) > 1024*1024 &&
        (privateData!.uncompressedSize! / Math.max(1, privateData?.compressedSize || 1)) > 100) {
      throw new Error(`Suspicious compression ratio in ${filePath}.`);
    }
    const content = await entry.file.async("uint8array");
    total += content.byteLength;
    if (total > maxExpanded) throw new Error("Expanded website exceeds the storage limit.");
    output.push({ path: filePath, bytes: content, contentType: mime(filePath) });
  }
  if (!output.some(f => f.path === "index.html")) throw new Error("ZIP must contain index.html at its root (or inside one top-level folder).");
  return output;
}

async function authenticated(request: Request, db: D1Database): Promise<AuthUser | null> {
  const auth = request.headers.get("authorization") || "";
  let token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    for (const part of (request.headers.get("cookie") || "").split(";")) {
      const [key, ...rest] = part.trim().split("=");
      if (key === "gog_session") {
        try { token = decodeURIComponent(rest.join("=")); } catch { return null; }
      }
    }
  }
  return token ? getSessionUser(db, token) : null;
}
async function getPlan(db: D1Database, user: AuthUser): Promise<PlanData> {
  const row = await db.prepare("SELECT data_json FROM plans WHERE id = ? LIMIT 1").bind(user.plan_id).first<{data_json:string}>();
  try { return row ? JSON.parse(row.data_json) as PlanData : {}; } catch { return {}; }
}

export async function handleDeploymentRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const starterZip = url.pathname === "/api/starter-zip" && request.method === "GET";
  const createAndDeploy = url.pathname === "/api/projects/create-and-deploy" && request.method === "POST";
  const deployMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/deploy$/);
  if (!starterZip && !createAndDeploy && !(deployMatch && request.method === "POST")) return null;
  const user = await authenticated(request, env.DB);
  if (!user) return response({ error: "Authentication required. Please sign in." }, 401);
  if (starterZip) {
    const zip = new JSZip();
    zip.file("index.html", `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hello from GOG Deploy</title><link rel="stylesheet" href="./styles.css"></head>
<body><main class="shell"><section class="frame"><p class="eyebrow">Live Static Deployment</p>
<h1>Published with GOG Deploy.</h1><p class="lead">This page, stylesheet and interactive script were extracted from your ZIP archive, validated, stored in versioned hosting and served over a sandboxed origin.</p>
<div class="actions"><button id="ping-btn" type="button">Check Timestamp</button><span id="output" class="mono"></span></div>
</section></main><script src="./app.js"></script></body></html>`);
    zip.file("styles.css", `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#E8E8E8;color:#141123;font-family:system-ui,-apple-system,sans-serif;padding:24px}.shell{max-width:680px;width:100%;background:#100C20;padding:18px;border-radius:36px;box-shadow:0 32px 80px rgba(16,12,32,.22)}.frame{background:#FCFCFC;border-radius:24px;padding:48px 40px}.eyebrow{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#5D5B66;margin:0 0 12px}h1{font-size:clamp(2rem,4vw,3rem);font-weight:500;letter-spacing:-.03em;margin:0 0 16px}.lead{font-size:16px;line-height:1.65;color:#5D5B66;margin:0 0 32px}.actions{display:flex;align-items:center;gap:16px;flex-wrap:wrap}button{background:#100C20;color:#FCFCFC;border:0;border-radius:999px;padding:12px 24px;font-size:14px;cursor:pointer}.mono{font-family:ui-monospace,monospace;font-size:13px;color:#5D5B66}`);
    zip.file("app.js", `document.getElementById('ping-btn').addEventListener('click',function(){document.getElementById('output').textContent='Client JS active · '+new Date().toLocaleTimeString();});`);
    const archive = await zip.generateAsync({type:"arraybuffer",compression:"DEFLATE"});
    return new Response(archive,{status:200,headers:{
      "Content-Type":"application/zip",
      "Content-Disposition":'attachment; filename="gog-starter-site.zip"',
      "Cache-Control":"no-store",
      "X-Content-Type-Options":"nosniff"
    }});
  }
  if (!env.SITES) return response({error:"Legacy R2 upload is disabled. Use the direct KV deployment flow."},410);
  const requestOriginHeader = request.headers.get("origin");
  if (requestOriginHeader) {
    try { if (new URL(requestOriginHeader).host !== url.host) return response({error:"Request origin verification failed."},403); }
    catch { return response({error:"Invalid request origin."},403); }
  }
  let form: FormData | null = null;
  let archive: File | null = null;
  let archiveName = "site.zip";
  let archiveSize = 0;
  let archiveStream: ReadableStream<Uint8Array> | null = null;
  let projectName = "";
  let projectSlug = "";
  let projectDescription = "";
  let projectSpaFallback = true;
  let zipSignature = new Uint8Array(0);
  const contentType = request.headers.get("content-type") || "";
  const rawZipUpload = contentType.toLowerCase().startsWith("application/zip");
  if (rawZipUpload) {
    if (!request.body) return response({error:"ZIP upload body is empty."},400);
    archiveName = (url.searchParams.get("filename") || "site.zip").split(/[\\/]/).pop()!.slice(0,180) || "site.zip";
    archiveSize = Number(request.headers.get("content-length") || request.headers.get("x-upload-size") || 0);
    const [probeStream, uploadStream] = request.body.tee();
    const reader = probeStream.getReader();
    const prefix = new Uint8Array(4);
    let prefixLength = 0;
    while (prefixLength < 4) {
      const part = await reader.read();
      if (part.done) break;
      const take = Math.min(part.value.byteLength,4-prefixLength);
      prefix.set(part.value.subarray(0,take),prefixLength);
      prefixLength += take;
    }
    await reader.cancel();
    zipSignature = prefix.subarray(0,prefixLength);
    archiveStream = uploadStream;
    if (createAndDeploy) {
      projectName = String(url.searchParams.get("name") || "").trim();
      projectSlug = String(url.searchParams.get("slug") || projectName);
      projectDescription = String(url.searchParams.get("description") || "").trim().slice(0,240);
      projectSpaFallback = url.searchParams.get("spaFallback") !== "false";
    }
  } else {
    try { form = await request.formData(); } catch { return response({error:"Expected a ZIP body or multipart form data with an archive field."},400); }
    const selected = form.get("archive");
    if (!(selected instanceof File)) return response({error:"Please select a .zip archive to upload."},400);
    archive = selected;
    archiveName = archive.name.slice(0,180);
    archiveSize = archive.size;
    archiveStream = archive.stream();
    zipSignature = new Uint8Array(await archive.slice(0,4).arrayBuffer());
    if (createAndDeploy) {
      projectName = String(form.get("name") || "").trim();
      projectSlug = String(form.get("slug") || projectName);
      projectDescription = String(form.get("description") || "").trim().slice(0,240);
      projectSpaFallback = form.get("spaFallback") !== "false";
    }
  }
  if (!archiveStream) return response({error:"Please select a .zip archive to upload."},400);
  const cancelArchiveStream = async () => { try { await archiveStream?.cancel(); } catch { /* stream may already be closed */ } };
  if (zipSignature.length < 4 || zipSignature[0] !== 0x50 || zipSignature[1] !== 0x4b) {
    await cancelArchiveStream();
    return response({error:"Invalid ZIP archive."},400);
  }
  const plan = await getPlan(env.DB,user);
  const maxBytes = Math.min(100*1024*1024, Math.max(1, Number(plan.maxUploadBytes || 25*1024*1024)));
  if (!Number.isSafeInteger(archiveSize) || archiveSize <= 0) { await cancelArchiveStream(); return response({error:"A valid ZIP upload size is required. Please retry the upload."},411); }
  if (archiveSize > maxBytes) { await cancelArchiveStream(); return response({error:`Archive exceeds the upload limit of ${Math.round(maxBytes/1048576)} MB.`},413); }
  const monthStart = new Date();
  monthStart.setUTCDate(1); monthStart.setUTCHours(0,0,0,0);
  const monthly = await env.DB.prepare("SELECT COUNT(*) AS count FROM deployments WHERE user_id = ? AND created_at >= ?").bind(user.id,monthStart.toISOString()).first<{count:number}>();
  const quota = Number(plan.deploymentLimitMonthly || 30);
  if ((monthly?.count || 0) >= quota) { await cancelArchiveStream(); return response({error:"Monthly deployment quota reached."},403); }

  let project: ProjectRow | null = null;
  if (createAndDeploy) {
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM projects WHERE user_id = ?").bind(user.id).first<{count:number}>();
    if ((count?.count || 0) >= Number(plan.projectLimit || 1)) { await cancelArchiveStream(); return response({error:"Project limit reached for this plan."},403); }
    const name = projectName;
    const slug = slugify(projectSlug || name);
    const description = projectDescription;
    if (name.length < 2 || name.length > 64 || !validSlug(slug)) { await cancelArchiveStream(); return response({error:"Invalid project name or URL slug."},400); }
    const exists = await env.DB.prepare("SELECT id FROM projects WHERE slug = ? COLLATE NOCASE").bind(slug).first<{id:string}>();
    if (exists) { await cancelArchiveStream(); return response({error:"This project URL is already in use."},409); }
    const now = new Date().toISOString();
    const projectId = id("prj");
    const projectData = {name,description,spaFallback:projectSpaFallback,frameworkHint:"Processing..."};
    await env.DB.prepare("INSERT INTO projects (id,user_id,slug,production_deployment_id,data_json,created_at,updated_at) VALUES (?,?,?,NULL,?,?,?)")
      .bind(projectId,user.id,slug,JSON.stringify(projectData),now,now).run();
    project = {id:projectId,user_id:user.id,slug,production_deployment_id:null,data_json:JSON.stringify(projectData),created_at:now,updated_at:now};
  } else {
    project = await env.DB.prepare("SELECT id,user_id,slug,production_deployment_id,data_json,created_at,updated_at FROM projects WHERE id = ? LIMIT 1")
      .bind(deployMatch![1]).first<ProjectRow>();
    if (!project || (project.user_id !== user.id && user.role !== "admin")) { await cancelArchiveStream(); return response({error:"Project not found."},404); }
  }
  const used = await env.DB.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM deployment_files WHERE user_id = ?").bind(user.id).first<{bytes:number}>();
  const accountStorageLimit = Math.max(1,Number(plan.storageLimitBytes || 100*1024*1024));
  if ((used?.bytes || 0) >= accountStorageLimit) {
    if (createAndDeploy && project) await env.DB.prepare("DELETE FROM projects WHERE id=? AND user_id=?").bind(project.id,user.id).run();
    await cancelArchiveStream();
    return response({error:"Your storage quota is full."},403);
  }
  // The ZIP body is streamed directly to R2; full archive parsing happens in the scheduled consumer.

  const maxVersion = await env.DB.prepare("SELECT COALESCE(MAX(version),0) AS version FROM deployments WHERE project_id = ?").bind(project.id).first<{version:number}>();
  const version = (maxVersion?.version || 0)+1;
  const now = new Date().toISOString();
  const deploymentId = id("dep");
  const archiveKey = `archives/${user.id}/${deploymentId}.zip`;
  const requestOrigin = url.origin;
  const depData: DeploymentData = {
    publicUrl:null,versionUrl:null,sourceFileName:archiveName,sourceArchiveBytes:archiveSize,
    fileCount:0,storageSize:0,errorMessage:null,logs:[{timestamp:now,level:"info",stage:"queued",message:"Deployment accepted and queued for processing."}],
    createdAt:now,startedAt:null,publishedAt:null,finishedAt:null
  };
  let streamedArchiveBytes = 0;
  const fixedLength = new FixedLengthStream(archiveSize);
  const limitedArchiveStream = archiveStream.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(chunk,controller) {
      streamedArchiveBytes += chunk.byteLength;
      if (streamedArchiveBytes > maxBytes) throw new Error("UPLOAD_LIMIT_EXCEEDED");
      controller.enqueue(chunk);
    }
  }));
  try {
    const pipePromise = limitedArchiveStream.pipeTo(fixedLength.writable);
    await Promise.all([
      env.SITES.put(archiveKey,fixedLength.readable,{httpMetadata:{contentType:"application/zip"}}),
      pipePromise
    ]);
    if (streamedArchiveBytes !== archiveSize || archiveSize < 4) throw new Error("Invalid ZIP archive length.");
  } catch (error) {
    try { await env.SITES.delete(archiveKey); } catch {}
    if (createAndDeploy && project) await env.DB.prepare("DELETE FROM projects WHERE id=? AND user_id=?").bind(project.id,user.id).run();
    if (error instanceof Error && error.message === "UPLOAD_LIMIT_EXCEEDED") return response({error:`Archive exceeds the upload limit of ${Math.round(maxBytes/1048576)} MB.`},413);
    throw error;
  }
  const jobId=id("job");
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO deployments (id,project_id,user_id,version,status,created_at,data_json) VALUES (?,?,?,?,?,?,?)")
        .bind(deploymentId,project.id,user.id,version,"queued",now,JSON.stringify(depData)),
      env.DB.prepare("INSERT INTO deployment_jobs (id,deployment_id,user_id,archive_object_key,request_origin,status,attempts,available_at,lease_expires_at,created_at,updated_at) VALUES (?,?,?,?,?,'queued',0,?,NULL,?,?)")
        .bind(jobId,deploymentId,user.id,archiveKey,requestOrigin,now,now,now),
      env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(now,project.id)
    ]);
  } catch (error) {
    try { await env.SITES.delete(archiveKey); } catch { /* orphan archive can be cleaned up later */ }
    if (createAndDeploy && project) await env.DB.prepare("DELETE FROM projects WHERE id=? AND user_id=?").bind(project.id,user.id).run();
    throw error;
  }
  const deployment = {id:deploymentId,projectId:project.id,userId:user.id,version,status:"queued",publicUrl:null,versionUrl:null,sourceFileName:archiveName,sourceArchiveBytes:archiveSize,fileCount:0,storageSize:0,errorMessage:null,logs:depData.logs,createdAt:now,startedAt:null,publishedAt:null,finishedAt:null,rolledBackFromId:null};
  return response(createAndDeploy ? {project:{id:project.id,userId:user.id,name:JSON.parse(project.data_json).name,slug:project.slug},deployment} : {deployment},202);
}

async function processOneJob(env: Env): Promise<void> {
  const job = await claimNextDeploymentJob(env.DB,{leaseSeconds:240,maxAttempts:5});
  if (!job) return;
  const createdKeys: string[] = [];
  try {
    const archive = await env.SITES.get(job.archive_object_key);
    if (!archive) throw new Error("Uploaded ZIP archive is missing from R2.");
    const deployment = await env.DB.prepare("SELECT id,project_id,user_id,version,data_json FROM deployments WHERE id = ? LIMIT 1")
      .bind(job.deployment_id).first<{id:string;project_id:string;user_id:string;version:number;data_json:string}>();
    const project = await env.DB.prepare("SELECT slug,production_deployment_id,data_json FROM projects WHERE id = ? LIMIT 1")
      .bind(deployment?.project_id || "").first<{slug:string;production_deployment_id:string|null;data_json:string}>();
    if (!deployment || !project) throw new Error("Deployment or project record no longer exists.");
    const planRow = await env.DB.prepare("SELECT data_json FROM plans p JOIN users u ON u.plan_id=p.id WHERE u.id=? LIMIT 1")
      .bind(job.user_id).first<{data_json:string}>();
    let plan: PlanData = {};
    try { plan = planRow ? JSON.parse(planRow.data_json) as PlanData : {}; } catch {}
    const maxExpanded = Math.min(25*1024*1024,Math.max(1,Number(plan.maxExpandedBytesPerDeployment || 25*1024*1024)));
    const files = await extractArchive(await archive.arrayBuffer(),Math.min(5000,Number(plan.maxFilesPerDeployment || 1000)),maxExpanded);
    const total = files.reduce((sum,f)=>sum+f.bytes.byteLength,0);
    const userUsage = await env.DB.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM deployment_files WHERE user_id=?").bind(job.user_id).first<{bytes:number}>();
    const accountStorageLimit = Math.max(1,Number(plan.storageLimitBytes || 100*1024*1024));
    if ((userUsage?.bytes||0)+total > accountStorageLimit) throw new Error("Deployment exceeds the remaining account storage quota.");
    await extendDeploymentLease(env.DB,job.id,job.attempts,240);
    for (const file of files) {
      const stillOwned = await extendDeploymentLease(env.DB,job.id,job.attempts,240);
      if (!stillOwned) throw new Error("Deployment processing lease was lost.");
      const key = `sites/${job.user_id}/${deployment.project_id}/${deployment.id}/attempt-${job.attempts}/${file.path}`;
      await env.SITES.put(key,file.bytes,{httpMetadata:{contentType:file.contentType,cacheControl:file.contentType.startsWith("text/html")?"no-cache":"public, max-age=3600"}});
      createdKeys.push(key);
    }
    const now = new Date().toISOString();
    const origin = job.request_origin.replace(/\/$/,"");
    const publicUrl = `${origin}/sites/${project.slug}/`;
    const versionUrl = `${origin}/sites/${project.slug}/v/${deployment.version}/`;
    const oldData = JSON.parse(deployment.data_json) as DeploymentData;
    const nextData = {...oldData,publicUrl,versionUrl,fileCount:files.length,storageSize:total,startedAt:oldData.startedAt||now,publishedAt:now,finishedAt:now,errorMessage:null,logs:[...(oldData.logs||[]),{timestamp:now,level:"success",stage:"published",message:`Published ${files.length} validated files to R2.`}]};
    const leaseStillOwned = await extendDeploymentLease(env.DB,job.id,job.attempts,240);
    if (!leaseStillOwned) throw new Error("Deployment processing lease was lost before database publication.");
    const leaseGuard = "EXISTS (SELECT 1 FROM deployment_jobs WHERE id=? AND status='processing' AND attempts=? AND lease_expires_at > ?)";
    const fileChunks: ValidFile[][] = [];
    for (let i = 0; i < files.length; i += 200) fileChunks.push(files.slice(i, i + 200));
    const statements = fileChunks.map(chunk => {
      const metadata = chunk.map(file => ({
        id:id("file"),
        deploymentId:deployment.id,
        projectId:deployment.project_id,
        userId:job.user_id,
        objectKey:`sites/${job.user_id}/${deployment.project_id}/${deployment.id}/attempt-${job.attempts}/${file.path}`,
        filePath:file.path,
        size:file.bytes.byteLength,
        dataJson:JSON.stringify({contentType:file.contentType})
      }));
      return env.DB.prepare(`INSERT INTO deployment_files (id,deployment_id,project_id,user_id,object_key,file_path,size,data_json)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.deploymentId'),json_extract(value,'$.projectId'),
          json_extract(value,'$.userId'),json_extract(value,'$.objectKey'),json_extract(value,'$.filePath'),
          json_extract(value,'$.size'),json_extract(value,'$.dataJson')
        FROM json_each(?) WHERE ${leaseGuard}`)
        .bind(JSON.stringify(metadata),job.id,job.attempts,now);
    });
    statements.push(env.DB.prepare(`UPDATE deployments SET status='published',data_json=? WHERE id=? AND status IN ('queued','processing') AND ${leaseGuard}`)
      .bind(JSON.stringify(nextData),deployment.id,job.id,job.attempts,now));
    statements.push(env.DB.prepare(`UPDATE projects SET production_deployment_id=?,updated_at=? WHERE id=? AND ${leaseGuard}`)
      .bind(deployment.id,now,deployment.project_id,job.id,job.attempts,now));
    statements.push(env.DB.prepare("UPDATE deployment_jobs SET status='completed',lease_expires_at=NULL,updated_at=? WHERE id=? AND status='processing' AND attempts=? AND lease_expires_at > ?")
      .bind(now,job.id,job.attempts,now));
    const results = await env.DB.batch(statements);
    for (let i = 0; i < fileChunks.length; i++) {
      if ((results[i]?.meta?.changes ?? 0) !== fileChunks[i].length) {
        throw new Error("Could not save all deployment file records.");
      }
    }
    if (results.slice(fileChunks.length).some(result => (result.meta?.changes ?? 0) !== 1)) {
      throw new Error("Deployment lease was lost before publication could be committed.");
    }
    // Archive cleanup is best-effort after the publish transaction has committed.
    // A cleanup failure must never delete already-published site objects or roll back status.
    try { await env.SITES.delete(job.archive_object_key); } catch { /* orphan archive can be cleaned up later */ }
  } catch (error) {
    if (createdKeys.length) { try { await env.SITES.delete(createdKeys); } catch { /* retry metadata update even if orphan cleanup fails */ } }
    const failureResult = await failDeploymentJob(env.DB,job.id,error instanceof Error ? error.message : "Unknown deployment processing error.",job.attempts);
    if (failureResult === "not_owned") return;
    const message = error instanceof Error ? error.message : "Deployment failed.";
    const now = new Date().toISOString();
    const row = await env.DB.prepare("SELECT data_json FROM deployments WHERE id=?").bind(job.deployment_id).first<{data_json:string}>();
    if (row) {
      try {
        const data=JSON.parse(row.data_json) as DeploymentData;
        data.errorMessage=message.slice(0,1000);
        data.finishedAt=now;
        data.logs=[...(data.logs||[]),{timestamp:now,level:"error",stage:"failed",message:message.slice(0,500)}];
        await env.DB.prepare("UPDATE deployments SET status=CASE WHEN (SELECT status FROM deployment_jobs WHERE id=? AND attempts=?)='failed' THEN 'failed' ELSE 'queued' END,data_json=? WHERE id=? AND status IN ('queued','processing') AND EXISTS (SELECT 1 FROM deployment_jobs WHERE id=? AND attempts=? AND status IN ('queued','failed'))")
          .bind(job.id,job.attempts,JSON.stringify(data),job.deployment_id,job.id,job.attempts).run();
      } catch {}
    }
  }
}

export async function runDeploymentQueue(env: Env): Promise<void> {
  await processOneJob(env);
}
