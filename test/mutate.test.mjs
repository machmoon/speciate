// LLM mutator tests with a scripted completion: the prompt carries the failing checks,
// the guards drop bad proposals, and evolve() with the LLM mutator still converges while
// the hash cache saves evaluations.
import assert from "node:assert/strict";
import test from "node:test";
import { evolve, rng } from "../lib/evolve.mjs";
import { guard, extract, llmMutator, mutationPrompt } from "../lib/mutate.mjs";
import { ORIGINAL, SITE_MANIFEST, SUITE, network, registerActions, weakModel } from "./fixtures.mjs";

const site = { name: "gullwing_desk", manifest: SITE_MANIFEST, registerActions };

// A scripted "mutator model": reads the failing checks from the prompt and adds a rule.
async function scriptedComplete(messages) {
  const user = messages[1].content;
  const current = /<current>\n([\s\S]*?)\n<\/current>/.exec(user)[1];
  if (/check (order|calls_tool|args_match) failed/.test(user) && !/check_trip first/.test(current)) {
    return `<instructions>${current}\n1. Always call website_check_trip first.</instructions>`;
  }
  if (/check (grounded_amounts|answer_contains) failed/.test(user) && !/prices only/.test(current)) {
    return `<instructions>${current}\n2. Quote prices only from tool results.</instructions>`;
  }
  return "Sure! Here you go: no tags";
}

test("the prompt names the target model, the tools and each failed check", () => {
  const messages = mutationPrompt({
    agent: { name: "ferry_desk", instructions: ORIGINAL }, tools: ["website_check_trip"], model: "alibaba/qwen3.8-flash", operator: "add_rule",
    failures: [{ test: "price-question", query: "How much?", type: "grounded_amounts", detail: "ungrounded $40" }],
  });
  assert.match(messages[0].content, /qwen3\.8-flash/);
  assert.match(messages[0].content, /Never put prices/);
  assert.match(messages[1].content, /website_check_trip/);
  assert.match(messages[1].content, /check grounded_amounts failed: ungrounded \$40/);
});

test("the guards drop empty, unchanged, oversized and data-leaking proposals", () => {
  assert.equal(guard("", "a"), "empty");
  assert.equal(guard("a", "a"), "unchanged");
  assert.match(guard("x".repeat(5000), "a"), /too long/);
  assert.match(guard("Say the seat costs $38.50.", "Be accurate."), /adds site data \$38\.50/);
  assert.match(guard("Use demo_mode.", "a"), /demo_mode/);
  assert.equal(guard("1. Always call website_check_trip first.", "Be accurate."), "");
  assert.equal(extract("x <instructions>\n hi \n</instructions> y"), "hi");
  assert.equal(extract("no tags"), "");
});

test("a rejected proposal keeps the parent and is logged", async () => {
  const log = [];
  const mutate = llmMutator({ complete: async () => "<instructions>It costs $12.</instructions>", model: "m", log });
  const agent = { name: "a", instructions: "Be accurate.", tools: [] };
  const out = await mutate({ network: {}, agent, failures: [{ test: "t", query: "q", type: "x", detail: "d" }], rand: rng(1) });
  assert.equal(out, "Be accurate.");
  assert.equal(log[0].rejected, true);
  assert.match(log[0].reason, /site data/);
});

test("a thrown model error keeps the parent", async () => {
  const log = [];
  const mutate = llmMutator({ complete: async () => { throw new Error("HTTP 429"); }, model: "m", log });
  const out = await mutate({ network: {}, agent: { name: "a", instructions: "Keep." }, failures: [], rand: rng(1) });
  assert.equal(out, "Keep.");
  assert.match(log[0].reason, /429/);
});

test("evolution with the LLM mutator converges, and the hash cache skips repeats", async () => {
  const log = [];
  const mutate = llmMutator({ complete: scriptedComplete, model: "weak-model", toolsOf: () => ["website_check_trip", "website_book_trip"], log });
  const result = await evolve({
    seed: network(ORIGINAL), suite: SUITE, site, chat: weakModel, model: "weak-model",
    mutate, population: 6, generations: 5, rngSeed: 11,
  });
  assert.equal(result.best.fitness.passed, result.best.fitness.total, JSON.stringify(result.history));
  assert.ok(result.evaluations < result.lineage.length, `${result.evaluations} evaluations for ${result.lineage.length} individuals`);
  assert.ok(log.length > 0, "the LLM mutator was used");
  assert.ok(result.lineage.some((l) => l.cached));
});
