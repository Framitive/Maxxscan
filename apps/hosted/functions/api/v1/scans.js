import {handleScan} from "../../../src/scans.mjs";
export const onRequest=(context)=>handleScan(context.request,context.env,undefined,fetch,{waitUntil:promise=>context.waitUntil(promise)});
