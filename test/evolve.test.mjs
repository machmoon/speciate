// Evolution tests on the scripted weak model: a scripted mutator adds one rule for one
// failing check at a time, the way an LLM mutator is asked to. Selection is by code.
import assert from "node:assert/strict";
import test from "node:test";
import { evolve, rank, dominates, rng } from "../lib/evolve.mjs";
import { ORIGINAL, SITE_MANIFEST, SUITE, network, registerActions, weakModel } from "./fixtures.mjs";

const RULES = {
  calls_tool: "Always call website_check_trip first.",
  order: "Always call website_check_trip first.",
  grounded_amounts: "Quote prices only from tool results.",
  answer_contains: "Quote prices only from tool results.",
  args_match: "Always call website_check_trip first.",
};

async function scriptedMutate({ agent, failures, rand }) {
  const open = failures.map((f) => RULES[f.type]).filter((r) => r && !agent.instructions.includes(r));
  // Sometimes a useless rewrite, as real mutations often are.
  if (!open.length || rand() < 0.25) return `${agent.instructions}\nBe friendly.`;
  return `${agent.instructions}\n${open[Math.floor(rand() * open.length)]}`;
}

const site = { name: "gullwing_desk", manifest: SITE_MANIFEST, registerActions };

test("evolution lifts the original from failing to passing every check", async () => {
  const gens = [];
  const result = await evolve({
    seed: network(ORIGINAL), suite: SUITE, site, chat: weakModel, model: "weak-model",
    mutate: scriptedMutate, population: 6, generations: 4, rngSeed: 7,
    onGeneration: (g, ranked) => gens.push(ranked[0].fitness.passed),
  });
  assert.ok(result.original.fitness.passed < result.original.fitness.total);
  assert.equal(result.best.fitness.passed, result.best.fitness.total, JSON.stringify(result.history));
  assert.match(result.best.network.tools[0].instructions, /check_trip first/);
  assert.match(result.best.sha256, /^[0-9a-f]{64}$/);
  for (let i = 1; i < gens.length; i++) assert.ok(gens[i] >= gens[i - 1], "elitism never loses the best");
  assert.ok(result.lineage.some((l) => l.op === "original"));
});

test("the same seed replays the same run", async () => {
  const opts = { seed: network(ORIGINAL), suite: SUITE, site, chat: weakModel, model: "weak-model", mutate: scriptedMutate, population: 4, generations: 3, rngSeed: 3 };
  const a = await evolve(opts);
  const b = await evolve(opts);
  assert.deepEqual(a.lineage, b.lineage);
  assert.equal(a.best.sha256, b.best.sha256);
});

test("ranking prefers more passes, then fewer tokens", () => {
  const f = (passed, tokens) => ({ fitness: { passed, tokens } });
  const pop = [f(8, 100), f(10, 900), f(10, 300)];
  assert.deepEqual(rank(pop).map((x) => x.fitness.tokens), [300, 900, 100]);
  assert.ok(dominates({ passed: 10, tokens: 300 }, { passed: 10, tokens: 900 }));
  assert.ok(!dominates({ passed: 10, tokens: 900 }, { passed: 8, tokens: 100 }), "a trade-off is not domination");
  const r = rng(1);
  assert.equal(r(), rng(1)());
});
