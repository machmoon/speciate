// harness.mjs: run one candidate network, unmodified runtime, against one test query.
//
// The candidate is served from an in-memory origin by a fetch shim, so it goes through
// the runtime's own fetchManifest -> parseHocon -> AgentNetwork -> validateNetwork gate
// and its own router, tool and action logic. Nothing in runtime/ is patched. The
// harness only (1) answers fetches, (2) registers the site's actions into the engine's
// registry, as the page's site-actions.js would, and (3) records every span and every
// confirmation or consent request.
import { Engine } from "../runtime/engine.js";
import { TraceBus } from "../runtime/trace.js";

export const ORIGIN = "https://candidate.speciate.test";

/**
 * Build the manifest the virtual origin serves for a candidate.
 *
 * :param name: The network name.
 * :param base: The site's real manifest, used for allowed_peers and agentTools.
 * :param router: The chat router base URL the run uses.
 * :return: The manifest.
 */
export function candidateManifest(name, base, router) {
  return {
    brand: base.brand || name,
    networks: [{ name, hocon: `./${name}.network.json` }],
    llm_router: { base_url: router, mock: false, byok_router: router },
    allowed_peers: base.allowed_peers || [],
    peer_policy: base.peer_policy || { mode: "closed" },
    deployment: { mode: "static" },
    // No module path: the harness registers the actions itself (registerActions below),
    // so the runtime's same-origin dynamic import is not needed in Node.
    actions: { version: 1, agentTools: (base.actions && base.actions.agentTools) || [] },
  };
}

/**
 * Run one test on one candidate.
 *
 * :param opts.network: The candidate network config (the .network.json object).
 * :param opts.name: The network name.
 * :param opts.manifest: The site's real manifest.
 * :param opts.registerActions: async ({register}) => void, the site's action module.
 * :param opts.chat: async (body) => Response, the model router (real proxy or scripted).
 * :param opts.model: The model id to run on (the caller's model).
 * :param opts.key: The API key passed to the router, or "".
 * :param opts.query: The user's message.
 * :param opts.confirm: true to approve irreversible actions, false to decline (default).
 * :param opts.peers: Map of URL -> JSON for peer sites the network may fetch.
 * :return: {text, error, events, confirmations, consents, fetched}
 */
export async function runCase(opts) {
  const router = "https://router.speciate.test/v1";
  // In Node the candidate gets its own origin and location is faked. In a page,
  // location is real and must never be assigned: the candidate is served under a path
  // of the page's own origin, so its actions still count as local.
  const inPage = typeof document !== "undefined" && typeof globalThis.location !== "undefined";
  const origin = opts.origin || (inPage ? `${globalThis.location.origin}/__speciate` : ORIGIN);
  const files = new Map();
  files.set(`${origin}/agent-manifest.json`, candidateManifest(opts.name, opts.manifest, router));
  files.set(`${origin}/${opts.name}.network.json`, opts.network);
  for (const [url, body] of opts.peers || []) files.set(new URL(url).href, body);
  const fetched = [];
  const confirmations = [];
  const consents = [];
  const actionCalls = [];
  const saved = { fetch: globalThis.fetch, location: globalThis.location };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input)).href;
    fetched.push(url);
    if (url === `${router}/chat/completions`) return opts.chat(JSON.parse(init.body));
    if (files.has(url)) {
      return new Response(JSON.stringify(files.get(url)), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("Not found", { status: 404 });
  };
  // The runtime reads location.origin to decide that the actions run on this page.
  if (!inPage) globalThis.location = { origin: new URL(origin).origin, href: `${origin}/` };
  const trace = new TraceBus();
  let text = "";
  let error = "";
  try {
    const engine = new Engine({ originUrl: origin, trace, byokKey: opts.key || "speciate-harness", modelOverride: opts.model });
    engine.onActionConfirm = async (items) => {
      confirmations.push(items);
      return opts.confirm === true;
    };
    engine.onConsent = async (info) => {
      consents.push(info);
      return (opts.allowPeers || []).includes(info.peerOrigin) ? "allow" : "decline";
    };
    const { network } = await engine.loadTop();
    if (opts.registerActions) {
      // Wrap each action so the run records what really ran and what it returned: the
      // grounding source for the answer checks.
      await opts.registerActions({
        register: (def) => engine.actions.register({ base: engine.top.base, network: network.name }, {
          ...def,
          execute: async (args, extra) => {
            const result = await def.execute(args, extra);
            actionCalls.push({ name: def.name, effect: def.effect || "write", args, result });
            return result;
          },
        }),
      });
    }
    const result = await engine.runTurn(opts.query);
    text = result.text || "";
  } catch (err) {
    error = String(err && err.message ? err.message : err);
  } finally {
    globalThis.fetch = saved.fetch;
    if (!inPage) {
      if (saved.location === undefined) delete globalThis.location; else globalThis.location = saved.location;
    }
  }
  return { origin, router, text, error, events: trace.events, confirmations, consents, fetched, actionCalls };
}
