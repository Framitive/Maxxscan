const STAGING="maxxscan-staging.pages.dev";
const cache={"Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"};

async function accepted(request,configuration){
  const token=request.headers.get("X-Maxxscan-Staging-Key")||"";
  if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!/^([a-f0-9]{64})$/.test(configuration||""))return false;
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)));
  let mismatch=0;
  for(let i=0;i<bytes.length;i++)mismatch|=bytes[i]^Number.parseInt(configuration.slice(i*2,i*2+2),16);
  return mismatch===0;
}

export async function onRequest(context){
  const host=new URL(context.request.url).hostname;
  const isStaging=host===STAGING||host.endsWith("."+STAGING);
  if(!isStaging&&!context.env.STAGING_ACCESS_SHA256)return context.next();
  if(!isStaging||!await accepted(context.request,context.env.STAGING_ACCESS_SHA256))
    return new Response("Private staging access required.",{status:403,headers:cache});
  const upstream=await context.next();
  const headers=new Headers(upstream.headers);
  for(const [name,value] of Object.entries(cache))headers.set(name,value);
  return new Response(upstream.body,{status:upstream.status,statusText:upstream.statusText,headers});
}
