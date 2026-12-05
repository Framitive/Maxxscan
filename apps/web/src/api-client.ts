import type { AcceptedScan, DiagnosticClient, ScanReport } from "./contract.js";

export class ApiError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

async function json<T>(path: string, init: RequestInit, cancellation?: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(9000);
  const signal = cancellation ? AbortSignal.any([deadline,cancellation]) : deadline;
  let response: Response;
  try {
    response=await fetch(path, {...init, signal, cache:"no-store", credentials:"same-origin", redirect:"error"});
  } catch {
    if(cancellation?.aborted) throw cancellation.reason;
    throw new ApiError("offline","The scan service could not be reached.");
  }
  const content=await response.json().catch(()=>null);
  if(!response.ok) {
    const code=content?.error?.code ?? (response.status>=500 && init.method!=="POST"
      ? "report_temporarily_unavailable" : response.status===503 ? "unavailable" : "service_error");
    throw new ApiError(code,"The scan service could not complete the request.");
  }
  if(!content) throw new ApiError("service_error","The scan service returned an unreadable response.");
  return content as T;
}

export const api: DiagnosticClient = {
  submit(url,signal,challenge,submission) {
    return json<AcceptedScan>(new URL("../api/v1/scans",import.meta.url).href,{
      method:"POST",headers:{"Content-Type":"application/json",...(challenge?{"X-Maxxscan-Turnstile":challenge}:{}),
        ...(submission?{"Idempotency-Key":submission.key}:{})},
      body:JSON.stringify({url,email:submission?.email,attribution:submission?.attribution}),
    },signal);
  },
  report(scanId, accessToken, signal) {
    return json<ScanReport>(new URL(`../api/v1/scans/${encodeURIComponent(scanId)}`,import.meta.url).href,{
      headers:{Authorization:`Bearer ${accessToken}`},
    },signal);
  }
};

const TERMINAL = new Set(["complete","partial","failed"]);

function delay(milliseconds: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);reject(signal.reason);};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},milliseconds);
    signal.addEventListener("abort",abort,{once:true});
  });
}

export async function pollScan(scan: AcceptedScan, signal: AbortSignal, onReport: (r: ScanReport)=>void, onRetry:()=>void) {
  // The hosted job owns a 180s deadline and a 5s terminal-state grace period.
  const maxWait = performance.now()+200000;
  let interval=350;
  while(performance.now()<maxWait) {
    try {
      const report=await api.report(scan.scanId,scan.accessToken,signal);
      if(report.scanId!==scan.scanId || report.schemaVersion!=="1.0") throw new ApiError("service_error","Wrong report version.");
      signal.throwIfAborted();
      onReport(report);
      if(TERMINAL.has(report.status)) return;
    } catch(error) {
      if(!(error instanceof ApiError) || !["offline","report_temporarily_unavailable"].includes(error.code)) throw error;
      onRetry();
    }
    await delay(Math.max(0,Math.min(interval,maxWait-performance.now())),signal);
    interval=Math.min(Math.round(interval*1.4),2500);
  }
  throw new ApiError("poll_timeout","The report is taking longer than expected.");
}
