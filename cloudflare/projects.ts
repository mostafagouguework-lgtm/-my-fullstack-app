import type { D1Database } from "./db";
import { getSessionUser, type AuthUser, verifyPassword, hashPassword } from "./auth";
import { cancelQueuedDeploymentJob } from "./deployment-queue";

interface R2Bucket { delete(keys:string|string[]):Promise<void>; }
interface Env { DB: D1Database; SITES:R2Bucket; }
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
  if(!path.startsWith("/api/projects")&&!path.startsWith("/api/deployments")&&path!=="/api/dashboard/overview"&&!publicRoute) return null;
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
    return json({paymentsEnabled:settings.paymentsEnabled===true,smtpConfigured:settings.smtpConfigured===true,
      baseDomain:settings.baseDomain||"",publicSitesBaseUrl:settings.publicSitesBaseUrl||"",
      registrationOpen:settings.registrationOpen===true,maintenanceMode:settings.maintenanceMode===true,
      maxUploadBytesDefault:settings.maxUploadBytesDefault||26214400,adminConfigured:(admin?.count||0)>0,
      hasEnvAdminPasscode:false,hasAdminUser:(admin?.count||0)>0});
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
    return json({paymentsEnabled:settings.paymentsEnabled===true,smtpConfigured:settings.smtpConfigured===true,
      baseDomain:settings.baseDomain||"",publicSitesBaseUrl:settings.publicSitesBaseUrl||"",
      registrationOpen:settings.registrationOpen===true,maintenanceMode:settings.maintenanceMode===true,
      maxUploadBytesDefault:settings.maxUploadBytesDefault||26214400,adminConfigured:(admin?.count||0)>0,
      hasEnvAdminPasscode:false,hasAdminUser:(admin?.count||0)>0});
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
    const refreshed={...row,data_json:JSON.stringify(data),updated_at:now};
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
    if(verdict==="legacy_reset_required")return json({error:"This account uses the legacy password format. Use the password recovery flow before changing it here."},409);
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
    return json({domains:(rows.results||[]).map(row=>{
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
    const target=settings.baseDomain?"edge."+String(settings.baseDomain):"YOUR_HOSTING_EDGE_CNAME";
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
      const baseDomain=String(settings.baseDomain||"");
      let txtVerified=false,routingVerified=false;
      try{
        const response=await fetch("https://cloudflare-dns.com/dns-query?name="+encodeURIComponent("_gogdeploy."+domain)+"&type=TXT",{headers:{accept:"application/dns-json"}});
        if(response.ok){const dns=await response.json() as {Answer?:Array<{data?:string}>};txtVerified=(dns.Answer||[]).some(a=>String(a.data||"").replace(/^"|"$/g,"").replace(/\\"/g,'"')==="gogdeploy-verify="+token);}
      }catch{}
      if(baseDomain){
        try{
          const response=await fetch("https://cloudflare-dns.com/dns-query?name="+encodeURIComponent(domain)+"&type=CNAME",{headers:{accept:"application/dns-json"}});
          if(response.ok){const dns=await response.json() as {Answer?:Array<{data?:string;type?:number}>};routingVerified=(dns.Answer||[]).some(a=>a.type===5&&String(a.data||"").toLowerCase().replace(/\.$/,"")===("edge."+baseDomain).toLowerCase());}
        }catch{}
      }
      const status=txtVerified?"verified":"pending";
      const sslStatus=txtVerified?"awaiting_edge_config":"pending";
      const message=txtVerified?(routingVerified?"Ownership TXT and CNAME routing verified. HTTPS still requires Cloudflare custom-hostname activation.":"Ownership TXT verified. Configure BASE_DOMAIN and edge routing to continue."):"TXT ownership record was not found or its token does not match.";
      const updated={...domainData,verificationStatus:status,sslStatus,lastCheckedAt:new Date().toISOString(),verificationError:txtVerified?null:message};
      await env.DB.prepare("UPDATE domains SET verification_status=?,ssl_status=?,data_json=? WHERE id=?").bind(status,sslStatus,JSON.stringify(updated),domainRow.id).run();
      return json({domain:updated,check:{status,sslStatus,txtVerified,routingVerified,message}});
    }
    if(domainMatch[2]==="primary"&&request.method==="PATCH"){
      await env.DB.prepare("UPDATE domains SET data_json=json_set(data_json,'$.isPrimary',json('false')) WHERE project_id=?").bind(domainRow.project_id).run();
      domainData.isPrimary=true;
      await env.DB.prepare("UPDATE domains SET data_json=json_set(data_json,'$.isPrimary',json('true')) WHERE id=?").bind(domainRow.id).run();
      return json({domain:domainData});
    }
    if(!domainMatch[2]&&request.method==="DELETE"){await env.DB.prepare("DELETE FROM domains WHERE id=?").bind(domainRow.id).run();return json({ok:true});}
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
    try{for(let i=0;i<keys.length;i+=1000)await env.SITES.delete(keys.slice(i,i+1000));}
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
      await env.SITES.delete(job.archive_object_key);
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
