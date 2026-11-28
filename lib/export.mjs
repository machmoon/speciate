// export.mjs: turn an evolution result into what a publisher adds to their site:
// a `speciated` block for agent-manifest.json and the variant + suite files (SPEC.md).
import { sha256Hex } from "../pick-variant.js";
import { suiteHash } from "./suite.mjs";

export function slug(model) {
  return String(model).toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * :param opts.name: The network name.
 * :param opts.models: The model ids (or "family/*" patterns) the variant is fitted for.
 * :param opts.result: evolve() output.
 * :param opts.suite: The suite used.
 * :param opts.block: An existing speciated block to merge into (other models' variants).
 * :param opts.tool: URL of the tool that produced it (for provenance).
 * :param opts.date: ISO date (default today).
 * :return: {block, files: {path: text}}
 */
export async function exportSpeciated({ name, models, result, suite, block, tool = "", date }) {
  const day = date || new Date().toISOString().slice(0, 10);
  const variantText = JSON.stringify(result.best.network);
  const suiteText = JSON.stringify(suite);
  const variantPath = `./speciated/${name}.${slug(models[0])}.network.json`;
  const suitePath = `./speciated/${name}.suite.json`;
  const fit = (f) => ({ passed: f.passed, total: f.total, tokens: f.tokens });
  const variant = {
    models,
    hocon: variantPath,
    sha256: await sha256Hex(variantText),
    fitness: fit(result.best.fitness),
    original_fitness: fit(result.original.fitness),
    generations: result.history.length,
    evaluations: result.evaluations,
    evolved_at: day,
  };
  const prior = (block && block.variants) || [];
  const keep = prior.filter((v) => !(v.models || []).some((m) => models.includes(m)));
  return {
    block: {
      version: 1,
      network: name,
      suite: { url: suitePath, sha256: await suiteHash(suite) },
      tool,
      variants: [...keep, variant],
    },
    files: { [variantPath]: variantText, [suitePath]: suiteText },
  };
}
