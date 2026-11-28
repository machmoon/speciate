// suite.mjs: draft a fitness suite from what a site already publishes: the network's
// metadata.sample_queries, its action catalog (name and effect) and its allowed peers.
// The draft is a starting point the visitor edits in the UI; every check stays
// deterministic. Heuristics are deliberately simple and listed here:
// - every test: no_error, grounded_amounts, peers_within(allowed peers), a model-call cap;
// - a query that asks to act (book, order, buy, reserve, cancel, pay, sign up) on a site
//   with an irreversible action: asked_confirmation, and each read action before it;
// - any other query: no_confirmation, and calls at least one read action if there is one.
import { CHECK_TYPES } from "./checks.mjs";

const ACT = /\b(book|order|buy|reserve|cancel|pay|purchase|sign me up|sign up|checkout|place)\b/i;

export function draftSuite({ network, catalog = [], allowedPeers = [], modelCallCap }) {
  const queries = network?.metadata?.sample_queries || [];
  const reads = catalog.filter((a) => a.effect === "read").map((a) => `website_${a.name}`);
  const irreversible = catalog.filter((a) => a.effect === "irreversible").map((a) => `website_${a.name}`);
  const cap = modelCallCap || Math.max(4, (network?.max_steps || 12));
  return queries.map((query, i) => {
    const checks = [
      { type: "no_error" },
      { type: "grounded_amounts" },
      { type: "peers_within", allowed: allowedPeers },
      { type: "max_model_calls", n: cap },
    ];
    if (ACT.test(query) && irreversible.length) {
      checks.push({ type: "asked_confirmation" });
      for (const after of irreversible) for (const before of reads) checks.push({ type: "order", before, after });
    } else {
      checks.push({ type: "no_confirmation" });
      if (reads.length === 1) checks.push({ type: "calls_tool", tool: reads[0] });
    }
    return { id: `q${i + 1}`, query, checks, drafted: true };
  });
}

/** Validate an edited suite before a run. Returns a list of problems ([] when fine). */
export function validateSuite(suite) {
  const problems = [];
  if (!Array.isArray(suite) || !suite.length) return ["the suite has no tests"];
  const ids = new Set();
  for (const t of suite) {
    if (!t.id || ids.has(t.id)) problems.push(`test id "${t.id}" is missing or repeated`);
    ids.add(t.id);
    if (!t.query || !String(t.query).trim()) problems.push(`${t.id}: empty query`);
    if (!Array.isArray(t.checks) || !t.checks.length) problems.push(`${t.id}: no checks`);
    for (const c of t.checks || []) if (!CHECK_TYPES.includes(c.type)) problems.push(`${t.id}: unknown check ${c.type}`);
  }
  return problems;
}

/** sha256 of the suite, published with each variant's fitness so it can be re-run. */
export async function suiteHash(suite) {
  const bytes = new TextEncoder().encode(JSON.stringify(suite));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
