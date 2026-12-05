import { businessTypes,classify,cleanTouch,consentVersion,events,utmKeys } from "./launch-model.js";
import { setupLeadV2, showLeadV2Report } from "./lead-v2.js";
import { loadTurnstile } from "./turnstile.js";
const el=id=>document.getElementById(id);
const storageKey="maxxscan:launch:official:v1";
const enabled=new Set([...events,"scan_form_viewed","email_submitted","tool_link_copied","pre_scan_lead_form_viewed","pre_scan_lead_submitted",
  "pre_scan_lead_skipped","post_scan_benefits_viewed","benefit_selected","action_plan_requested","action_plan_delivered"]);
let leadV2=false;
const sent=new Set();
let profile=null,report=null,model=null,challenge=null,widget=null;
let challengeRequested=false;
const accepted=new Set();

function remember() {
  const url=new URL(location.href);
  const current=cleanTouch({landingPage:url.pathname,referrer:document.referrer,
    ...Object.fromEntries(utmKeys.map(key=>[key,url.searchParams.get(key)]))});
  const attributed=utmKeys.some(key=>current[key]) || (current.referrer && current.referrer!==location.origin);
  if (!model) model={visitor:crypto.randomUUID(),first:current,last:current,expires:Date.now()+30*86400000};
  else if (attributed) model.last=current;
  try { localStorage.setItem(storageKey,JSON.stringify(model)); } catch { /* session only */ }
}
export function track(event,unique,outcome) {
  if (!profile || !model || !enabled.has(event)) return;
  const key=event+":"+unique;
  if (sent.has(key)) return;
  if(sent.size>=512) sent.delete(sent.values().next().value);
  sent.add(key);
  const payload={id:crypto.randomUUID(),event,visitor:model.visitor,consent:true,outcome,first_source:model.first?.utm_source,
    last_source:model.last?.utm_source,campaign:model.last?.utm_campaign,medium:model.last?.utm_medium};
  if(profile==="local-test") window.dispatchEvent(new CustomEvent("maxxscan:analytics",{detail:payload}));
  else void fetch(new URL("../api/launch-events",import.meta.url),{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify(payload),keepalive:true}).catch(()=>{});
}
const observer=new IntersectionObserver(entries=>{
  if (entries.some(entry=>entry.isIntersecting) && report) {
    track("lead_form_viewed",report.scanId);
    observer.disconnect();
  }
});
function watchForm() {
  observer.disconnect();
  if (report && profile && model) observer.observe(el("launch-interest"));
}
export function presentLaunchReport(next) {
  report=next?.status==="complete" || next?.status==="partial" ? next : null;
  el("share-report").hidden=!report;
  el("launch-interest").hidden=leadV2 || !profile || !report;
  if(leadV2) showLeadV2Report(report);
  el("share-status").textContent="";
  watchForm();
}
function readyChallenge(sitekey) {
  if(challengeRequested) return;
  challengeRequested=true;
  const unavailable=()=>{ challenge=null;el("launch-status").textContent="Verification unavailable. Try again later."; };
  void loadTurnstile().then(client=>{
    widget=client.render("#launch-verification",{sitekey,action:"maxxscan_lead",callback:value=>{challenge=value;},
      "expired-callback":()=>{challenge=null;},"error-callback":unavailable});
  }).catch(unavailable);
}
export function scanAttribution() {
  return model?{analyticsConsent:true,visitor:model.visitor,firstTouch:model.first,lastTouch:model.last}:undefined;
}

export function configureLaunch(config) {
  const locationUrl=new URL(location.href);
  if (config?.launchMode==="official" && locationUrl.protocol==="https:" && config.turnstileSiteKey) profile="official";
  else if (config?.launchMode==="local-test" && locationUrl.protocol==="http:" && locationUrl.hostname==="127.0.0.1") profile="local-test";
  if(!profile) return;
  const consent=el("allow-analytics");
  el("launch-analytics").hidden=false;
  try {
    const stored=JSON.parse(localStorage.getItem(storageKey)||"null");
    if(stored?.expires>Date.now() && typeof stored.visitor==="string") model=stored;
    else if(stored) localStorage.removeItem(storageKey);
  } catch { /* ignore unavailable storage */ }
  consent.checked=Boolean(model);
  const scanForm=document.getElementById("scan-form");
  const trackScanForm=()=>{
    if(!scanForm?.dataset.scanLeadMode || !model) return;
    const visible=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting) && model) {
        track("scan_form_viewed","visit");
        visible.disconnect();
      }
    });
    visible.observe(scanForm);
  };
  if(model) {remember();track("maxxscan_viewed","visit");trackScanForm();}
  consent.addEventListener("change",()=>{
    if (consent.checked) {
      remember();
      track("maxxscan_viewed","visit");
      trackScanForm();
      if(report) track("report_viewed",report.scanId,report.status);
      watchForm();
    } else {
      model=null;
      sent.clear();
      observer.disconnect();
      try { localStorage.removeItem(storageKey); } catch { /* unavailable storage */ }
    }
  });
  leadV2=setupLeadV2(config,profile,track,()=>model);
  if(leadV2 && report) presentLaunchReport(report);
  for(const [value,label] of Object.entries(businessTypes)) el("p2-business-type").add(new Option(label,value));
  const select=el("launch-business-type");
  for(const [value,label] of Object.entries(businessTypes)) select.add(new Option(label,value));
  select.addEventListener("change",()=>{
    if(report && select.value) track("icp_classified",report.scanId+":"+select.value,classify(select.value));
  });
  if(profile==="official") {
    el("launch-email").addEventListener("focus",()=>readyChallenge(config.turnstileSiteKey),{once:true});
    el("launch-form").addEventListener("pointerdown",()=>readyChallenge(config.turnstileSiteKey),{once:true});
  }
  if(report) presentLaunchReport(report);
}
el("share-file").addEventListener("click",async()=>{
  if(!report) return;
  const current=report;
  track("share_clicked",current.scanId);
  const status=el("share-status");
  const file=new File([JSON.stringify(current,null,2)],"maxxscan-report.json",{type:"application/json"});
  const payload={title:"MAXXSCAN report",files:[file]};
  try {
    if(!navigator.share || !navigator.canShare?.(payload)) {
      status.textContent="File sharing is unavailable in this browser. Download JSON to share it yourself.";
      return;
    }
    await navigator.share(payload);
    status.textContent="Report handed to your device’s share interface.";
    track("share_completed",current.scanId);
  } catch(error) {
    status.textContent=error?.name==="AbortError"?"Sharing cancelled.":"Sharing failed. Download JSON to share it yourself.";
  }
});
el("copy-tool-link").addEventListener("click",async()=>{
  const status=el("share-status");
  try {
    const link=new URL(location.origin);
    link.pathname=location.pathname;
    await navigator.clipboard.writeText(link.href);
    status.textContent="Tool link copied. It opens a new visitor’s scanner.";
    if(report) track("tool_link_copied",report.scanId);
  } catch {status.textContent="Could not copy the tool link. Use your browser’s address bar.";}
});
el("launch-form").addEventListener("submit",async event=>{
  event.preventDefault();
  if(!report || !profile) return;
  const data=new FormData(event.currentTarget);
  const value=name=>String(data.get(name)||"");
  const status=el("launch-status");
  const button=el("launch-submit");
  const email=value("email").trim().toLowerCase();
  const payload={email,website:value("website"),businessType:value("businessType"),waitlist:data.has("waitlist"),
    marketing:data.has("marketing"),consentVersion,challenge,analyticsConsent:Boolean(model),
    visitor:model?.visitor,firstTouch:model?.first,lastTouch:model?.last,
    scanScores:data.has("scores")?{seo:report.engines["open-seo"].score,geo:report.engines["geo-optimizer"].score}:null};
  const fingerprint=JSON.stringify([email,payload.waitlist,payload.marketing]);
  if(accepted.has(fingerprint)) {status.textContent="This request was already submitted from this tab.";return;}
  if(profile==="official" && !challenge) {status.textContent="Complete verification before submitting.";return;}
  button.disabled=true;
  status.textContent="Submitting…";
  try {
    const response=await fetch(new URL("../api/leads",import.meta.url),{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
    if(response.status!==202 || (await response.json()).status!=="accepted") {
      status.textContent=response.status===429?"Too many requests. Try again later.":"Could not save your request. Please try again.";
      return;
    }
    if(accepted.size>=64) accepted.delete(accepted.values().next().value);
    accepted.add(fingerprint);
    status.textContent=payload.waitlist?"Your request to join the waitlist was received.":"Your interest was recorded.";
  } catch {status.textContent="Could not save your request. Please try again.";}
  finally {
    button.disabled=false;
    challenge=null;
    if(widget!==null) window.turnstile.reset(widget);
  }
});
