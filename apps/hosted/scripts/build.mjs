import {cp,mkdir,readFile,writeFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const web=new URL("../../web/",import.meta.url);
const out=new URL("../dist/",import.meta.url);
const sitekey=process.env.MAXXSCAN_TURNSTILE_SITEKEY;
const publicUrl=process.env.MAXXSCAN_PUBLIC_URL;
if(publicUrl && !["https://framitive.com/maxxscan","https://www.framitive.com/maxxscan/"].includes(publicUrl)) throw Error("Invalid canonical MAXXSCAN URL");
const preScanLeadMode=process.env.MAXXSCAN_PRE_SCAN_LEAD_MODE ?? "EMAIL_REQUIRED";
if(!["OPTIONAL","EMAIL_REQUIRED"].includes(preScanLeadMode)) throw Error("Invalid hosted scan lead mode");
if(/^[123]x0{12,}/.test(sitekey || "") || typeof sitekey!=="string" || !/^[\w-]{16,128}$/.test(sitekey)) throw Error("Set the approved Turnstile public sitekey");
execFileSync(process.execPath,["scripts/build.mjs"],{cwd:fileURLToPath(web),stdio:"inherit"});
await mkdir(out,{recursive:true});
await cp(new URL("dist/",web),out,{recursive:true});
const index=new URL("index.html",out);
let html=(await readFile(index,"utf8")).replace('<form id="scan-form"', `<form id="scan-form" data-turnstile-required="true" data-scan-lead-mode="${preScanLeadMode}"`);
if(publicUrl) html=html.replace("</head>",`<link rel="canonical" href="${publicUrl}">
</head>`);
await writeFile(index,html);
const config=JSON.parse(await readFile(new URL("config.json",out),"utf8"));
await writeFile(new URL("config.json",out),JSON.stringify({...config,launchMode:"official",turnstileScan:true,turnstileSiteKey:sitekey,leadCaptureVersion:2,preScanLeadMode})+"\n");
await writeFile(new URL("_headers",out),`/*
  Content-Security-Policy: default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self'; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
/config.json
  Cache-Control: no-store
`);
