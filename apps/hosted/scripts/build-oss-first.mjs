import {mkdir, writeFile, copyFile} from "node:fs/promises";
import {resolve, join} from "node:path";

const destination=process.argv[2];
if(!destination)throw new Error("Provide a new output directory.");
const approvedRepository=process.env.MAXXSCAN_OSS_REPOSITORY_URL || "";
const approvedRelease=process.env.MAXXSCAN_OSS_RELEASE_URL || "";
const pathPattern=/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+\/?$/;
if(approvedRepository && (!pathPattern.test(approvedRepository) || new URL(approvedRepository).href!==approvedRepository)) {
  throw new Error("Repository URL must name one HTTPS GitHub repository.");
}
const repository=approvedRepository.replace(/\/$/,"");
if(approvedRelease && (!repository || !approvedRelease.startsWith(repository+"/releases/tag/") ||
  !/^[A-Za-z0-9_.-]+$/.test(approvedRelease.slice((repository+"/releases/tag/").length)) ||
  new URL(approvedRelease).href!==approvedRelease)) {
  throw new Error("Release URL must be a tag page within the configured repository.");
}
const links=[
  repository&&`<a class="secondary" href="${repository}">View repository <span aria-hidden="true">↗</span></a>`,
  approvedRelease&&`<a class="primary" href="${approvedRelease}">Get the release <span aria-hidden="true">↗</span></a>`
].filter(Boolean).reverse().join("\n");
const root=resolve(destination);
await mkdir(root);
const head=`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MAXXSCAN | Self-hosted website diagnostics</title>
  <link href="/styles.css" rel="stylesheet">
</head>`;
await writeFile(join(root,"index.html"),`${head}
<body>
  <main>
    <div class="wordmark">MAXXSCAN<span>.</span></div>
    <h1>Website diagnostics you can self-host.</h1>
    <p class="intro">Run OpenSEO and GEO Optimizer in one local tool. Inspect each engine’s findings and export the report as JSON.</p>
    <p class="status">Online scanning is not available.</p>
    ${links ? `<nav aria-label="Release links">${links}</nav>` : ""}
    <section aria-labelledby="self-host">
      <h2 id="self-host">Run locally</h2>
      <p>From the extracted release source, start the Docker Compose stack and open <code>127.0.0.1:4307</code>.</p>
      <pre><code>docker compose up --build --wait</code></pre>
    </section>
    <footer>Integrated and maintained by ORGANICMAXXING.</footer>
  </main>
</body>
</html>
`);
await writeFile(join(root,"404.html"),`${head}
<body><main><h1>Page unavailable</h1><p>This path is unavailable in the static edition.</p><p><a href="/">Return to MAXXSCAN</a></p></main></body>
</html>
`);
await copyFile(new URL("../static/oss-first.css",import.meta.url),join(root,"styles.css"));
await writeFile(join(root,"_headers"),`/*
  Content-Security-Policy: default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
`);
