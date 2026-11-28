// pick-variant.js: load the network variant evolved for the model this page runs on.
// Drop-in for any open agentic website. No changes to the runtime. See SPEC.md.
//
//   import { installVariantFetch } from "./pick-variant.js";
//   installVariantFetch({ model: () => currentModelId() });
//
// It wraps fetch. When the runtime fetches a site's agent-manifest.json that carries a
// `speciated` block, it remembers the block. When it then fetches that site's original
// network file, and a variant lists the active model, it serves the variant instead,
// but only if the variant's sha256 matches the manifest. Any mismatch or error serves
// the original, so the page never runs a network the publisher did not publish.
// Peers run on the caller's model (spec §3.2), so this also picks the right variant of
// every partner network this page calls.

/** sha256 hex of a string, with Web Crypto (browsers and Node 18+). */
export async function sha256Hex(text) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function norm(model) {
  return String(model || "").trim().toLowerCase();
}

/**
 * Pick the variant for a model from a speciated block: an exact id first, then a
 * pattern with a trailing "*" (longest pattern wins). Returns null for no match.
 */
export function pickVariant(block, model) {
  const want = norm(model);
  if (!want || !block || block.version !== 1 || !Array.isArray(block.variants)) return null;
  let best = null;
  let bestLen = -1;
  for (const v of block.variants) {
    for (const m of v.models || []) {
      const pat = norm(m);
      if (pat === want) return v;
      if (pat.endsWith("*") && want.startsWith(pat.slice(0, -1)) && pat.length > bestLen) {
        best = v;
        bestLen = pat.length;
      }
    }
  }
  return best;
}

/**
 * Wrap globalThis.fetch so the runtime loads fitted variants.
 *
 * :param opts.model: () => the model id this page runs on now.
 * :param opts.onPick: optional ({base, model, variant, reason}) => void, for the UI or trace.
 * :param opts.fetchImpl: the fetch to wrap (default globalThis.fetch).
 * :return: a function that puts the original fetch back.
 */
export function installVariantFetch({ model, onPick = () => {}, fetchImpl } = {}) {
  const inner = fetchImpl || globalThis.fetch.bind(globalThis);
  // original network URL -> {base, block}
  const originals = new Map();
  const wrapped = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), globalThis.location?.href);
    const href = url.href;
    if (originals.has(href) && (!init || !init.method || init.method === "GET")) {
      const { base, block } = originals.get(href);
      const active = model();
      const variant = pickVariant(block, active);
      if (variant) {
        try {
          const resp = await inner(new URL(variant.hocon, base).href);
          const text = await resp.text();
          if (resp.ok && (await sha256Hex(text)) === variant.sha256) {
            onPick({ base, model: active, variant, reason: "fitted" });
            return new Response(text, { status: 200, headers: { "Content-Type": "application/json" } });
          }
          onPick({ base, model: active, variant, reason: resp.ok ? "hash mismatch, using original" : `HTTP ${resp.status}, using original` });
        } catch (err) {
          onPick({ base, model: active, variant, reason: `error ${err && err.message}, using original` });
        }
      } else {
        onPick({ base, model: active, variant: null, reason: "no variant for this model" });
      }
      return inner(input, init);
    }
    const resp = await inner(input, init);
    if (resp.ok && url.pathname.endsWith("/agent-manifest.json")) {
      try {
        const manifest = await resp.clone().json();
        const block = manifest.speciated;
        if (block && block.version === 1) {
          const base = new URL("./", href).href;
          const entry = (manifest.networks || []).find((n) => n.name === block.network) || (manifest.networks || [])[0];
          if (entry) originals.set(new URL(entry.hocon, base).href, { base, block });
        }
      } catch { /* not JSON: leave it to the runtime */ }
    }
    return resp;
  };
  const saved = globalThis.fetch;
  globalThis.fetch = wrapped;
  return () => { globalThis.fetch = saved; };
}
