// registry.mjs: Speciate's published fitness results, and the one lookup over them that
// both the page's action and the shared bridge action use.
//
// registry.json lists, per network and model, how the original network scored on its
// fitness suite and how the fitted variant scored, with the hashes a caller checks.

/**
 * The lookup's arguments, shared by the page action and the bridge action.
 */
export const REGISTRY_INPUT = {
  type: "object",
  additionalProperties: false,
  properties: {
    network: { type: "string", maxLength: 80, description: "A network name, such as gullwing_desk, or part of a site name. Leave it out for every network." },
    model: { type: "string", maxLength: 80, description: "A model id or part of one, such as qwen. Leave it out for every model." },
  },
};

/**
 * Find registry entries, optionally narrowed to one network and one model.
 *
 * :param registry: The parsed registry.json.
 * :param query: {network, model}; each optional, matched case-insensitively, model by
 *   substring so "qwen" finds "alibaba/qwen3.8-flash".
 * :return: {ok, entries, note} or {ok: false, reason}.
 */
export function lookup(registry, { network, model } = {}) {
  if (!registry || !Array.isArray(registry.entries)) {
    return { ok: false, reason: "The registry could not be read." };
  }
  const net = (network || "").trim().toLowerCase();
  const mod = (model || "").trim().toLowerCase();
  const entries = registry.entries.filter((e) =>
    (!net || e.network.toLowerCase() === net || (e.site || "").toLowerCase().includes(net))
    && (!mod || e.model.toLowerCase().includes(mod)));
  return {
    ok: true,
    entries,
    networks: [...new Set(registry.entries.map((e) => e.network))],
    note: entries.length
      ? "Scores are deterministic checks on the runtime trace. A caller verifies the variant's sha256 before using it, and falls back to the original on a mismatch."
      : "Speciate has no published result for that network and model. A publisher can run the lab on their own site to make one.",
  };
}

/**
 * Turn one evolution result into a registry entry.
 *
 * :param args: {network, site, model, modelKind, result, suiteHash, variantSha256, date, lab}
 * :return: The entry.
 */
export function entryFrom({ network, site, model, modelKind, result, suiteHash, variantSha256, date, lab }) {
  return {
    network,
    site,
    model,
    modelKind,
    original: { checksPassed: result.original.fitness.passed, checksTotal: result.original.fitness.total, tokens: result.original.fitness.tokens },
    fitted: { id: result.best.id, checksPassed: result.best.fitness.passed, checksTotal: result.best.fitness.total, tokens: result.best.fitness.tokens, sha256: variantSha256 },
    suiteSha256: suiteHash,
    generations: result.history.length,
    networksEvaluated: result.evaluations,
    date,
    lab,
  };
}
