let loading;
export function loadTurnstile() {
  if(window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    const fail=()=>{clearTimeout(timeout);script.remove();reject(Error("Verification unavailable"));};
    const timeout=setTimeout(fail,12000);
    script.onload=()=>{
      clearTimeout(timeout);
      if(window.turnstile) resolve(window.turnstile);
      else fail();
    };
    script.onerror=fail;
    document.head.append(script);
  }).catch(error=>{loading=undefined;throw error;});
  return loading;
}
export async function mountScanChallenge(sitekey,onToken,onError) {
  const client=await loadTurnstile();
  const holder=document.getElementById("scan-verification");
  holder.hidden=false;
  const id=client.render(holder,{
    sitekey,action:"maxxscan_scan",appearance:"always",execution:"render",
    "refresh-expired":"auto","refresh-timeout":"auto",
    callback:value=>onToken(value),
    "expired-callback":()=>onToken(null),
    "timeout-callback":()=>onToken(null),
    "error-callback":code=>{
      onToken(null);
      onError(code);
    }
  });
  return ()=>client.reset(id);
}
