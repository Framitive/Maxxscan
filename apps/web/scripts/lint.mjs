import { readFile } from "node:fs/promises";
const html = await readFile(new URL("../index.html",import.meta.url), "utf8");
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(result => result[1]);
if (new Set(ids).size !== ids.length) throw Error("Duplicate HTML id");
for(const match of html.matchAll(/\b(?:for|aria-labelledby|aria-describedby)="([^"]+)"/g)) {
  for(const id of match[1].split(/\s+/)) if(!ids.includes(id)) throw Error(`Missing HTML reference: ${id}`);
}
const demo = JSON.parse(await readFile(new URL("../contracts/fixtures/demo-report.v1.json", import.meta.url),"utf8"));
if(demo.mode!=="demo" || demo.report.schemaVersion!=="1.0" || !demo.label.includes("DEMO")) throw Error("Unlabeled or incompatible demo");
