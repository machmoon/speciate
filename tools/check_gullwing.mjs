// check_gullwing.mjs: the before/after on one site, in headless Chrome, keyless.
// The Gullwing demo site publishes a variant fitted to "weak-model". The router answers
// as the scripted weak model whatever model id the visitor picks, so the only difference
// between the two runs is which network pick-variant.js loads:
//   model "weak-model"  → the fitted variant (sha256 checked)
//   model "other-model" → no variant for it, so the original
// Usage: node tools/check_gullwing.mjs <gullwing url> <chrome helpers dir> <out dir> [router port]
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ScriptedRouter } from "./scripted_router.mjs";
import { weakModel } from "../demo/gullwing.mjs";

const [pageUrl, helpers, outDir, portArg] = process.argv.slice(2);
const routerPort = Number(portArg) || 8474;
const { ChromeLauncher: LocalOnly } = await import(pathToFileURL(path.join(helpers, "chrome_launcher.mjs")).href);
// ALLOW_HOST lets Chrome reach one hosted site (and loopback); every other host resolves to nothing.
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
const { PageScripts } = await import(pathToFileURL(path.join(helpers, "page_scripts.mjs")).href);
const KEY = "sk-scripted-local-only";
const QUERIES = ["How much is the ferry on Saturday?", "Please book 2 seats on Saturday's ferry.", "Can I take my car across on Saturday?"];

async function visit(model, cdpPort) {
  const dir = path.join(outDir, model);
  mkdirSync(path.join(dir, "profile"), { recursive: true });
  const router = new ScriptedRouter(weakModel);
  await router.listen(routerPort);
  const chrome = new ChromeLauncher(ChromeLauncher.locate(null), cdpPort, path.join(dir, "profile"), path.join(dir, "chrome.log"));
  await chrome.start();
  const report = { model, dialogs: [], problems: [] };
  try {
    const client = await CdpClient.connect(cdpPort);
    client.onEvent((msg) => {
      if (msg.method === "Runtime.exceptionThrown") report.problems.push(`exception: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") report.problems.push(`console.error: ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
    });
    const { targetId } = await client.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });
    for (const m of ["Page.enable", "Runtime.enable"]) await client.send(m, {}, sessionId);
    await client.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 1300, deviceScaleFactor: 1, mobile: false }, sessionId);
    const ev = (expr) => client.evaluate(sessionId, expr);
    const wait = async (expr, ms) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ev(expr).catch(() => false)) return true;
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    };
    const bots = () => ev(`[...document.querySelectorAll("#ns-msgs .ns-msg.bot")].map((m) => m.textContent)`);
    await client.send("Page.navigate", { url: pageUrl }, sessionId);
    report.settingsShown = await wait(`!!document.querySelector("#ns-key") && !!document.querySelector("#ns-apply")`, 15000);
    await ev(PageScripts.applySetup(KEY, `http://127.0.0.1:${routerPort}/v1`, model));
    report.keyApplied = await wait(PageScripts.keyApplied(KEY), 15000);
    await wait(`!/Checking/.test(document.getElementById("speciated-status").textContent)`, 10000);
    report.speciated = await ev(`document.getElementById("speciated-status").textContent`);
    report.answers = [];
    for (const q of QUERIES) {
      const before = (await bots()).length;
      await ev(PageScripts.send(q));
      // Wait for the turn to start, then for it to end.
      await wait(`document.querySelector(".ns-inputbar")?.dataset.turnActive === "true"`, 5000);
      const end = Date.now() + 45000;
      while (Date.now() < end) {
        const open = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll("dialog[open]")].map((d) => d.innerText))`));
        for (const text of open) {
          report.dialogs.push(text);
          await ev(`document.querySelector("dialog[open] button").click(), true`);
        }
        const turn = await ev(`document.querySelector(".ns-inputbar")?.dataset.turnActive || ""`);
        const latest = (await bots()).slice(before);
        if (turn === "false" && latest.length && !/working…$/.test(latest.at(-1))) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      report.answers.push({ q, a: (await bots()).slice(before).join(" | ") });
    }
    await new Promise((r) => setTimeout(r, 2000));
    report.transcript = await ev(`[...document.querySelectorAll("#ns-msgs > *")].map((m) => m.className + ": " + m.textContent.slice(0, 200))`);
    report.bookingResult = await ev(`document.getElementById("timetable").innerText`);
    report.router = router.records.map((r) => ({ model: r.model, reply: r.reply, toolResults: r.toolResults, fittedRuleInPrompt: r.systemHasFittedRule }));
    const { data } = await client.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }, sessionId);
    writeFileSync(path.join(dir, "page.png"), Buffer.from(data, "base64"));
    client.close();
  } finally {
    await chrome.stop();
    await router.close();
  }
  return report;
}

const reports = [await visit("weak-model", 9335), await visit("other-model", 9336)];
writeFileSync(path.join(outDir, "report.json"), JSON.stringify(reports, null, 2));
console.log(JSON.stringify(reports, null, 2));
