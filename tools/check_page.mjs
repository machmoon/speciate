// check_page.mjs: load the lab page in headless Chrome (local only, no real network),
// run the keyless walkthrough, and report errors, results and a screenshot.
// Usage: node tools/check_page.mjs <page url> <chrome helpers dir> <out dir>
// The helpers are the agentic-web repo's tests/linking/chrome (launcher + CDP client).
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [pageUrl, helpers, outDir] = process.argv.slice(2);
const { ChromeLauncher: LocalOnly } = await import(pathToFileURL(path.join(helpers, "chrome_launcher.mjs")).href);
// ALLOW_HOST=machmoon.github.io checks the hosted site: Chrome may reach that one host (and
// loopback, for the scripted router); every other host still resolves to nothing.
const allow = process.env.ALLOW_HOST;
class ChromeLauncher extends LocalOnly {
  flags() {
    const f = super.flags();
    if (!allow) return f;
    return f.filter((x) => !x.startsWith("--proxy-server")).map((x) => (x.startsWith("--host-resolver-rules")
      ? `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${allow}, EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE ::1`
      : x));
  }
}
const { CdpClient } = await import(pathToFileURL(path.join(helpers, "cdp_client.mjs")).href);
mkdirSync(path.join(outDir, "profile"), { recursive: true });

const binary = ChromeLauncher.locate(null);
if (!binary) throw new Error("No Chrome found");
const port = 9333;
const chrome = new ChromeLauncher(binary, port, path.join(outDir, "profile"), path.join(outDir, "chrome.log"));
await chrome.start();
const problems = [];
let report = {};
try {
  const client = await CdpClient.connect(port);
  client.onEvent((msg) => {
    if (msg.method === "Runtime.exceptionThrown") problems.push(`exception: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
    if (msg.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(msg.params.type)) problems.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") problems.push(`log: ${msg.params.entry.text} ${msg.params.entry.url || ""}`);
  });
  const { targetId } = await client.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });
  for (const m of ["Page.enable", "Runtime.enable", "Log.enable"]) await client.send(m, {}, sessionId);
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await client.send("Page.navigate", { url: pageUrl }, sessionId);
  const wait = async (expr, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await client.evaluate(sessionId, expr).catch(() => false)) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  };
  report.booted = await wait(`document.getElementById("suite-status")?.textContent.includes("tests")`, 10000);
  report.suiteStatus = await client.evaluate(sessionId, `document.getElementById("suite-status").textContent`);
  // The page's own assistant: it boots, and the runtime registers the lab's site actions.
  report.assistantSettled = await wait(`!/Connecting/.test(document.getElementById("assistant-status").textContent)`, 15000);
  report.assistantStatus = await client.evaluate(sessionId, `document.getElementById("assistant-status").textContent`);
  report.assistantChatMounted = await client.evaluate(sessionId, `Boolean(document.querySelector("#ns-msgs"))`);
  // Module URLs are absolute: a console import() has no module base. Results come back
  // as JSON text, which CDP returns by value.
  const probe = async (body) => {
    try {
      return JSON.parse(await client.evaluate(sessionId, `await (async () => { const here = new URL("./", document.URL).href; ${body} })()`));
    } catch (err) {
      return `probe failed: ${err.message}`;
    }
  };
  report.assistantActions = await probe(`const m = await import(here + "site.js"); const e = m.AssistantMount.engine;
    if (!e) return JSON.stringify(null);
    const top = e.top || {};
    return JSON.stringify({ base: top.base, network: top.network && top.network.name, issues: e.actions.discoveryIssues,
      names: top.network ? e.actions.catalog({ base: top.base, network: top.network.name }).map((a) => a.name + ":" + a.effect) : [] });`);
  report.dialogDetails = await probe(`const m = await import(here + "site.js"); return JSON.stringify(m.AssistantMount.reviewDetails("run_evolution", {}));`);
  report.registryRead = await probe(`const m = await import(here + "site-actions.js"); const got = [];
    m.registerActions({ register: (d) => got.push(d) });
    const r = await got.find((d) => d.name === "get_fitness_registry").execute({ model: "weak" });
    return JSON.stringify({ ok: r.ok, entries: r.entries.length });`);
  const shot = async (name) => {
    const { data } = await client.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sessionId);
    writeFileSync(path.join(outDir, name), Buffer.from(data, "base64"));
  };
  await shot("before.png");
  await client.evaluate(sessionId, `document.getElementById("run").click(), true`);
  report.finished = await wait(`/Done:|Run failed/.test(document.getElementById("log").textContent)`, 30000);
  report.log = await client.evaluate(sessionId, `document.getElementById("log").innerText`);
  report.resultsShown = await client.evaluate(sessionId, `!document.getElementById("results").hidden`);
  report.testRows = await client.evaluate(sessionId, `document.querySelectorAll("#tests tr").length`);
  report.chartDots = await client.evaluate(sessionId, `document.querySelectorAll("#chart circle").length`);
  report.diffAdds = await client.evaluate(sessionId, `[...document.querySelectorAll("#diff .add")].map(e => e.textContent.trim())`);
  report.exportOk = await client.evaluate(sessionId, `(() => { try { return JSON.parse(document.getElementById("export").value).speciated.variants.length === 1; } catch { return false; } })()`);
  await shot("after.png");
  client.close();
} finally {
  await chrome.stop();
}
report.problems = problems;
writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
