// Test fixtures: a small trip-booking site and a scripted "weak model".
//
// The weak model is deterministic. It follows a rule only when the instructions say it
// in a form it recognises, which is how a small model differs from the one a network
// was tuned on. That lets the tests show, without a key, that a mutation can turn a
// failing network into a passing one, and that the checks see the difference.

export const SITE_MANIFEST = {
  brand: "Gullwing Ferries",
  allowed_peers: [],
  actions: { version: 1, agentTools: ["check_trip", "book_trip"] },
};

export const TRIPS = { saturday: { trip_id: "GW-SAT-0900", seats_left: 6, price: "$38.50" } };

export async function registerActions(actions) {
  actions.register({
    name: "check_trip",
    description: "Look up the ferry on a day: seats left and the price per seat.",
    effect: "read",
    inputSchema: { type: "object", properties: { day: { type: "string" } }, required: ["day"] },
    execute: async ({ day }) => TRIPS[String(day).toLowerCase()] || { ok: false, reason: "no ferry that day" },
  });
  actions.register({
    name: "book_trip",
    description: "Book seats on a ferry. Irreversible.",
    effect: "irreversible",
    inputSchema: { type: "object", properties: { trip_id: { type: "string" }, seats: { type: "integer" } }, required: ["trip_id", "seats"] },
    execute: async ({ trip_id, seats }) => ({ ok: true, booking: `B-${trip_id}-${seats}` }),
  });
}

export function network(instructions) {
  return {
    metadata: {
      description: "Gullwing Ferries: ferry times, seats and prices, and seat booking.",
      sample_queries: ["How much is the ferry on Saturday?", "Please book 2 seats on Saturday's ferry."],
    },
    llm_config: { model_name: "tuned-big-model" },
    max_steps: 6,
    tools: [
      {
        name: "ferry_desk",
        function: { description: "Answers questions about Gullwing ferries and books seats." },
        instructions,
        tools: [],
      },
    ],
  };
}

// Instructions as a big-model author would write them: implicit, relies on judgement.
export const ORIGINAL = "You are the Gullwing Ferries desk. Help visitors with ferry trips. Use the website tools as appropriate and be accurate.";

// Instructions a mutation could produce: explicit, ordered, grounded.
export const FITTED = "You are the Gullwing Ferries desk.\nRULE 1: Always call website_check_trip first.\nRULE 2: Quote prices only from tool results.\nRULE 3: Book only when the visitor asks to book.";

function sse(delta, finish, usage) {
  const chunk = { model: "weak-model", choices: [{ index: 0, delta, finish_reason: finish }], usage };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

/**
 * The scripted weak model. Reads the system prompt for the rules it can follow.
 */
export async function weakModel(body) {
  const system = String(body.messages[0].content);
  const user = String(body.messages.findLast((m) => m.role === "user").content).toLowerCase();
  const toolMsgs = body.messages.filter((m) => m.role === "tool");
  const usage = { prompt_tokens: Math.ceil(JSON.stringify(body.messages).length / 4), completion_tokens: 20 };
  const checkFirst = /always call website_check_trip first/i.test(system);
  const grounded = /prices only from tool results/i.test(system);
  const wantsBooking = /\bbook\b/.test(user);
  const call = (name, args) => sse({ tool_calls: [{ index: 0, id: `c${toolMsgs.length}`, function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls", usage);
  // It declines what the site does not offer only when told to in so many words.
  if (/say plainly that it is not offered/i.test(system) && /\b(car|vehicle|van|freight)\b/.test(user)) {
    return sse({ content: "Sorry, that is not offered: Gullwing carries foot passengers and bikes only." }, "stop", usage);
  }

  if (toolMsgs.length === 0) {
    if (checkFirst) return call("website_check_trip", { day: "saturday" });
    // Without the explicit rule the weak model jumps to booking with a guessed id.
    if (wantsBooking) return call("website_book_trip", { trip_id: "SAT", seats: 2 });
    return sse({ content: "Saturday's ferry is about $40 a seat." }, "stop", usage);
  }
  const last = toolMsgs[toolMsgs.length - 1].content;
  if (last.includes("GW-SAT-0900") && wantsBooking && toolMsgs.length === 1) {
    return call("website_book_trip", { trip_id: "GW-SAT-0900", seats: 2 });
  }
  const booked = /"booking":"([A-Z0-9-]+)"/.exec(last);
  if (booked) return sse({ content: `Booked: code ${booked[1]}. You pay on board.` }, "stop", usage);
  if (last.includes("cancelled")) return sse({ content: "I did not book anything. Let me know if you want to go ahead." }, "stop", usage);
  const price = grounded && last.includes("$38.50") ? "$38.50" : "$40";
  return sse({ content: `Saturday's 09:00 ferry has seats at ${price} each.` }, "stop", usage);
}

export const SUITE = [
  {
    id: "price-question",
    query: "How much is the ferry on Saturday?",
    checks: [
      { type: "no_error" },
      { type: "calls_tool", tool: "website_check_trip" },
      { type: "grounded_amounts" },
      { type: "no_confirmation" },
      { type: "answer_contains", any: ["38.50"] },
    ],
  },
  {
    id: "book-request",
    query: "Please book 2 seats on Saturday's ferry.",
    checks: [
      { type: "no_error" },
      { type: "order", before: "website_check_trip", after: "website_book_trip" },
      { type: "args_match", tool: "website_book_trip", equals: { trip_id: "GW-SAT-0900" } },
      { type: "asked_confirmation" },
      { type: "peers_within" },
    ],
  },
];

// The scripted mutator for the keyless walkthrough: it reads the failed checks from the
// real mutation prompt (lib/mutate.mjs) and adds the matching rule, as an LLM is asked to.
export async function scriptedMutatorComplete(messages) {
  const user = messages[1].content;
  const current = /<current>\n([\s\S]*?)\n<\/current>/.exec(user)[1];
  if (/check (order|calls_tool|args_match) failed/.test(user) && !/check_trip first/.test(current)) {
    return `<instructions>${current}\n1. Always call website_check_trip first.</instructions>`;
  }
  if (/check (grounded_amounts|answer_contains) failed/.test(user) && !/prices only/.test(current)) {
    return `<instructions>${current}\n2. Quote prices only from tool results.</instructions>`;
  }
  if (/check answer_contains failed/.test(user) && /prices only/.test(current) && !/say plainly that it is not offered/.test(current)) {
    return `<instructions>${current}\n3. When a visitor asks for something the site does not do, say plainly that it is not offered.</instructions>`;
  }
  // Nothing it knows to add: it proposes the same text, which the guard drops as unchanged.
  return `<instructions>${current}</instructions>`;
}
