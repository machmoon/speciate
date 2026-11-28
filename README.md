# Speciate

**Evolve agent networks for the model they really run on.**

Live: **https://machmoon.github.io/speciate/** (the lab and its assistant) · demo partner site: **https://machmoon.github.io/speciate/demo/gullwing_site/**
Network URLs for other agent sites: `https://machmoon.github.io/speciate/speciate_lab` and `https://machmoon.github.io/speciate/demo/gullwing_site/gullwing_desk`.

On the open agentic web, a site's agent network is run by *strangers' models*. The spec makes `llm_config` only a hint (the caller's router wins, §2.1), and a peer network runs on the caller's model (§3.2). Model compatibility is listed as an open problem (§3.2, §7). A network tuned on a big model gets run on someone's small flash model, and it breaks without anyone noticing: it makes up prices, books with guessed ids, or never declines what the site can't do.

Speciate measures that, then fixes it with evolution:

1. **Fitness is deterministic.** Each test is a visitor query plus checks on the *runtime trace*: which website tools ran, in what order, with which arguments, whether every amount in the answer appears in a tool result, whether the visitor was asked to confirm, which origins were contacted, and step and token caps. **No LLM judge.**
2. **A model proposes; code decides.** An LLM mutator rewrites only the `instructions`, prompted with the exact checks that failed. Guards drop proposals that add site data (prices, ids), grow too long, or change nothing. Evolution uses seeded mutation, crossover, elitism and Pareto ranking on (checks passed ↑, tokens ↓). A sha256 fitness cache means a repeated network costs no model calls.
3. **Publish with evidence.** The survivor is exported as a `speciated` block for the site's own `agent-manifest.json` ([SPEC.md](SPEC.md)). Each variant comes with the models it was fitted to, its sha256, and its fitness against the original's.
4. **Callers load the right species.** [`pick-variant.js`](pick-variant.js) is about 100 lines with no dependencies and no runtime changes. It wraps `fetch`, so when the runtime loads a network, the page gets the variant fitted to *its* model, only if the hash matches. Otherwise it fails closed to the publisher's original. That includes partner networks, which run on the caller's model.

Everything runs on the **unmodified** agentic-web runtime (`runtime/` is a byte-identical copy), headless in Node or in the visitor's tab.

## What's in the repo

| Path | What it is |
|---|---|
| `index.html`, `app.js` | The Speciate lab: target site, fitness suite editor, evolution with a live chart, before/after check table, instructions diff, family tree, export. Keyless scripted walkthrough or a real model on your own key. |
| `speciate_lab.hocon`, `agent-manifest.json`, `site-actions.js`, `site.js` | Speciate is itself an open agentic website (MVP Profile 0.3). Its assistant reads the lab, changes settings, runs evolution behind a confirmation dialog, and explains the result. |
| `bridge/bridge-actions.js`, `registry.json` | The published fitness registry, shared with **every** agent site over the action bridge. Another site's assistant can ask "is there a variant of network X fitted to my model?" |
| `demo/gullwing_site/` | **Gullwing Ferries**, a demo agentic site with real site actions (`check_trip` reads, `book_trip` is irreversible), its own curated fitness suite, a published `speciated` block and `pick-variant.js` mounted. |
| `lib/` | harness (runs a candidate through the real Engine), 13 trace checks, evolve, LLM mutator plus guards, suite drafting, export, diff, registry |
| `tools/speciate_site.mjs` | CLI: evolve any site folder for a model and publish the variant into its manifest |
| `tools/check_*.mjs`, `tools/scripted_router.mjs` | Headless Chrome checks: the lab, its assistant's full agent loop, and Gullwing before/after. These use a local scripted router, so no key is needed. |
| `SPEC.md` | The `speciated` manifest extension |

## Run it

```sh
npm test                                     # 26 tests, no key, no network
node <agentify-website skill>/scripts/serve_site.mjs . --port 8471
open http://127.0.0.1:8471/                  # the lab; "Run evolution" works keyless
```

Gullwing on a second origin:

```sh
node <skill>/scripts/serve_site.mjs demo/gullwing_site --port 8473 --host localhost
```

To evolve a site for a real model, on your own key:

```sh
node tools/speciate_site.mjs demo/gullwing_site --model <model id> \
  --router https://openrouter.ai/api/v1 --key-file .openrouter-key --publish --registry
node tools/build_registry.mjs
```

## Results

| Network | Model | Original | Fitted | How |
|---|---|---|---|---|
| gullwing_desk | `weak-model` (scripted, keyless) | 10/17 | 17/17 | population 6, seed 7, 4 networks evaluated |
| gullwing_desk | `openai-fast` (real, free Pollinations endpoint) | 16/17 | 17/17 | population 3, 2 generations, seed 7, 4 networks evaluated, 21.5 min |

The keyless model is **scripted**: it follows a rule only when the instructions state it literally, which is how small models differ from the model a network was written for. It shows the method end to end and replays exactly from its seed.

The `openai-fast` row is a **real model** run through `tools/speciate_site.mjs` against Pollinations' free OpenAI-compatible endpoint (no key). The original missed one check, declining a vehicle booking it cannot make; the fitted variant numbers its rules and adds a worked example and passes all 17. This is one run on a nondeterministic model, and the gap was a single check, so read it as one data point, not a benchmark. Real-model results go into `registry.json` from `registry.real.json`.

What the fitted Gullwing variant changes, in a real browser on the same site:

- **Original:** "Saturday's ferry is about $40 a seat." That price is made up. It tries to book with a guessed trip id, which the site refuses. Asked about taking a car, it quotes a price again.
- **Fitted:** "Saturday's 09:00 ferry has seats at $38.50 each." That comes from `check_trip`. It books `GW-SAT-0900` through the confirmation dialog and gives code GW-SAT-4100. Asked about a car: "Sorry, that is not offered."

## Honest limits

- The hosted lab evolves the bundled demo site. A remote site's own actions can't run cross-origin, so publishers run Speciate on their own site (the lab or the CLI) and publish the block themselves.
- Speciate mutates only instructions. A variant goes through the same `validateNetwork` gate, the same `allowed_peers` and the same consent cards as the original, so it can't widen what a network may reach.
- Fitness is only as good as the suite. Checks are deterministic and inspectable, but they test what you wrote down.

## License

The runtime in `runtime/` keeps its own license (`runtime/LICENSE.txt`). Speciate's own code is MIT.
