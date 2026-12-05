import { businessTypes,classify,cleanTouch,consentVersion } from "../../web/src/launch-model.js";
import { boundedJson,rateLimit,reply,requestAllowed,verifyTurnstile } from "./security.mjs";
import { relayEvents,tokenPattern } from "./events.mjs";

function emailOf(value) {
  if (typeof value!=="string") return null;
  const text=value.trim().toLowerCase();
  return text.length<=254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(text) ? text : null;
}
function optionalWebsite(input) {
  if (input==null || input==="") return null;
  if (typeof input!=="string" || input.length>500) return false;
  const url=URL.parse(input.trim());
  return url && ["http:","https:"].includes(url.protocol) && url.hostname.includes(".") &&
    !url.username && !url.password ? url.origin : false;
}
function validScore(value) {
  return value===null || (typeof value==="number" && Number.isFinite(value) && value>=0 && value<=100);
}
export function validateLead(input) {
  const email=emailOf(input.email);
  const website=optionalWebsite(input.website);
  const type=input.businessType || null;
  const scores=input.scanScores;
  if (!email || website===false || (type!==null && (typeof type!=="string" || !Object.hasOwn(businessTypes,type))) ||
      typeof input.waitlist!=="boolean" || typeof input.marketing!=="boolean" || input.consentVersion!==consentVersion) return null;
  if (scores!=null && (!scores || typeof scores!=="object" || !validScore(scores.seo) || !validScore(scores.geo))) return null;
  const visitor=input.analyticsConsent===true && typeof input.visitor==="string" && tokenPattern.test(input.visitor) ? input.visitor : null;
  return {email,website,type,icp:classify(type),waitlist:Number(input.waitlist),marketing:Number(input.marketing),
    scores:scores==null?null:JSON.stringify({seo:scores.seo,geo:scores.geo}),visitor,
    first:visitor?cleanTouch(input.firstTouch):null,last:visitor?cleanTouch(input.lastTouch):null};
}
async function save(db,lead) {
  const now=new Date().toISOString();
  const last=lead.last || {};
  const [insert,waitlist]=await db.batch([
    db.prepare(`INSERT INTO leads VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'maxxscan',?10,?11,?12,?13,?14,?15,
      CASE WHEN ?13 THEN ?14 END,CASE WHEN ?13 THEN ?15 END,?14,?14)
      ON CONFLICT(email) DO NOTHING`).bind(crypto.randomUUID(),lead.email,lead.website,lead.type,lead.icp,lead.scores,
        last.utm_source??null,last.utm_medium??null,last.utm_campaign??null,
        lead.first?JSON.stringify(lead.first):null,lead.last?JSON.stringify(lead.last):null,lead.waitlist,lead.marketing,now,consentVersion),
    db.prepare("UPDATE leads SET waitlist_joined=1,updated_at=?1 WHERE email=?2 AND waitlist_joined=0 AND ?3=1").bind(now,lead.email,lead.waitlist),
    db.prepare(`UPDATE leads SET marketing_consent=1,marketing_consent_timestamp=?1,marketing_consent_version=?2,updated_at=?1
      WHERE email=?3 AND marketing_consent=0 AND ?4=1`).bind(now,consentVersion,lead.email,lead.marketing),
  ]);
  return {created:insert.meta.changes===1,joined:waitlist.meta.changes===1 || (insert.meta.changes===1 && Boolean(lead.waitlist))};
}
export async function handleLead(request,env,options={}) {
  if (request.method!=="POST") return reply(405,{error:"method"});
  if (!requestAllowed(request,env,options.local)) return reply(403,{error:"origin"});
  try {
    const input=await boundedJson(request);
    const lead=input && validateLead(input);
    if (!lead) return reply(400,{error:"invalid_input"});
    if (!await rateLimit(request,env,"leads",options.local)) return reply(429,{error:"rate_limited"});
    const verify=options.verify || verifyTurnstile;
    if (!await verify(input.challenge,request,env)) return reply(403,{error:"verification_required"});
    const result=await save(env.LEADS_DB,lead);
    if (lead.visitor) {
      const events=[...(result.created?["lead_captured"]:[]),...(result.joined?["waitlist_joined"]:[])];
      const batch=events.map(event=>({id:crypto.randomUUID(),event,visitor:lead.visitor,timestamp:new Date().toISOString()}));
      if (batch.length) {
        const delivered=relayEvents(env,batch,options.fetcher);
        if (options.waitUntil) options.waitUntil(delivered);
        else await delivered;
      }
    }
    return reply(202,{status:"accepted"});
  } catch { return reply(503,{error:"unavailable"}); }
}
export async function removeLeadByVerifiedEmail(db,email) {
  const normalized=emailOf(email);
  if (!normalized) throw Error("Invalid verified email");
  return db.prepare("DELETE FROM leads WHERE email=?").bind(normalized).run();
}
