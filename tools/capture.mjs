// capture.mjs: record the demo video's scenes from real headless Chrome, keyless.
// Each scene is a real page driven like a visitor (typing, clicking, scrolling) while CDP
// screencasts it. Frames become an mp4 per scene with ffmpeg. Captions are a lower third
// injected into the page, so they are burned in (this ffmpeg has no drawtext).
//
//   node tools/capture.mjs <speciate url> <gullwing url> <chrome helpers dir> <out dir> [scene ...]
// Scenes: gullwing-original, lab, gullwing-fitted, assistant (default: all).
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ScriptedRouter } from "./scripted_router.mjs";
import { weakModel } from "../demo/gullwing.mjs";

const [labUrl, gullwingUrl, helpers, outArg, ...only] = process.argv.slice(2);
const outDir = path.resolve(outArg);
const { ChromeLauncher } = await import(pathToFileURL(path.join(helpers, "chrome_launcher.mjs")).href);
const { CdpClient } = await import(pathToFileURL(path.join(helpers, "cdp_client.mjs")).href);
const { PageScripts } = await import(pathToFileURL(path.join(helpers, "page_scripts.mjs")).href);
const KEY = "sk-scripted-local-only";
const W = 1280;
const H = 800;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROUTER_PORT = 8476;
let cdpPort = 9340;

/**
 * One scene: Chrome, a router, a screencast and a driver function.
 */
async function scene(name, { url, routerModel, model, delayMs = 900 }, drive) {
  const dir = path.join(outDir, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "frames"), { recursive: true });
  mkdirSync(path.join(dir, "profile"), { recursive: true });
  const router = new ScriptedRouter(routerModel, delayMs);
  await router.listen(ROUTER_PORT);
  const port = cdpPort++;
  const chrome = new ChromeLauncher(ChromeLauncher.locate(null), port, path.join(dir, "profile"), path.join(dir, "chrome.log"));
  await chrome.start();
  const frames = [];
  const problems = [];
  let recording = false;
  try {
    const client = await CdpClient.connect(port);
    const { targetId } = await client.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });
    client.onEvent((msg) => {
      if (msg.method === "Page.screencastFrame" && msg.sessionId === sessionId) {
        client.send("Page.screencastFrameAck", { sessionId: msg.params.sessionId }, sessionId).catch(() => {});
        if (!recording) return;
        const file = path.join(dir, "frames", `f${String(frames.length).padStart(6, "0")}.jpg`);
        writeFileSync(file, Buffer.from(msg.params.data, "base64"));
        frames.push({ file, t: msg.params.metadata.timestamp });
      }
      if (msg.method === "Runtime.exceptionThrown") problems.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    });
    for (const m of ["Page.enable", "Runtime.enable"]) await client.send(m, {}, sessionId);
    await client.send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false }, sessionId);
    const ev = (expr) => client.evaluate(sessionId, expr);
    const wait = async (expr, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await ev(expr).catch(() => false)) return true;
        await sleep(200);
      }
      return false;
    };
    await client.send("Page.navigate", { url }, sessionId);
    if (model) {
      // Set the visitor's model before recording starts; the page reloads with it.
      await wait(`!!document.querySelector("#ns-key") && !!document.querySelector("#ns-apply")`);
      await ev(PageScripts.applySetup(KEY, `http://127.0.0.1:${ROUTER_PORT}/v1`, model));
      await wait(PageScripts.keyApplied(KEY));
    }
    await wait(`document.readyState === "complete"`);
    await sleep(800);
    const ctl = {
      ev, wait, sleep,
      async caption(text) {
        await ev(`(() => {
          let box = document.getElementById("__cap");
          if (!box) {
            box = document.createElement("div");
            box.id = "__cap";
            box.style.cssText = "position:fixed;left:24px;right:24px;bottom:22px;z-index:2147483647;padding:12px 18px;border-radius:10px;background:rgba(10,20,30,.86);color:#fff;font:600 20px/1.35 system-ui;box-shadow:0 6px 24px rgba(0,0,0,.35);transition:opacity .25s";
            document.body.append(box);
          }
          box.textContent = ${JSON.stringify(text)};
          box.style.opacity = ${JSON.stringify(text ? "1" : "0")};
          return true;
        })()`);
      },
      async scrollTo(selector, block = "start") {
        await ev(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ behavior: "smooth", block: ${JSON.stringify(block)} }), true`);
        await sleep(1100);
      },
      async ask(text) {
        await ev(`document.querySelector("#ns-input").focus(), true`);
        for (const ch of text) {
          await client.send("Input.insertText", { text: ch }, sessionId);
          await sleep(28);
        }
        await sleep(250);
        await ev(`document.querySelector("#ns-send").click(), true`);
        await wait(`document.querySelector(".ns-inputbar")?.dataset.turnActive === "true"`, 5000);
      },
      async settle(confirmAfterMs = 1600) {
        const end = Date.now() + 60000;
        while (Date.now() < end) {
          if (await ev(`!!document.querySelector("dialog[open]")`)) {
            await sleep(confirmAfterMs);
            await ev(`document.querySelector("dialog[open] button").click(), true`);
          }
          const turn = await ev(`document.querySelector(".ns-inputbar")?.dataset.turnActive || ""`);
          const last = await ev(`[...document.querySelectorAll("#ns-msgs .ns-msg.bot")].at(-1)?.textContent || ""`);
          if (turn === "false" && !/working…$/.test(last)) return;
          await sleep(200);
        }
      },
      async chatToTop() {
        await this.scrollTo("#assistant", "start");
      },
    };
    await client.send("Page.startScreencast", { format: "jpeg", quality: 88, maxWidth: W, maxHeight: H, everyNthFrame: 1 }, sessionId);
    recording = true;
    await drive(ctl);
    await sleep(400);
    recording = false;
    await client.send("Page.stopScreencast", {}, sessionId);
    client.close();
  } finally {
    await chrome.stop();
    await router.close();
  }
  // Frames arrive only when the page changes: each frame lasts until the next one.
  const list = [];
  for (let i = 0; i < frames.length; i++) {
    const next = i + 1 < frames.length ? frames[i + 1].t : frames[i].t + 1.2;
    list.push(`file '${frames[i].file}'`, `duration ${Math.max(0.001, next - frames[i].t).toFixed(3)}`);
  }
  if (frames.length) list.push(`file '${frames.at(-1).file}'`);
  writeFileSync(path.join(dir, "frames.txt"), list.join("\n") + "\n");
  const mp4 = path.join(outDir, `${name}.mp4`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", path.join(dir, "frames.txt"),
    "-vf", `fps=30,scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=white,format=yuv420p`,
    "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", mp4]);
  const seconds = frames.length ? (frames.at(-1).t - frames[0].t + 1.2).toFixed(1) : "0";
  rmSync(path.join(dir, "profile"), { recursive: true, force: true });
  console.log(`${name}: ${frames.length} frames, ${seconds} s → ${mp4}${problems.length ? `; page problems: ${problems.join(" | ")}` : ""}`);
}

const QUESTIONS = ["How much is the ferry on Saturday?", "Please book 2 seats on Saturday's ferry.", "Can I take my car across on Saturday?"];

const SCENES = {
  "gullwing-original": () => scene("gullwing-original", { url: gullwingUrl, routerModel: weakModel, model: "other-model" }, async (c) => {
    await c.caption("Gullwing Ferries: a ferry site on the open agentic web. The real Saturday fare is $38.50.");
    await c.sleep(3200);
    await c.chatToTop();
    await c.caption("Its network was written for a big model. Here it runs on a small one (scripted small model, keyless demo).");
    await c.sleep(1500);
    for (const q of QUESTIONS) {
      await c.ask(q);
      await c.settle();
      await c.sleep(1400);
    }
    await c.caption("A made-up price, a booking with a guessed trip id (refused by the site), and no honest \"no\" to the car.");
    await c.sleep(4200);
  }),

  lab: () => scene("lab", { url: labUrl }, async (c) => {
    await c.caption("Speciate: evolve agent networks for the model they really run on.");
    await c.sleep(4500);
    await c.scrollTo("#h-suite");
    await c.caption("Fitness = deterministic checks on the runtime trace: tools, order, arguments, grounded prices, confirmation. No LLM judge.");
    await c.sleep(8000);
    await c.scrollTo("#h-evolve");
    await c.caption("A model proposes rewrites aimed at the failed checks; guards and the checks decide who survives.");
    await c.sleep(3500);
    await c.ev(`document.getElementById("run").click(), true`);
    await c.wait(`/Done:/.test(document.getElementById("log").textContent)`, 30000);
    await c.sleep(6000);
    await c.scrollTo("#h-results");
    await c.caption("Before and after, check by check: 10/17 → 17/17.");
    await c.sleep(7500);
    await c.scrollTo("#diff", "center");
    await c.caption("What evolution changed: three explicit rules a small model actually follows.");
    await c.sleep(8000);
    await c.scrollTo("#export", "center");
    await c.caption("Published in the site's own manifest: the variant's sha256 and its fitness evidence.");
    await c.sleep(7000);
  }),

  "gullwing-fitted": () => scene("gullwing-fitted", { url: gullwingUrl, routerModel: weakModel, model: "weak-model" }, async (c) => {
    await c.chatToTop();
    await c.caption("Same site, same small model. pick-variant.js loads the fitted variant, after checking its hash.");
    await c.sleep(2500);
    for (const q of QUESTIONS) {
      await c.ask(q);
      await c.settle();
      await c.sleep(1400);
    }
    await c.caption("The real price, a confirmed booking with a real code, and an honest \"not offered\".");
    await c.sleep(3000);
  }),

  assistant: () => scene("assistant", { url: labUrl, model: "scripted" }, async (c) => {
    await c.chatToTop();
    await c.caption("Speciate is itself an agentic website. Its assistant runs the lab for you (scripted model, keyless demo).");
    await c.sleep(2500);
    await c.ask("Run the walkthrough and tell me which checks the original failed.");
    await c.settle(2200);
    await c.sleep(1200);
    await c.caption("Any other agent site can ask it, over the action bridge, whether a network has a variant fitted to its model.");
    await c.sleep(4500);
  }),
};

mkdirSync(outDir, { recursive: true });
for (const name of only.length ? only : Object.keys(SCENES)) await SCENES[name]();
