import { validateLead } from "./leads.mjs";
import { boundedJson, rateLimit, reply, requestAllowed, verifyTurnstile } from "./security.mjs";
import { relayEvents } from "./events.mjs";
import { consentVersion } from "../../web/src/launch-model.js";
const types=new Set(["action_plan","rescan_alert","early_access","early_discount"]);
const sessionPattern=/^[a-f0-9]{64}$/;
const scanPattern=/^[A-Za-z0-9_-]{1,64}$/;
const sessionId=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");
async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),
    x=>x.toString(16).padStart(2,"0")).join("");
}
function inputOf(input,existing) {
  if (!["PRE_SCAN","POST_SCAN"].includes(input.captureStage)) return null;
  const selected=input.benefits ?? [];
  if (!Array.isArray(selected) || selected.length>4 || selected.some(x=>!types.has(x)) ||
      (input.captureStage==="PRE_SCAN" && selected.length)) return null;
  const cancel=input.cancelRescan===true;
  if (cancel && (!existing || selected.length || input.captureStage!=="POST_SCAN")) return null;
  const data=validateLead({...input,email:existing?.email ?? input.email,waitlist:selected.includes("early_access")});
  if (!data || (selected.includes("rescan_alert") && (!data.website || input.rescanConsent!==true)) ||
      (input.scanId!=null && (typeof input.scanId!=="string" || !scanPattern.test(input.scanId)))) return null;
  return {...data,stage:input.captureStage,selected:new Set(selected),cancel,scanId:input.scanId ?? null,
    revoke:input.revokeMarketing===true};
}
export async function handleLeadV2(request,env,options={}) {
  if(request.method!=="POST") return reply(405,{error:"method"});
  if(!requestAllowed(request,env,options.local)) return reply(403,{error:"origin"});
  try {
    const input=await boundedJson(request);
    if(!input) return reply(400,{error:"invalid_input"});
    if((env.MAXXSCAN_PRE_SCAN_LEAD_MODE || env.LEAD_CAPTURE_V2==="1") && input.captureStage==="PRE_SCAN")
      return reply(400,{error:"use_scan_submission"});
    if(!await rateLimit(request,env,"leads",options.local)) return reply(429,{error:"rate_limited"});
    const bearer=/^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") || "")?.[1];
    const scanSession=(env.MAXXSCAN_PRE_SCAN_LEAD_MODE || env.LEAD_CAPTURE_V2==="1") &&
      input.captureStage==="POST_SCAN" && bearer &&
      await env.LEADS_DB.prepare("SELECT 1 FROM launch_scan_requests WHERE session_hash=? AND lease IS NULL AND expires>?")
        .bind(await digest(bearer),Date.now()).first();
    if(!scanSession && !await (options.verify || verifyTurnstile)(input.challenge,request,env)) return reply(403,{error:"verification_required"});
    return await persistLeadV2(input,request,env,options);
  } catch {return reply(503,{error:"unavailable"});}
}

export async function persistLeadV2(input,request,env,options={}) {
    const db=env.LEADS_DB, now=new Date().toISOString();
    const token=request.headers.get("authorization")?.replace(/^Bearer /,"");
    if(token && !sessionPattern.test(token)) return reply(400,{error:"invalid_session"});
    const supplied=token?await digest(token):null;
    const current=supplied?await db.prepare(`SELECT leads.lead_id,email FROM leads JOIN launch_lead_state USING(lead_id)
      WHERE session_hash=?1 AND session_expires>?2`).bind(supplied,Date.now()).first():null;
    if(token && !current) return reply(403,{error:"invalid_session"});
    const data=inputOf(input,current);
    if(!data) return reply(400,{error:"invalid_input"});
    if(current && input.email && input.email.trim?.().toLowerCase()!==current.email) return reply(400,{error:"invalid_input"});
    const outToken=token || options.session || sessionId();
    const id=current?.lead_id || crypto.randomUUID();
    const last=data.last ?? {};
    const firstTouch=data.first?JSON.stringify(data.first):null;
    const lastTouch=data.last?JSON.stringify(data.last):null;
    const statements=[];
    if(!current) {
      statements.push(db.prepare(`INSERT INTO leads (lead_id,email,website,business_type,icp_status,scan_score,utm_source,
        utm_medium,utm_campaign,tool_source,first_touch,last_touch,waitlist_joined,marketing_consent,consent_timestamp,
        consent_version,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'maxxscan',?10,?11,0,0,?12,?13,?12,?12)
        ON CONFLICT(email) DO NOTHING`).bind(id,data.email,data.website,data.type,data.icp,data.scores,last.utm_source??null,
        last.utm_medium??null,last.utm_campaign??null,firstTouch,lastTouch,now,consentVersion));
      statements.push(db.prepare(`INSERT INTO launch_lead_state
        (lead_id,capture_stage,last_stage,session_hash,session_expires,scan_id,created_at,updated_at)
        SELECT lead_id,?2,?2,?3,?4,?5,?6,?6 FROM leads WHERE lead_id=?1`).bind(id,data.stage,
        await digest(outToken),Date.now()+30*60000,data.scanId,now));
      if(options.finish && lastTouch) statements.push(db.prepare(
        "UPDATE leads SET first_touch=coalesce(first_touch,?2),last_touch=?3,updated_at=?4 WHERE email=?1")
        .bind(data.email,firstTouch,lastTouch,now));
    } else {
      statements.push(db.prepare(`UPDATE launch_lead_state SET last_stage=?2,scan_id=coalesce(?3,scan_id),updated_at=?4
        WHERE lead_id=?1`).bind(id,data.stage,data.scanId,now));
      statements.push(db.prepare(`UPDATE leads SET first_touch=coalesce(first_touch,?2),last_touch=coalesce(?3,last_touch),
        website=coalesce(?4,website),scan_score=coalesce(?5,scan_score),business_type=coalesce(?6,business_type),
        icp_status=CASE WHEN ?6 IS NULL THEN icp_status ELSE ?7 END,updated_at=?8 WHERE lead_id=?1`)
        .bind(id,firstTouch,lastTouch,data.website,data.scores,data.type,data.icp,now));
    }
    const stageIndex=statements.length;
    for(const value of data.selected) {
      statements.push(db.prepare(`INSERT INTO launch_lead_benefits (lead_id,benefit_type,benefit_status,website,alert_authorized,created_at,updated_at)
        SELECT lead_id,?2,?3,?4,?5,?6,?6 FROM launch_lead_state WHERE lead_id=?1
        ON CONFLICT(lead_id,benefit_type) DO UPDATE SET benefit_status=excluded.benefit_status,
        website=excluded.website,alert_authorized=excluded.alert_authorized,updated_at=excluded.updated_at
        WHERE launch_lead_benefits.benefit_status='cancelled'`)
        .bind(id,value,value==="action_plan"?"requested":"waitlisted",value==="rescan_alert"?data.website:null,Number(value==="rescan_alert"),now));
    }
    if(data.cancel) statements.push(db.prepare(`UPDATE launch_lead_benefits SET benefit_status='cancelled',alert_authorized=0,updated_at=?2
      WHERE lead_id=?1 AND benefit_type='rescan_alert' AND benefit_status='waitlisted'`).bind(id,now));
    if(data.selected.has("early_access")) statements.push(db.prepare("UPDATE leads SET waitlist_joined=1 WHERE lead_id=?1").bind(id));
    const consentIndex=statements.length;
    if(data.revoke || data.marketing){
      const grant=Number(!data.revoke && data.marketing===1);
      statements.push(db.prepare(`INSERT INTO launch_consent_events SELECT ?2,lead_id,?3,?4,?5 FROM leads
        WHERE lead_id=?1 AND marketing_consent<>?3`).bind(id,crypto.randomUUID(),grant,consentVersion,now));
      statements.push(db.prepare(`UPDATE leads SET marketing_consent=?2,marketing_consent_timestamp=?3,marketing_consent_version=?4,
        updated_at=?3 WHERE lead_id=?1 AND marketing_consent<>?2`).bind(id,grant,now,consentVersion));
    }
    if(options.finish) statements.push(options.finish);
    const result=await db.batch(statements);
    if(options.finish && result.at(-1).meta.changes!==1) return reply(409,{error:"submission_in_progress"});
    if(data.visitor){
      const names=[];
      if(!current && result[0].meta.changes===1) names.push(data.stage==="PRE_SCAN"?"pre_scan_lead_captured":"post_scan_lead_captured","lead_captured");
      const benefitEvents={action_plan:"action_plan_requested",rescan_alert:"rescan_alert_requested",early_access:"early_access_joined",early_discount:"early_discount_requested"};
      [...data.selected].forEach((value,index)=>{
        if(result[stageIndex+index].meta.changes===1) names.push(benefitEvents[value],"benefit_claimed");
      });
      if(data.marketing && !data.revoke && result[consentIndex]?.meta.changes===1) names.push("marketing_consent_granted");
      const delivered=names.length?relayEvents(env,names.map(event=>({event,id:crypto.randomUUID(),visitor:data.visitor,timestamp:now,
        first_source:data.first?.utm_source,last_source:data.last?.utm_source,campaign:data.last?.utm_campaign,medium:data.last?.utm_medium})),options.fetcher):null;
      if(delivered && options.waitUntil) options.waitUntil(delivered);
      else if(delivered) await delivered;
    }
    return reply(202,{status:"accepted",session:outToken});
}
// Internal scheduler input for a future verified notification service.
export async function readRescanWaitlist(db, limit=100) {
  if(!Number.isInteger(limit) || limit<1 || limit>500) throw new RangeError("Invalid waitlist limit");
  return db.prepare(`SELECT lead_id,website,created_at
    FROM launch_lead_benefits
    WHERE benefit_type='rescan_alert' AND benefit_status='waitlisted' AND alert_authorized=1
    ORDER BY created_at,lead_id LIMIT ?`).bind(limit).all();
}
export async function exportVerifiedLead(db,leadId) {
  return db.batch([db.prepare("SELECT * FROM leads WHERE lead_id=?").bind(leadId),
    db.prepare("SELECT capture_stage,last_stage,email_verification_status,scan_id FROM launch_lead_state WHERE lead_id=?").bind(leadId),
    db.prepare("SELECT * FROM launch_lead_benefits WHERE lead_id=?").bind(leadId),
    db.prepare("SELECT * FROM launch_consent_events WHERE lead_id=?").bind(leadId)]);
}
