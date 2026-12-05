import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const assets = new Map([
  ["/",["index.html","text/html"]], ["/index.html",["index.html","text/html"]],
  ["/assets/site.css",["assets/site.css","text/css"]], ["/assets/main.js",["assets/main.js","text/javascript"]],
  ["/assets/contract.js",["assets/contract.js","text/javascript"]], ["/assets/api-client.js",["assets/api-client.js","text/javascript"]],
  ["/assets/launch.js",["assets/launch.js","text/javascript"]], ["/assets/launch-model.js",["assets/launch-model.js","text/javascript"]],
  ["/assets/turnstile.js",["assets/turnstile.js","text/javascript"]],
  ["/assets/lead-v2.js",["assets/lead-v2.js","text/javascript"]],
  ["/demo-report.v1.json",["demo-report.v1.json","application/json"]],
]);
const port = Number(process.env.MAXXSCAN_WEB_PORT || 4307);
const bind = process.env.MAXXSCAN_WEB_BIND || "127.0.0.1";
if(!["127.0.0.1","0.0.0.0"].includes(bind))throw Error("Unsupported MAXXSCAN listener address");
const hostPort = Number(process.env.MAXXSCAN_HOST_PORT || port);
if (!Number.isInteger(hostPort) || hostPort < 1 || hostPort > 65535) throw Error("Invalid loopback host port");
const localHosts = new Set([port, hostPort].flatMap(value => [`localhost:${value}`, `127.0.0.1:${value}`]));
const distributionConfig = await readFile(new URL("../dist/config.json", import.meta.url), "utf8")
  .then(JSON.parse).catch(() => ({}));
function distributionUrl(variable, key) {
  const value = process.env[variable] ?? distributionConfig[key];
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url && url.protocol === "https:" && !url.username && !url.password && !url.port && !url.search && !url.hash ? url.href : null;
}
const repository = distributionUrl("MAXXSCAN_GITHUB_URL", "githubUrl");
const githubUrl = repository && /^https:\/\/github\.com\/[a-z0-9-]+\/maxxscan\/?$/i.test(repository) ? repository : null;
const candidateBusinessUrl = distributionUrl("MAXXSCAN_BUSINESS_URL", "businessUrl");
const verifiedBusinessUrl = distributionUrl("MAXXSCAN_VERIFIED_BUSINESS_URL", "verifiedBusinessUrl");
const businessUrl = candidateBusinessUrl === verifiedBusinessUrl ? candidateBusinessUrl : null;
const securityHeaders = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const apiOrigin = new URL(process.env.MAXXSCAN_API_ORIGIN || "http://127.0.0.1:8400");
if(apiOrigin.protocol!=="http:" || apiOrigin.hostname!=="127.0.0.1" || !apiOrigin.port ||
   apiOrigin.pathname!=="/" || apiOrigin.username || apiOrigin.password || apiOrigin.search || apiOrigin.hash) {
  throw Error("MAXXSCAN_API_ORIGIN must be a loopback HTTP origin with a port");
}

function apiError(res,status,code,message) {
  res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
  res.end(JSON.stringify({error:{code,message,engine:null}}));
}

async function proxy(req,res,path) {
  const headers={};
  if(req.method==="GET" && req.headers.authorization) headers.Authorization=req.headers.authorization;
  let body;
  if(req.method==="POST"){
    const chunks=[];
    let size=0;
    for await(const chunk of req){
      size+=chunk.length;
      if(size>8192) {apiError(res,413,"invalid_request","The URL request exceeds the size limit.");return;}
      chunks.push(chunk);
    }
    body=Buffer.concat(chunks);
    headers["Content-Type"]=req.headers["content-type"] || "application/json";
  }
  const controller=new AbortController();
  res.once("close",()=>{if(!res.writableEnded)controller.abort();});
  try {
    const result=await fetch(new URL(path,apiOrigin),{
      method:req.method,headers,body,redirect:"error",
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]),
    });
    const payload=Buffer.from(await result.arrayBuffer());
    res.writeHead(result.status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
    res.end(payload);
  } catch {
    if(!res.destroyed)apiError(res,503,"unavailable","The local scan service is unavailable.");
  }
}

const server=createServer(async (req,res) => {
  for(const [key,value] of Object.entries(securityHeaders))res.setHeader(key,value);
  const host=req.headers.host;
  if(!localHosts.has(host)){apiError(res,400,"invalid_host","Use the configured local site address.");return;}
  if((req.headers.origin && req.headers.origin!==`http://${host}`) || req.headers["sec-fetch-site"]==="cross-site"){
    apiError(res,403,"wrong_origin","Send scan requests from the local site.");return;
  }
  let path;
  try {path=new URL(req.url,"http://localhost").pathname;} catch {res.writeHead(400).end();return;}
  if(req.method==="POST" && path==="/api/v1/scans" ||
     req.method==="GET" && /^\/api\/v1\/scans\/[a-zA-Z0-9_-]{1,64}$/.test(path)){
    try { await proxy(req,res,path); }
    catch { if(!res.destroyed && !res.headersSent) apiError(res,400,"invalid_request","The request ended before it could be read."); }
    return;
  }
  if (req.method === "GET" && path === "/config.json") {
    res.writeHead(200, {"Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store"});
    res.end(JSON.stringify({ githubUrl, businessUrl, verifiedBusinessUrl: businessUrl }));
    return;
  }
  const asset = req.method === "GET" && assets.get(path);
  if (!asset) {res.writeHead(404).end(); return;}
  try {
    const content = await readFile(new URL("../dist/" + asset[0],import.meta.url));
    res.writeHead(200,{"Content-Type":asset[1] + "; charset=utf-8","X-Content-Type-Options":"nosniff"}).end(content);
  } catch {res.writeHead(404).end();}
});
server.headersTimeout=10000;
server.requestTimeout=12000;
server.keepAliveTimeout=5000;
server.listen(port,bind,() => process.stdout.write(`Local http://127.0.0.1:${port}/\n`));
