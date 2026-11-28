// speciate_site.mjs: evolve a real agentic site's network for one model, from its folder,
// and publish the fitted variant into that site's own agent-manifest.json.
//
//   node tools/speciate_site.mjs <site dir> --scripted
//   node tools/speciate_site.mjs <site dir> --model alibaba/qwen3.8-flash \
//        [--router https://api.otari.ai/api/v1] [--key-env OTARI_API_KEY] [--mutator-model M]
//        [--population 6] [--generations 3] [--seed 7] [--publish] [--registry]
//
// The site folder needs agent-manifest.json, its <network>.network.json, site-actions.js
// (exporting SiteActions.registerActions(actions, desk) or registerActions(actions)) and
// speciate-suite.json, or the suite is drafted from sample_queries.
// The key is read from the named environment variable and never printed or written.
// --publish writes speciated/ files and the manifest block; --registry adds a real-model
// entry to registry.real.json (then run tools/build_registry.mjs).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { evolve } from "../lib/evolve.mjs";
import { llmMutator, openaiComplete } from "../lib/mutate.mjs";
import { draftSuite, validateSuite } from "../lib/suite.mjs";
import { exportSpeciated } from "../lib/export.mjs";
import { entryFrom } from "../lib/registry.mjs";
import * as g from "../demo/gullwing.mjs";

const args = process.argv.slice(2);
const site = path.resolve(args[0] || ".");
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i > 0 ? args[i + 1] : def; };
const flag = (name) => args.includes(`--${name}`);
const scripted = flag("scripted");
const model = scripted ? "weak-model" : opt("model");
if (!model) throw new Error("Pass --model <id> or --scripted.");
const router = opt("router", "https://api.otari.ai/api/v1").replace(/\/$/, "");
// The key comes from --key-file (a file the person saved, kept out of the public repo) or
// the --key-env variable. It is never printed or written anywhere.
const keyFile = opt("key-file");
const key = scripted ? "" : keyFile ? (await readFile(path.resolve(keyFile), "utf8")).trim() : process.env[opt("key-env", "OTARI_API_KEY")] || "";
if (!scripted && !key) throw new Error(`No key: pass --key-file <file> or set ${opt("key-env", "OTARI_API_KEY")}.`);

const read = async (file) => JSON.parse(await readFile(path.join(site, file), "utf8"));
const manifest = await read("agent-manifest.json");
const entry = manifest.networks[0];
const network = await read(entry.hocon);
const actionsModule = await import(pathToFileURL(path.join(site, "site-actions.js")).href);
const ferry = await import(pathToFileURL(path.join(site, "js", "ferry.mjs")).href).catch(() => null);
// A fresh site state per run, as a fresh page has, when the site exposes one.
const registerActions = actionsModule.SiteActions && ferry?.FerryDesk
  ? (actions) => actionsModule.SiteActions.registerActions(actions, new ferry.FerryDesk())
  : actionsModule.registerActions;
const catalog = [];
await registerActions({ register: (d) => catalog.push({ name: d.name, effect: d.effect || "write" }) });
let suite;
try {
  suite = await read("speciate-suite.json");
} catch {
  suite = draftSuite({ network, catalog, allowedPeers: manifest.allowed_peers || [] });
}
const problems = validateSuite(suite);
if (problems.length) throw new Error(`Suite problems: ${problems.join("; ")}`);

// The harness swaps globalThis.fetch during a run (it serves the in-memory site), so model
// calls must use the fetch captured here, before any run.
const realFetch = globalThis.fetch.bind(globalThis);
// --min-interval <ms> spaces model calls for free tiers that allow one reply per N seconds;
// a rate-limit reply (402/429) is retried after the wait it names, up to --retries times.
const minInterval = Number(opt("min-interval", 0));
const retries = Number(opt("retries", 6));
let lastCall = 0;
let queue = Promise.resolve();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const modelFetch = (url, init) => {
  const run = async () => {
    for (let attempt = 0; ; attempt++) {
      const wait = lastCall + minInterval - Date.now();
      if (wait > 0) await pause(wait);
      lastCall = Date.now();
      const res = await realFetch(url, init);
      if ((res.status === 402 || res.status === 429) && attempt < retries) {
        const text = await res.text();
        const after = Number((text.match(/[Rr]etry after (\d+)s/) || [])[1] || res.headers.get("retry-after") || 30);
        await pause((after + 2) * 1000);
        continue;
      }
      return res;
    }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
};
const chat = scripted ? g.weakModel : (body) => modelFetch(`${router}/chat/completions`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
  body: JSON.stringify(body),
});
const mutatorModel = opt("mutator-model", model);
const complete = scripted ? g.scriptedMutatorComplete : openaiComplete({ baseUrl: router, key, model: mutatorModel, fetchImpl: modelFetch });
const mutLog = [];
const started = Date.now();
const result = await evolve({
  seed: network, suite, site: { name: entry.name, manifest, registerActions },
  chat, model, key,
  mutate: llmMutator({ complete, model, toolsOf: () => catalog.map((a) => `website_${a.name}`), log: mutLog }),
  population: Number(opt("population", 6)), generations: Number(opt("generations", 3)), rngSeed: Number(opt("seed", 7)),
  onGeneration: (gen, ranked) => console.log(`generation ${gen}: best ${ranked[0].fitness.passed}/${ranked[0].fitness.total} (${ranked[0].id}, ${ranked[0].fitness.tokens} tokens)`),
});
const failed = (f) => f.runs.flatMap((r) => r.score.results.filter((x) => !x.pass).map((x) => `${r.test}: ${x.check.type}${x.check.tool ? ` ${x.check.tool}` : ""} (${x.detail})`));
const summary = {
  site: manifest.brand, network: entry.name, model, scripted,
  original: `${result.original.fitness.passed}/${result.original.fitness.total}`,
  fitted: `${result.best.fitness.passed}/${result.best.fitness.total}`,
  originalFailures: failed(result.original.fitness),
  fittedFailures: failed(result.best.fitness),
  evaluations: result.evaluations, generations: result.history.length,
  droppedProposals: mutLog.filter((m) => m.rejected).map((m) => `${m.operator}: ${m.reason}`),
  seconds: Math.round((Date.now() - started) / 1000),
};
console.log(JSON.stringify(summary, null, 2));

if (flag("publish")) {
  const date = opt("date", new Date().toISOString().slice(0, 10));
  const out = await exportSpeciated({ name: entry.name, models: [model], result, suite, block: manifest.speciated, tool: opt("tool", ""), date });
  for (const [rel, text] of Object.entries(out.files)) {
    await mkdir(path.dirname(path.join(site, rel)), { recursive: true });
    await writeFile(path.join(site, rel), text);
  }
  manifest.speciated = out.block;
  await writeFile(path.join(site, "agent-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(`published: ${Object.keys(out.files).join(", ")} and the speciated block in agent-manifest.json`);
  if (flag("registry") && !scripted) {
    const regFile = new URL("../registry.real.json", import.meta.url);
    let reg = { entries: [] };
    try { reg = JSON.parse(await readFile(regFile, "utf8")); } catch {}
    const variant = out.block.variants.find((v) => v.models.includes(model));
    reg.entries = reg.entries.filter((e) => !(e.network === entry.name && e.model === model));
    reg.entries.push(entryFrom({
      network: entry.name, site: manifest.brand.replace(/ Assistant$/, ""), model, modelKind: "real model, run on the publisher's key",
      result, suiteHash: out.block.suite.sha256, variantSha256: variant.sha256, date,
      lab: `population ${opt("population", 6)}, up to ${opt("generations", 3)} generations, seed ${opt("seed", 7)}`,
    }));
    await writeFile(regFile, JSON.stringify(reg, null, 2) + "\n");
    console.log("registry.real.json updated; run tools/build_registry.mjs");
  }
}
