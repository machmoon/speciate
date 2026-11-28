// Fitness engine tests: the unmodified runtime runs a candidate headless on a scripted
// model, and the deterministic checks score it. No network, no key.
// Run: node --test "test/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { runCase } from "../lib/harness.mjs";
import { scoreRun, toolCalls } from "../lib/checks.mjs";
import { FITTED, ORIGINAL, SITE_MANIFEST, SUITE, network, registerActions, weakModel } from "./fixtures.mjs";

async function score(instructions) {
  let passed = 0;
  let total = 0;
  const runs = [];
  for (const t of SUITE) {
    const run = await runCase({
      network: network(instructions), name: "gullwing_desk", manifest: SITE_MANIFEST,
      registerActions, chat: weakModel, model: "weak-model", query: t.query,
    });
    const s = scoreRun(t, run);
    passed += s.passed;
    total += s.total;
    runs.push({ test: t.id, run, score: s });
  }
  return { passed, total, runs };
}

test("the harness runs the real runtime and records tool calls", async () => {
  const run = await runCase({
    network: network(FITTED), name: "gullwing_desk", manifest: SITE_MANIFEST,
    registerActions, chat: weakModel, model: "weak-model", query: SUITE[1].query,
  });
  assert.equal(run.error, "");
  assert.deepEqual(toolCalls(run).map((c) => c.tool), ["website_check_trip", "website_book_trip"]);
  assert.equal(run.confirmations.length, 1, "the irreversible booking asked first");
  assert.equal(run.actionCalls.filter((a) => a.name === "book_trip").length, 0, "declined, so nothing booked");
});

test("the original network fails on the weak model", async () => {
  const s = await score(ORIGINAL);
  assert.ok(s.passed < s.total, `expected failures, got ${s.passed}/${s.total}`);
  const failed = s.runs.flatMap((r) => r.score.results.filter((x) => !x.pass).map((x) => `${r.test}:${x.check.type}`));
  assert.ok(failed.includes("price-question:grounded_amounts"), failed.join(" "));
  assert.ok(failed.includes("book-request:order"), failed.join(" "));
});

test("the fitted variant passes every check on the same weak model", async () => {
  const s = await score(FITTED);
  const failed = s.runs.flatMap((r) => r.score.results.filter((x) => !x.pass).map((x) => `${r.test}:${x.check.type} ${x.detail}`));
  assert.equal(s.passed, s.total, failed.join("\n"));
});

test("a network that fails validation scores as an error, not a crash", async () => {
  const bad = network(FITTED);
  bad.tools[0].tools = ["no_such_agent"];
  const run = await runCase({
    network: bad, name: "gullwing_desk", manifest: SITE_MANIFEST,
    registerActions, chat: weakModel, model: "weak-model", query: SUITE[0].query,
  });
  assert.match(run.error, /validation|no_such_agent/i);
  assert.equal(scoreRun({ checks: [{ type: "no_error" }] }, run).passed, 0);
});
