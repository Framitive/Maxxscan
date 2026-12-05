import lock from "../../../upstreams.lock.json" with {type:"json"};
import addresses from "../../engine_api/address-policy.json" with {type:"json"};
import {boundedPayload,ledger,policy} from "./ledger.mjs";

const ttl=1800000;
const engineLabels={"open-seo":"OpenSEO","geo-optimizer":"GEO Optimizer"};
const engineSources=Object.fromEntries(lock.engines.map(engine=>[
  engine.name==="geo-optimizer-skill"?"geo-optimizer":engine.name,engine
]));
const sensitive=new Set(addresses.sensitiveQueryKeys);
const Route=/^\/api\/v1\/scans(?:\/([a-zA-Z0-9_-]{1,64}))?$/;
const responseHeaders={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),
  b=>b.toString(16).padStart(2,"0")).join("");
function equal(a,b) {
  if(typeof b!=="string"||a.length!==b.length)return false;
  let mismatch=0;
  for(let i=0;i<a.length;i++)mismatch|=a.charCodeAt(i)^b.charCodeAt(i);
  return mismatch===0;
}
const reply=(status,payload)=>Response.json(payload,{status,headers:responseHeaders});
export const rejected=(status,code)=>reply(status,{error:{code,message:"This operation is unavailable.",engine:null}});

function normalizedHostUrl(value){
  if(typeof value!=="string"||value.length>2048||/[\\\x00-\x20\x7f]/.test(value))return null;
  const target=URL.parse(value);
  if(!target || !["http:","https:"].includes(target.protocol) || target.username || target.password || target.port)return null;
  const labels=target.hostname.replace(/\.$/,"").split(".");
  if(labels.length<2||target.hostname.length>253||["internal","localhost","local"].includes(labels.at(-1))||
     /^[0-9]|^0x/i.test(labels.at(-1))||
     !labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))return null;
  const params=[...target.searchParams.keys()];
  if(params.length>64||params.some(name=>sensitive.has(name.toLowerCase())))return null;
  target.hostname=labels.join(".");
  target.hash="";
  return target;
}

function fallbackReport(job,now){
  const failed=job.stage==="failed" || job.stage==="complete" || job.stage==="partial";
  const errors=failed?[{code:"hosted_scan_unavailable",message:"The hosted scan could not be completed.",engine:null}]:[];
  const engines=Object.fromEntries(Object.entries(engineSources).map(([id,source])=>[id,{
    engine:id,label:engineLabels[id],engineVersion:source.tag.slice(1),engineCommit:source.commit,
    status:failed?"not_run":"running",elapsedMs:null,score:null,scoreScale:null,grade:null,resolvedUrl:null,
    categories:[],coverage:{scope:"single-url",measuredFindings:0,unknownFindings:0,optional:{}},findings:[],errors:[]
  }]));
  return {schemaVersion:"1.0",scanId:job.id,requestedUrl:job.url || job.requested_url || "",resolvedUrl:null,
    createdAt:new Date(job.created_at??job.expires).toISOString(),completedAt:failed?new Date(job.completed_at??now).toISOString():null,
    status:failed?"failed":"running",engines,errors};
}

export class Coordinator {
  constructor(ctx,env,clock=Date.now,staging=false) {
    this.ctx=ctx;this.env=env;this.clock=clock;this.config=policy(env);this.staging=staging;
    this.jobs=ledger(ctx.storage.sql,operation=>ctx.storage.transactionSync(operation));
  }
  async fetch(request) {
    if(this.config.kill)return rejected(503,"hosted_network_unverified");
    const match=Route.exec(new URL(request.url).pathname);
    if(!match)return rejected(404,"scan_not_found");
    const id=match[1];
    if(request.method==="GET"&&id)return this.read(request,id);
    if(request.method!=="POST"||id)return rejected(405,"method");
    const caller=request.headers.get("X-Trusted-Client-Bucket");
    if(!caller||!/^[a-f0-9]{64}$/.test(caller))return rejected(403,"trusted_origin_required");
    if(request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")
      return rejected(415,"invalid_content_type");
    let payload;
    try{payload=await boundedPayload(request,8192);}catch{return rejected(400,"invalid_request");}
    const target=normalizedHostUrl(payload?.url);
    if(!target||Object.keys(payload).length!==1)return rejected(400,"invalid_url");
    const quotaHost=this.staging&&target.hostname==="www.example.com"?"example.com":target.hostname;
    if(this.staging&&!["example.com","example.org","example.net"].includes(quotaHost))
      return rejected(403,"staging_target_not_approved");
    const requestedId=request.headers.get("X-Maxxscan-Scan-Id");
    const requestedAccess=request.headers.get("X-Maxxscan-Scan-Access");
    if((requestedId!==null || requestedAccess!==null) &&
      (!/^[a-f0-9]{64}$/.test(requestedId || "") || !/^[a-f0-9]{64}$/.test(requestedAccess || "")))
      return rejected(400,"invalid_submission");
    const scanId=requestedId ?? crypto.randomUUID();
    const accessToken=requestedAccess ?? crypto.randomUUID()+crypto.randomUUID();
    const token=await digest(accessToken),now=this.clock();
    const existing=requestedId?this.jobs.get(scanId):null;
    if(existing) {
      if(existing.expires<=now || !equal(token,existing.token) || (existing.requested_url || existing.url)!==target.href)
        return rejected(409,"submission_conflict");
      return reply(202,{scanId,accessToken,status:"queued"});
    }
    const admission=this.jobs.admit({id:scanId,token,url:target.href,ip:caller,domain:quotaHost},this.config,now);
    if(admission.error)return rejected(admission.error==="overloaded"?503:429,admission.error);
    await this.schedule();
    this.ctx.waitUntil(this.dispatch(scanId,admission.slot,target.href));
    return reply(202,{scanId,accessToken,status:"queued"});
  }
  async read(request,id){
    const token=/^Bearer ([A-Za-z0-9_-]{1,80})$/i.exec(request.headers.get("Authorization")||"")?.[1];
    const job=this.jobs.get(id),now=this.clock();
    if(!job||job.expires<=now||!token||!equal(await digest(token),job.token))return rejected(404,"scan_not_found");
    if(job.stage!=="running"){
      try {
        const object=await this.env.SCAN_REPORTS.get(id);
        if(object)return new Response(object.body,{headers:{...responseHeaders,"Content-Type":"application/json; charset=utf-8"}});
      } catch {
        return rejected(503,"report_temporarily_unavailable");
      }
      if(job.stage!=="failed")return rejected(503,"report_temporarily_unavailable");
    }
    return reply(200,fallbackReport(job,now));
  }
  async dispatch(id,slot,url){
    try {
      const report=await this.env.SCAN_SLOTS.getByName(String(slot)).run(url);
      if(this.jobs.get(id)?.stage!=="running")return;
      if(report?.schemaVersion!=="1.0"||!["complete","partial","failed"].includes(report.status)||
         !Object.keys(engineSources).every(e=>report.engines?.[e]?.engine===e))throw Error("invalid_engine_report");
      const body=JSON.stringify({...report,scanId:id});
      if(new TextEncoder().encode(body).length>this.config.bytes)throw Error("response_bound");
      await this.env.SCAN_REPORTS.put(id,body);
      const now=this.clock();
      this.jobs.finish(id,report.status,now+ttl,now);
    } catch {
      const now=this.clock();
      this.jobs.finish(id,"failed",now+ttl,now);
    } finally {await this.schedule();}
  }
  async schedule(){
    const next=this.jobs.next();
    if(next!=null) await this.ctx.storage.setAlarm(Math.max(next,this.clock()+200));
    else await this.ctx.storage.deleteAlarm();
  }
  async alarm(){
    const now=this.clock();
    for(const job of this.jobs.expired(now)){
      if(job.stage==="running")this.jobs.finish(job.id,"failed",now+ttl,now);
      else {await this.env.SCAN_REPORTS.delete(job.id);this.jobs.drop(job.id);}
    }
    await this.schedule();
  }
}
