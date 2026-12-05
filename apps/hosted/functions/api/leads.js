import { handleLead } from "../../src/leads.mjs";
import { handleLeadV2 } from "../../src/lead-v2.mjs";
export const onRequest = ({request,env,waitUntil}) =>
  (env.LEAD_CAPTURE_V2==="1"?handleLeadV2:handleLead)(request,env,{waitUntil});
