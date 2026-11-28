// The page's keyless walkthrough, as app.js wires it: drafted suite, scripted weak model,
// the real LLM-mutator code path on the scripted completion, then export.
import assert from "node:assert/strict";
import test from "node:test";
import { evolve } from "../lib/evolve.mjs";
import { llmMutator } from "../lib/mutate.mjs";
import { draftSuite } from "../lib/suite.mjs";
import { exportSpeciated } from "../lib/export.mjs";
import * as g from "../demo/gullwing.mjs";

test("keyless walkthrough: the drafted suite exposes the failures and evolution fixes them", async () => {
  const catalog = [{ name: "check_trip", effect: "read" }, { name: "book_trip", effect: "irreversible" }];
  const suite = draftSuite({ network: g.network(g.ORIGINAL), catalog });
  const result = await evolve({
    seed: g.network(g.ORIGINAL), suite, site: { name: "gullwing_desk", manifest: g.SITE_MANIFEST, registerActions: g.registerActions },
    chat: g.weakModel, model: "weak-model",
    mutate: llmMutator({ complete: g.scriptedMutatorComplete, model: "weak-model", toolsOf: () => ["website_check_trip", "website_book_trip"] }),
    population: 6, generations: 3, rngSeed: 7,
  });
  assert.ok(result.original.fitness.passed < result.original.fitness.total, JSON.stringify(result.original.fitness.failures));
  assert.equal(result.best.fitness.passed, result.best.fitness.total, JSON.stringify(result.history));
  const out = await exportSpeciated({ name: "gullwing_desk", models: ["weak-model"], result, suite });
  assert.equal(Object.keys(out.files).length, 2);
  console.log(`walkthrough: ${result.original.fitness.passed}/${result.original.fitness.total} -> ${result.best.fitness.passed}/${result.best.fitness.total}, ${result.evaluations} evaluations, ${result.history.length} generations`);
});
