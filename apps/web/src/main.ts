import type { AcceptedScan, DemoFixture, Engine, EngineReport, Finding, Scale, ScanReport } from "./contract.js";
import { api, ApiError, pollScan } from "./api-client.js";
import { mountScanChallenge } from "./turnstile.js";
import { setScanLeadSession } from "./lead-v2.js";
import { configureLaunch, presentLaunchReport, scanAttribution, track } from "./launch.js";

type Scenario = "complete" | "partial" | "failed" | "empty" | "unknown";
const engines: Engine[] = ["open-seo", "geo-optimizer"];
const engineLabels = { "open-seo": "SEO Score", "geo-optimizer": "AI Search Readiness" };
const engineNames = { "open-seo": "OpenSEO", "geo-optimizer": "GEO Optimizer" };
const statusLabels: Record<string, string> = { pass: "Passed", warn: "Warning", fail: "Failed", unknown: "Unknown",
  not_applicable: "Not applicable", complete: "Complete", partial: "Partial", failed: "Failed",
  not_run: "Not run", running: "Running", queued: "Queued", timeout: "Timed out" };
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const make = <K extends keyof HTMLElementTagNameMap>(name: K, value = "", cls = "") => {
  const item = document.createElement(name);
  item.textContent = value;
  if (cls) item.className = cls;
  return item;
};
const form = element<HTMLFormElement>("scan-form");
const urlInput = element<HTMLInputElement>("url");
const submit = element<HTMLButtonElement>("submit");
const formError = element("scan-error");
const reportShell = element("report");
const reportStatus = element("scan-status");
const scenario = element<HTMLSelectElement>("scenario");
const download = element<HTMLButtonElement>("download");
const retry = element<HTMLButtonElement>("retry");
const demo = element<HTMLButtonElement>("demo");
const stop = element<HTMLButtonElement>("stop");
let activeReport: ScanReport | null = null;
let activeIsDemo = true;
let liveController: AbortController | null = null;
let liveHandle: AcceptedScan | null = null;
let lastLiveUrl = "";
let pending = false;
let lastTarget = "";
let visibleFindings: HTMLDetailsElement[] = [];
const openedFindings = new Set<string>();
let businessUrl: string | null = null;
const fixture = fetch(new URL("../demo-report.v1.json", import.meta.url)).then(async response => {
  if (!response.ok) throw Error("Sample report could not be loaded.");
  const payload = await response.json() as DemoFixture;
  if (payload.mode !== "demo" || payload.report.schemaVersion !== "1.0") throw Error("Sample report is unavailable.");
  return payload;
});
const score = (value: number | null, scale: Scale | null) => value === null ? "Not available" :
  scale ? scale.min === 0 ? `${value} / ${scale.max}` : `${value} (${scale.min}–${scale.max})` : String(value);
const human = (value: string) => statusLabels[value] ?? value.replaceAll("_", " ").replaceAll("-", " ");
const label = (key: string) => ({
  pageSpeedInsights: "PageSpeed Insights", modelCitationSamples: "Model citation sampling",
  measuredFindings: "Measured findings", unknownFindings: "Unknown findings"
}[key] ?? key.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2"));

function drawInstrument(report: ScanReport) {
  const target = element("hero-scores");
  target.replaceChildren();
  for (const id of engines) {
    const engine = report.engines[id];
    const block = make("div", "", "display-score");
    const meter = make("div", "", "meter");
    const fill = make("i");
    fill.style.width = `${engine.score ?? 0}%`;
    meter.setAttribute("aria-hidden", "true");
    meter.append(fill);
    block.append(make("small", engineLabels[id]), make("strong", String(engine.score ?? "—")), meter);
    target.append(block);
  }
}

function drawEngine(engine: EngineReport) {
  const card = make("article", "", "engine");
  card.append(make("h3", engineLabels[engine.engine]), make("div", score(engine.score, engine.scoreScale), "grade"),
    make("p", [human(engine.status), engine.grade, engineNames[engine.engine], `v${engine.engineVersion}`].filter(Boolean).join(" · "), "meta"));
  for (const error of engine.errors) card.append(make("p", error.message, "form-error"));
  const { measuredFindings: measured, unknownFindings: unknown } = engine.coverage;
  const total = measured + unknown;
  const coverage = make("div", "", "engine-coverage");
  const percentage = total ? new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(measured / total * 100) : null;
  coverage.append(make("p", `${measured} measured · ${unknown} unknown`, "meta"));
  coverage.append(make("p", percentage === null ? "Coverage unavailable" : `${percentage}% measured coverage`, "coverage-value"));
  if (total) {
    const bar = make("progress");
    bar.value = measured;
    bar.max = total;
    bar.setAttribute("aria-label", `${engineNames[engine.engine]} coverage: ${measured} of ${total} reported findings measured`);
    coverage.append(bar);
  }
  card.append(coverage);
  for (const [key, value] of Object.entries(engine.coverage.optional)) card.append(make("p", `${label(key)} · ${human(value)}`, "meta"));
  if (engine.categories.length) {
    const list = make("ul", "", "category-list");
    for (const category of engine.categories) {
      const item = make("li");
      item.append(make("span", category.title), make("span", score(category.score, category.scoreScale)));
      list.append(item);
    }
    card.append(list);
  }
  return card;
}

function drawFinding(finding: Finding) {
  const item = make("details", "", "finding");
  item.id = `finding-${finding.id}`;
  item.open = openedFindings.has(finding.id);
  item.addEventListener("toggle", () => {
    if (!item.isConnected) return;
    if (item.open) openedFindings.add(finding.id);
    else openedFindings.delete(finding.id);
  });
  const advisory = finding.title === "Engine recommendation" ? finding.recommendation : null;
  const summary = make("summary", advisory ?? finding.title);
  const id = finding.source.engine as Engine;
  summary.append(make("span", `${human(finding.status)} · ${human(finding.severity)} severity · ${engineNames[id] ?? id}`));
  item.append(summary, make("p", `Applies to ${finding.url}`));
  if (finding.recommendation && !advisory) item.append(make("p", `Engine suggestion: ${finding.recommendation}`));
  const evidence = Object.entries(finding.evidence).map(([key, value]) =>
    `${label(key)} — ${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`).join("\n");
  if (evidence) item.append(make("pre", evidence));
  item.append(make("p", `Source rule ${finding.source.ruleId} · v${finding.source.engineVersion}`));
  return item;
}

const filters = ["severity", "status", "source"] as const;
const severityOrder: Record<string, number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
const statuses = ["pass", "fail", "warn", "unknown", "not_applicable"] as const;

function allFindings(report: ScanReport | null) {
  return report ? engines.flatMap(id => report.engines[id].findings) : [];
}

function filterValue(finding: Finding, filter: typeof filters[number]) {
  return filter === "source" ? finding.source.engine : finding[filter];
}

function filterFindings() {
  const rows = allFindings(activeReport);
  const current = filters.map(id => element<HTMLSelectElement>(id).value);
  const selected = rows.filter(row => filters.every((filter, index) => !current[index] || current[index] === filterValue(row, filter)));
  const counts = { pass: 0, fail: 0, warn: 0, unknown: 0, not_applicable: 0 };
  for (const row of rows) counts[row.status]++;
  element("finding-totals").textContent = `${rows.length} total findings · ${statuses.filter(state => state !== "not_applicable" || counts[state])
    .map(state => `${counts[state]} ${human(state)}`).join(" · ")}`;
  element("finding-count").textContent = `Showing ${selected.length} of ${rows.length} findings`;
  visibleFindings = selected.map(drawFinding);
  const target = element("findings");
  target.replaceChildren(...visibleFindings);
  if (!selected.length) target.append(make("p", rows.length ? "No findings match these filters." : "No findings are available.", "findings-empty"));
  for (const action of ["expand-all", "collapse-all"]) element<HTMLButtonElement>(action).disabled = !selected.length;
}

function jumpToFinding(finding: Finding) {
  for (const filter of filters) {
    const control = element<HTMLSelectElement>(filter);
    if (control.value && control.value !== filterValue(finding, filter)) control.value = "";
  }
  openedFindings.add(finding.id);
  filterFindings();
  const details = element<HTMLDetailsElement>(`finding-${finding.id}`);
  details.querySelector("summary")?.focus({ preventScroll: true });
  details.scrollIntoView({ block: "start" });
}

function drawPriorities(report: ScanReport) {
  const actionable = allFindings(report)
    .filter(row => (row.status === "fail" || row.status === "warn") && row.recommendation?.trim())
    .sort((a, b) => (severityOrder[b.severity] ?? 0) - (severityOrder[a.severity] ?? 0) ||
      Number(b.status === "fail") - Number(a.status === "fail"))
    .slice(0, 3);
  const target = element("priority-list");
  if (!actionable.length) {
    target.replaceChildren(make("p", "No flagged findings with a specific fix.", "findings-empty"));
    return;
  }
  const list = make("ol", "", "priority-list");
  const suggestedFixes: Record<string, string> = {
    "open-seo:title": "Use a concise, descriptive page title that identifies the main topic.",
    "open-seo:meta-description": "Add a brief meta description that accurately summarizes this page.",
    "open-seo:h1": "Add a main heading that clearly describes this page’s topic.",
    "open-seo:content-length": "Add missing information readers need to understand this topic.",
    "open-seo:canonical": "Set the canonical URL to the preferred version of this page.",
    "open-seo:robots-txt": "Publish a robots.txt file that reflects which paths you want crawlers to access.",
  };
  for (const finding of actionable) {
    const item = make("li", "", "priority");
    const button = make("button", finding.title, "priority-jump");
    button.type = "button";
    button.addEventListener("click", () => jumpToFinding(finding));
    const reason = typeof finding.evidence.summary === "string" && finding.evidence.summary.trim()
      ? finding.evidence.summary : `${engineNames[finding.source.engine as Engine]} reported this check as ${human(finding.status).toLowerCase()}.`;
    const fix = suggestedFixes[finding.id] ?? `Engine suggestion: ${finding.recommendation!.trim()}`;
    item.append(make("p", `${engineNames[finding.source.engine as Engine] ?? finding.source.engine} · ${human(finding.status)}`, "priority-meta"),
      button, make("p", reason, "priority-reason"), make("p", fix, "priority-fix"));
    list.append(item);
  }
  target.replaceChildren(list);
}

function updateBusiness() {
  const link = element<HTMLAnchorElement>("business-link");
  if (businessUrl) link.href = businessUrl;
  element("business").hidden = !(businessUrl && !activeIsDemo && (activeReport?.status === "complete" || activeReport?.status === "partial"));
}

function clearReportExtras() {
  presentLaunchReport(null);
  for (const id of ["priorities", "business", "coverage-note"]) element(id).hidden = true;
  openedFindings.clear();
}

function renderReport(report: ScanReport, isDemo: boolean) {
  activeIsDemo = isDemo;
  activeReport = report;
  presentLaunchReport(isDemo ? null : report);
  if (!isDemo) {
    track(report.status === "failed" ? "scan_failed" : "scan_completed", report.scanId, report.status);
    track("report_viewed", report.scanId, report.status);
  }
  const status = report.status === "partial" ? "Partial report. One engine is unavailable." :
    report.status === "failed" ? (isDemo ? "The demo scan failed. You can retry or choose another demo scenario." : "Neither engine could complete this scan.")
    : isDemo ? "Demo scan complete." : "Scan complete.";
  element("report-url").textContent = `${report.requestedUrl}${report.resolvedUrl && report.resolvedUrl !== report.requestedUrl ? ` → ${report.resolvedUrl}` : ""}`;
  const completed = report.completedAt ? ` · ${new Date(report.completedAt).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC")}` : "";
  reportStatus.textContent = status + completed;
  element("engines").replaceChildren(...engines.map(id => drawEngine(report.engines[id])));
  element("findings-area").hidden = false;
  element("coverage-note").hidden = false;
  element("priorities").hidden = false;
  drawPriorities(report);
  updateBusiness();
  download.hidden = false;
  retry.textContent = isDemo ? "Retry demo scan" : "Try again";
  retry.hidden = isDemo ? report.status !== "failed" : report.status === "complete";
  filterFindings();
}

function scenarioReport(sample: ScanReport, mode: Scenario, url: string): ScanReport {
  const report = structuredClone(sample);
  report.requestedUrl = url;
  report.resolvedUrl = mode === "failed" ? null : url;
  report.status = mode === "partial" || mode === "failed" ? mode : "complete";
  report.errors = [];
  for (const id of engines) {
    const engine = report.engines[id];
    engine.resolvedUrl = null;
    for (const row of engine.findings) row.url = url;
    if (mode === "partial" && id === "geo-optimizer" || mode === "failed") {
      engine.status = "failed";
      engine.errors = [{ code: "demo_unavailable", message: "This demo engine is unavailable.", engine: id }];
      report.errors.push(...engine.errors);
      engine.categories = [];
      engine.findings = [];
      engine.coverage.measuredFindings = 0;
    }
    if (mode === "empty") {
      engine.findings = [];
      engine.coverage.measuredFindings = 0;
    }
    if (mode === "unknown" || engine.status === "failed") {
      engine.score = null;
      engine.scoreScale = null;
      engine.grade = null;
    }
    if (mode === "unknown") {
      for (const category of engine.categories) category.score = null;
      for (const finding of engine.findings) finding.status = "unknown";
      engine.coverage.measuredFindings = 0;
      engine.coverage.unknownFindings = engine.findings.length;
    }
  }
  return report;
}

async function openDemo(url?: string, scroll = true) {
  if (pending) return;
  pending = submit.disabled = demo.disabled = scenario.disabled = true;
  activeIsDemo = true;
  activeReport = null;
  liveHandle = null;
  element("demo-label").hidden = false;
  formError.hidden = true;
  reportShell.hidden = false;
  element("demo-controls").hidden = false;
  clearReportExtras();
  element("findings-area").hidden = download.hidden = retry.hidden = true;
  element("report-url").textContent = url ?? "";
  reportStatus.textContent = "Running demo · OpenSEO: queued · GEO Optimizer: queued";
  element("engines").replaceChildren();
  if (scroll) reportShell.scrollIntoView();
  try {
    const sample = (await fixture).report;
    lastTarget = url || sample.requestedUrl;
    reportStatus.textContent = "Running demo · OpenSEO: running · GEO Optimizer: running";
    await new Promise(resolve => setTimeout(resolve, 320));
    renderReport(scenarioReport(sample, scenario.value as Scenario, lastTarget),true);
  } catch {
    reportStatus.textContent = "The sample report could not be loaded. Reload the page and try again.";
  } finally {
    pending = demo.disabled = scenario.disabled = false;
    syncScanButton();
  }
}

function showPolling(report?: ScanReport) {
  const status = report ? human(report.status) : "Submitting URL";
  reportStatus.textContent = report
    ? `${status} · OpenSEO: ${human(report.engines["open-seo"].status)} · GEO Optimizer: ${human(report.engines["geo-optimizer"].status)}`
    : status;
  // Only terminal results have meaningful score and coverage cards.
  if (report?.status==="queued" || report?.status==="running") return;
  if (report) element("engines").replaceChildren(...engines.map(id => drawEngine(report.engines[id])));
}

function showLiveError(code: string) {
  const messages: Record<string, string> = {
    offline: "Connection unavailable. Reconnect and retry.",
    scan_not_found: "This report expired or can no longer be accessed. Start a new scan.",
    rate_limited: "Scan limit reached. Wait a minute before trying again.",
    overloaded: "The scan queue is full. Try again shortly.",
    unavailable: "The local scan service is unavailable. Try again after it restarts.",
    invalid_url: "This URL is outside the public HTTP or HTTPS address policy.",
    verification_required: "Complete the verification and try again.",
    poll_timeout: "The report is taking longer than expected. Resume checking when ready.",
    hosted_network_unverified: "The private scanner window is closed.",
  };
  reportStatus.textContent = messages[code] ?? "The scan service could not complete the request. Try again.";
  if (code === "scan_not_found") liveHandle = null;
  retry.textContent = liveHandle ? "Resume checking" : "Try again";
  retry.hidden = false;
}

const requiresScanChallenge=form.dataset.turnstileRequired==="true";
const leadMode=form.dataset.scanLeadMode;
const hostedLead=leadMode==="EMAIL_REQUIRED" || leadMode==="OPTIONAL";
const scanEmail=document.getElementById("scan-email") as HTMLInputElement;
let submission: {url:string;email:string;key:string;created:number}|undefined;
if(hostedLead) {
  element("scan-email-row").hidden=false;
  scanEmail.required=leadMode==="EMAIL_REQUIRED";
  element("scan-email-optional").hidden=scanEmail.required;
  submit.textContent="GET MY FREE REPORT";
  element("scan-verification").after(submit);
  form.addEventListener("input",()=>{submission=undefined;});
}

let scanToken: string | undefined;
let tokenTimer: ReturnType<typeof setTimeout> | undefined;
let resetScanChallenge: (()=>void) | undefined;
let verificationMessage: string | undefined;

function syncScanButton() {
  const waiting=requiresScanChallenge && !scanToken;
  submit.disabled=pending || waiting;
  retry.disabled=pending || (!liveHandle && waiting && !activeIsDemo);
}

function setScanToken(value: string | null) {
  clearTimeout(tokenTimer);
  scanToken=value || undefined;
  if(scanToken) {
    tokenTimer=setTimeout(()=>setScanToken(null),295000);
    if(formError.textContent===verificationMessage) formError.hidden=true;
  }
  syncScanButton();
}

function showScanVerificationError(code?: unknown) {
  const documentedCode=typeof code==="string" && /^\d{3,8}$/.test(code)?code:null;
  verificationMessage=documentedCode
    ? `Verification could not complete. Turnstile code ${documentedCode}.`
    : "Verification is unavailable. Refresh this page and try again.";
  formError.textContent=verificationMessage;
  formError.hidden=false;
}

syncScanButton();

async function openLive(url: string, resume=false) {
  if (pending) return;
  const existing=resume?liveHandle:null;
  const challenge=existing?undefined:scanToken;
  if(!existing && requiresScanChallenge && !challenge) return;
  if(!existing && hostedLead) {
    const email=scanEmail.value.trim().toLowerCase();
    const created=Date.now();
    if(!submission || submission.email!==email || submission.url!==url || created-submission.created>=15*60000)
      submission={url,email,key:created+"-"+crypto.randomUUID(),created};
    if(email) track("email_submitted",submission.key,undefined);
  }
  const scanSubmission=!existing && submission?{
    key:submission.key,email:submission.email || undefined,attribution:scanAttribution(),
  }:undefined;
  const controller = new AbortController();
  liveController = controller;
  pending = demo.disabled = true;
  if(!existing) {
    liveHandle=null;
    setScanToken(null);
  } else syncScanButton();
  let admitted = false;
  try {
    let handle;
    try { handle=existing ?? await api.submit(url,controller.signal,challenge,scanSubmission); }
    finally { if(!existing && requiresScanChallenge) resetScanChallenge?.(); }
    if (liveController !== controller) return;
    admitted = true;
    if(!existing && hostedLead) {
      setScanLeadSession(handle.leadSession);
      submission=undefined;
    }
    activeReport = null;
    activeIsDemo = false;
    lastLiveUrl = url;
    reportShell.hidden = false;
    element("demo-label").hidden = true;
    element("demo-controls").hidden = true;
    clearReportExtras();
    element("findings-area").hidden = download.hidden = retry.hidden = true;
    element("engines").replaceChildren();
    element("report-url").textContent = url;
    stop.hidden = false;
    liveHandle = handle;
    track("scan_started", handle.scanId, undefined);
    reportStatus.textContent = human(handle.status);
    reportShell.scrollIntoView();
    await pollScan(handle,controller.signal, report => {
      if (liveController !== controller) return;
      if (report.status==="queued" || report.status==="running") showPolling(report);
      else {
        renderReport(report,false);
        liveHandle=null;
      }
    }, () => {
      if (liveController === controller) reportStatus.textContent = "Reconnecting to the report. This scan is still available.";
    });
  } catch(error) {
    if (liveController === controller && !controller.signal.aborted) {
      if (admitted) showLiveError(error instanceof ApiError ? error.code : "service_error");
      else {
        const messages: Record<string,string>={
          verification_required:"Verification expired or was rejected. Complete the refreshed challenge and try again.",
          staging_target_not_approved:"This private test accepts example.com, example.org and example.net.",
          hosted_network_unverified:"The private scanner is unavailable. Reopen the test session and try again.",
          email_required:"Enter your work email to get the report.",
          invalid_email:"Enter a valid work email.",
          invalid_submission:"This request expired. Submit the form again.",
          submission_in_progress:"Your request is still being accepted. Wait a moment and try again.",
          lead_unavailable:"We could not save the report request. Try again.",
          overloaded:"A scan is already running. Wait for it to finish and try again.",
          budget_limit:"The private test budget has been reached.",
          rate_limited:"The private test scan limit has been reached. Try again later.",
        };
        formError.textContent=messages[error instanceof ApiError?error.code:""]
          ?? "The scan request was not accepted. Try again.";
        formError.hidden = false;
      }
    }
  } finally {
    if (liveController === controller) {
      liveController=null;
      pending=demo.disabled=false;
      stop.hidden=true;
      syncScanButton();
    }
  }
}

function stopPolling(visible: boolean) {
  if (!liveController) return;
  const controller = liveController;
  liveController = null;
  controller.abort();
  pending=demo.disabled=false;
  syncScanButton();
  stop.hidden=true;
  if (visible) {
    reportStatus.textContent = "Report checking paused.";
    retry.textContent = liveHandle ? "Resume checking" : "Start a scan";
    retry.hidden=false;
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  try {
    const url = new URL(urlInput.value.trim());
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || !url.hostname.includes(".")) throw Error();
    url.hash = "";
    urlInput.removeAttribute("aria-invalid");
    formError.hidden = true;
    if(hostedLead && !scanEmail.reportValidity()) {
      formError.textContent="Enter a valid work email.";
      formError.hidden=false;
      return;
    }
    void openLive(url.href);
  } catch {
    formError.hidden = false;
    formError.textContent = "Enter a public HTTP or HTTPS URL, such as https://example.com.";
    urlInput.setAttribute("aria-invalid", "true");
    urlInput.focus();
  }
});
demo.addEventListener("click", () => void openDemo());
element("nav-demo").addEventListener("click", event => { event.preventDefault(); void openDemo(); });
retry.addEventListener("click", () => activeIsDemo ? void openDemo(lastTarget, false) : void openLive(lastLiveUrl,!!liveHandle));
stop.addEventListener("click", () => stopPolling(true));
window.addEventListener("pagehide", () => stopPolling(false));
scenario.addEventListener("change", () => void openDemo(lastTarget, false));
for (const id of filters) element(id).addEventListener("change", filterFindings);
for (const [id, open] of [["expand-all", true], ["collapse-all", false]] as const) {
  element(id).addEventListener("click", () => {
    for (const item of visibleFindings) {
      item.open = open;
      const id = item.id.slice("finding-".length);
      if (open) openedFindings.add(id);
      else openedFindings.delete(id);
    }
  });
}
download.addEventListener("click", () => {
  if (!activeReport) return;
  const payload = activeIsDemo ? { mode:"demo", label:"DEMO / Sample report", report:activeReport } : activeReport;
  const file = new Blob([JSON.stringify(payload,null,2)], {type:"application/json"});
  const href = URL.createObjectURL(file);
  const anchor = make("a");
  anchor.href = href;
  anchor.download = activeIsDemo ? "maxxscan-demo-report.json" : "maxxscan-report.json";
  anchor.click();
  if (!activeIsDemo) track("report_downloaded", activeReport.scanId, undefined);
  setTimeout(() => URL.revokeObjectURL(href), 1000);
});
fixture.then(data => drawInstrument(data.report)).catch(() => {
  element("hero-scores").textContent = "Sample scores unavailable";
});
function distributionUrl(value: unknown) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url && url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash ? url : null;
}

void fetch(new URL("../config.json", import.meta.url), {signal:AbortSignal.timeout(9000)}).then(response => response.json()).then(config => {
  const github = distributionUrl(config.githubUrl);
  if (github?.hostname === "github.com" && /^[/][a-z0-9-]+[/]maxxscan[/]?$/i.test(github.pathname)) {
    const link = element<HTMLAnchorElement>("github");
    link.href = github.href;
    link.hidden = false;
  }
  const proposed = distributionUrl(config.businessUrl);
  if (proposed && proposed.href === distributionUrl(config.verifiedBusinessUrl)?.href) businessUrl = proposed.href;
  updateBusiness();
  if (requiresScanChallenge) {
    if (config.turnstileScan === true && typeof config.turnstileSiteKey === "string" && location.protocol === "https:") {
      void mountScanChallenge(config.turnstileSiteKey, setScanToken, showScanVerificationError)
        .then(reset=>{resetScanChallenge=reset;}).catch(()=>showScanVerificationError());
    } else showScanVerificationError();
  }
  configureLaunch(config);
}).catch(() => { if(requiresScanChallenge) showScanVerificationError(); });
