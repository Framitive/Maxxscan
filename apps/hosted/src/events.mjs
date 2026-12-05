import { safeCampaign } from "../../web/src/launch-model.js";
import { boundedJson,rateLimit,reply,requestAllowed } from "./security.mjs";
const clientEvents = new Set([
  "scan_form_viewed","email_submitted",
  "pre_scan_lead_form_viewed","pre_scan_lead_submitted","pre_scan_lead_skipped","post_scan_benefits_viewed",
  "benefit_selected","action_plan_requested","action_plan_delivered",
  "maxxscan_viewed","scan_started","scan_completed","scan_failed","report_viewed","report_downloaded","share_clicked",
  "share_completed","tool_link_copied","lead_form_viewed","icp_classified",
]);
export const tokenPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const allowedHosts=new Set(["https://us.i.posthog.com","https://eu.i.posthog.com"]);
const outcomes=new Set(["complete","partial","failed","CONFIRMED_ICP","NON_ICP","UNKNOWN"]);
function campaignFields(event) {
  const verified={};
  for (const key of ["first_source","last_source","campaign","medium"]) {
    const value=safeCampaign(event[key]);
    if(value) verified[key]=value;
  }
  return verified;
}
export async function relayEvents(env,batch,fetcher=fetch) {
  if (!env.POSTHOG_PROJECT_TOKEN) return "disabled";
  const host=env.POSTHOG_HOST || "https://us.i.posthog.com";
  if (!allowedHosts.has(host)) return "unavailable";
  const environment=env.POSTHOG_ENVIRONMENT;
  try {
    const now=new Date().toISOString();
    const response=await fetcher(host+"/i/v1/analytics/events",{
      method:"POST",redirect:"manual",signal:AbortSignal.timeout(4500),
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+env.POSTHOG_PROJECT_TOKEN,
        "User-Agent":"maxxscan/1.0","PostHog-Sdk-Info":"maxxscan/1.0.0",
        "PostHog-Request-Id":crypto.randomUUID(),"PostHog-Attempt":"1","PostHog-Request-Timestamp":now},
      body:JSON.stringify({created_at:now,batch:batch.map(x=>({
        uuid:x.id,event:x.event,distinct_id:x.visitor,timestamp:x.timestamp,
        options:{process_person_profile:false},
        properties:{tool_source:"maxxscan",mode:"official",...(["staging","production"].includes(environment)?{environment}:{}),...(outcomes.has(x.outcome)?{outcome:x.outcome}:{}),...campaignFields(x)},
      }))}),
    });
    if(response.status!==200) return "unavailable";
    const receipt=await response.json();
    return batch.every(({id})=>["ok","warning"].includes(receipt?.results?.[id.toLowerCase()]?.result))
      ? "accepted" : "unavailable";
  } catch { return "unavailable"; }
}
export async function handleEvents(request,env,options={}) {
  if (request.method!=="POST") return reply(405,{error:"method"});
  if (!requestAllowed(request,env,options.local)) return reply(403,{error:"origin"});
  try {
    const body=await boundedJson(request);
    if (!body || !clientEvents.has(body.event) || !tokenPattern.test(body.id) || !tokenPattern.test(body.visitor) || body.consent!==true)
      return reply(400,{error:"invalid_event"});
    if (!await rateLimit(request,env,"events",options.local)) return reply(429,{error:"rate_limited"});
    const result=await relayEvents(env,[{id:body.id,event:body.event,visitor:body.visitor,outcome:body.outcome,...campaignFields(body),timestamp:new Date().toISOString()}],options.fetcher);
    return reply(result==="unavailable"?503:202,{status:result});
  } catch { return reply(503,{error:"unavailable"}); }
}
