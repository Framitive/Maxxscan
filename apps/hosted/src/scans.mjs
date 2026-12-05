import {boundedJson,rateLimit,reply,requestAllowed,verifyTurnstile} from "./security.mjs";
import {validateLead} from "./leads.mjs";
import {persistLeadV2} from "./lead-v2.mjs";
import {consentVersion} from "../../web/src/launch-model.js";

const lifetime=15*60000;
const reject=(status,code)=>reply(status,{error:{code}});
const encoder=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join("");

async function hostedSubmission(request,env,body,required,dispatch,options) {
  const {email,url,attribution}=body;
  if(required && (typeof email!=="string" || !email.trim())) return reject(400,"email_required");
  const target=typeof url==="string"?URL.parse(url):null;
  if(!target || !["https:","http:"].includes(target.protocol) || target.username || target.password ||
    !target.hostname.includes(".")) return reject(400,"invalid_url");
  target.hash="";
  const input={analyticsConsent:attribution?.analyticsConsent,visitor:attribution?.visitor,
    firstTouch:attribution?.firstTouch,lastTouch:attribution?.lastTouch,email,website:target.origin,captureStage:"PRE_SCAN",marketing:false,waitlist:false,consentVersion};
  const supplied=email!=null && email!=="";
  const lead=supplied?validateLead(input):null;
  if(supplied && !lead) return reject(400,"invalid_email");
  const id=request.headers.get("Idempotency-Key") || "";
  const stamp=/^([0-9]{13})-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.exec(id);
  const now=Date.now();
  if(!stamp || now-Number(stamp[1])>lifetime || Number(stamp[1])>now+60000) return reject(400,"invalid_submission");
  const db=env.LEADS_DB;
  if(!db) return reject(503,"unavailable");
  const key=await crypto.subtle.importKey("raw",encoder.encode(env.RATE_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sign=async value=>hex(await crypto.subtle.sign("HMAC",key,encoder.encode(value)));
  const [requestHash,fingerprint,scanId,scanAccess,session]=await Promise.all([
    sign("request:"+id),sign("input:"+JSON.stringify([target.href,lead?.email??null])),
    sign("scan:"+id),sign("access:"+id),sign("lead:"+id)
  ]);
  const lease=crypto.randomUUID();
  let acquired=false;
  try {
    await db.prepare("DELETE FROM launch_scan_requests WHERE expires<=?").bind(now).run();
    const lock=await db.prepare(`INSERT INTO launch_scan_requests
      (request_hash,fingerprint,lease,lease_until,expires) VALUES (?1,?2,?3,?4,?5)
      ON CONFLICT(request_hash) DO UPDATE SET lease=excluded.lease,lease_until=excluded.lease_until
      WHERE fingerprint=excluded.fingerprint AND lease IS NOT NULL AND lease_until<=?6 RETURNING lease`)
      .bind(requestHash,fingerprint,lease,now+30000,now+30*60000,now).first();
    acquired=lock?.lease===lease;
    if(acquired) {
      if(!await rateLimit(request,env,"leads",options.local)) return reject(429,"rate_limited");
      const verify=options.verify || verifyTurnstile;
      if(!await verify(request.headers.get("X-Maxxscan-Turnstile"),request,env,fetch,"maxxscan_scan"))
        return reject(403,"verification_required");
      const sessionHash=lead?hex(await crypto.subtle.digest("SHA-256",encoder.encode(session))):null;
      const finish=db.prepare("UPDATE launch_scan_requests SET lease=NULL,session_hash=? WHERE request_hash=? AND lease=?")
        .bind(sessionHash,requestHash,lease);
      if(lead) {
        const saved=await persistLeadV2(input,new Request(request.url),env,{session,finish,waitUntil:options.waitUntil});
        if(saved.status!==202) return reject(saved.status,"lead_unavailable");
      } else if((await finish.run()).meta.changes!==1) return reject(409,"submission_in_progress");
      acquired=false;
    } else {
      const row=await db.prepare("SELECT fingerprint,lease FROM launch_scan_requests WHERE request_hash=?")
        .bind(requestHash).first();
      if(row?.fingerprint!==fingerprint) return reject(409,"submission_conflict");
      if(row.lease!==null) return reject(409,"submission_in_progress");
    }
    const response=await dispatch({url:target.href},scanId,scanAccess);
    if(response.status!==202) return response;
    const accepted=await response.json();
    if(accepted.scanId!==scanId || accepted.accessToken!==scanAccess) return reject(503,"unavailable");
    return reply(202,{...accepted,...(lead?{leadSession:session}:{})});
  } catch {
    return reject(503,"unavailable");
  } finally {
    if(acquired) await db.prepare("DELETE FROM launch_scan_requests WHERE request_hash=? AND lease=?")
      .bind(requestHash,lease).run().catch(()=>{});
  }
}

export async function handleScan(request,env,id,fetcher=fetch,options={}) {
  if(id===undefined && request.method!=="POST" || id!==undefined && request.method!=="GET") return reply(405,{error:{code:"method"}});
  if(id!==undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return reply(404,{error:{code:"scan_not_found"}});
  if(id===undefined && !requestAllowed(request,env)) return reply(403,{error:{code:"wrong_origin"}});
  if(request.headers.get("sec-fetch-site")==="cross-site") return reply(403,{error:{code:"wrong_origin"}});
  const mode=env.MAXXSCAN_PRE_SCAN_LEAD_MODE ?? (env.LEAD_CAPTURE_V2==="1"?"EMAIL_REQUIRED":null);
  if(id===undefined && mode && (!["OPTIONAL","EMAIL_REQUIRED"].includes(mode) || !env.SCAN_GATEWAY))
    return reject(503,"unavailable");
  if(id===undefined && !mode && env.TURNSTILE_SCAN_REQUIRED==="1"
    && !await verifyTurnstile(request.headers.get("X-Maxxscan-Turnstile"),request,env,fetch,"maxxscan_scan"))
    return reply(403,{error:{code:"verification_required"}});
  if(env.SCAN_GATEWAY) {
    const headers=new Headers();
    const auth=request.headers.get("Authorization");
    if(id!==undefined && auth) headers.set("Authorization",auth);
    if(id===undefined) {
      const body=await boundedJson(request);
      const ip=request.headers.get("CF-Connecting-IP");
      if(!ip || !env.RATE_KEY || env.RATE_KEY.length<32)return reply(503,{error:{code:"unavailable"}});
      if(!body)return reply(400,{error:{code:"invalid_request"}});
      const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.RATE_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
      const mac=await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(ip));
      headers.set("X-Trusted-Client-Bucket",Array.from(new Uint8Array(mac),x=>x.toString(16).padStart(2,"0")).join(""));
      headers.set("Content-Type","application/json");
      const dispatch=(payload,id,access)=>{
        if(id) {
          headers.set("X-Maxxscan-Scan-Id",id);
          headers.set("X-Maxxscan-Scan-Access",access);
        }
        return env.SCAN_GATEWAY.fetch(new Request("https://scanner.service/api/v1/scans",{
          method:"POST",headers,body:JSON.stringify(payload)
        }));
      };
      if(mode) return hostedSubmission(request,env,body,mode==="EMAIL_REQUIRED",dispatch,options);
      return dispatch(body);
    }
    return env.SCAN_GATEWAY.fetch(new Request("https://scanner.service/api/v1/scans/"+id,{headers}));
  }
  const origin=URL.parse(env.SCAN_INGRESS_ORIGIN || "");
  if(!origin || origin.protocol!=="https:" || origin.pathname!=="/" || origin.username || origin.password ||
      origin.search || origin.hash || !env.SCAN_ACCESS_CLIENT_ID || !env.SCAN_ACCESS_CLIENT_SECRET)
    return reply(503,{error:{code:"unavailable"}});
  const payload=id===undefined?await boundedJson(request):null;
  if(id===undefined && !payload) return reply(400,{error:{code:"invalid_request"}});
  const headers={"CF-Access-Client-Id":env.SCAN_ACCESS_CLIENT_ID,"CF-Access-Client-Secret":env.SCAN_ACCESS_CLIENT_SECRET};
  if(payload) headers["Content-Type"]="application/json";
  const access=request.headers.get("authorization");
  if(id!==undefined && access) headers.Authorization=access;
  try {
    const route="/api/v1/scans"+(id===undefined?"":"/"+id);
    const response=await fetcher(new URL(route,origin),{method:request.method,headers,redirect:"manual",
      signal:AbortSignal.timeout(10000),body:payload?JSON.stringify(payload):undefined});
    if((response.status>=300 && response.status<400) || !(response.headers.get("Content-Type")||"").toLowerCase().startsWith("application/json"))
      return reply(503,{error:{code:"unavailable"}});
    return new Response(response.body,{status:response.status,headers:{"Content-Type":"application/json; charset=utf-8",
     "Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
  } catch {return reply(503,{error:{code:"unavailable"}});}
}
