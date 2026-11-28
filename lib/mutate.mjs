// mutate.mjs: the LLM mutation operator. The model proposes one small rewrite of one
// agent's instructions, aimed at the checks that failed. It never decides fitness; the
// child is scored like any other candidate. A proposal that breaks the guards below is
// discarded and the parent's instructions are kept (recorded, so the UI can show it).

export const OPERATORS = {
  add_rule: "Add one short, explicit, numbered rule that would fix the most important failure. Keep everything else.",
  tighten: "Rewrite the instructions to be shorter and more explicit: imperative sentences, one rule per line. Keep every rule that already works.",
  add_example: "Add one short worked example (visitor message, then the tool calls in order, then the answer shape) that shows the correct behaviour. Use placeholders such as <price>, never real values.",
  reorder: "Put the steps the agent must take in the order it must take them, as a numbered list. Keep the wording otherwise.",
};

export const MAX_CHARS = 4000;

/**
 * Build the chat messages for one mutation.
 *
 * :param agent: The agent spec ({name, instructions}).
 * :param tools: Tool names the agent can call (including website_* tools).
 * :param failures: [{test, query, type, detail}] from evolve.evaluate.
 * :param operator: A key of OPERATORS.
 * :return: OpenAI-style messages.
 */
export function mutationPrompt({ agent, tools, failures, operator, model }) {
  const shown = failures.slice(0, 8).map((f) => `- test "${f.test}" (visitor: "${f.query}"): check ${f.type} failed: ${f.detail}`).join("\n") || "- none (make it shorter without losing behaviour)";
  return [
    {
      role: "system",
      content: [
        "You adapt an agent's instructions so that a smaller model follows them reliably.",
        `The instructions will run on the model "${model}". Small models follow explicit, ordered, literal rules better than judgement calls.`,
        "Rules for your output:",
        "- Return only the new instructions inside <instructions>...</instructions>.",
        "- Never put prices, ids, dates, times or other site data in the instructions: the agent must read them with its tools.",
        "- Do not add tools, demo modes or claims about what the site can do.",
        `- At most ${MAX_CHARS} characters.`,
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `Agent: ${agent.name}`,
        `Tools it can call: ${tools.join(", ") || "(none)"}`,
        "Current instructions:",
        "<current>",
        agent.instructions,
        "</current>",
        "Deterministic checks that failed on the target model:",
        shown,
        `Operator: ${OPERATORS[operator]}`,
      ].join("\n"),
    },
  ];
}

/**
 * Check a proposed rewrite. Returns "" when it is acceptable, else the reason.
 */
export function guard(proposed, parent) {
  if (!proposed || !proposed.trim()) return "empty";
  if (proposed.length > MAX_CHARS) return `too long (${proposed.length} chars)`;
  if (/demo_mode/i.test(proposed)) return "mentions demo_mode";
  const amounts = (s) => new Set(s.match(/[$€£]\s?\d+(?:[.,]\d+)?/g) || []);
  const before = amounts(parent);
  const added = [...amounts(proposed)].filter((a) => !before.has(a));
  if (added.length) return `adds site data ${added.join(", ")}`;
  if (proposed.trim() === parent.trim()) return "unchanged";
  return "";
}

export function extract(text) {
  const m = /<instructions>([\s\S]*?)<\/instructions>/i.exec(text || "");
  return m ? m[1].trim() : "";
}

/**
 * Make a mutate function for evolve().
 *
 * :param complete: async (messages) => string, one model completion.
 * :param model: The target model id, named in the prompt.
 * :param toolsOf: (network, agent) => tool names, for the prompt.
 * :param log: optional array that receives {operator, rejected, reason} per call.
 */
export function llmMutator({ complete, model, toolsOf = (n, a) => a.tools || [], log = [] }) {
  const ops = Object.keys(OPERATORS);
  return async ({ network, agent, failures, rand }) => {
    const operator = failures.length ? ops[Math.floor(rand() * ops.length)] : "tighten";
    const messages = mutationPrompt({ agent, tools: toolsOf(network, agent), failures, operator, model });
    let proposed = "";
    let reason = "";
    try {
      proposed = extract(await complete(messages));
      reason = guard(proposed, agent.instructions);
    } catch (err) {
      reason = `model error: ${String(err && err.message ? err.message : err).slice(0, 200)}`;
    }
    log.push({ agent: agent.name, operator, rejected: !!reason, reason });
    return reason ? agent.instructions : proposed;
  };
}

/**
 * One non-streamed completion from an OpenAI-compatible router (Otari, OpenRouter,
 * OpenAI). The key is the visitor's, held in memory only.
 */
export function openaiComplete({ baseUrl, key, model, temperature = 0.7, fetchImpl }) {
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  return async (messages) => {
    const resp = await doFetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model, messages, temperature }),
    });
    if (!resp.ok) throw new Error(`mutator HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
    const json = await resp.json();
    return json.choices?.[0]?.message?.content || "";
  };
}
