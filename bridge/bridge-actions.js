// The read Speciate shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls Speciate's network, the bridge loads it in a hidden frame on this origin.
// Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { lookup, REGISTRY_INPUT } from "../lib/registry.mjs";

/**
 * Shares Speciate's published fitness results with every agent site.
 *
 * The registry is public, static data, the same file the page shows, so any site may read
 * it: a caller's assistant can ask whether a network has a variant fitted to its model.
 * The lab itself (settings, runs) is never shared: it acts on one visitor's page.
 */
class BridgeActions {
  /**
   * Every site on the web. The registry holds only public results.
   */
  static EVERY_SITE = ["*"];

  /**
   * The published registry, next to the page.
   */
  static REGISTRY = new URL("../registry.json", import.meta.url).href;

  /**
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(BridgeActions.registryAction());
  }

  /**
   * :return: The shared read, with the same name and input as the page's own action.
   */
  static registryAction() {
    return {
      name: "get_fitness_registry",
      description: "Read Speciate's published fitness results: for each agent network and model, how many trace checks the original network passed, how many the fitted variant passed, their token use, and the variant's sha256. Optionally narrow it to one network and one model. Changes nothing. Call it when someone asks how a network does on a model, or whether a fitted variant exists.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: REGISTRY_INPUT,
      execute: BridgeActions.registry,
    };
  }

  /**
   * :param args: {network, model}, both optional.
   * :return: The matching entries.
   */
  static async registry(args) {
    const response = await fetch(BridgeActions.REGISTRY, { cache: "no-store" });
    if (!response.ok) {
      return { ok: false, reason: `The registry could not be read (HTTP ${response.status}).` };
    }
    return lookup(await response.json(), args || {});
  }
}

// The bridge calls the module's registerActions export.
export const registerActions = BridgeActions.registerActions;
