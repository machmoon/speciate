// Builds registry.json, Speciate's published fitness results, from real runs.
//
//   node tools/build_registry.mjs [--date YYYY-MM-DD]
//
// It reruns the keyless Gullwing walkthrough (deterministic, from its seed), so every number
// in the registry comes from a run, not from a hand-written file. Entries from real-model
// runs are kept from registry.real.json when it exists (written by the lab's export).
import { readFile, writeFile } from "node:fs/promises";
import { evolve } from "../lib/evolve.mjs";
import { llmMutator } from "../lib/mutate.mjs";
import { exportSpeciated } from "../lib/export.mjs";
import { entryFrom } from "../lib/registry.mjs";
import * as g from "../demo/gullwing.mjs";

const root = new URL("../", import.meta.url);
const at = process.argv.indexOf("--date");
const date = at > 0 ? process.argv[at + 1] : new Date().toISOString().slice(0, 10);

// The real demo site: its published network, manifest, curated suite and site actions.
const site = new URL("demo/gullwing_site/", root);
const siteJson = async (rel) => JSON.parse(await readFile(new URL(rel, site), "utf8"));
const siteManifest = await siteJson("agent-manifest.json");
const original = await siteJson(siteManifest.networks[0].hocon);
const suite = await siteJson("speciate-suite.json");
const { SiteActions } = await import(new URL("site-actions.js", site).href);
const { FerryDesk } = await import(new URL("js/ferry.mjs", site).href);
const catalog = [{ name: "check_trip", effect: "read" }, { name: "book_trip", effect: "irreversible" }];
const result = await evolve({
  seed: original, suite,
  site: { name: "gullwing_desk", manifest: siteManifest, registerActions: (actions) => SiteActions.registerActions(actions, new FerryDesk()) },
  chat: g.weakModel, model: "weak-model",
  mutate: llmMutator({ complete: g.scriptedMutatorComplete, model: "weak-model", toolsOf: () => catalog.map((a) => `website_${a.name}`) }),
  population: 6, generations: 3, rngSeed: 7,
});
const out = await exportSpeciated({ name: "gullwing_desk", models: ["weak-model"], result, suite, date });
const entries = [entryFrom({
  network: "gullwing_desk", site: "Gullwing Ferries (Speciate's bundled demo site)",
  model: "weak-model", modelKind: "scripted demo model: deterministic, keyless, shows the method",
  result, suiteHash: out.block.suite.sha256, variantSha256: out.block.variants[0].sha256, date, lab: "population 6, up to 3 generations, seed 7",
})];
try {
  const real = JSON.parse(await readFile(new URL("registry.real.json", root), "utf8"));
  entries.push(...real.entries);
} catch (err) {
  if (err.code !== "ENOENT") throw err;
}
const registry = { version: 1, updated: date, entries };
await writeFile(new URL("registry.json", root), JSON.stringify(registry, null, 2) + "\n");
console.log(`registry.json: ${entries.length} entries; gullwing_desk on weak-model ${result.original.fitness.passed}/${result.original.fitness.total} -> ${result.best.fitness.passed}/${result.best.fitness.total}`);
