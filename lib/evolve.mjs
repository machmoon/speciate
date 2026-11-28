// evolve.mjs: evolve model-specific variants of an agent network.
//
// The model only proposes (mutate). Code decides who survives: fitness is the pass count
// of deterministic trace checks (checks.mjs) from runs of the unmodified runtime
// (harness.mjs), with tokens as the second objective. Seeded, so a run can be replayed.
import { runCase } from "./harness.mjs";
import { scoreRun, tokensUsed } from "./checks.mjs";

/** Small seeded PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clone = (x) => JSON.parse(JSON.stringify(x));

/** sha256 hex of a network's canonical JSON. */
export async function digest(network) {
  const bytes = new TextEncoder().encode(JSON.stringify(network));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Score a network on a suite: every test runs once through the runtime.
 * :return: {passed, total, tokens, failures: [{test, query, type, detail}], runs}
 */
export async function evaluate(net, ctx) {
  let passed = 0;
  let total = 0;
  let tokens = 0;
  const failures = [];
  const runs = [];
  for (const t of ctx.suite) {
    const run = await runCase({ ...ctx.site, network: net, chat: ctx.chat, model: ctx.model, key: ctx.key, query: t.query });
    const s = scoreRun(t, run);
    passed += s.passed;
    total += s.total;
    tokens += tokensUsed(run);
    for (const r of s.results) if (!r.pass) failures.push({ test: t.id, query: t.query, type: r.check.type, check: r.check, detail: r.detail });
    runs.push({ test: t.id, text: run.text, error: run.error, score: s });
  }
  return { passed, total, tokens, failures, runs };
}

/** a dominates b on (passed max, tokens min). */
export function dominates(a, b) {
  return a.passed >= b.passed && a.tokens <= b.tokens && (a.passed > b.passed || a.tokens < b.tokens);
}

/** Rank: pass count first, then Pareto non-domination, then fewer tokens. */
export function rank(pop) {
  return [...pop].sort((x, y) => {
    if (y.fitness.passed !== x.fitness.passed) return y.fitness.passed - x.fitness.passed;
    const dx = pop.filter((o) => dominates(o.fitness, x.fitness)).length;
    const dy = pop.filter((o) => dominates(o.fitness, y.fitness)).length;
    if (dx !== dy) return dx - dy;
    return x.fitness.tokens - y.fitness.tokens;
  });
}

/** Crossover: each agent's instructions from one parent or the other. */
export function crossover(a, b, rand) {
  const child = clone(a);
  child.tools.forEach((agent, i) => {
    const other = b.tools.find((x) => x.name === agent.name);
    if (other && rand() < 0.5) child.tools[i].instructions = other.instructions;
  });
  return child;
}

/**
 * Run the evolution.
 *
 * :param opts.seed: The network to adapt (the published original).
 * :param opts.mutate: async ({network, agent, failures, rand}) => new instructions string.
 *   In production an LLM rewrites; tests use a scripted mutator.
 * :param opts.population, opts.generations, opts.rngSeed
 * :param opts.onGeneration: (gen, ranked) => void or a promise, for the live UI (awaited).
 * :return: {best, history, lineage}
 */
export async function evolve(opts) {
  const ctx = { suite: opts.suite, site: opts.site, chat: opts.chat, model: opts.model, key: opts.key };
  const rand = rng(opts.rngSeed ?? 1);
  const size = opts.population ?? 6;
  const lineage = [];
  let nextId = 0;
  // Fitness by network hash: an unchanged or repeated child costs no model calls.
  const cache = new Map();
  let evaluations = 0;
  const make = async (network, parents, op) => {
    const sha256 = await digest(network);
    const cached = cache.has(sha256);
    if (!cached) { cache.set(sha256, await evaluate(network, ctx)); evaluations += 1; }
    const ind = { id: `n${nextId++}`, network, parents, op, sha256, fitness: cache.get(sha256) };
    lineage.push({ id: ind.id, parents, op, sha256, cached, passed: ind.fitness.passed, total: ind.fitness.total, tokens: ind.fitness.tokens });
    return ind;
  };
  const mutant = async (parent) => {
    const net = clone(parent.network);
    const i = Math.floor(rand() * net.tools.length);
    const agent = net.tools[i];
    net.tools[i].instructions = await opts.mutate({ network: net, agent, failures: parent.fitness.failures, rand });
    return make(net, [parent.id], `mutate:${agent.name}`);
  };

  const origin = await make(clone(opts.seed), [], "original");
  let pop = [origin];
  while (pop.length < size) pop.push(await mutant(origin));
  const history = [];
  for (let gen = 0; gen < (opts.generations ?? 3); gen++) {
    const ranked = rank(pop);
    history.push({ gen, best: ranked[0].fitness.passed, total: ranked[0].fitness.total, tokens: ranked[0].fitness.tokens, ids: ranked.map((x) => x.id) });
    await opts.onGeneration?.(gen, ranked);
    if (ranked[0].fitness.passed === ranked[0].fitness.total && gen > 0) break;
    const elite = ranked.slice(0, Math.max(2, Math.ceil(size / 3)));
    const children = [];
    while (elite.length + children.length < size) {
      const a = elite[Math.floor(rand() * elite.length)];
      if (rand() < 0.3 && elite.length > 1) {
        const b = elite.find((x) => x !== a);
        children.push(await make(crossover(a.network, b.network, rand), [a.id, b.id], "crossover"));
      } else {
        children.push(await mutant(a));
      }
    }
    pop = [...elite, ...children];
  }
  const ranked = rank(pop);
  return { best: ranked[0], original: origin, history, lineage, evaluations };
}
