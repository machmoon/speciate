// app.js: the Speciate lab page. Everything runs in this tab, on the visitor's key.
import { evolve, evaluate } from "./lib/evolve.mjs";
import { llmMutator, openaiComplete } from "./lib/mutate.mjs";
import { draftSuite, validateSuite } from "./lib/suite.mjs";
import { exportSpeciated } from "./lib/export.mjs";
import { lineDiff } from "./lib/diff.mjs";
import * as gullwing from "./demo/gullwing.mjs";
import { SiteActions } from "./demo/gullwing_site/site-actions.js";
import { FerryDesk } from "./demo/gullwing_site/js/ferry.mjs";

// Captured before any run: the harness swaps globalThis.fetch during a run, and the real
// model calls must still reach the real router.
const realFetch = globalThis.fetch.bind(globalThis);

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v; else if (k.startsWith("on")) node.addEventListener(k.slice(2), v); else node.setAttribute(k, v);
  }
  for (const kid of kids.flat()) node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return node;
};
const SVG = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};

// The target: the real Gullwing Ferries demo site in demo/gullwing_site/. The lab loads
// its published network, its manifest and its curated suite, and runs its own site
// actions on a fresh desk for every test, as a fresh page would.
const SITE = new URL("./demo/gullwing_site/", import.meta.url);

async function loadSite() {
  const get = async (rel) => {
    const response = await realFetch(new URL(rel, SITE));
    if (!response.ok) throw new Error(`${rel}: HTTP ${response.status}`);
    return response.json();
  };
  const manifest = await get("agent-manifest.json");
  const entry = manifest.networks[0];
  const original = await get(entry.hocon);
  const suite = await get("speciate-suite.json");
  return {
    label: "Gullwing Ferries (demo site in this repo)",
    name: entry.name,
    url: new URL("./", SITE).href,
    network: () => JSON.parse(JSON.stringify(original)),
    manifest,
    curatedSuite: suite,
    registerActions: (actions) => SiteActions.registerActions(actions, new FerryDesk()),
    catalog: [{ name: "check_trip", effect: "read" }, { name: "book_trip", effect: "irreversible" }],
  };
}

const state = { result: null, demo: null, running: false };

function settings() {
  const scripted = $("mode-scripted").checked;
  return {
    scripted,
    router: $("router").value.trim().replace(/\/$/, ""),
    key: $("key").value.trim(),
    model: scripted ? "weak-model (scripted)" : $("model").value.trim(),
    mutatorModel: $("mutator-model").value.trim() || $("model").value.trim(),
    population: Number($("population").value) || 6,
    generations: Number($("generations").value) || 3,
    seed: Number($("seed").value) || 1,
  };
}

function chatFor(s) {
  if (s.scripted) return gullwing.weakModel;
  return (body) => realFetch(`${s.router}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${s.key}` },
    body: JSON.stringify(body),
  });
}

function completeFor(s) {
  if (s.scripted) return gullwing.scriptedMutatorComplete;
  return openaiComplete({ baseUrl: s.router, key: s.key, model: s.mutatorModel, fetchImpl: realFetch });
}

function draft() {
  const d = state.demo;
  const suite = draftSuite({ network: d.network(), catalog: d.catalog, allowedPeers: d.manifest.allowed_peers || [] });
  $("suite").value = JSON.stringify(suite, null, 2);
  checkSuite();
}

function readSuite() {
  try { return JSON.parse($("suite").value); } catch (err) { return { error: `Suite is not valid JSON: ${err.message}` }; }
}

function checkSuite() {
  const suite = readSuite();
  const problems = suite.error ? [suite.error] : validateSuite(suite);
  $("suite-status").textContent = problems.length ? problems.join("; ") : `${suite.length} tests, ${suite.reduce((n, t) => n + t.checks.length, 0)} checks`;
  $("suite-status").className = problems.length ? "bad" : "ok";
  return problems.length ? null : suite;
}

function log(line) {
  $("log").append(el("div", {}, line));
  $("log").scrollTop = $("log").scrollHeight;
}

// Fitness chart: every individual as a dot by generation, the best as a line.
function drawChart(gens, total) {
  const box = $("chart");
  box.replaceChildren();
  const W = 560, H = 220, P = 34;
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Checks passed per generation" });
  const maxG = Math.max(1, gens.length - 1);
  const x = (g) => P + (g / maxG) * (W - 2 * P);
  const y = (v) => H - P - (v / Math.max(1, total)) * (H - 2 * P);
  root.append(svg("line", { x1: P, y1: H - P, x2: W - P, y2: H - P, class: "axis" }), svg("line", { x1: P, y1: P, x2: P, y2: H - P, class: "axis" }));
  for (const v of [0, total]) {
    const t = svg("text", { x: P - 8, y: y(v) + 4, "text-anchor": "end", class: "tick" });
    t.textContent = String(v);
    root.append(t);
  }
  gens.forEach((g, i) => {
    const t = svg("text", { x: x(i), y: H - P + 16, "text-anchor": "middle", class: "tick" });
    t.textContent = g.label || `gen ${gens[0].label ? i - 1 : i}`;
    root.append(t);
    g.scores.forEach((s, k) => root.append(svg("circle", { cx: x(i) + (k - (g.scores.length - 1) / 2) * 9, cy: y(s), r: 3.5, class: "dot" })));
  });
  const path = gens.map((g, i) => `${i ? "L" : "M"}${x(i)},${y(g.best)}`).join(" ");
  root.append(svg("path", { d: path, class: "best" }));
  box.append(root);
}

function renderLineage(lineage) {
  const list = $("lineage");
  list.replaceChildren();
  for (const l of lineage) {
    list.append(el("li", { class: l.cached ? "cached" : "" },
      el("code", {}, l.id), ` ${l.op}`, l.parents.length ? ` ← ${l.parents.join(" × ")}` : "",
      el("span", { class: "score" }, ` ${l.passed}/${l.total}`), l.cached ? " (same network, no new calls)" : ""));
  }
}

// For display, fill in short {placeholders} from commondefs (such as {site_name}), as the
// runtime does, and drop the blank edges of triple-quoted text. Long shared blocks stay as
// their {name}, so the diff shows only what evolution changed.
function readable(network, text) {
  const strings = network.commondefs?.replacement_strings || {};
  return text.trim().replace(/\{([a-z_]+)\}/g, (all, name) => {
    const value = strings[name];
    return typeof value === "string" && value.length <= 80 && !value.includes("\n") ? value : all;
  });
}

function renderDiff(original, best) {
  const box = $("diff");
  box.replaceChildren();
  original.tools.forEach((agent, i) => {
    const after = best.tools[i];
    box.append(el("h4", {}, agent.name));
    const pre = el("pre", { class: "diff" });
    for (const d of lineDiff(readable(original, agent.instructions), readable(best, after.instructions))) pre.append(el("span", { class: d.op }, `${d.op === "add" ? "+ " : d.op === "del" ? "- " : "  "}${d.line}\n`));
    box.append(pre);
  });
}

function renderTests(before, after) {
  const body = $("tests");
  body.replaceChildren();
  before.runs.forEach((run, i) => {
    const later = after.runs[i];
    run.score.results.forEach((r, k) => {
      const r2 = later.score.results[k];
      body.append(el("tr", {},
        el("td", {}, run.test), el("td", {}, r.check.type + (r.check.tool ? ` ${r.check.tool}` : "")),
        el("td", { class: r.pass ? "pass" : "fail" }, r.pass ? "pass" : "fail", el("small", {}, ` ${r.detail}`)),
        el("td", { class: r2.pass ? "pass" : "fail" }, r2.pass ? "pass" : "fail", el("small", {}, ` ${r2.detail}`))));
    });
  });
}

// The one check both the Run button and the assistant's run_evolution use. Changes nothing.
function checkRun() {
  if (state.running) return { ok: false, reason: "A run is already going. Wait for it to finish." };
  if (!state.demo) return { ok: false, reason: "The lab is still loading its target site." };
  const s = settings();
  const suite = checkSuite();
  if (!suite) return { ok: false, reason: `The fitness suite has problems: ${$("suite-status").textContent}` };
  if (!s.scripted && (!s.key || !s.model || !s.router)) {
    return { ok: false, reason: "Real model mode needs a router URL, a key and a model in section 1 of the page. Or pick the keyless walkthrough." };
  }
  const calls = s.population * s.generations * suite.length * 2;
  return {
    ok: true, settings: s, suite, mode: s.scripted ? "keyless scripted walkthrough" : "real model", model: s.model,
    population: s.population, generations: s.generations, seed: s.seed, tests: suite.length,
    estimatedModelCalls: s.scripted ? "none: nothing leaves this tab" : `up to about ${calls}, on the visitor's own key`,
  };
}

async function run() {
  const check = checkRun();
  if (!check.ok) {
    log(check.reason);
    return check;
  }
  const { settings: s, suite } = check;
  state.running = true;
  $("run").disabled = true;
  $("log").replaceChildren();
  const d = state.demo;
  const gens = [];
  const mutLog = [];
  try {
    log(`Target model: ${s.model}. Population ${s.population}, up to ${s.generations} generations, seed ${s.seed}.`);
    const result = await evolve({
      seed: d.network(), suite, site: { name: d.name, manifest: d.manifest, registerActions: d.registerActions },
      chat: chatFor(s), model: s.scripted ? "weak-model" : s.model, key: s.key,
      mutate: llmMutator({ complete: completeFor(s), model: s.model, toolsOf: () => d.catalog.map((a) => `website_${a.name}`), log: mutLog }),
      population: s.population, generations: s.generations, rngSeed: s.seed,
      onGeneration: async (g, ranked) => {
        if (!gens.length) {
          const orig = ranked.find((x) => x.op === "original");
          if (orig) gens.push({ label: "original", best: orig.fitness.passed, scores: [orig.fitness.passed] });
        }
        gens.push({ best: ranked[0].fitness.passed, scores: ranked.map((x) => x.fitness.passed) });
        log(`Generation ${g}: best ${ranked[0].fitness.passed}/${ranked[0].fitness.total} checks (${ranked[0].id}, ${ranked[0].fitness.tokens} tokens).`);
        drawChart(gens, ranked[0].fitness.total);
        // The scripted walkthrough finishes in milliseconds; pause so the curve can be watched.
        if (s.scripted) await new Promise((r) => setTimeout(r, 900));
      },
    });
    state.result = result;
    state.lastModel = s.model;
    const rejected = mutLog.filter((m) => m.rejected);
    log(`Done: ${result.original.fitness.passed}/${result.original.fitness.total} → ${result.best.fitness.passed}/${result.best.fitness.total}. ${result.evaluations} networks evaluated, ${rejected.length} proposals dropped by the guards.`);
    // One line per reason, with a count, so the log stays readable.
    const reasons = new Map();
    for (const m of rejected) reasons.set(m.reason, (reasons.get(m.reason) || 0) + 1);
    for (const [reason, n] of reasons) log(`  dropped ${n}× by the guards: ${reason}`);
    renderLineage(result.lineage);
    renderDiff(result.original.network, result.best.network);
    renderTests(result.original.fitness, result.best.fitness);
    const out = await exportSpeciated({ name: d.name, models: [s.scripted ? "weak-model" : s.model], result, suite, tool: location.href });
    state.export = out;
    $("export").value = JSON.stringify({ speciated: out.block }, null, 2);
    $("results").hidden = false;
    return { ok: true, ...summary() };
  } catch (err) {
    log(`Run failed: ${err.message}`);
    return { ok: false, reason: `The run failed: ${err.message}` };
  } finally {
    state.running = false;
    $("run").disabled = false;
  }
}

function download(path, text) {
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type: "application/json" })), download: path.split("/").pop() });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// The latest run, as plain data for the assistant: scores, what failed and what changed.
function summary() {
  const r = state.result;
  if (!r) return { lastRun: null };
  const fails = (f) => f.runs.flatMap((one) => one.score.results.filter((x) => !x.pass)
    .map((x) => ({ test: one.test, check: x.check.type + (x.check.tool ? ` ${x.check.tool}` : ""), detail: x.detail })));
  const added = [];
  const removed = [];
  r.original.network.tools.forEach((agent, i) => {
    for (const d of lineDiff(agent.instructions, r.best.network.tools[i].instructions)) {
      if (d.op === "add") added.push(`${agent.name}: ${d.line}`);
      if (d.op === "del") removed.push(`${agent.name}: ${d.line}`);
    }
  });
  return {
    lastRun: {
      model: state.lastModel,
      original: { checksPassed: r.original.fitness.passed, checksTotal: r.original.fitness.total, tokens: r.original.fitness.tokens, failedChecks: fails(r.original.fitness) },
      fitted: { id: r.best.id, checksPassed: r.best.fitness.passed, checksTotal: r.best.fitness.total, tokens: r.best.fitness.tokens, failedChecks: fails(r.best.fitness) },
      bestPerGeneration: r.history.map((h) => h.best),
      networksEvaluated: r.evaluations,
      instructionLinesAdded: added,
      instructionLinesRemoved: removed,
      exportReady: Boolean(state.export),
    },
  };
}

// The lab as plain data: target, settings, the suite and the latest run.
function getState() {
  if (!state.demo) return { ok: false, reason: "The lab is still loading its target site. Try again in a moment." };
  const s = settings();
  const suite = readSuite();
  return {
    target: { network: state.demo.name, label: state.demo.label },
    mode: s.scripted ? "keyless scripted walkthrough" : "real model",
    model: s.model,
    keyEntered: s.scripted ? null : Boolean(s.key),
    population: s.population, generations: s.generations, seed: s.seed,
    suite: suite.error ? { error: suite.error } : {
      status: $("suite-status").textContent,
      tests: suite.map((t) => ({ name: t.name, query: t.query, checks: t.checks.map((c) => c.type + (c.tool ? ` ${c.tool}` : "")) })),
    },
    running: state.running,
    ...summary(),
  };
}

// Run settings the assistant may change. The key, router and models stay with the visitor.
function setSettings({ population, generations, seed }) {
  if (state.running) return { ok: false, reason: "A run is going. Change settings after it finishes." };
  if (population !== undefined) $("population").value = String(population);
  if (generations !== undefined) $("generations").value = String(generations);
  if (seed !== undefined) $("seed").value = String(seed);
  return { ok: true, ...getState() };
}

function redraft() {
  if (state.running) return { ok: false, reason: "A run is going. Redraft after it finishes." };
  if (!state.demo) return { ok: false, reason: "The lab is still loading its target site." };
  draft();
  return { ok: true, suite: getState().suite };
}

function curated() {
  $("suite").value = JSON.stringify(state.demo.curatedSuite, null, 2);
  checkSuite();
}

async function boot() {
  try {
    state.demo = await loadSite();
  } catch (err) {
    $("suite-status").textContent = `Could not load the demo site: ${err.message}`;
    $("suite-status").className = "bad";
    return;
  }
  $("target-link").href = state.demo.url;
  $("mode-scripted").addEventListener("change", syncMode);
  $("mode-real").addEventListener("change", syncMode);
  $("draft").addEventListener("click", draft);
  $("curated").addEventListener("click", curated);
  $("suite").addEventListener("input", checkSuite);
  $("run").addEventListener("click", () => { run(); });
  $("download").addEventListener("click", () => {
    if (!state.export) return;
    for (const [path, text] of Object.entries(state.export.files)) download(path, text);
  });
  curated();
  syncMode();
}

function syncMode() {
  $("real-settings").hidden = $("mode-scripted").checked;
}

// The page object: the page's buttons and the assistant's site actions call the same code.
export class Lab {
  static page = { getState, setSettings, redraft, checkRun, runEvolution: run };
}

if (typeof document !== "undefined") boot();
export { evaluate };
