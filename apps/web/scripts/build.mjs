import { copyFile, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc"], {stdio:"inherit"});
await mkdir("dist/assets", {recursive:true});
for (const [source,destination] of [
  ["index.html","dist/index.html"], ["assets/site.css","dist/assets/site.css"],
  ["config.json","dist/config.json"], ["contracts/fixtures/demo-report.v1.json","dist/demo-report.v1.json"],
]) await copyFile(source,destination);
