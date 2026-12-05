export const businessTypes = Object.freeze({
  b2b_saas:"B2B SaaS", marketing_agency:"Marketing Agency", high_ticket_services:"High-Ticket Services",
  venture_capital:"Venture Capital", private_equity:"Private Equity", other:"Other",
});
export const consentVersion = "launch-zero-v1";
export const events = [
  "maxxscan_viewed","scan_started","scan_completed","scan_failed","report_viewed","report_downloaded",
  "share_clicked","share_completed","lead_form_viewed","lead_captured","waitlist_joined","icp_classified",
];
export function classify(type) {
  if (!Object.hasOwn(businessTypes, type)) return "UNKNOWN";
  return type === "other" ? "NON_ICP" : "CONFIRMED_ICP";
}
export const utmKeys = ["utm_source","utm_medium","utm_campaign","utm_content","utm_term"];
export function safeCampaign(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(value) && !/\b(?:gh[pousr]_|sk-|pat-)/i.test(value) ? value : null;
}
export function cleanTouch(input) {
  if (!input || typeof input !== "object") return null;
  const out = {};
  for (const key of utmKeys) {
    const safe = safeCampaign(input[key]);
    if (safe) out[key] = safe;
  }
  const ref = typeof input.referrer === "string" && URL.parse(input.referrer);
  if (ref && ["https:","http:"].includes(ref.protocol) && !ref.username && !ref.password && ref.hostname.includes(".")) out.referrer = ref.origin;
  if (["/","/maxxscan","/maxxscan/"].includes(input.landingPage)) out.landingPage = input.landingPage;
  return out;
}
