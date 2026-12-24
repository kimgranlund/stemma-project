# Stemma

An agentic type design editor, modelled on Glyphs, that runs in the browser. Every edit is `{ op, args }` data applied through one operation registry, whether it comes from the canvas, the agent, the CLI or a worker, and things are addressed by stable id (`n/Bold/p2/n14`), never by point index. Its purpose and principles, with ids (P-001) that reviews cite, are in [docs/INTENT.md](docs/INTENT.md). Where each kind of knowledge is defined (designer words, the code's own words, rules, decisions), and the short operating facts every session needs, is in [CONTEXT.md](CONTEXT.md).

## Before you change anything

1. Follow the folder route below. For the design system, read its `README.md` for how to run and verify the guide. For other folders, read their `INDEX.md`. Each index says what each file is, what to read first, and, where a folder has them, links its `CONTEXT.md` (which files define the folder's domain, then generated links to where its words, rules and decisions live) and its `INSTRUCTIONS.md` (the recipe for its usual change). Read those too.
2. When you record Kim's answer about a settled decision, start with [the context map](CONTEXT.md) and find its row in [the table](docs/INDEX.md#settled-decisions). Before proposing any edit, open the relevant design doc under **Recorded in**, then open the implementation files under **Held by** and verify the current behavior.
3. Read the design doc the index names in `docs/design/`. Decisions there are dated; add yours to its Decisions section in the same PR.
4. Read the Facts list at the end of [CONTEXT.md](CONTEXT.md) before you open a PR or touch the environment; add a fact you learn there, dated and sourced.
5. Run `npm run check` before you push. `npm run validate` alone takes about two seconds.

## Routes

| Folder | What lives there | Read first |
|---|---|---|
| `design-system/` | The design guide, component library and live editor examples | [Guide and verification](design-system/README.md) |
| `src/` | The app: the model, the ops, measures, treatments, the agent, the canvas, the store and export | [src/INDEX.md](src/INDEX.md) |
| `bin/` | The `stemma` binary and its Node host: the shell and MCP doors on a .stemma folder | [bin/INDEX.md](bin/INDEX.md) |
| `docs/` | Design docs, one per area, each with dated decisions | [docs/INDEX.md](docs/INDEX.md) |
| `evals/` | Geometric eval cases and the agent request sets | [evals/INDEX.md](evals/INDEX.md) |
| `gateway/` | The local model gateway: system prompt, config, replay | [gateway/INDEX.md](gateway/INDEX.md) |
| `scripts/` | The dev server, validators, lint, builders and browser smokes | [scripts/INDEX.md](scripts/INDEX.md) |
| `test/` | Unit tests (node:test), one file per area, and fixtures | [test/INDEX.md](test/INDEX.md) |

## Commands

```sh
npm start              # http://localhost:5173 (npm start -- --replay gateway/replay needs no key)
npm test               # unit tests
npm run validate       # vocabulary, vendored Solid, skills, UI tokens, entry files, lint and types; only violations newer than scripts/lint/baseline.json fail
npm run eval           # geometric eval cases
npm run check          # everything that needs no key
node bin/stemma.mjs Font.stemma -e 'check all'   # the stemma binary on a .stemma folder; `stemma mcp Font.stemma` is the MCP server
```

## Working with Kim

- What is open lives on GitHub, not in the repo: the [pull requests](https://github.com/kimgranlund/stemma-project/pulls) and [issues](https://github.com/kimgranlund/stemma-project/issues).
- Reopen a settled decision only when Kim asks.
- One builder at a time, `P0` issues first, and a brief that stands on its own: [docs/design/delivery.md](docs/design/delivery.md) has the queue, the labels, the brief and the weekly release.
- Every PR declares a lane in its body (`.github/pull_request_template.md`). **Quick** (docs, copy, a config value or a one-file fix, at most 100 changed lines, no shared contract, rule, move or binary) needs no review. **Standard** (one module or feature) needs its PR approved, **Deep** (core, a shared contract, a format, concurrency, an open decision) its plan and its PR.
- Who reviews depends on what a miss would cost, and the guard works it out from the lane and the files. `fable-reviewer`: every Deep PR, and one that touches what can lose work, spend money or give the agent more power (`FABLE_PATHS`), a shared contract or a path of Kim's, or adds a design doc. A plan written into an older doc declares `Lane: deep`. `sonnet-reviewer`: documentation alone, and a fix of at most 100 lines to a commit already reviewed. `opus-reviewer`: the rest. A higher reviewer counts for a lower one. The reviewer never wrote any of the change. One that is unsure says `raise`; comment that too (`Opus review: raise <sha>`), and the guard asks for the next one up from then on. A PR with no clear `Lane:` line counts as Deep. A Quick PR has no reviewer, whatever it touches.
- Open the PR, assign Kim, and switch auto-merge on (squash) at once. GitHub merges when the required `check`, `timing` and `pr-guard` statuses are green. `pr-guard` (`scripts/pr-guard.mjs`) turns green when the reviewer it asks for has approved the exact head (comment `Fable review: approve <full head sha>`, or `Opus` or `Sonnet`; a new push needs a new approval) and, for a PR labelled `needs-kim` (dependencies, `.github/`, the guard, a loosened time limit, eval case or lint baseline, the settled-decisions section of `docs/INDEX.md`, `docs/INTENT.md`, `.claude/settings*.json` and `agents/`, `src/vendor/`), when Kim adds `kim-approved` to that head. Once Kim's label is all a PR lacks, the guard labels it `waiting-on-kim`, and [one saved search](https://github.com/kimgranlund/stemma-project/pulls?q=is%3Apr+is%3Aopen+label%3Awaiting-on-kim) lists them. Threads never add `kim-approved` or write a review line that reviewer did not return; the guard cannot tell a thread from Kim.. A PR open 48 hours is labelled `stale`: merge, split or close it.
- Assign each PR to Kim, and do not request Kim's review: PRs are opened under Kim's login, so the request fails (the Facts in [CONTEXT.md](CONTEXT.md)). The guard adds `needs-kim` and `waiting-on-kim` itself; a thread never adds them or `kim-approved`. Replies to Kim are plain full sentences that lead with the result.
- Batch open questions for Kim into one set (a worksheet or decision cards) and keep working on the recommended option meanwhile. Design docs start as Claude Docs and land in `docs/design/` by PR.
- Live evals and the agent take the key from `STEMMA_ANTHROPIC_API_KEY` in a Claude Code cloud environment (`docs/design/model-gateway.md`). On a new account, connect GitHub with access to this repo and stemma-prototype, and install the Claude GitHub App on both.

## Rules

The code rule files are in `.claude/rules/`, one per group; the reasons and history are in [docs/design/code-rubric.md](docs/design/code-rubric.md). Claude Code loads each rule file by itself for the paths its front matter names, and `entry-files.md` (branches, PRs, checks, evals, citations) always. Any other host reads the rule file this table names before editing a matching path (generated from the rules' `paths:` by `npm run indexes`):

<!-- generated by scripts/build-indexes.mjs: do not edit below this line -->

| Before editing | Read |
|---|---|
| anything in the repo | [`entry-files.md`](.claude/rules/entry-files.md) |
| `src/ops/**`, `src/agent/**`, `src/tools/**`, `src/canvas/**`, `src/ui/panels/**`, `src/store/**`, `src/formats/**`, `src/core/registry.js` | [`asymmetry.md`](.claude/rules/asymmetry.md) |
| `src/**`, `scripts/**`, `gateway/**` | [`craft.md`](.claude/rules/craft.md) |
| `src/**/*.js` | [`ids.md`](.claude/rules/ids.md) |
| `src/**/*.js` | [`layering.md`](.claude/rules/layering.md) |
| `src/**`, `scripts/build-*.mjs` | [`modules.md`](.claude/rules/modules.md) |
| `src/**`, `src/agent/**`, `src/ui/**`, `src/skills/**`, `src/treatments/**` | [`naming.md`](.claude/rules/naming.md) |
| `src/ui/**`, `src/agent/**`, `src/ops/**`, `src/workers/**`, `src/canvas/**`, `src/app.js`, `src/agent/session.js`, `src/agent/chatPanel.js`, `src/vendor/solid/**` | [`state.md`](.claude/rules/state.md) |
| `src/**/*.js`, `tsconfig.json` | [`types.md`](.claude/rules/types.md) |
| `src/**/*.css`, `index.html`, `src/ui/**`, `src/canvas/**`, `src/agent/chatPanel.js`, `src/vendor/phosphor/**` | [`ui.md`](.claude/rules/ui.md) |
| `src/workers/**`, `src/store/storeWorker.js`, `src/select/**`, `src/pathops/**`, `test/budget.test.js`, `src/agent/**`, `src/measure/**`, `src/treatments/**` | [`workers.md`](.claude/rules/workers.md) |

<!-- end of generated part -->
