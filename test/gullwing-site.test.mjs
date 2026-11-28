// The Gullwing demo site: its desk rules, and that the speciated block it publishes is
// honest: the variant file's bytes match the sha256, pick-variant chooses it only for its
// model, and the variant really scores what the block claims on the site's own network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { FerryDesk } from "../demo/gullwing_site/js/ferry.mjs";
import { SiteActions } from "../demo/gullwing_site/site-actions.js";
import { pickVariant, sha256Hex } from "../pick-variant.js";
import { evaluate } from "../lib/evolve.mjs";
import * as g from "../demo/gullwing.mjs";

const site = new URL("../demo/gullwing_site/", import.meta.url);
const read = async (rel) => readFile(new URL(rel, site), "utf8");
const manifest = JSON.parse(await read("agent-manifest.json"));

test("the desk refuses bad bookings without changing anything, and books good ones", () => {
  const desk = new FerryDesk();
  assert.equal(desk.checkTrip("Saturday").price, "$38.50");
  assert.equal(desk.checkTrip("monday").ok, false);
  assert.equal(desk.bookTrip("SAT", 2).ok, false);
  assert.equal(desk.bookTrip("GW-SAT-0900", 7).ok, false, "only 6 seats left");
  assert.equal(desk.getState().sailings[1].seats_left, 6);
  const b = desk.bookTrip("GW-SAT-0900", 2);
  assert.equal(b.total, "$77.00");
  assert.equal(desk.getState().sailings[1].seats_left, 4);
});

test("the published variant matches its sha256 and is picked only for its model", async () => {
  const block = manifest.speciated;
  assert.equal(block.network, "gullwing_desk");
  const v = pickVariant(block, "weak-model");
  assert.ok(v);
  assert.equal(await sha256Hex(await read(v.hocon)), v.sha256);
  assert.equal(pickVariant(block, "other-model"), null);
  assert.equal(await sha256Hex(await read(block.suite.url)), block.suite.sha256);
});

test("the variant scores what the block claims, on the site's own network and actions", async () => {
  const suite = JSON.parse(await read("speciate-suite.json"));
  const v = pickVariant(manifest.speciated, "weak-model");
  const ctx = (registerActions) => ({
    suite, chat: g.weakModel, model: "weak-model", key: "",
    site: { name: "gullwing_desk", manifest, registerActions },
  });
  const fresh = (actions) => SiteActions.registerActions(actions, new FerryDesk());
  const original = await evaluate(JSON.parse(await read("gullwing_desk.network.json")), ctx(fresh));
  const fitted = await evaluate(JSON.parse(await read(v.hocon)), ctx(fresh));
  assert.equal(original.passed, v.original_fitness.passed);
  assert.equal(fitted.passed, v.fitness.passed);
  assert.ok(fitted.passed > original.passed);
});
