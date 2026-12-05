const encoder = new TextEncoder();
export function reply(status, payload) {
  return Response.json(payload,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
export function requestAllowed(request, env, local = false) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (origin !== url.origin || request.headers.get("sec-fetch-site")==="cross-site") return false;
  if (local) return url.protocol==="http:" && url.hostname==="127.0.0.1";
  return url.protocol==="https:" && (env.LAUNCH_ORIGINS || "").split(",").map(s=>s.trim()).includes(origin);
}
export async function boundedJson(request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return null;
  if (Number(request.headers.get("content-length")) > 8192 || !request.body) return null;
  const reader=request.body.getReader();
  let bytes=0;
  const chunks=[];
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      bytes+=value.byteLength;
      if (bytes>8192) { void reader.cancel().catch(()=>{}); return null; }
      chunks.push(value);
    }
    const result=new Uint8Array(bytes);
    let pos=0;
    for (const chunk of chunks) {result.set(chunk,pos);pos+=chunk.length;}
    const parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(result));
    return parsed && typeof parsed==="object" && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}
export async function rateLimit(request,env,scope,local=false) {
  const ip=local?"isolated-local":request.headers.get("CF-Connecting-IP");
  if (!ip || !env.RATE_KEY || env.RATE_KEY.length<32 || !env.LEADS_DB) throw Error("Rate limit unavailable");
  const window=Math.floor(Date.now()/600000);
  const key=await crypto.subtle.importKey("raw",encoder.encode(env.RATE_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode(window+":"+scope+":"+ip)));
  const bucket=Array.from(mac,v=>v.toString(16).padStart(2,"0")).join("");
  const global=scope+":"+window;
  const first=await env.LEADS_DB.prepare(`
    INSERT INTO launch_rate VALUES (?1,?2,1) ON CONFLICT(key) DO UPDATE SET count=count+1
    WHERE count<?3 RETURNING count`).bind(global,window,scope==="leads"?250:1000).first();
  if (!first) return false;
  const allowed=await env.LEADS_DB.prepare(`
    INSERT INTO launch_rate VALUES (?1,?2,1) ON CONFLICT(key) DO UPDATE SET count=count+1
    WHERE count<?3 RETURNING count`).bind(bucket,window,scope==="leads"?8:100).first();
  if (first.count===1) await env.LEADS_DB.prepare("DELETE FROM launch_rate WHERE window<?").bind(window-6).run();
  return Boolean(allowed);
}
export async function verifyTurnstile(token,request,env,fetcher=fetch,action="maxxscan_lead") {
  const hostname=new URL(request.url).hostname;
  const stage=hostname==="maxxscan-staging.pages.dev";
  const ray=request.headers.get("CF-Ray");
  const requestId=stage ? (/^[a-f0-9]{16}-[A-Z]{3}$/i.test(ray||"")?ray:crypto.randomUUID()) : null;
  const diagnostic={tokenPresent:typeof token==="string"&&token.length>0,status:null,codes:[],
    hostnameMatch:null,actionMatch:null,d1Receipt:"not_attempted"};
  const report=outcome=>{
    if(stage) console.info(JSON.stringify({check:"turnstile",action,outcome,requestId,...diagnostic}));
    return outcome==="accepted";
  };
  if (!env.TURNSTILE_SECRET || /^[123]x0{12,}/.test(env.TURNSTILE_SECRET)) return report("secret_unavailable");
  if (typeof token!=="string" || !token || token.length>2048) return report("missing_or_invalid_token");
  const data=new URLSearchParams({secret:env.TURNSTILE_SECRET,response:token});
  const ip=request.headers.get("CF-Connecting-IP");
  if (ip) data.set("remoteip",ip);
  let phase="siteverify_request";
  try {
    const response=await fetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify",{
      method:"POST",body:data,redirect:"manual",signal:AbortSignal.timeout(4500),
    });
    diagnostic.status=response.status;
    if (!response.ok) return report("siteverify_http");
    phase="siteverify_json";
    const result=await response.json();
    if(result.success!==true) {
      const codes=Array.isArray(result["error-codes"])
        ? result["error-codes"].filter(code=>typeof code==="string"&&/^[a-z-]{1,40}$/.test(code)).slice(0,8)
        : [];
      diagnostic.codes=codes;
      return report("siteverify_rejected");
    }
    diagnostic.actionMatch=result.action===action;
    diagnostic.hostnameMatch=result.hostname===hostname;
    if(!diagnostic.actionMatch) return report("action_mismatch");
    if(!diagnostic.hostnameMatch) return report("hostname_mismatch");
    const age=Date.now()-Date.parse(result.challenge_ts);
    if(!Number.isFinite(age)||age < -5000||age > 300000) return report("timestamp_outside_window");
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(token))),
      byte=>byte.toString(16).padStart(2,"0")).join("");
    const now=Date.now();
    phase="receipt_write";
    const db=env.LEADS_DB;
    const [,receipt]=await db.batch([
      db.prepare("DELETE FROM maxxscan_turnstile_receipts WHERE expires_at<=?1").bind(now),
      db.prepare("INSERT INTO maxxscan_turnstile_receipts(token_hash,expires_at) VALUES (?1,?2) ON CONFLICT DO NOTHING")
        .bind(hash,now+300000)
    ]);
    diagnostic.d1Receipt=receipt.meta.changes===1?"inserted":"duplicate";
    return report(diagnostic.d1Receipt==="inserted"?"accepted":"already_used");
  } catch(error) {
    const text=typeof error?.message==="string"?error.message:"";
    const category=error?.name==="TimeoutError"?"timeout":
      error?.name==="AbortError"?"aborted":
      /AbortSignal\.timeout.*function/i.test(text)?"timeout_api_unavailable":
      /redirect/i.test(text)?"redirect":
      /network|fetch|connection/i.test(text)?"network":
      error?.name==="SyntaxError"?"invalid_json":"unknown";
    if(phase==="receipt_write") diagnostic.d1Receipt="unavailable";
    return report(phase+"_"+category);
  }
}
