// scripted_router.mjs: a local OpenAI-compatible router for the keyless assistant check.
// It makes no model call. It plays the page assistant through one fixed plan, so the check
// tests the plumbing (runtime → site actions → dialog → tool results → answer), not a model:
//   no tool results yet      → call website_get_lab_state
//   one tool result          → call website_run_evolution
//   two or more tool results → answer, quoting numbers parsed from the last tool result
// A peer request (no website_get_lab_state offered) reads the registry, then answers.
import { once } from "node:events";
import http from "node:http";

export class ScriptedRouter {
  /**
   * :param model: optional async (body) => Response, such as demo/gullwing.mjs weakModel.
   *   When set, every chat request is answered by it instead of the fixed lab plan.
   */
  constructor(model = null, delayMs = 0) {
    this.records = [];
    this.calls = 0;
    this.model = model;
    // A pause before each reply, so recorded takes read like a real model's pace.
    this.delayMs = delayMs;
  }

  async listen(port) {
    this.server = http.createServer((req, res) => this.handle(req, res));
    this.server.listen(port, "127.0.0.1");
    await once(this.server, "listening");
    return this.server.address().port;
  }

  async close() {
    if (this.server) await new Promise((r) => this.server.close(r));
  }

  send(res, status, type, body) {
    res.writeHead(status, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, content-type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      // Lets a page on a public https origin (the hosted site) call this loopback router.
      "Access-Control-Allow-Private-Network": "true",
      "Cache-Control": "no-store",
      "Content-Type": type,
    });
    res.end(body);
  }

  async handle(req, res) {
    if (req.method === "OPTIONS") return this.send(res, 204, "text/plain", "");
    if (req.method === "GET" && req.url.startsWith("/v1/models")) {
      return this.send(res, 200, "application/json", JSON.stringify({ object: "list", data: ["scripted", "weak-model", "other-model"].map((id) => ({ id, object: "model" })) }));
    }
    if (req.method !== "POST" || !req.url.startsWith("/v1/chat/completions")) return this.send(res, 404, "text/plain", "not found");
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    const tools = (parsed.tools || []).map((t) => String(t.function?.name));
    const results = (parsed.messages || []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
    if (this.model) {
      const system = String(parsed.messages?.find((m) => m.role === "system")?.content || "");
      const answer = await this.model(parsed);
      const text = await answer.text();
      const call = /"name":"([a-z_]+)"/.exec(text);
      this.records.push({ model: parsed.model, tools, toolResults: results.length, reply: call ? call[1] : "text", systemHasFittedRule: /always call website_check_trip first/i.test(system), lastResultHead: results.length ? results.at(-1).slice(0, 300) : null });
      return this.send(res, 200, "text/event-stream", text);
    }
    const reply = this.decide(tools, results);
    // Names and counts only, never the key or the messages.
    this.records.push({ tools, toolResults: results.length, reply: reply.tool || "text", lastResultHead: results.length ? results[results.length - 1].slice(0, 300) : null });
    return this.send(res, 200, "text/event-stream", this.stream(parsed.model, reply));
  }

  decide(tools, results) {
    if (!tools.includes("website_get_lab_state")) {
      if (results.length === 0 && tools.includes("website_get_fitness_registry")) return { tool: "website_get_fitness_registry", args: { model: "weak" } };
      return { text: `PEER_FINAL: tools=${tools.join(",")} ${ScriptedRouter.numbers(results.at(-1) || "")}` };
    }
    if (results.length === 0) return { tool: "website_get_lab_state", args: {} };
    if (results.length === 1) return { tool: "website_run_evolution", args: {} };
    return { text: ScriptedRouter.labAnswer(results.at(-1)) };
  }

  // The plan's answer in plain words, built only from the run_evolution result.
  static labAnswer(text) {
    const passed = [...text.matchAll(/"checksPassed":\s*(\d+)/g)].map((m) => m[1]);
    const total = [...text.matchAll(/"checksTotal":\s*(\d+)/g)].map((m) => m[1]);
    const failed = [...text.matchAll(/"test":\s*"([^"]+)",\s*"check":\s*"([^"]+)"/g)].map((m) => `- ${m[1]}: ${m[2]}`);
    const added = (/"instructionLinesAdded":\s*\[([^\]]*)\]/.exec(text) || [])[1] || "";
    const rules = [...added.matchAll(/"[a-z_]+: ([^"]+)"/g)].map((m) => `- ${m[1]}`);
    return [
      `Done. The original network passed ${passed[0]} of ${total[0]} checks; the fitted variant passes ${passed[1]} of ${total[1]}.`,
      "",
      "On the original, these checks failed:",
      ...failed,
      "",
      "Evolution added these rules:",
      ...rules,
    ].join("\n");
  }

  // Pull the run's numbers out of a tool result, so the answer can only repeat what ran.
  static numbers(text) {
    const passed = [...text.matchAll(/"checksPassed":\s*(\d+)/g)].map((m) => m[1]);
    const total = [...text.matchAll(/"checksTotal":\s*(\d+)/g)].map((m) => m[1]);
    const failed = [...text.matchAll(/"check":\s*"([^"]+)"/g)].map((m) => m[1]);
    const status = (text.match(/"status":\s*"([a-z]+)"/) || [])[1] || "";
    return `status=${status} original=${passed[0]}/${total[0]} fitted=${passed[1]}/${total[1]} failedOnOriginal=[${failed.join("; ")}]`;
  }

  stream(model, reply) {
    let delta;
    if (reply.tool) {
      this.calls += 1;
      delta = { role: "assistant", tool_calls: [{ index: 0, id: `call_s_${this.calls}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] };
    } else {
      delta = { role: "assistant", content: reply.text };
    }
    const chunk = { id: "chatcmpl-s", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: reply.tool ? "tool_calls" : "stop" }] };
    const usage = { id: "chatcmpl-s", object: "chat.completion.chunk", model, choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } };
    return `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`;
  }
}
