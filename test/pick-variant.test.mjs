// pick-variant.js tests: the unmodified Engine, with the drop-in fetch wrapper, runs the
// evolved variant for the matching model, the original for any other, and the original
// when the variant's hash does not match.
import assert from "node:assert/strict";
import test from "node:test";
import { Engine } from "../runtime/engine.js";
import { installVariantFetch, pickVariant } from "../pick-variant.js";
import { evolve } from "../lib/evolve.mjs";
import { exportSpeciated } from "../lib/export.mjs";
import { suiteHash } from "../lib/suite.mjs";
import { ORIGINAL, SITE_MANIFEST, SUITE, network, registerActions, weakModel } from "./fixtures.mjs";

const SITE = "https://gullwing.test";
const ROUTER = "https://router.test/v1";

async function evolved() {
  const result = await evolve({
    seed: network(ORIGINAL), suite: SUITE, site: { name: "gullwing_desk", manifest: SITE_MANIFEST, registerActions },
    chat: weakModel, model: "weak-model", population: 6, generations: 4, rngSeed: 7,
    mutate: async ({ agent, failures }) => {
      if (failures.some((f) => ["order", "calls_tool", "args_match"].includes(f.type)) && !/check_trip first/.test(agent.instructions)) return `${agent.instructions}\nAlways call website_check_trip first.`;
      if (failures.length && !/prices only/.test(agent.instructions)) return `${agent.instructions}\nQuote prices only from tool results.`;
      return agent.instructions;
    },
  });
  return exportSpeciated({ name: "gullwing_desk", models: ["weak-model"], result, suite: SUITE, tool: "https://speciate.test/", date: "2026-11-28" });
}

// A stub site serving the original, the exported files and a router that records prompts.
function stubSite({ block, files }, tamper = false) {
  const prompts = [];
  const served = new Map();
  served.set(`${SITE}/agent-manifest.json`, JSON.stringify({
    brand: "Gullwing", networks: [{ name: "gullwing_desk", hocon: "./gullwing_desk.network.json" }],
    llm_router: { base_url: ROUTER, mock: false, byok_router: ROUTER }, allowed_peers: [], deployment: { mode: "static" },
    speciated: block,
  }));
  served.set(`${SITE}/gullwing_desk.network.json`, JSON.stringify(network(ORIGINAL)));
  for (const [path, text] of Object.entries(files)) served.set(new URL(path, `${SITE}/`).href, tamper && path.includes("network") ? text.replace("first", "eventually") : text);
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input)).href;
    if (url === `${ROUTER}/chat/completions`) {
      const body = JSON.parse(init.body);
      prompts.push(String(body.messages[0].content));
      return weakModel(body);
    }
    if (served.has(url)) return new Response(served.get(url), { status: 200 });
    return new Response("Not found", { status: 404 });
  };
  return { prompts, fetchImpl };
}

async function runOn(site, model) {
  const picks = [];
  const saved = globalThis.fetch;
  globalThis.fetch = site.fetchImpl;
  const restore = installVariantFetch({ model: () => model, onPick: (p) => picks.push(p.reason) });
  try {
    const engine = new Engine({ originUrl: SITE, byokKey: "k", modelOverride: model });
    await engine.loadTop();
    await engine.runTurn("How much is the ferry on Saturday?");
  } finally {
    restore();
    globalThis.fetch = saved;
  }
  return picks;
}

test("pickVariant: exact id, then the longest family pattern, else null", () => {
  const block = { version: 1, variants: [{ models: ["alibaba/*"], hocon: "a" }, { models: ["alibaba/qwen3*"], hocon: "b" }, { models: ["openai/gpt-5-mini"], hocon: "c" }] };
  assert.equal(pickVariant(block, "OpenAI/GPT-5-mini").hocon, "c");
  assert.equal(pickVariant(block, "alibaba/qwen3.8-flash").hocon, "b");
  assert.equal(pickVariant(block, "alibaba/other").hocon, "a");
  assert.equal(pickVariant(block, "mistral/x"), null);
  assert.equal(pickVariant({ version: 2, variants: block.variants }, "openai/gpt-5-mini"), null);
});

test("export: the block carries hashes and fitness, and merges other models' variants", async () => {
  const out = await evolved();
  const v = out.block.variants[0];
  assert.equal(v.fitness.passed, v.fitness.total);
  assert.ok(v.original_fitness.passed < v.original_fitness.total);
  assert.match(v.sha256, /^[0-9a-f]{64}$/);
  assert.equal(out.block.suite.sha256, await suiteHash(SUITE));
  const merged = await exportSpeciated({ name: "gullwing_desk", models: ["other-model"], result: { best: { network: {} , fitness: v.fitness }, original: { fitness: v.original_fitness }, history: [], evaluations: 0 }, suite: SUITE, block: out.block });
  assert.equal(merged.block.variants.length, 2);
});

test("the runtime runs the fitted variant on its model, the original on others", async () => {
  const out = await evolved();
  const fitted = stubSite(out);
  assert.deepEqual(await runOn(fitted, "weak-model"), ["fitted"]);
  assert.ok(fitted.prompts.every((p) => /check_trip first/.test(p)), "variant instructions reached the model");
  const other = stubSite(out);
  assert.deepEqual(await runOn(other, "some-big-model"), ["no variant for this model"]);
  assert.ok(other.prompts.every((p) => !/check_trip first/.test(p)), "original instructions on another model");
});

test("a tampered variant fails closed to the original", async () => {
  const out = await evolved();
  const site = stubSite(out, true);
  assert.deepEqual(await runOn(site, "weak-model"), ["hash mismatch, using original"]);
  assert.ok(site.prompts.every((p) => !/check_trip/.test(p)));
});
