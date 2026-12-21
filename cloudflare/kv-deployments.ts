import type { D1Database } from "./db";
import { getSessionUser, type AuthUser } from "./auth";

interface KVNamespace {
  get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  put(key: string, value: ArrayBuffer | ArrayBufferView | string): Promise<void>;
  delete(key: string): Promise<void>;
}
interface Env { DB: D1Database; SITES_KV: KVNamespace; }
interface ProjectRow { id:string; user_id:string; slug:string; production_deployment_id:string|null; data_json:string; }
interface DeploymentRow { id:string; project_id:string; user_id:string; version:number; status:string; data_json:string; }

const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 300;

function json(data:unknown,status=200):Response {
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
}
function makeId(prefix:string):string {
  return prefix+"_"+Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
}
function parse<T>(raw:string,fallback:T):T { try{return JSON.parse(raw) as T;}catch{return fallback;} }
function slugify(value:string):string { return value.toLowerCase().trim().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,"").replace(/-{2,}/g,"-").slice(0,48); }
function validSlug(value:string):boolean {
  return value.length>=3&&value.length<=48&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)&&
    !new Set(["www","api","admin","app","dashboard","sites","static","cdn","mail","auth","login","signup","register","support","health","assets"]).has(value);
}
async function currentUser(request:Request,db:D1Database):Promise<AuthUser|null> {
  const auth=request.headers.get("authorization")||"";
  let token=auth.startsWith("Bearer ")?auth.slice(7).trim():"";
  if(!token) for(const part of (request.headers.get("cookie")||"").split(";")) {
    const [key,...rest]=part.trim().split("=");
    if(key==="gog_session"){try{token=decodeURIComponent(rest.join("="));}catch{return null;}}
  }
  return token?getSessionUser(db,token):null;
}
function cleanPath(raw:string):string|null {
  if(!raw||raw.length>500||raw.startsWith("/")||raw.includes("\\")||raw.includes("\0"))return null;
  let decoded:string;try{decoded=decodeURIComponent(raw);}catch{return null;}
  const parts=decoded.normalize("NFC").split("/");
  if(parts.some(p=>!p||p==="."||p===".."||p.length>180||p.includes(":")))return null;
  const blocked=new Set([".git",".svn",".hg",".ssh",".aws",".azure","node_modules","__macosx"]);
  if(parts.some(p=>blocked.has(p.toLowerCase())||p.toLowerCase().startsWith(".env")))return null;
  const base=parts[parts.length-1].toLowerCase();
  if([".ds_store",".gitignore",".npmrc",".htaccess",".htpasswd","wrangler.toml","package.json","package-lock.json","id_rsa","id_ed25519"].includes(base))return null;
  if(/\.(php[0-9]?|phtml|phar|asp|aspx|jsp|jspx|cgi|pl|py|rb|sh|bash|zsh|ps1|bat|cmd|exe|dll|so|dylib|bin|msi|dmg|jar|war|pem|key|crt|p12|pfx)$/i.test(base))return null;
  return parts.join("/");
}
function mime(path:string):string {
  const ext=path.split(".").pop()?.toLowerCase()||"";
  const types:Record<string,string>={html:"text/html; charset=utf-8",htm:"text/html; charset=utf-8",css:"text/css; charset=utf-8",js:"text/javascript; charset=utf-8",mjs:"text/javascript; charset=utf-8",json:"application/json",svg:"image/svg+xml",png:"image/png",jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",webp:"image/webp",avif:"image/avif",ico:"image/x-icon",txt:"text/plain; charset=utf-8",xml:"application/xml",pdf:"application/pdf",woff:"font/woff",woff2:"font/woff2",ttf:"font/ttf",otf:"font/otf",mp4:"video/mp4",webm:"video/webm",mp3:"audio/mpeg",wasm:"application/wasm"};
  return types[ext]||"application/octet-stream";
}
function fromBase64(value:string):Uint8Array {
  if(value.length>Math.ceil(MAX_FILE_BYTES*4/3)+8)throw new Error("File exceeds the per-file KV limit.");
  const binary=atob(value);
  const bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  return bytes;
}

export async function handleKvDeploymentRequest(request:Request,env:Env):Promise<Response|null> {
  const url=new URL(request.url),path=url.pathname;
  const start=path==="/api/kv-deployments/start"&&request.method==="POST";
  const fileMatch=path.match(/^\/api\/kv-deployments\/([^/]+)\/files$/);
  const publishMatch=path.match(/^\/api\/kv-deployments\/([^/]+)\/publish$/);
  const abortMatch=path.match(/^\/api\/kv-deployments\/([^/]+)$/);
  if(!start&&!(fileMatch&&request.method==="PUT")&&!(publishMatch&&request.method==="POST")&&!(abortMatch&&request.method==="DELETE"))return null;
  const user=await currentUser(request,env.DB);
  if(!user)return json({error:"Authentication required."},401);
  const origin=request.headers.get("origin");
  if(origin){try{if(new URL(origin).host!==url.host)return json({error:"Request origin verification failed."},403);}catch{return json({error:"Invalid request origin."},403);}}

  if(start) {
    let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const planRow=await env.DB.prepare("SELECT data_json FROM plans WHERE id=?").bind(user.plan_id).first<{data_json:string}>();
    const plan=parse<Record<string,unknown>>(planRow?.data_json||"{}",{});
    const maxBytes=Math.min(MAX_TOTAL_BYTES,Number(plan.maxUploadBytes||MAX_TOTAL_BYTES));
    const maxFiles=Math.min(MAX_FILES,Number(plan.maxFilesPerDeployment||MAX_FILES));
    const totalBytes=Number(body.totalBytes),fileCount=Number(body.fileCount);
    if(!Number.isSafeInteger(totalBytes)||totalBytes<1||totalBytes>maxBytes)return json({error:"The extracted website exceeds the current free KV storage limit of 10 MB."},413);
    if(!Number.isInteger(fileCount)||fileCount<1||fileCount>maxFiles)return json({error:"Website contains too many files for the KV deployment limit."},413);
    const monthStart=new Date();monthStart.setUTCDate(1);monthStart.setUTCHours(0,0,0,0);
    const monthly=await env.DB.prepare("SELECT COUNT(*) AS count FROM deployments WHERE user_id=? AND created_at>=?").bind(user.id,monthStart.toISOString()).first<{count:number}>();
    if((monthly?.count||0)>=Number(plan.deploymentLimitMonthly||30))return json({error:"Monthly deployment quota reached."},403);
    let project:ProjectRow|null=null;
    if(body.projectId) {
      project=await env.DB.prepare("SELECT id,user_id,slug,production_deployment_id,data_json FROM projects WHERE id=?").bind(String(body.projectId)).first<ProjectRow>();
      if(!project||(project.user_id!==user.id&&user.role!=="admin"))return json({error:"Project not found."},404);
    } else {
      const name=String(body.name||"").trim(),slug=slugify(String(body.slug||name));
      if(name.length<2||name.length>64||!validSlug(slug))return json({error:"Invalid project name or URL slug."},400);
      const count=await env.DB.prepare("SELECT COUNT(*) AS count FROM projects WHERE user_id=?").bind(user.id).first<{count:number}>();
      if((count?.count||0)>=Number(plan.projectLimit||1))return json({error:"Project limit reached."},403);
      const exists=await env.DB.prepare("SELECT id FROM projects WHERE slug=? COLLATE NOCASE").bind(slug).first<{id:string}>();
      if(exists)return json({error:"This project URL is already in use."},409);
      const projectId=makeId("prj"),now=new Date().toISOString();
      const data={name,description:String(body.description||"").slice(0,240),spaFallback:body.spaFallback!==false,frameworkHint:"Static website"};
      await env.DB.prepare("INSERT INTO projects (id,user_id,slug,production_deployment_id,data_json,created_at,updated_at) VALUES (?,?,?,NULL,?,?,?)").bind(projectId,user.id,slug,JSON.stringify(data),now,now).run();
      project={id:projectId,user_id:user.id,slug,production_deployment_id:null,data_json:JSON.stringify(data)};
    }
    const usage=await env.DB.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM deployment_files WHERE user_id=?").bind(user.id).first<{bytes:number}>();
    const storageLimit=Math.max(MAX_TOTAL_BYTES,Number(plan.storageLimitBytes||100*1024*1024));
    if((usage?.bytes||0)+totalBytes>storageLimit)return json({error:"Account storage quota would be exceeded."},403);
    const maxVersion=await env.DB.prepare("SELECT COALESCE(MAX(version),0) AS version FROM deployments WHERE project_id=?").bind(project.id).first<{version:number}>();
    const version=(maxVersion?.version||0)+1,now=new Date().toISOString(),deploymentId=makeId("dep");
    const data={publicUrl:null,versionUrl:null,sourceFileName:String(body.filename||"site.zip").slice(0,180),sourceArchiveBytes:Number(body.archiveBytes)||0,fileCount:0,storageSize:0,expectedFileCount:fileCount,expectedTotalBytes:totalBytes,createdProject:!body.projectId,errorMessage:null,logs:[{timestamp:now,level:"info",stage:"uploading",message:"Uploading validated files directly to Cloudflare KV."}],createdAt:now,startedAt:now,publishedAt:null,finishedAt:null};
    await env.DB.prepare("INSERT INTO deployments (id,project_id,user_id,version,status,created_at,data_json) VALUES (?,?,?,?,?,?,?)").bind(deploymentId,project.id,user.id,version,"uploading",now,JSON.stringify(data)).run();
    return json({project:{id:project.id,name:parse<Record<string,unknown>>(project.data_json,{}).name||project.slug,slug:project.slug},deployment:{id:deploymentId,projectId:project.id,version,status:"uploading"}},201);
  }

  if(abortMatch&&request.method==="DELETE") {
    const deployment=await env.DB.prepare("SELECT id,project_id,user_id,status,data_json FROM deployments WHERE id=?").bind(abortMatch[1]).first<DeploymentRow>();
    if(!deployment||(deployment.user_id!==user.id&&user.role!=="admin"))return json({error:"Deployment not found."},404);
    if(deployment.status!=="uploading")return json({error:"Only an unfinished upload can be cancelled."},409);
    const data=parse<Record<string,unknown>>(deployment.data_json,{});
    const rows=await env.DB.prepare("SELECT object_key FROM deployment_files WHERE deployment_id=?").bind(deployment.id).all<{object_key:string}>();
    await Promise.all((rows.results||[]).map(row=>env.SITES_KV.delete(row.object_key).catch(()=>undefined)));
    await env.DB.prepare("DELETE FROM deployment_files WHERE deployment_id=?").bind(deployment.id).run();
    if(data.createdProject===true) {
      await env.DB.prepare("DELETE FROM projects WHERE id=? AND user_id=? AND production_deployment_id IS NULL").bind(deployment.project_id,deployment.user_id).run();
    } else {
      const now=new Date().toISOString();
      const failed={...data,errorMessage:"Upload cancelled before publication.",finishedAt:now};
      await env.DB.prepare("UPDATE deployments SET status='failed',data_json=? WHERE id=? AND status='uploading'").bind(JSON.stringify(failed),deployment.id).run();
    }
    return json({cancelled:true});
  }

  if(fileMatch) {
    let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const deployment=await env.DB.prepare("SELECT id,project_id,user_id,status,data_json FROM deployments WHERE id=?").bind(fileMatch[1]).first<DeploymentRow>();
    if(!deployment||(deployment.user_id!==user.id&&user.role!=="admin"))return json({error:"Deployment not found."},404);
    if(deployment.status!=="uploading")return json({error:"Deployment is not accepting files."},409);
    const data=parse<Record<string,unknown>>(deployment.data_json,{});
    const filePath=cleanPath(String(body.path||""));
    if(!filePath)return json({error:"Unsafe or restricted file path."},400);
    let bytes:Uint8Array;try{bytes=fromBase64(String(body.contentBase64||""));}catch(e){return json({error:e instanceof Error?e.message:"Invalid file content."},413);}
    if(bytes.byteLength>MAX_FILE_BYTES)return json({error:"A single file cannot exceed 2 MB on the free KV deployment path."},413);
    const priorFiles=await env.DB.prepare("SELECT file_path FROM deployment_files WHERE deployment_id=?").bind(deployment.id).all<{file_path:string}>();
    const foldedPath=filePath.toLowerCase();
    const collision=(priorFiles.results||[]).some(row=>{
      const prior=row.file_path.toLowerCase();
      return prior===foldedPath||prior.startsWith(foldedPath+"/")||foldedPath.startsWith(prior+"/");
    });
    if(collision)return json({error:"Duplicate or conflicting file path."},409);
    const count=await env.DB.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(size),0) AS bytes FROM deployment_files WHERE deployment_id=?").bind(deployment.id).first<{count:number;bytes:number}>();
    if((count?.count||0)>=Number(data.expectedFileCount)||((count?.bytes||0)+bytes.byteLength)>Number(data.expectedTotalBytes))return json({error:"Uploaded files exceed the declared deployment size or file count."},413);
    const key=`sites/${deployment.user_id}/${deployment.project_id}/${deployment.id}/${makeId("obj")}`;
    if(new TextEncoder().encode(key).byteLength>512)return json({error:"Generated KV object key is too long."},400);
    try{
      await env.SITES_KV.put(key,bytes);
      await env.DB.prepare("INSERT INTO deployment_files (id,deployment_id,project_id,user_id,object_key,file_path,size,data_json) VALUES (?,?,?,?,?,?,?,?)")
        .bind(makeId("file"),deployment.id,deployment.project_id,deployment.user_id,key,filePath,bytes.byteLength,JSON.stringify({contentType:mime(filePath)})).run();
    }catch{
      try{await env.SITES_KV.delete(key);}catch{}
      return json({error:"Could not save the file metadata in D1. Please retry this file."},503);
    }
    return json({uploaded:true,path:filePath,bytes:bytes.byteLength});
  }

  const deployment=await env.DB.prepare("SELECT id,project_id,user_id,version,status,data_json FROM deployments WHERE id=?").bind(publishMatch![1]).first<DeploymentRow>();
  if(!deployment||(deployment.user_id!==user.id&&user.role!=="admin"))return json({error:"Deployment not found."},404);
  if(deployment.status!=="uploading")return json({error:"Deployment is not ready to publish."},409);
  const data=parse<Record<string,unknown>>(deployment.data_json,{});
  const rows=await env.DB.prepare("SELECT object_key,file_path,size,data_json FROM deployment_files WHERE deployment_id=?").bind(deployment.id).all<{object_key:string;file_path:string;size:number;data_json:string}>();
  const files=rows.results||[],total=files.reduce((sum,f)=>sum+f.size,0);
  if(files.length!==Number(data.expectedFileCount)||total!==Number(data.expectedTotalBytes)||!files.some(f=>f.file_path==="index.html"))return json({error:"Upload is incomplete or missing a root index.html. Nothing has been published."},409);
  const project=await env.DB.prepare("SELECT id,slug FROM projects WHERE id=?").bind(deployment.project_id).first<{id:string;slug:string}>();
  if(!project)return json({error:"Project no longer exists."},404);
  const now=new Date().toISOString(),originBase=url.origin;
  const next={...data,publicUrl:`${originBase}/sites/${project.slug}/`,versionUrl:`${originBase}/sites/${project.slug}/v/${deployment.version}/`,fileCount:files.length,storageSize:total,publishedAt:now,finishedAt:now,errorMessage:null,logs:[...(Array.isArray(data.logs)?data.logs:[]),{timestamp:now,level:"success",stage:"published",message:`Published ${files.length} files to Cloudflare KV.`}]};
  const result=await env.DB.batch([
    env.DB.prepare("UPDATE deployments SET status='published',data_json=? WHERE id=? AND status='uploading'").bind(JSON.stringify(next),deployment.id),
    env.DB.prepare("UPDATE projects SET production_deployment_id=?,updated_at=? WHERE id=?").bind(deployment.id,now,project.id)
  ]);
  if((result[0]?.meta?.changes??0)!==1)return json({error:"Deployment state changed before publication."},409);
  await env.DB.prepare("INSERT INTO activity_logs (id,user_id,action,created_at,data_json) VALUES (?,?,?,?,?)").bind(makeId("act"),user.id,"deployment.published",now,JSON.stringify({summary:`Published ${project.slug} version ${deployment.version}`,projectId:project.id,deploymentId:deployment.id})).run();
  return json({deployment:{id:deployment.id,projectId:deployment.project_id,userId:deployment.user_id,version:deployment.version,status:"published",publicUrl:next.publicUrl,versionUrl:next.versionUrl,fileCount:files.length,storageSize:total,createdAt:now,publishedAt:now},project:{id:project.id,slug:project.slug}});
}
