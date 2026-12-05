import {handleScan} from "../../../../src/scans.mjs";
export const onRequest=({request,env,params})=>handleScan(request,env,params.id);
