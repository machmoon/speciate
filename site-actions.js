// Registers the Speciate lab's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps the same function the page's own buttons call (app.js, Lab.page).
import { Lab } from "./app.js";
import { lookup, REGISTRY_INPUT } from "./lib/registry.mjs";

/**
 * Describes the lab's operations as actions the assistant can call.
 */
class SiteActions {
  /**
   * The published fitness results, next to this file.
   */
  static REGISTRY = new URL("./registry.json", import.meta.url).href;

  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.labStateAction());
    actions.register(SiteActions.registryAction());
    actions.register(SiteActions.settingsAction());
    actions.register(SiteActions.redraftAction());
    actions.register(SiteActions.runAction());
  }

  /**
   * :return: The read of the lab's target, settings, suite and latest run.
   */
  static labStateAction() {
    return {
      name: "get_lab_state",
      description: "Read the lab on this page: the target network, the mode (keyless scripted walkthrough or a real model on the visitor's key), the model, population, generations and seed, the fitness suite's tests and checks, whether a run is going, and the latest run: checks passed by the original and by the fitted variant, which checks failed and why, the best score per generation, and the instruction lines evolution added or removed. Call it before answering about the lab or a run, and again in each turn that needs it: the visitor can also use the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: SiteActions.labState,
    };
  }

  /**
   * :return: The lab state, as plain data.
   */
  static labState() {
    return Lab.page.getState();
  }

  /**
   * :return: The read of Speciate's published fitness results.
   */
  static registryAction() {
    return {
      name: "get_fitness_registry",
      description: "Read Speciate's published fitness results: for each agent network and model, how many trace checks the original network passed, how many the fitted variant passed, their token use, and the variant's sha256. Optionally narrow it to one network and one model. Changes nothing. Call it when someone asks how a network does on a model, or whether a fitted variant exists.",
      effect: "read",
      inputSchema: REGISTRY_INPUT,
      execute: SiteActions.registry,
    };
  }

  /**
   * :param args: {network, model}, both optional.
   * :return: The matching entries.
   */
  static async registry(args) {
    const response = await fetch(SiteActions.REGISTRY, { cache: "no-store" });
    if (!response.ok) {
      return { ok: false, reason: `The registry could not be read (HTTP ${response.status}).` };
    }
    return lookup(await response.json(), args || {});
  }

  /**
   * :return: The write that changes population, generations or seed.
   */
  static settingsAction() {
    return {
      name: "set_run_settings",
      description: "Change the lab's population, number of generations or random seed on the page, when the visitor asks. The visitor can change them back on the page. It never changes the mode, provider, key or model: the visitor sets those in section 1 of the page. Returns the new lab state, or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          population: { type: "integer", minimum: 2, maximum: 12, description: "Variants per generation." },
          generations: { type: "integer", minimum: 1, maximum: 8, description: "Most generations to run." },
          seed: { type: "integer", minimum: 0, maximum: 1000000, description: "Random seed. The same seed replays the same run." },
        },
      },
      execute: SiteActions.setSettings,
    };
  }

  /**
   * :param args: The validated settings.
   * :return: The new lab state.
   */
  static setSettings(args) {
    return Lab.page.setSettings(args);
  }

  /**
   * :return: The write that redrafts the fitness suite.
   */
  static redraftAction() {
    return {
      name: "redraft_suite",
      description: "Draft the fitness suite again from the target network's sample queries and its site actions, as the page's Draft button does. It replaces any edits the visitor made to the suite on the page, so call it only when the visitor asks. Returns the new suite.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: SiteActions.redraft,
    };
  }

  /**
   * :return: The redrafted suite.
   */
  static redraft() {
    return Lab.page.redraft();
  }

  /**
   * :return: The irreversible run, which the visitor confirms first.
   */
  static runAction() {
    return {
      name: "run_evolution",
      description: "Run evolution in the lab with the page's current settings and suite, as the page's Run button does, and wait for it to finish. In real model mode it spends the visitor's own model budget. The browser asks the visitor to confirm. Returns the run: checks passed before and after, failed checks, the best per generation and the instruction lines added, or ok false with a reason.",
      effect: "irreversible",
      timeoutMs: 300000,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: SiteActions.run,
    };
  }

  /**
   * :return: The run summary, or {ok: false, reason}.
   */
  static run() {
    return Lab.page.runEvolution();
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;

