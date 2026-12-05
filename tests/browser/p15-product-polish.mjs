import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const [base, output, target = "https://example.com/", mode = "default"] = process.argv.slice(2);
assert.ok(base && output);
await mkdir(output, { recursive: true });
const expectedBusiness = mode === "links" ? "https://example.com/" : null;
const expectedGithub = mode === "links" ? "https://github.com/maxxscan-test-fixture/MAXXSCAN" : null;
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  let posts = 0;
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/scans") posts++;
  });
  const configResponse = page.waitForResponse(response => response.url().endsWith("/config.json"));
  await page.goto(base);
  assert.deepEqual(await (await configResponse).json(), {
    githubUrl: expectedGithub, businessUrl: expectedBusiness, verifiedBusinessUrl: expectedBusiness,
  });
  assert.equal(await page.getByRole("link", { name: "Sample report" }).count(), 1);
  assert.equal(await page.getByRole("link", { name: "Methodology" }).count(), 1);
  assert.equal(await page.locator("#business").isVisible(), false);

  if (expectedBusiness) {
    await page.getByRole("button", { name: "View a sample report" }).click();
    await page.getByText("Demo scan complete.", { exact: false }).waitFor();
    assert.equal(await page.locator("#business").isVisible(), false);
    assert.equal(await page.locator(".priority-jump").count(), 2);
  }

  const response = page.waitForResponse(async res => {
    if (!res.ok() || !new URL(res.url()).pathname.startsWith("/api/v1/scans/")) return false;
    return (await res.json()).status === "complete";
  }, { timeout: 35000 });
  await page.locator("#url").fill(target);
  await page.locator("#url").press("Enter");
  const report = await (await response).json();
  await page.locator("#scan-status").filter({ hasText: /^Scan complete/ }).waitFor();
  assert.equal(report.requestedUrl, target);
  assert.equal(posts, 1);
  assert.equal(await page.locator("#demo-label").isVisible(), false);
  const engines = Object.values(report.engines);
  const rows = engines.flatMap(engine => engine.findings);
  assert.equal(engines.length, 2);
  for (const [index, engine] of engines.entries()) {
    assert.equal(engine.status, "complete");
    assert.equal(typeof engine.score, "number");
    const card = page.locator(".engine").nth(index);
    const measured = engine.findings.filter(row => ["pass", "warn", "fail"].includes(row.status)).length;
    const unknown = engine.findings.filter(row => row.status === "unknown").length;
    const total = measured + unknown;
    assert.deepEqual([measured, unknown], [engine.coverage.measuredFindings, engine.coverage.unknownFindings]);
    assert.ok(total > 0);
    assert.match(await card.innerText(), new RegExp(`${measured} measured · ${unknown} unknown`));
    assert.match(await card.innerText(), /Not run/);
    assert.ok((await card.innerText()).includes(engine.engineVersion));
    assert.equal(await card.locator(".grade").innerText(), `${engine.score} / 100`);
    assert.deepEqual(await card.locator("progress").evaluate(bar => [bar.value, bar.max]), [measured, total]);
    const pct = Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(100 * measured / total);
    assert.equal(await card.locator(".coverage-value").innerText(), `${pct}% measured coverage`);
  }

  const severity = ["unknown", "info", "low", "medium", "high", "critical"];
  const expected = rows.filter(row => ["fail", "warn"].includes(row.status) && row.recommendation?.trim())
    .sort((left, right) => severity.indexOf(right.severity) - severity.indexOf(left.severity) ||
      ["warn", "fail"].indexOf(right.status) - ["warn", "fail"].indexOf(left.status)).slice(0, 3);
  assert.ok(expected.length > 0);
  assert.deepEqual(await page.locator(".priority-jump").allTextContents(), expected.map(row => row.title));
  for (let index = 0; index < expected.length; index++) {
    const entry = page.locator(".priority").nth(index);
    assert.match(await entry.locator(".priority-meta").innerText(), /OpenSEO|GEO Optimizer/);
    assert.ok(await entry.locator(".priority-reason").innerText());
    assert.ok(await entry.locator(".priority-fix").innerText());
  }

  const labels = { pass: "Passed", fail: "Failed", warn: "Warning", unknown: "Unknown", not_applicable: "Not applicable" };
  const totals = await page.locator("#finding-totals").innerText();
  assert.ok(totals.startsWith(`${rows.length} total findings`));
  for (const [state, label] of Object.entries(labels)) {
    const count = rows.filter(row => row.status === state).length;
    if (count || state !== "not_applicable") assert.ok(totals.includes(`${count} ${label}`), label);
  }
  await page.locator("#source").selectOption("open-seo");
  await page.locator("#status").selectOption("pass");
  const passed = rows.filter(row => row.status === "pass" && row.source.engine === "open-seo").length;
  assert.equal(await page.locator("#finding-count").innerText(), `Showing ${passed} of ${rows.length} findings`);
  await page.getByRole("button", { name: "Expand All" }).click();
  assert.equal(await page.locator("#findings details[open]").count(), passed);
  await page.getByRole("button", { name: "Collapse All" }).click();
  assert.equal(await page.locator("#findings details[open]").count(), 0);
  await page.locator("#status").selectOption("unknown");
  await page.locator("#severity").selectOption("critical");
  await page.getByText("No findings match these filters.").waitFor();
  assert.ok(await page.getByRole("button", { name: "Expand All" }).isDisabled());
  await page.locator(".priority-jump").first().press("Enter");
  assert.deepEqual(await page.evaluate(() => [document.activeElement?.tagName, document.activeElement?.parentElement?.id]),
    ["SUMMARY", `finding-${expected[0].id}`]);
  assert.ok(await page.evaluate(() => document.activeElement?.parentElement?.open));
  await page.getByRole("button", { name: "Collapse All" }).click();
  for (const control of ["severity", "status", "source"]) await page.locator(`#${control}`).selectOption("");

  const expectedSections = ["engines", "priorities", "business", "findings-area"];
  assert.deepEqual(await page.locator(expectedSections.map(id => `#${id}`).join(",")).evaluateAll(nodes => nodes.map(node => node.id)), expectedSections);
  if (expectedBusiness) {
    await page.locator("#business").waitFor();
    assert.equal(await page.getByRole("link", { name: "GitHub" }).getAttribute("href"), expectedGithub);
    assert.equal(await page.getByRole("link", { name: "START MAXXING ↗" }).getAttribute("href"), expectedBusiness);
    assert.equal(await page.getByRole("link", { name: "START MAXXING ↗" }).count(), 1);
    assert.match(await page.locator("#business").innerText(), /STOP DIAGNOSING\.\nSTART GROWING\./);
    assert.match(await page.locator("#business").innerText(), /Find your growth problems with MAXXSCAN\. Fix them autonomously with ORGANICMAXXING BUSINESS\./);
  } else {
    assert.equal(await page.locator("#business").isVisible(), false);
    assert.equal(await page.locator("#github").isVisible(), false);
  }
  const credits = page.locator(".credits");
  assert.equal(await credits.getByRole("link").count(), 4);
  assert.match(await credits.innerText(), /OpenSEO v0\.3\.0 by Alexander Silver/);
  assert.match(await credits.innerText(), /GEO Optimizer v4\.30\.4 by Juan Camilo Auriti/);
  assert.match(await credits.innerText(), /pending approval/);
  assert.match(await page.locator(".method-note").innerText(), /do not measure search rankings, traffic, or observed AI citations/);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download JSON" }).click()]);
  const downloaded = await readFile(await download.path(), "utf8");
  assert.deepEqual(JSON.parse(downloaded), report);
  assert.doesNotMatch(downloaded, /"accessToken"/);
  await writeFile(join(output, "report.json"), downloaded);

  if (mode !== "controlled") {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.locator("#report").screenshot({ path: join(output, `real-report-${width}.png`) });
      const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      assert.deepEqual(audit.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), []);
    }
  }
  if (expectedBusiness) {
    // Verify navigation to the configured destination without relying on the host browser’s public-network proxy.
    await page.route(expectedBusiness, route => route.fulfill({
      status: 200, contentType: "text/html", body: "<title>CTA test destination</title><h1>CTA test destination</h1>",
    }));
    const destination = page.waitForURL(expectedBusiness);
    await page.getByRole("link", { name: "START MAXXING ↗" }).click();
    await destination;
    await page.getByRole("heading", { name: "CTA test destination" }).waitFor();
  } else if (mode !== "controlled") {
    await page.getByRole("button", { name: "View a sample report" }).click();
    await page.getByText("Demo scan complete.", { exact: false }).waitFor();
    await page.locator("#scenario").selectOption("unknown");
    await page.getByText("No flagged findings with a specific fix.").waitFor();
    assert.equal(await page.locator("#business").isVisible(), false);
    const zeroes = await page.locator(".coverage-value").allTextContents();
    assert.ok(zeroes.some(value => value === "0% measured coverage"));
    await page.locator("#scenario").selectOption("failed");
    await page.getByText("The demo scan failed.", { exact: false }).waitFor();
    assert.deepEqual(await page.locator(".coverage-value").allTextContents(), ["Coverage unavailable", "Coverage unavailable"]);
    assert.equal(await page.locator("#findings details").count(), 0);
    assert.equal(posts, 1);
  }
  assert.deepEqual(errors, []);
  const result = {
    time: new Date().toISOString(), mode, target, posts, engines: engines.map(e => ({ id: e.engine, score: e.score, coverage: e.coverage })),
    priorityOrder: expected.map(row => row.id), findingCounts: totals, jsonParity: true,
    ctaDestination: expectedBusiness, githubFixtureConfigured: Boolean(expectedGithub), pageErrors: errors.length,
  };
  await writeFile(join(output, "summary.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
