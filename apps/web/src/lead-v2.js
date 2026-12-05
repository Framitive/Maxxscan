import {loadTurnstile} from "./turnstile.js";

let settings=null, current=null, token=null, trustedScanSession=false, event=()=>{}, attribution=()=>null;
const el=id=>document.getElementById(id);
const widgets=new Map();
const knownFixes={
 "geo-optimizer:robots_txt":"Review robots.txt access rules for the intended crawlers.",
 "geo-optimizer:schema_jsonld":"Add truthful structured data where it describes the page.",
 "geo-optimizer:meta_tags":"Check that the page has descriptive and accurate metadata.",
 "geo-optimizer:llms_txt":"Review the engine’s llms.txt finding and decide whether the file suits your use case.",
};
const severity={critical:4,high:3,medium:2,low:1,info:0};
export function actionPlan(report) {
  const out=[];
  for(const engine of Object.values(report?.engines ?? {})) {
    const rows=engine.findings.filter(f=>["fail","warn"].includes(f.status) && (f.recommendation?.trim() || knownFixes[f.id]));
    rows.sort((a,b)=>(severity[b.severity]??-1)-(severity[a.severity]??-1) || Number(b.status==="fail")-Number(a.status==="fail"));
    for(const finding of rows.slice(0,2)){
      const category=finding.category ?? "";
      const effort=["content","onpage","meta","meta_tags"].includes(category)?"Low":"Moderate";
      out.push({id:finding.id,title:finding.title,priority:finding.severity,engine:finding.source.engine,
        fix:knownFixes[finding.id] ?? finding.recommendation,effort});
    }
  }
  return out.sort((a,b)=>(severity[b.priority]??-1)-(severity[a.priority]??-1));
}
async function prepareWidget(stage) {
  if(settings?.mode!=="official" || trustedScanSession || widgets.has(stage)) return;
  const state={token:null,id:null};widgets.set(stage,state);
  try {
    const client=await loadTurnstile();
    state.id=client.render("#p2-check-"+stage,{sitekey:settings.sitekey,action:"maxxscan_lead",
      callback:value=>{state.token=value;},
      "expired-callback":()=>{state.token=null;},
      "error-callback":()=>{state.token=null;}});
  } catch {widgets.delete(stage);el("p2-status-"+stage).textContent="Verification unavailable. The report remains available.";}
}
export function setupLeadV2(config,mode,track,getAttribution) {
  if(config.leadCaptureVersion!==2 || !mode) return false;
  settings={mode,sitekey:config.turnstileSiteKey};
  event=track;attribution=getAttribution;
  const area=el("p2-post");
  const seen=new IntersectionObserver(entries=>{
    if(current && entries.some(entry=>entry.isIntersecting)) event("post_scan_benefits_viewed",current.scanId);
  });
  seen.observe(area);
  area.addEventListener("focusin",()=>void prepareWidget("post"));
  area.addEventListener("pointerdown",()=>void prepareWidget("post"));
  return true;
}
export function setScanLeadSession(session) {
  token=session || null;
  trustedScanSession=Boolean(session);
  el("p2-email-post-row").hidden=Boolean(token);
  el("p2-check-post").hidden=Boolean(token);
  el("p2-cancel").hidden=!token;
}
export function showLeadV2Report(report) {
  current=report?.status==="complete" || report?.status==="partial" ? report : null;
  const area=el("p2-post");
  area.hidden=!settings || !current;
  el("p2-plan").hidden=true;
  el("p2-status-post").textContent="";
}
async function save(stage,cancel=false) {
  if(!settings) return;
  const status=el("p2-status-"+stage);
  const address=el("p2-email-"+stage);
  if(!token && (!address.value.trim() || !address.checkValidity())){
    status.textContent="Enter a valid work email, or continue without saving.";
    address.focus();return;
  }
  let scanned;
  try {
    scanned=new URL(stage==="pre"?el("url").value:current?.requestedUrl);
    if(!["https:","http:"].includes(scanned.protocol) || scanned.username || scanned.password) throw Error();
  } catch {status.textContent="Enter a public website URL first.";return;}
  const check=widgets.get(stage);
  if(settings.mode==="official" && !trustedScanSession && !check?.token) {
    await prepareWidget(stage);status.textContent="Complete verification, or continue scanning without saving.";return;
  }
  const benefitControls=[...el("p2-post").querySelectorAll("[data-benefit]")];
  const benefits=stage==="post"&&!cancel?benefitControls.filter(x=>x.checked).map(x=>x.value):[];
  if(stage==="post" && !cancel && !benefits.length && !el("p2-marketing-post").checked){status.textContent="Choose an item to request.";return;}
  const attr=attribution();
  const body={captureStage:stage==="pre"?"PRE_SCAN":"POST_SCAN",email:token?undefined:address.value,website:scanned.origin,
    businessType:stage==="post"?el("p2-business-type").value:undefined,
    benefits,marketing:!cancel && el("p2-marketing-"+stage).checked,rescanConsent:benefits.includes("rescan_alert"),
    cancelRescan:cancel,consentVersion:"launch-zero-v1",challenge:check?.token,
    analyticsConsent:Boolean(attr),visitor:attr?.visitor,firstTouch:attr?.first,lastTouch:attr?.last,
    scanId:stage==="post"?current?.scanId:undefined};
  const control=el(cancel?"p2-cancel":"p2-save-"+stage);control.disabled=true;
  if(stage==="pre") event("pre_scan_lead_submitted",scanned.origin);
  try {
    const response=await fetch(new URL("../api/leads",import.meta.url),{method:"POST",headers:{"Content-Type":"application/json",
      ...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
    if(token && response.status===403) setScanLeadSession(null);
    const payload=await response.json();
    if(response.status!==202 || payload.status!=="accepted") throw Error();
    if(!token) {
      token=payload.session;
      el("p2-email-post-row").hidden=true;
      el("p2-cancel").hidden=false;
    }
    status.textContent=cancel?"Cancellation request received.":stage==="pre"?"Request received. You can start the scan without email.":"Request received. Monitoring and discounts are pending.";
  } catch {status.textContent="Could not save this request. The full scanner and report remain available.";}
  finally {
    control.disabled=false;
    if(check?.id!=null){check.token=null;window.turnstile.reset(check.id);}
  }
}
el("p2-save-post").addEventListener("click",()=>void save("post"));
el("p2-cancel").addEventListener("click",()=>void save("post",true));
el("p2-post").addEventListener("change",e=>{
  if (current && e.target.matches?.("[data-benefit]") && e.target.checked) event("benefit_selected",current.scanId+":"+e.target.value);
});
el("p2-show-plan").addEventListener("click",()=>{
  if(!current) return;
  event("action_plan_requested",current.scanId);
  const plan=actionPlan(current);
  const list=el("p2-plan");
  list.replaceChildren();
  for(const item of plan){
    const row=document.createElement("li");
    row.textContent=item.title+" · "+item.engine+" · priority "+(item.priority==="unknown"?"not rated":item.priority)+" · estimated effort "+item.effort+". "+item.fix;
    list.append(row);
  }
  if(!plan.length){const row=document.createElement("li");row.textContent="No measured findings with an actionable recommendation.";list.append(row);}
  list.hidden=false;
  event("action_plan_delivered",current.scanId);
});
