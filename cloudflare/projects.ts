import type { D1Database } from "./db";
import { getSessionUser, type AuthUser } from "./auth";

interface Env { DB: D1Database; }
interface ProjectRow {
  id:string; user_id:string; slug:string; production_deployment_id:string|null;
  data_json:string; created_at:string; updated_at:string;
}
interface DeploymentRow {
  id:string; project_id:string; user_id:string; version:number; status:string;
  created_at:string; data_json:string;
}
function json(data:unknown,status=200):Response {
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
}
function parse<T>(raw:string,fallback:T):T { try{return JSON.parse(raw) as T;}catch{return fallback;} }
function newId(prefix:string):string {
  return prefix+"_"+Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
}
function slugify(value:string):string {
  return value.toLowerCase().trim().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,"").replace(/-{2,}/g,"-").slice(0,48);
}
function validSlug(slug:string):boolean {
  return slug.length>=3 && slug.length<=48 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) &&
    !new Set(["www","api","admin","app","dashboard","sites","static","cdn","mail","auth","login","signup","register","support","health","assets","billing","docs"]).has(slug);
}
async function currentUser(request:Request,db:D1Database):Promise<AuthUser|null>{
  const authorization=request.headers.get("authorization")||"";
  let token=authorization.startsWith("Bearer ")?authorization.slice(7).trim():"";
  if(!token){
    for(const item of (request.headers.get("cookie")||"").split(";")){
      const [key,...rest]=item.trim().split("=");
      if(key==="gog_session"){try{token=decodeURIComponent(rest.join("="));}catch{return null;}}
    }
  }
  return token?getSessionUser(db,token):null;
}
function projectView(row:ProjectRow,deployments:DeploymentRow[],requestOrigin:string):Record<string,unknown>{
  const data=parse<Record<string,unknown>>(row.data_json,{});
  const own=deployments.filter(d=>d.project_id===row.id).sort((a,b)=>b.version-a.version);
  const latest=own[0];
  const production=own.find(d=>d.id===row.production_deployment_id);
  const latestData=latest?parse<Record<string,unknown>>(latest.data_json,{ }):null;
  return {
    id:row.id,userId:row.user_id,name:data.name||row.slug,slug:row.slug,
    description:data.description||"",spaFallback:data.spaFallback!==false,
    productionDeploymentId:row.production_deployment_id,
    frameworkHint:data.frameworkHint||"Static website",createdAt:row.created_at,updatedAt:row.updated_at,
    deploymentCount:own.length,
    latestDeployment:latest?{
      id:latest.id,version:latest.version,status:latest.status,createdAt:latest.created_at,
      publishedAt:latestData?.publishedAt||null,errorMessage:latestData?.errorMessage||null,
      publicUrl:latestData?.publicUrl||null,fileCount:latestData?.fileCount||0,storageSize:latestData?.storageSize||0
    }:null,
    productionUrl:production?parse<Record<string,unknown>>(production.data_json,{}).publicUrl||`${requestOrigin}/sites/${row.slug}/`:null,
    domainsCount:0
  };
}

export async function handleProjectApi(request:Request,env:Env):Promise<Response|null>{
  const url=new URL(request.url);
  const path=url.pathname;
  if(!path.startsWith("/api/projects")&&!path.startsWith("/api/deployments")) return null;
  const user=await currentUser(request,env.DB);
  if(!user)return json({error:"Authentication required. Please sign in."},401);
  if(request.method!=="GET"&&request.method!=="HEAD"){
    const origin=request.headers.get("origin");
    if(origin){try{if(new URL(origin).host!==url.host)return json({error:"Request origin verification failed."},403);}catch{return json({error:"Invalid request origin."},403);}}
  }
  const origin=url.origin;

  if(path==="/api/projects"&&request.method==="GET"){
    const projects=await env.DB.prepare("SELECT id,user_id,slug,production_deployment_id,data_json,created_at,updated_at FROM projects WHERE user_id=? ORDER BY created_at DESC")
      .bind(user.id).all<ProjectRow>();
    const deps=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE user_id=? ORDER BY created_at DESC")
      .bind(user.id).all<DeploymentRow>();
    return json({projects:(projects.results||[]).map(p=>projectView(p,deps.results||[],origin))});
  }

  if(path==="/api/projects"&&request.method==="POST"){
    let body:Record<string,unknown>;
    try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const name=String(body.name||"").trim();
    const slug=slugify(String(body.slug||name));
    const description=String(body.description||"").trim().slice(0,240);
    if(name.length<2||name.length>64)return json({error:"Project name must be between 2 and 64 characters."},400);
    if(!validSlug(slug))return json({error:"Invalid or reserved project URL slug."},400);
    const planRow=await env.DB.prepare("SELECT data_json FROM plans WHERE id=?").bind(user.plan_id).first<{data_json:string}>();
    const plan=parse<Record<string,unknown>>(planRow?.data_json||"{}",{});
    const count=await env.DB.prepare("SELECT COUNT(*) AS count FROM projects WHERE user_id=?").bind(user.id).first<{count:number}>();
    if((count?.count||0)>=Number(plan.projectLimit||1))return json({error:"Project limit reached for this plan."},403);
    const exists=await env.DB.prepare("SELECT id FROM projects WHERE slug=? COLLATE NOCASE").bind(slug).first<{id:string}>();
    if(exists)return json({error:"This project URL is already in use."},409);
    const now=new Date().toISOString(),id=newId("prj");
    const data={name,description,spaFallback:body.spaFallback!==false,frameworkHint:"Pending upload"};
    await env.DB.prepare("INSERT INTO projects (id,user_id,slug,production_deployment_id,data_json,created_at,updated_at) VALUES (?,?,?,NULL,?,?,?)")
      .bind(id,user.id,slug,JSON.stringify(data),now,now).run();
    const row:ProjectRow={id,user_id:user.id,slug,production_deployment_id:null,data_json:JSON.stringify(data),created_at:now,updated_at:now};
    return json({project:projectView(row,[],origin)},201);
  }

  const projectMatch=path.match(/^\/api\/projects\/([^/]+)$/);
  if(projectMatch&&request.method==="GET"){
    const project=await env.DB.prepare("SELECT id,user_id,slug,production_deployment_id,data_json,created_at,updated_at FROM projects WHERE id=? LIMIT 1")
      .bind(projectMatch[1]).first<ProjectRow>();
    if(!project||(project.user_id!==user.id&&user.role!=="admin"))return json({error:"Project not found."},404);
    const deps=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE project_id=? ORDER BY version DESC")
      .bind(project.id).all<DeploymentRow>();
    const deployments=(deps.results||[]).map(d=>({...parse<Record<string,unknown>>(d.data_json,{}),id:d.id,projectId:d.project_id,userId:d.user_id,version:d.version,status:d.status,createdAt:d.created_at}));
    return json({project:projectView(project,deps.results||[],origin),deployments,domains:[]});
  }

  if(path==="/api/deployments"&&request.method==="GET"){
    const deps=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE user_id=? ORDER BY created_at DESC LIMIT 100")
      .bind(user.id).all<DeploymentRow>();
    const projects=await env.DB.prepare("SELECT id,slug,data_json,production_deployment_id FROM projects WHERE user_id=?").bind(user.id)
      .all<{id:string;slug:string;data_json:string;production_deployment_id:string|null}>();
    const map=new Map((projects.results||[]).map(p=>[p.id,p]));
    return json({deployments:(deps.results||[]).map(d=>{
      const p=map.get(d.project_id),data=parse<Record<string,unknown>>(d.data_json,{});
      return {...data,id:d.id,projectId:d.project_id,userId:d.user_id,version:d.version,status:d.status,createdAt:d.created_at,
        projectName:p?parse<Record<string,unknown>>(p.data_json,{}).name||p.slug:"Unknown project",
        projectSlug:p?.slug||"",isProduction:p?.production_deployment_id===d.id};
    })});
  }

  const deploymentMatch=path.match(/^\/api\/deployments\/([^/]+)$/);
  if(deploymentMatch&&request.method==="GET"){
    const dep=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE id=? LIMIT 1")
      .bind(deploymentMatch[1]).first<DeploymentRow>();
    if(!dep||(dep.user_id!==user.id&&user.role!=="admin"))return json({error:"Deployment not found."},404);
    const project=await env.DB.prepare("SELECT slug,production_deployment_id FROM projects WHERE id=?").bind(dep.project_id)
      .first<{slug:string;production_deployment_id:string|null}>();
    return json({deployment:{...parse<Record<string,unknown>>(dep.data_json,{}),id:dep.id,projectId:dep.project_id,userId:dep.user_id,version:dep.version,status:dep.status,createdAt:dep.created_at,projectSlug:project?.slug||"",isProduction:project?.production_deployment_id===dep.id}});
  }
  return null;
}
