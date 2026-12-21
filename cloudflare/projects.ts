import type { D1Database } from "./db";
import { getSessionUser, type AuthUser, verifyPassword, hashPassword } from "./auth";
import { cancelQueuedDeploymentJob } from "./deployment-queue";

interface KVNamespace { delete(keys:string|string[]):Promise<void>; }
interface Env {
  DB: D1Database; SITE_FILES:KVNamespace;
  CF_API_TOKEN?: string; CF_ZONE_ID?: string; CF_CUSTOM_HOSTNAME_TARGET?: string; ADMIN_PASSCODE_SHA256?: string; RESEND_API_KEY?: string; EMAIL_FROM?: string;
}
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
    storageUsedBytes:own.reduce((sum,d)=>sum+Number(parse<Record<string,unknown>>(d.data_json,{}).storageSize||0),0),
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
  const publicRoute=(path==="/api/plans"||path==="/api/config/public")&&request.method==="GET";
  const managedApiRoute=["/api/projects","/api/deployments","/api/dashboard/overview","/api/admin","/api/team","/api/settings","/api/notifications","/api/domains"].some(prefix=>path===prefix||path.startsWith(prefix+"/"));
  if(!managedApiRoute&&!publicRoute) return null;
  if(publicRoute){
    if(path==="/api/plans"){
      const rows=await env.DB.prepare("SELECT data_json FROM plans ORDER BY rowid ASC").all<{data_json:string}>();
      const config=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
      const settings=parse<Record<string,unknown>>(config?.data_json||"{}",{});
      return json({plans:(rows.results||[]).map(r=>parse<Record<string,unknown>>(r.data_json,{})),paymentsEnabled:settings.paymentsEnabled===true});
    }
    const row=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
    const settings=parse<Record<string,unknown>>(row?.data_json||"{}",{});
    const admin=await env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE role='admin'").first<{count:number}>();
    return json({paymentsEnabled:settings.paymentsEnabled===true,smtpConfigured:Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM),
      baseDomain:settings.baseDomain||"",publicSitesBaseUrl:settings.publicSitesBaseUrl||"",
      registrationOpen:settings.registrationOpen===true,maintenanceMode:settings.maintenanceMode===true,
      maxUploadBytesDefault:settings.maxUploadBytesDefault||26214400,adminConfigured:(admin?.count||0)>0,
      hasEnvAdminPasscode:typeof env.ADMIN_PASSCODE_SHA256==="string"&&/^[a-f0-9]{64}$/i.test(env.ADMIN_PASSCODE_SHA256),hasAdminUser:(admin?.count||0)>0});
  }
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

  if(path==="/api/dashboard/overview"&&request.method==="GET"){
    const [projectCount,deployCount,publishedCount,failedCount,storage,domainCount,depRows,activityRows,planRow]=await Promise.all([
      env.DB.prepare("SELECT COUNT(*) AS count FROM projects WHERE user_id=?").bind(user.id).first<{count:number}>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM deployments WHERE user_id=?").bind(user.id).first<{count:number}>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM deployments WHERE user_id=? AND status='published'").bind(user.id).first<{count:number}>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM deployments WHERE user_id=? AND status='failed'").bind(user.id).first<{count:number}>(),
      env.DB.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM deployment_files WHERE user_id=?").bind(user.id).first<{bytes:number}>(),
      env.DB.prepare("SELECT COUNT(*) AS count FROM domains WHERE user_id=?").bind(user.id).first<{count:number}>(),
      env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE user_id=? ORDER BY created_at DESC LIMIT 100").bind(user.id).all<DeploymentRow>(),
      env.DB.prepare("SELECT id,action,created_at,data_json FROM activity_logs WHERE user_id=? ORDER BY created_at DESC LIMIT 8").bind(user.id).all<{id:string;action:string;created_at:string;data_json:string}>(),
      env.DB.prepare("SELECT data_json FROM plans WHERE id=?").bind(user.plan_id).first<{data_json:string}>()
    ]);
    const plan=parse<Record<string,unknown>>(planRow?.data_json||"{}",{});
    const depData=depRows.results||[];
    const days=new Map<string,{date:string;published:number;failed:number}>();
    for(const dep of depData){
      const day=dep.created_at.slice(0,10);
      const item=days.get(day)||{date:day.slice(5),published:0,failed:0};
      if(dep.status==="published")item.published++;
      if(dep.status==="failed")item.failed++;
      days.set(day,item);
    }
    const projectRows=await env.DB.prepare("SELECT id,slug,data_json,production_deployment_id FROM projects WHERE user_id=?").bind(user.id).all<{id:string;slug:string;data_json:string;production_deployment_id:string|null}>();
    const projectMap=new Map((projectRows.results||[]).map(p=>[p.id,p]));
    const recentDeployments=depData.slice(0,6).map(d=>{
      const p=projectMap.get(d.project_id);
      const data=parse<Record<string,unknown>>(d.data_json,{});
      return {...data,id:d.id,projectId:d.project_id,userId:d.user_id,version:d.version,status:d.status,createdAt:d.created_at,
        projectName:p?parse<Record<string,unknown>>(p.data_json,{}).name||p.slug:"Unknown project",projectSlug:p?.slug||"",logs:undefined};
    });
    return json({stats:{totalProjects:projectCount?.count||0,projectLimit:plan.projectLimit||1,
      successfulDeployments:publishedCount?.count||0,failedDeployments:failedCount?.count||0,totalDeployments:deployCount?.count||0,
      storageUsedBytes:storage?.bytes||0,storageLimitBytes:plan.storageLimitBytes||0,domainsCount:domainCount?.count||0},
      chartData:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date)).slice(-14),
      recentDeployments,recentActivity:(activityRows.results||[]).map(a=>({...parse<Record<string,unknown>>(a.data_json,{}),id:a.id,action:a.action,createdAt:a.created_at})),plan});
  }

  if(path==="/api/plans"&&request.method==="GET"){
    const rows=await env.DB.prepare("SELECT data_json FROM plans ORDER BY rowid ASC").all<{data_json:string}>();
    const config=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
    const settings=parse<Record<string,unknown>>(config?.data_json||"{}",{});
    return json({plans:(rows.results||[]).map(r=>parse<Record<string,unknown>>(r.data_json,{})),paymentsEnabled:settings.paymentsEnabled===true});
  }

  if(path==="/api/config/public"&&request.method==="GET"){
    const row=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
    const settings=parse<Record<string,unknown>>(row?.data_json||"{}",{});
    const admin=await env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE role='admin'").first<{count:number}>();
    return json({paymentsEnabled:settings.paymentsEnabled===true,smtpConfigured:Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM),
      baseDomain:settings.baseDomain||"",publicSitesBaseUrl:settings.publicSitesBaseUrl||"",
      registrationOpen:settings.registrationOpen===true,maintenanceMode:settings.maintenanceMode===true,
      maxUploadBytesDefault:settings.maxUploadBytesDefault||26214400,adminConfigured:(admin?.count||0)>0,
      hasEnvAdminPasscode:typeof env.ADMIN_PASSCODE_SHA256==="string"&&/^[a-f0-9]{64}$/i.test(env.ADMIN_PASSCODE_SHA256),hasAdminUser:(admin?.count||0)>0});
  }

  if(path==="/api/admin/overview"||path==="/api/admin/users"||path.startsWith("/api/admin/users/")||path.startsWith("/api/admin/plans/")||path==="/api/admin/config"){
    if(user.role!=="admin")return json({error:"Administrator access required."},403);
    if(path==="/api/admin/overview"&&request.method==="GET"){
      const [users,active,suspended,projects,deployments,published,failed,storage,domains,queued,processing,processed,plans,config,activity,failures]=await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS count FROM users").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE status='active'").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE status='suspended'").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM projects").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM deployments").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM deployments WHERE status='published'").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM deployments WHERE status='failed'").first<{count:number}>(),
        env.DB.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM deployment_files").first<{bytes:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM domains").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM deployment_jobs WHERE status='queued'").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM deployment_jobs WHERE status='processing'").first<{count:number}>(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM deployment_jobs WHERE status='completed'").first<{count:number}>(),
        env.DB.prepare("SELECT id,slug,data_json FROM plans ORDER BY rowid ASC").all<{id:string;slug:string;data_json:string}>(),
        env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>(),
        env.DB.prepare("SELECT id,user_id,action,created_at,data_json FROM activity_logs ORDER BY created_at DESC LIMIT 20").all<{id:string;user_id:string;action:string;created_at:string;data_json:string}>(),
        env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE status='failed' ORDER BY created_at DESC LIMIT 12").all<DeploymentRow>()
      ]);
      const settings=parse<Record<string,unknown>>(config?.data_json||"{}",{});
      return json({stats:{totalUsers:users?.count||0,activeUsers:active?.count||0,suspendedUsers:suspended?.count||0,totalProjects:projects?.count||0,totalDeployments:deployments?.count||0,successfulDeployments:published?.count||0,failedDeployments:failed?.count||0,totalStorageBytes:storage?.bytes||0,totalDomains:domains?.count||0,queue:{queued:queued?.count||0,active:processing?.count||0,totalProcessed:processed?.count||0}},
        plans:(plans.results||[]).map(p=>parse<Record<string,unknown>>(p.data_json,{})),
        platformConfig:{paymentsEnabled:settings.paymentsEnabled===true,smtpConfigured:Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM),baseDomain:settings.baseDomain||"",publicSitesBaseUrl:settings.publicSitesBaseUrl||"",registrationOpen:settings.registrationOpen===true,maintenanceMode:settings.maintenanceMode===true,maxUploadBytesDefault:settings.maxUploadBytesDefault||26214400,maxFilesPerDeploymentDefault:settings.maxFilesPerDeploymentDefault||500,updatedAt:settings.updatedAt||null},
        recentActivity:(activity.results||[]).map(a=>({...parse<Record<string,unknown>>(a.data_json,{}),id:a.id,userId:a.user_id,action:a.action,createdAt:a.created_at})),
        recentFailures:(failures.results||[]).map(d=>({id:d.id,projectId:d.project_id,version:d.version,errorMessage:parse<Record<string,unknown>>(d.data_json,{}).errorMessage||null,createdAt:d.created_at}))});
    }
    if(path==="/api/admin/users"&&request.method==="GET"){
      const rows=await env.DB.prepare("SELECT id,email,role,status,plan_id,data_json,created_at,updated_at FROM users ORDER BY created_at DESC").all<AuthUser>();
      const users=(rows.results||[]).map(row=>{
        const data=parse<Record<string,unknown>>(row.data_json,{});
        return {id:row.id,email:row.email,displayName:data.displayName||row.email,role:row.role,status:row.status,planId:row.plan_id,emailVerified:Boolean(data.emailVerified),avatarUrl:data.avatarUrl||null,bio:data.bio||"",createdAt:row.created_at,lastLoginAt:data.lastLoginAt||null};
      });
      const metrics=await env.DB.prepare("SELECT user_id,COUNT(DISTINCT project_id) AS projects,COUNT(DISTINCT deployment_id) AS deployments,COALESCE(SUM(size),0) AS bytes FROM deployment_files GROUP BY user_id").all<{user_id:string;projects:number;deployments:number;bytes:number}>();
      const map=new Map((metrics.results||[]).map(m=>[m.user_id,m]));
      const projectCounts=await env.DB.prepare("SELECT user_id,COUNT(*) AS count FROM projects GROUP BY user_id").all<{user_id:string;count:number}>();
      const deploymentCounts=await env.DB.prepare("SELECT user_id,COUNT(*) AS count FROM deployments GROUP BY user_id").all<{user_id:string;count:number}>();
      const pc=new Map((projectCounts.results||[]).map(x=>[x.user_id,x.count])),dc=new Map((deploymentCounts.results||[]).map(x=>[x.user_id,x.count]));
      return json({users:users.map(u=>({ ...u,projectCount:pc.get(u.id)||0,deploymentCount:dc.get(u.id)||0,storageUsedBytes:map.get(u.id)?.bytes||0 }))});
    }
    const adminUserMatch=path.match(/^\/api\/admin\/users\/([^/]+)$/);
    if(adminUserMatch&&request.method==="PATCH"){
      let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
      const target=await env.DB.prepare("SELECT id,email,role,status,plan_id,data_json FROM users WHERE id=?").bind(adminUserMatch[1]).first<AuthUser>();
      if(!target)return json({error:"User not found."},404);
      if(body.status==="suspended"||body.status==="active"){
        if(target.id===user.id&&body.status==="suspended")return json({error:"You cannot suspend your own administrator account."},400);
        target.status=body.status;
        if(body.status==="suspended")await env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(target.id).run();
      }
      if(body.planId!==undefined){
        const plan=await env.DB.prepare("SELECT id FROM plans WHERE id=?").bind(String(body.planId)).first<{id:string}>();
        if(!plan)return json({error:"Selected plan does not exist."},400);
        target.plan_id=plan.id;
      }
      if(body.role==="user"||body.role==="admin"){
        if(target.id===user.id&&body.role!=="admin")return json({error:"You cannot remove your own administrator role."},400);
        target.role=body.role;
      }
      const now=new Date().toISOString();
      await env.DB.prepare("UPDATE users SET role=?,status=?,plan_id=?,updated_at=? WHERE id=?").bind(target.role,target.status,target.plan_id,now,target.id).run();
      await env.DB.prepare("INSERT INTO activity_logs (id,user_id,action,created_at,data_json) VALUES (?,?,?,?,?)").bind(newId("act"),user.id,"admin.user_updated",now,JSON.stringify({summary:"Administrator updated "+target.email,subjectUserId:target.id,status:target.status,planId:target.plan_id,role:target.role})).run();
      const data=parse<Record<string,unknown>>(target.data_json,{});
      return json({user:{id:target.id,email:target.email,displayName:data.displayName||target.email,role:target.role,status:target.status,planId:target.plan_id,emailVerified:Boolean(data.emailVerified),avatarUrl:data.avatarUrl||null,bio:data.bio||"",createdAt:target.created_at,lastLoginAt:data.lastLoginAt||null}});
    }
    const planMatch=path.match(/^\/api\/admin\/plans\/([^/]+)$/);
    if(planMatch&&request.method==="PATCH"){
      let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
      const row=await env.DB.prepare("SELECT id,data_json FROM plans WHERE id=?").bind(planMatch[1]).first<{id:string;data_json:string}>();
      if(!row)return json({error:"Plan not found."},404);
      const plan=parse<Record<string,unknown>>(row.data_json,{});
      if(typeof body.priceMonthlyCents==="number"&&body.priceMonthlyCents>=0)plan.priceMonthlyCents=Math.floor(body.priceMonthlyCents);
      if(typeof body.projectLimit==="number"&&body.projectLimit>=1)plan.projectLimit=Math.floor(body.projectLimit);
      const now=new Date().toISOString();plan.updatedAt=now;
      await env.DB.prepare("UPDATE plans SET data_json=?,updated_at=? WHERE id=?").bind(JSON.stringify(plan),now,row.id).run();
      return json({plan});
    }
    if(path==="/api/admin/config"&&request.method==="PATCH"){
      let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
      const row=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
      const settings=parse<Record<string,unknown>>(row?.data_json||"{}",{});
      if(typeof body.registrationOpen==="boolean")settings.registrationOpen=body.registrationOpen;
      if(typeof body.maintenanceMode==="boolean")settings.maintenanceMode=body.maintenanceMode;
      if(typeof body.maxUploadBytesDefault==="number"&&body.maxUploadBytesDefault>=1048576)settings.maxUploadBytesDefault=Math.floor(body.maxUploadBytesDefault);
      if(typeof body.maxFilesPerDeploymentDefault==="number"&&body.maxFilesPerDeploymentDefault>=10)settings.maxFilesPerDeploymentDefault=Math.floor(body.maxFilesPerDeploymentDefault);
      const now=new Date().toISOString();settings.updatedAt=now;
      await env.DB.prepare("INSERT INTO platform_config (id,data_json,updated_at) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at").bind(JSON.stringify(settings),now).run();
      return json({platformConfig:settings});
    }
    return json({error:"Admin endpoint not found."},404);
  }

  if(path==="/api/team"&&request.method==="GET"){
    const rows=await env.DB.prepare("SELECT id,owner_id,email,status,data_json FROM team_members WHERE owner_id=? ORDER BY rowid DESC").bind(user.id).all<{id:string;owner_id:string;email:string;status:string;data_json:string}>();
    const planRow=await env.DB.prepare("SELECT data_json FROM plans WHERE id=?").bind(user.plan_id).first<{data_json:string}>();
    return json({members:(rows.results||[]).map(r=>({...parse<Record<string,unknown>>(r.data_json,{}),id:r.id,ownerId:r.owner_id,email:r.email,status:r.status})),plan:parse<Record<string,unknown>>(planRow?.data_json||"{}",{})});
  }
  if(path==="/api/team"&&request.method==="POST"){
    let body:Record<string,unknown>;
    try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const email=String(body.email||"").trim().toLowerCase();
    const role=["viewer","developer","admin"].includes(String(body.role))?String(body.role):"developer";
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return json({error:"Please provide a valid collaborator email address."},400);
    const planRow=await env.DB.prepare("SELECT data_json FROM plans WHERE id=?").bind(user.plan_id).first<{data_json:string}>();
    const plan=parse<Record<string,unknown>>(planRow?.data_json||"{}",{}),limit=Math.max(1,Number(plan.teamMemberLimit||1));
    const count=await env.DB.prepare("SELECT COUNT(*) AS count FROM team_members WHERE owner_id=?").bind(user.id).first<{count:number}>();
    if((count?.count||0)+1>=limit)return json({error:"Team seat limit reached for your current plan."},403);
    const existing=await env.DB.prepare("SELECT id FROM team_members WHERE owner_id=? AND email=? COLLATE NOCASE").bind(user.id,email).first<{id:string}>();
    if(existing)return json({error:"This collaborator has already been invited."},409);
    const now=new Date().toISOString(),member={id:newId("tm"),ownerId:user.id,email,role,status:"invited",invitedAt:now};
    await env.DB.prepare("INSERT INTO team_members (id,owner_id,email,status,data_json) VALUES (?,?,?,?,?)").bind(member.id,user.id,email,"invited",JSON.stringify(member)).run();
    return json({member},201);
  }
  const teamMatch=path.match(/^\/api\/team\/([^/]+)$/);
  if(teamMatch&&request.method==="DELETE"){
    const result=await env.DB.prepare("DELETE FROM team_members WHERE id=? AND owner_id=?").bind(teamMatch[1],user.id).run();
    if((result.meta?.changes||0)!==1)return json({error:"Team member not found."},404);
    return json({ok:true});
  }

  if(path==="/api/settings/profile"&&request.method==="PATCH"){
    let body:Record<string,unknown>;
    try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const row=await env.DB.prepare("SELECT id,email,role,status,plan_id,data_json,created_at,updated_at FROM users WHERE id=?").bind(user.id)
      .first<AuthUser>();
    if(!row)return json({error:"User not found."},404);
    const data=parse<Record<string,unknown>>(row.data_json,{});
    if(body.displayName!==undefined){const name=String(body.displayName).trim();if(name.length<2||name.length>80)return json({error:"Display name must be between 2 and 80 characters."},400);data.displayName=name;}
    if(body.bio!==undefined)data.bio=String(body.bio).trim().slice(0,240);
    const now=new Date().toISOString();
    await env.DB.prepare("UPDATE users SET data_json=?,updated_at=? WHERE id=?").bind(JSON.stringify(data),now,user.id).run();
    return json({user:{...parse<Record<string,unknown>>(JSON.stringify(data),{}),id:user.id,email:user.email,role:user.role,status:user.status,planId:user.plan_id,createdAt:row.created_at,updatedAt:now,lastLoginAt:data.lastLoginAt||null,emailVerified:Boolean(data.emailVerified),avatarUrl:data.avatarUrl||null}});
  }

  if(path==="/api/settings/password"&&request.method==="POST"){
    let body:Record<string,unknown>;
    try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const current=String(body.currentPassword||""),next=String(body.newPassword||"");
    if(next.length<8||next.length>128)return json({error:"New password must be between 8 and 128 characters."},400);
    const row=await env.DB.prepare("SELECT data_json FROM users WHERE id=?").bind(user.id).first<{data_json:string}>();
    if(!row)return json({error:"User not found."},404);
    const data=parse<Record<string,unknown>>(row.data_json,{});
    const verdict=await verifyPassword(current,String(data.passwordHash||""));
    if(verdict!=="valid")return json({error:"Current password is incorrect."},401);
    data.passwordHash=await hashPassword(next);
    const now=new Date().toISOString();
    await env.DB.prepare("UPDATE users SET data_json=?,updated_at=? WHERE id=?").bind(JSON.stringify(data),now,user.id).run();
    return json({ok:true,message:"Password changed successfully."});
  }

  if(path==="/api/notifications"&&request.method==="GET"){
    const rows=await env.DB.prepare("SELECT id,action,created_at,data_json FROM activity_logs WHERE user_id=? ORDER BY created_at DESC LIMIT 12").bind(user.id)
      .all<{id:string;action:string;created_at:string;data_json:string}>();
    return json({notifications:(rows.results||[]).map(r=>({...parse<Record<string,unknown>>(r.data_json,{}),id:r.id,userId:user.id,action:r.action,createdAt:r.created_at}))});
  }

  if(path==="/api/domains"&&request.method==="GET"){
    const rows=await env.DB.prepare("SELECT id,project_id,user_id,data_json FROM domains WHERE user_id=? ORDER BY rowid DESC").bind(user.id).all<{id:string;project_id:string;user_id:string;data_json:string}>();
    const projects=await env.DB.prepare("SELECT id,slug,data_json FROM projects WHERE user_id=?").bind(user.id).all<{id:string;slug:string;data_json:string}>();
    const byId=new Map((projects.results||[]).map(p=>[p.id,p]));
    const config=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
    const settings=parse<Record<string,unknown>>(config?.data_json||"{}",{});
    const edgeTarget=env.CF_CUSTOM_HOSTNAME_TARGET||String(settings.customDomainTarget||"");
    return json({customDomainTargetConfigured:Boolean(edgeTarget),domains:(rows.results||[]).map(row=>{
      const data=parse<Record<string,unknown>>(row.data_json,{});
      const project=byId.get(row.project_id);
      return {...data,id:row.id,projectId:row.project_id,userId:row.user_id,projectName:project?parse<Record<string,unknown>>(project.data_json,{}).name||project.slug:"Unknown project",projectSlug:project?.slug||""};
    }),baseDomain:settings.baseDomain||""});
  }

  if(path==="/api/domains"&&request.method==="POST"){
    let body:Record<string,unknown>;
    try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const projectId=String(body.projectId||"");
    const domain=String(body.domain||"").trim().toLowerCase().replace(/\.$/,"");
    const planRow=await env.DB.prepare("SELECT data_json FROM plans WHERE id=?").bind(user.plan_id).first<{data_json:string}>();
    const plan=parse<Record<string,unknown>>(planRow?.data_json||"{}",{});
    if(plan.customDomainsAllowed!==true)return json({error:"Custom domains are not included in your current plan."},403);
    const project=await env.DB.prepare("SELECT id,slug FROM projects WHERE id=? AND user_id=?").bind(projectId,user.id).first<{id:string;slug:string}>();
    if(!project)return json({error:"Selected project not found."},404);
    if(domain.length>253||!domain.includes(".")||!domain.split(".").every(label=>label.length>0&&label.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))||/^(?:localhost|.*\.localhost)$/i.test(domain))return json({error:"Enter a valid public domain name."},400);
    const existing=await env.DB.prepare("SELECT id FROM domains WHERE domain=? COLLATE NOCASE").bind(domain).first<{id:string}>();
    if(existing)return json({error:"This domain is already registered on GOG Deploy."},409);
    const now=new Date().toISOString(),domainId=newId("dom"),token=newId("verify").replace(/_/g,"");
    const config=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
    const settings=parse<Record<string,unknown>>(config?.data_json||"{}",{});
    const target=env.CF_CUSTOM_HOSTNAME_TARGET||String(settings.customDomainTarget||"");
    if(!target)return json({error:"Custom-domain hosting is not configured yet. The platform operator must set CF_CUSTOM_HOSTNAME_TARGET to the real Cloudflare for SaaS fallback target."},503);
    const prior=await env.DB.prepare("SELECT id FROM domains WHERE project_id=? LIMIT 1").bind(projectId).first<{id:string}>();
    const record={id:domainId,projectId,userId:user.id,domain,isPrimary:!prior,verificationToken:token,verificationStatus:"pending",sslStatus:"pending",lastCheckedAt:null,verificationError:null,
      dnsRecords:[{type:"TXT",name:"_gogdeploy."+domain,value:"gogdeploy-verify="+token,purpose:"Domain ownership verification"},{type:"CNAME",name:domain,value:target,purpose:"Route traffic to GOG Deploy hosting edge"}],createdAt:now};
    await env.DB.prepare("INSERT INTO domains (id,domain,project_id,user_id,verification_status,ssl_status,data_json) VALUES (?,?,?,?,?,?,?)").bind(domainId,domain,projectId,user.id,"pending","pending",JSON.stringify(record)).run();
    await env.DB.prepare("INSERT INTO activity_logs (id,user_id,action,created_at,data_json) VALUES (?,?,?,?,?)").bind(newId("act"),user.id,"domain.added",now,JSON.stringify({summary:"Added custom domain "+domain,domain,projectId})).run();
    return json({domain:record},201);
  }

  const domainMatch=path.match(/^\/api\/domains\/([^/]+)(?:\/(verify|primary))?$/);
  if(domainMatch){
    const domainRow=await env.DB.prepare("SELECT id,project_id,user_id,data_json FROM domains WHERE id=? LIMIT 1").bind(domainMatch[1]).first<{id:string;project_id:string;user_id:string;data_json:string}>();
    if(!domainRow||(domainRow.user_id!==user.id&&user.role!=="admin"))return json({error:"Domain not found."},404);
    const domainData=parse<Record<string,unknown>>(domainRow.data_json,{});
    if(domainMatch[2]==="verify"&&request.method==="POST"){
      const domain=String(domainData.domain||""),token=String(domainData.verificationToken||"");
      const baseConfig=await env.DB.prepare("SELECT data_json FROM platform_config WHERE id=1").first<{data_json:string}>();
      const settings=parse<Record<string,unknown>>(baseConfig?.data_json||"{}",{});
      const edgeTarget=(env.CF_CUSTOM_HOSTNAME_TARGET||String(settings.customDomainTarget||"")).toLowerCase().replace(/\.$/,"");
      let txtVerified=false,routingVerified=false;
      try{
        const response=await fetch("https://cloudflare-dns.com/dns-query?name="+encodeURIComponent("_gogdeploy."+domain)+"&type=TXT",{headers:{accept:"application/dns-json"}});
        if(response.ok){const dns=await response.json() as {Answer?:Array<{data?:string}>};txtVerified=(dns.Answer||[]).some(a=>String(a.data||"").replace(/^"|"$/g,"").replace(/\\"/g,'"')==="gogdeploy-verify="+token);}
      }catch{}
      if(edgeTarget){
        try{
          const response=await fetch("https://cloudflare-dns.com/dns-query?name="+encodeURIComponent(domain)+"&type=CNAME",{headers:{accept:"application/dns-json"}});
          if(response.ok){const dns=await response.json() as {Answer?:Array<{data?:string;type?:number}>};routingVerified=(dns.Answer||[]).some(a=>a.type===5&&String(a.data||"").toLowerCase().replace(/\.$/,"")===edgeTarget);}
        }catch{}
        if(!routingVerified){
          try{
            const [domainA,targetA]=await Promise.all([
              fetch("https://cloudflare-dns.com/dns-query?name="+encodeURIComponent(domain)+"&type=A",{headers:{accept:"application/dns-json"}}),
              fetch("https://cloudflare-dns.com/dns-query?name="+encodeURIComponent(edgeTarget)+"&type=A",{headers:{accept:"application/dns-json"}})
            ]);
            if(domainA.ok&&targetA.ok){
              const [left,right]=await Promise.all([domainA.json(),targetA.json()]) as [{Answer?:Array<{data?:string;type?:number}>},{Answer?:Array<{data?:string;type?:number}>}];
              const targetIps=new Set((right.Answer||[]).filter(x=>x.type===1).map(x=>String(x.data||"")));
              routingVerified=(left.Answer||[]).some(x=>x.type===1&&targetIps.has(String(x.data||"")));
            }
          }catch{}
        }
      }
      let status=txtVerified&&routingVerified?"verified":"pending";
      let sslStatus="pending";
      let cloudflareHostnameId=String(domainData.cloudflareHostnameId||"");
      let edgeMessage="";
      if(txtVerified&&routingVerified){
        if(!env.CF_API_TOKEN||!env.CF_ZONE_ID){
          sslStatus="awaiting_edge_config";
          edgeMessage="DNS is correct, but Cloudflare custom-hostname API credentials are not configured.";
        }else{
          try{
            let cfResponse:Response;
            if(cloudflareHostnameId){
              cfResponse=await fetch("https://api.cloudflare.com/client/v4/zones/"+encodeURIComponent(env.CF_ZONE_ID)+"/custom_hostnames/"+encodeURIComponent(cloudflareHostnameId),{headers:{Authorization:"Bearer "+env.CF_API_TOKEN}});
            }else{
              cfResponse=await fetch("https://api.cloudflare.com/client/v4/zones/"+encodeURIComponent(env.CF_ZONE_ID)+"/custom_hostnames",{method:"POST",headers:{Authorization:"Bearer "+env.CF_API_TOKEN,"Content-Type":"application/json"},body:JSON.stringify({hostname:domain,ssl:{method:"http",type:"dv",settings:{http2:"on",tls_1_3:"on",min_tls_version:"1.2"}}})});
            }
            const cf=await cfResponse.json() as {
              success?:boolean;errors?:Array<{message?:string}>;
              result?:{
                id?:string;status?:string;
                ownership_verification?:{type?:string;name?:string;value?:string};
                ownership_verification_http?:{http_url?:string;http_body?:string};
                verification_errors?:string[];
                ssl?:{
                  status?:string;
                  validation_records?:Array<{txt_name?:string;txt_value?:string;cname?:string;cname_target?:string;http_url?:string;http_body?:string;status?:string}>;
                  validation_errors?:Array<string|{message?:string}>;
                  dcv_delegation_records?:Array<{cname?:string;cname_target?:string;txt_name?:string;txt_value?:string;http_url?:string;http_body?:string;status?:string}>;
                };
              };
            };
            if(cfResponse.ok&&cf.success&&cf.result){
              cloudflareHostnameId=String(cf.result.id||cloudflareHostnameId);
              const edgeStatus=String(cf.result.status||"").toLowerCase();
              const certificateStatus=String(cf.result.ssl?.status||"").toLowerCase();
              sslStatus=certificateStatus==="active"&&edgeStatus==="active"?"active":"pending";
              const dnsRecords=Array.isArray(domainData.dnsRecords)?[...(domainData.dnsRecords as Array<Record<string,unknown>>)]:[];
              const upsertDnsRecord=(record:Record<string,unknown>)=>{
                const index=dnsRecords.findIndex(existing=>existing.type===record.type&&existing.name===record.name);
                if(index>=0)dnsRecords[index]={...dnsRecords[index],...record};else dnsRecords.push(record);
              };
              const ownership=cf.result.ownership_verification;
              if(ownership?.type?.toLowerCase()==="txt"&&ownership.name&&ownership.value){
                upsertDnsRecord({type:"TXT",name:ownership.name,value:ownership.value,purpose:"Cloudflare custom-hostname ownership verification"});
              }
              const ownershipHttp=cf.result.ownership_verification_http;
              if(ownershipHttp?.http_url&&ownershipHttp.http_body){
                upsertDnsRecord({type:"HTTP",name:ownershipHttp.http_url,value:ownershipHttp.http_body,purpose:"Cloudflare custom-hostname HTTP ownership challenge"});
              }
              const validationRecords=[
                ...(cf.result.ssl?.validation_records||[]),
                ...(cf.result.ssl?.dcv_delegation_records||[])
              ];
              for(const record of validationRecords){
                if(record.txt_name&&record.txt_value)upsertDnsRecord({type:"TXT",name:record.txt_name,value:record.txt_value,purpose:"Cloudflare TLS certificate validation"});
                if(record.cname&&record.cname_target)upsertDnsRecord({type:"CNAME",name:record.cname,value:record.cname_target,purpose:"Cloudflare delegated certificate validation"});
                if(record.http_url&&record.http_body)upsertDnsRecord({type:"HTTP",name:record.http_url,value:record.http_body,purpose:"Cloudflare TLS HTTP validation challenge"});
              }
              domainData.dnsRecords=dnsRecords;
              domainData.cloudflareVerificationErrors=[...(cf.result.verification_errors||[]),...(cf.result.ssl?.validation_errors||[]).map(error=>typeof error==="string"?error:String(error.message||"Cloudflare certificate validation error"))];
              edgeMessage=sslStatus==="active"?"Cloudflare custom hostname and TLS certificate are active.":"Cloudflare accepted the hostname; add any additional Cloudflare validation records shown below, then verify again.";
            }else{
              sslStatus="failed";
              edgeMessage=(cf.errors||[]).map(e=>e.message||"Cloudflare API error").join("; ")||"Cloudflare could not provision this custom hostname.";
            }
          }catch{sslStatus="failed";edgeMessage="Could not reach the Cloudflare custom-hostname API."; }
        }
      }
      const message=!edgeTarget?"Custom-domain hosting target is not configured.":!txtVerified?"TXT ownership record was not found or its token does not match.":!routingVerified?"CNAME does not point to the configured Cloudflare edge target.":edgeMessage;
      const updated={...domainData,verificationStatus:status,sslStatus,cloudflareHostnameId:cloudflareHostnameId||null,lastCheckedAt:new Date().toISOString(),verificationError:sslStatus==="failed"?message:null};
      await env.DB.prepare("UPDATE domains SET verification_status=?,ssl_status=?,data_json=? WHERE id=?").bind(status,sslStatus,JSON.stringify(updated),domainRow.id).run();
      return json({domain:updated,check:{status,sslStatus,txtVerified,routingVerified,message}});
    }
    if(domainMatch[2]==="primary"&&request.method==="PATCH"){
      await env.DB.prepare("UPDATE domains SET data_json=json_set(data_json,'$.isPrimary',json('false')) WHERE project_id=?").bind(domainRow.project_id).run();
      domainData.isPrimary=true;
      await env.DB.prepare("UPDATE domains SET data_json=json_set(data_json,'$.isPrimary',json('true')) WHERE id=?").bind(domainRow.id).run();
      return json({domain:domainData});
    }
    if(!domainMatch[2]&&request.method==="DELETE"){
      const hostnameId=String(domainData.cloudflareHostnameId||"");
      if(hostnameId&&(!env.CF_API_TOKEN||!env.CF_ZONE_ID))return json({error:"Cloudflare API credentials are required to safely remove this custom hostname. The domain record was retained."},503);
      if(hostnameId&&env.CF_API_TOKEN&&env.CF_ZONE_ID){
        try{
          const removed=await fetch("https://api.cloudflare.com/client/v4/zones/"+encodeURIComponent(env.CF_ZONE_ID)+"/custom_hostnames/"+encodeURIComponent(hostnameId),{method:"DELETE",headers:{Authorization:"Bearer "+env.CF_API_TOKEN}});
          if(!removed.ok)return json({error:"Cloudflare could not remove the custom hostname. The domain record was retained; retry after checking the Cloudflare zone."},502);
        }catch{return json({error:"Could not reach Cloudflare to remove the custom hostname. The domain record was retained."},502);}
      }
      await env.DB.prepare("DELETE FROM domains WHERE id=?").bind(domainRow.id).run();
      return json({ok:true});
    }
  }

  const projectDeleteMatch=path.match(/^\/api\/projects\/([^/]+)$/);
  if(projectDeleteMatch&&request.method==="DELETE"){
    const project=await env.DB.prepare("SELECT id,user_id FROM projects WHERE id=? LIMIT 1").bind(projectDeleteMatch[1]).first<{id:string;user_id:string}>();
    if(!project||(project.user_id!==user.id&&user.role!=="admin"))return json({error:"Project not found."},404);
    const active=await env.DB.prepare("SELECT id FROM deployment_jobs WHERE deployment_id IN (SELECT id FROM deployments WHERE project_id=?) AND status='processing' LIMIT 1").bind(project.id).first<{id:string}>();
    if(active)return json({error:"A deployment is currently processing. Wait for it to finish before deleting this project."},409);
    const files=await env.DB.prepare("SELECT object_key FROM deployment_files WHERE project_id=?").bind(project.id).all<{object_key:string}>();
    const archives=await env.DB.prepare("SELECT archive_object_key AS object_key FROM deployment_jobs WHERE deployment_id IN (SELECT id FROM deployments WHERE project_id=?)").bind(project.id).all<{object_key:string}>();
    const keys=[...(files.results||[]),...(archives.results||[])].map(x=>x.object_key);
    try{for(let i=0;i<keys.length;i+=1000)await env.SITE_FILES.delete(keys.slice(i,i+1000));}
    catch{return json({error:"Storage cleanup failed. The project was not deleted; please retry."},502);}
    await env.DB.prepare("DELETE FROM projects WHERE id=?").bind(project.id).run();
    return json({ok:true});
  }

  const projectMatch=path.match(/^\/api\/projects\/([^/]+)$/);
  if(projectMatch&&request.method==="PATCH"){
    const project=await env.DB.prepare("SELECT id,user_id,slug,data_json,created_at,updated_at,production_deployment_id FROM projects WHERE id=? LIMIT 1").bind(projectMatch[1]).first<ProjectRow>();
    if(!project||(project.user_id!==user.id&&user.role!=="admin"))return json({error:"Project not found."},404);
    let body:Record<string,unknown>;
    try{body=await request.json() as Record<string,unknown>;}catch{return json({error:"Invalid JSON body."},400);}
    const data=parse<Record<string,unknown>>(project.data_json,{});
    if(body.name!==undefined){const name=String(body.name).trim();if(name.length<2||name.length>64)return json({error:"Project name must be between 2 and 64 characters."},400);data.name=name;}
    if(body.description!==undefined)data.description=String(body.description).trim().slice(0,240);
    if(body.spaFallback!==undefined)data.spaFallback=Boolean(body.spaFallback);
    const now=new Date().toISOString();
    await env.DB.prepare("UPDATE projects SET data_json=?,updated_at=? WHERE id=?").bind(JSON.stringify(data),now,project.id).run();
    project.data_json=JSON.stringify(data);project.updated_at=now;
    const deps=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE project_id=? ORDER BY version DESC").bind(project.id).all<DeploymentRow>();
    return json({project:projectView(project,deps.results||[],origin)});
  }

  if(projectMatch&&request.method==="GET"){
    const project=await env.DB.prepare("SELECT id,user_id,slug,production_deployment_id,data_json,created_at,updated_at FROM projects WHERE id=? LIMIT 1")
      .bind(projectMatch[1]).first<ProjectRow>();
    if(!project||(project.user_id!==user.id&&user.role!=="admin"))return json({error:"Project not found."},404);
    const deps=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE project_id=? ORDER BY version DESC")
      .bind(project.id).all<DeploymentRow>();
    const deployments=(deps.results||[]).map(d=>({...parse<Record<string,unknown>>(d.data_json,{}),id:d.id,projectId:d.project_id,userId:d.user_id,version:d.version,status:d.status,createdAt:d.created_at}));
    const domainRows=await env.DB.prepare("SELECT id,project_id,user_id,data_json FROM domains WHERE project_id=? ORDER BY rowid DESC").bind(project.id).all<{id:string;project_id:string;user_id:string;data_json:string}>();
    const domains=(domainRows.results||[]).map(d=>({...parse<Record<string,unknown>>(d.data_json,{}),id:d.id,projectId:d.project_id,userId:d.user_id}));
    return json({project:projectView(project,deps.results||[],origin),deployments,domains});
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

  const deploymentMatch=path.match(/^\/api\/deployments\/([^/]+)(?:\/(cancel|rollback))?$/);
  if(deploymentMatch){
    const dep=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE id=? LIMIT 1")
      .bind(deploymentMatch[1]).first<DeploymentRow>();
    if(!dep||(dep.user_id!==user.id&&user.role!=="admin"))return json({error:"Deployment not found."},404);
    const project=await env.DB.prepare("SELECT id,user_id,slug,production_deployment_id,data_json,created_at,updated_at FROM projects WHERE id=?").bind(dep.project_id).first<ProjectRow>();
    if(!project)return json({error:"Project not found."},404);
    if(deploymentMatch[2]==="cancel"&&request.method==="POST"){
      const job=await env.DB.prepare("SELECT id,archive_object_key FROM deployment_jobs WHERE deployment_id=? AND user_id=? AND status='queued' LIMIT 1").bind(dep.id,dep.user_id).first<{id:string;archive_object_key:string}>();
      if(!job||!(await cancelQueuedDeploymentJob(env.DB,job.id)))return json({error:"Only queued deployments can be cancelled."},409);
      const data=parse<Record<string,unknown>>(dep.data_json,{});
      data.errorMessage="Deployment cancelled by user.";
      data.finishedAt=new Date().toISOString();
      data.logs=[...(Array.isArray(data.logs)?data.logs as unknown[]:[]),{timestamp:new Date().toISOString(),level:"warn",stage:"cancelled",message:"Deployment cancelled before processing."}];
      await env.DB.prepare("UPDATE deployments SET status='cancelled',data_json=? WHERE id=? AND status='queued'").bind(JSON.stringify(data),dep.id).run();
      await env.SITE_FILES.delete(job.archive_object_key);
      return json({deployment:{...data,id:dep.id,projectId:dep.project_id,userId:dep.user_id,version:dep.version,status:"cancelled",createdAt:dep.created_at}});
    }
    if(deploymentMatch[2]==="rollback"&&request.method==="POST"){
      if(dep.status!=="published")return json({error:"Only published deployments can be restored as production."},400);
      const now=new Date().toISOString();
      const statements=[
        env.DB.prepare("UPDATE projects SET production_deployment_id=?,updated_at=? WHERE id=? AND user_id=?").bind(dep.id,now,project.id,project.user_id),
        env.DB.prepare("INSERT INTO activity_logs (id,user_id,action,created_at,data_json) VALUES (?,?,?,?,?)").bind(newId("act"),user.id,"deployment.rollback",now,JSON.stringify({summary:"Restored project to deployment v"+dep.version,projectId:project.id,deploymentId:dep.id,version:dep.version}))
      ];
      await env.DB.batch(statements);
      project.production_deployment_id=dep.id;project.updated_at=now;
      const deps=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE project_id=? ORDER BY version DESC").bind(project.id).all<DeploymentRow>();
      const deployment={...parse<Record<string,unknown>>(dep.data_json,{}),id:dep.id,projectId:dep.project_id,userId:dep.user_id,version:dep.version,status:dep.status,createdAt:dep.created_at,isProduction:true};
      return json({deployment,project:projectView(project,deps.results||[],origin)});
    }
    if(deploymentMatch[2])return json({error:"Method not allowed."},405);
    if(request.method==="GET"){
      const data=parse<Record<string,unknown>>(dep.data_json,{});
      const fileRows=await env.DB.prepare("SELECT id,file_path,size,data_json FROM deployment_files WHERE deployment_id=? ORDER BY file_path ASC").bind(dep.id).all<{id:string;file_path:string;size:number;data_json:string}>();
      const files=(fileRows.results||[]).map(f=>({id:f.id,filePath:f.file_path,size:f.size,contentType:parse<Record<string,unknown>>(f.data_json,{}).contentType||"application/octet-stream"}));
      const siblingRows=await env.DB.prepare("SELECT id,project_id,user_id,version,status,created_at,data_json FROM deployments WHERE project_id=? ORDER BY version DESC").bind(dep.project_id).all<DeploymentRow>();
      const siblings=siblingRows.results||[];
      const versions=siblings.map(d=>{const item=parse<Record<string,unknown>>(d.data_json,{});return {id:d.id,version:d.version,status:d.status,createdAt:d.created_at,publishedAt:item.publishedAt||null,fileCount:item.fileCount||0,storageSize:item.storageSize||0,isProduction:project.production_deployment_id===d.id};});
      const enriched={...data,id:dep.id,projectId:dep.project_id,userId:dep.user_id,version:dep.version,status:dep.status,createdAt:dep.created_at,projectSlug:project.slug,isProduction:project.production_deployment_id===dep.id};
      return json({deployment:enriched,project:projectView(project,siblings,origin),files,versions});
    }
  }
  return null;
}
