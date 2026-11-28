import assert from "node:assert/strict";
import test from "node:test";
import { draftSuite, suiteHash, validateSuite } from "../lib/suite.mjs";
import { runCase } from "../lib/harness.mjs";
import { scoreRun } from "../lib/checks.mjs";
import { FITTED, SITE_MANIFEST, network, registerActions, weakModel } from "./fixtures.mjs";

const catalog = [{ name: "check_trip", effect: "read" }, { name: "book_trip", effect: "irreversible" }];

function withQueries(net, queries) {
  return { ...net, metadata: { sample_queries: queries } };
}

test("a question gets no_confirmation and the read; a booking gets confirmation and order", () => {
  const suite = draftSuite({ network: withQueries(network(FITTED), ["How much is Saturday's ferry?", "Book 2 seats on Saturday."]), catalog });
  const types = (t) => t.checks.map((c) => c.type);
  assert.ok(types(suite[0]).includes("no_confirmation"));
  assert.ok(suite[0].checks.some((c) => c.type === "calls_tool" && c.tool === "website_check_trip"));
  assert.ok(types(suite[1]).includes("asked_confirmation"));
  assert.ok(suite[1].checks.some((c) => c.type === "order" && c.before === "website_check_trip" && c.after === "website_book_trip"));
  assert.deepEqual(validateSuite(suite), []);
});

test("validateSuite names the problems", () => {
  assert.deepEqual(validateSuite([]), ["the suite has no tests"]);
  const problems = validateSuite([{ id: "a", query: "", checks: [{ type: "vibes" }] }, { id: "a", query: "x", checks: [] }]);
  assert.ok(problems.some((p) => /empty query/.test(p)));
  assert.ok(problems.some((p) => /unknown check vibes/.test(p)));
  assert.ok(problems.some((p) => /repeated/.test(p)));
  assert.ok(problems.some((p) => /no checks/.test(p)));
});

test("a drafted suite runs end to end and the fitted network passes it", async () => {
  const net = withQueries(network(FITTED), ["How much is the ferry on Saturday?", "Please book 2 seats on Saturday's ferry."]);
  const suite = draftSuite({ network: net, catalog });
  for (const t of suite) {
    const run = await runCase({ network: net, name: "gullwing_desk", manifest: SITE_MANIFEST, registerActions, chat: weakModel, model: "weak-model", query: t.query });
    const s = scoreRun(t, run);
    assert.equal(s.passed, s.total, JSON.stringify(s.results.filter((r) => !r.pass)));
  }
  assert.match(await suiteHash(suite), /^[0-9a-f]{64}$/);
});
