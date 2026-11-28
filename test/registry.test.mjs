// The published registry, its lookup, and the read the bridge shares with other sites.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { lookup } from "../lib/registry.mjs";
import { registerActions } from "../bridge/bridge-actions.js";

const registry = JSON.parse(await readFile(new URL("../registry.json", import.meta.url), "utf8"));

test("registry entries come from a run and improve on the original", () => {
  assert.ok(registry.entries.length >= 1);
  for (const e of registry.entries) {
    assert.match(e.fitted.sha256, /^[0-9a-f]{64}$/);
    assert.ok(e.fitted.checksPassed >= e.original.checksPassed, e.network);
    assert.ok(e.modelKind, "each entry says what kind of model it ran on");
  }
});

test("lookup narrows by network and by part of a model id", () => {
  assert.equal(lookup(registry, { network: "gullwing_desk" }).entries.length, registry.entries.filter((e) => e.network === "gullwing_desk").length);
  assert.equal(lookup(registry, { model: "WEAK" }).entries[0].model, "weak-model");
  const none = lookup(registry, { network: "nope" });
  assert.equal(none.entries.length, 0);
  assert.match(none.note, /no published result/);
  assert.equal(lookup(null).ok, false);
});

test("the bridge shares only the registry read, with every site", async () => {
  const shared = [];
  registerActions({ register: (d) => shared.push(d) });
  assert.deepEqual(shared.map((d) => d.name), ["get_fitness_registry"]);
  const [read] = shared;
  assert.equal(read.effect, "read");
  assert.equal(read.availability, "bridge");
  assert.deepEqual(read.callerOrigins, ["*"]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /registry\.json$/);
    return new Response(JSON.stringify(registry), { status: 200 });
  };
  try {
    const out = await read.execute({ model: "weak" });
    assert.equal(out.ok, true);
    assert.equal(out.entries.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
