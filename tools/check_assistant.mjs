// check_assistant.mjs: drive the Speciate page's own assistant in headless Chrome, keyless.
// The visitor's settings point at tools/scripted_router.mjs, which plays a fixed plan, so
// this checks that the runtime offers the lab's actions, that run_evolution opens the
// page's dialog, that confirming it runs the lab, and that the answer carries the run's
// real numbers back through the tool result.
// Usage: node tools/check_assistant.mjs <page url> <chrome helpers dir> <out dir> [router port]
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ScriptedRouter } from "./scripted_router.mjs";

const [pageUrl, helpers, outDir, portArg] = process.argv.slice(2);
const routerPort = Number(portArg) || 8472;
const { ChromeLauncher } = await import(pathToFileURL(path.join(helpers, "chrome_launcher.mjs")).href);
const { CdpClient } = await import(pathToFileURL(path.join(helpers, "cdp_client.mjs")).href);
const { PageScripts } = await import(pathToFileURL(path.join(helpers, "page_scripts.mjs")).href);
mkdirSync(path.join(outDir, "profile"), { recursive: true });

const KEY = "sk-scripted-local-only";
const router = new ScriptedRouter();
await router.listen(routerPort);
const binary = ChromeLauncher.locate(null);
if (!binary) throw new Error("No Chrome found");
const chrome = new ChromeLauncher(binary, 9334, path.join(outDir, "profile"), path.join(outDir, "chrome.log"));
await chrome.start();
const problems = [];
const report = { dialogs: [] };
try {
  const client = await CdpClient.connect(9334);
  client.onEvent((msg) => {
    if (msg.method === "Runtime.exceptionThrown") problems.push(`exception: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") problems.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  });
  const { targetId } = await client.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });
  for (const m of ["Page.enable", "Runtime.enable"]) await client.send(m, {}, sessionId);
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
  const ev = (expr) => client.evaluate(sessionId, expr);
  const wait = async (expr, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr).catch(() => false)) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  };
  await client.send("Page.navigate", { url: pageUrl }, sessionId);
  report.settingsShown = await wait(`!!document.querySelector("#ns-key") && !!document.querySelector("#ns-apply")`, 15000);
  await ev(PageScripts.applySetup(KEY, `http://127.0.0.1:${routerPort}/v1`, "scripted"));
  report.keyApplied = await wait(PageScripts.keyApplied(KEY), 15000);
  report.status = await ev(`document.getElementById("assistant-status").textContent`);
  report.greeting = await ev(`document.querySelector("#ns-msgs .ns-msg.bot")?.textContent || ""`);
  await ev(PageScripts.send("Run the keyless walkthrough and tell me which checks the original network failed."));
  const end = Date.now() + 90000;
  while (Date.now() < end) {
    const open = await ev(`JSON.stringify([...document.querySelectorAll("dialog[open]")].map((d) => d.innerText))`);
    for (const text of JSON.parse(open)) {
      report.dialogs.push(text);
      // The page's dialog: its first button confirms ("Run evolution").
      await ev(`document.querySelector("dialog[open] button").click(), true`);
    }
    const last = await ev(`[...document.querySelectorAll("#ns-msgs .ns-msg.bot")].map((m) => m.textContent).join("\\n---\\n")`);
    if (/fitted variant passes|PEER_FINAL/.test(last)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  report.botMessages = await ev(`[...document.querySelectorAll("#ns-msgs .ns-msg.bot")].map((m) => m.textContent)`);
  report.labLog = await ev(`document.getElementById("log").innerText`);
  report.labResultsShown = await ev(`!document.getElementById("results").hidden`);
  report.router = router.records.map((r) => ({ offered: r.tools.filter((t) => t.startsWith("website_")), toolResults: r.toolResults, reply: r.reply }));
  const { data } = await client.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sessionId);
  writeFileSync(path.join(outDir, "assistant.png"), Buffer.from(data, "base64"));
  client.close?.();
} finally {
  await chrome.stop?.();
  await router.close();
}
report.problems = problems;
writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
