# Stemma handoff

Written 15 December 2026, about 05:00 UTC, and refreshed later the same day after #368 to #406 merged, so that a fresh Claude session (possibly on another account) can pick Stemma up with no other context. Read this file first, then the repo's root `CLAUDE.md`.

## 1. What Stemma is

Stemma is an agentic type design editor, modelled on Glyphs, that runs in the browser. Every edit is `{ op, args }` data applied through one operation registry, whether it comes from the canvas, the chat agent, the CLI, an MCP host or a worker. The owner is Kim Granlund (GitHub `kimgranlund`).

## 2. Repositories

| Repo | What it is | State |
|---|---|---|
| [kimgranlund/stemma-project](https://github.com/kimgranlund/stemma-project) | **The app.** Plain JS, no build step, Node 22+. All current work happens here. | `main` at `e38e709` (#403) or later at the refresh. |
| [kimgranlund/stemma-prototype](https://github.com/kimgranlund/stemma-prototype) | The groundwork: a sourced registry of FontLab, Glyphs and RoboFont features, a tool-neutral ontology, computed SVG figures, the atlas page. Python + Node, its own ticket queue in `docs/tasks/`. | `main` at `d6aadbf` (ticket 0223). No open PRs or issues. |

Start in stemma-project: read `CLAUDE.md`, then the `INDEX.md` of the folder you will change, then the design doc it names in `docs/design/`. The code rubric is in `.claude/rules/` (the always-loaded one is `entry-files.md`). The README is long but current and is the best single tour of behaviour.

Commands (stemma-project):

```sh
npm start                              # http://localhost:5173; chat is live if a key is set
npm start -- --replay gateway/replay   # chat replays a recorded run: no key, no network
npm test                               # unit tests (node:test)
npm run validate                       # vocabulary, skills, entry files, lint, types (~2 s)
npm run eval                           # geometric eval cases
npm run check                          # everything that needs no key; run before every push
node bin/stemma.mjs Font.stemma -e 'check all'   # the stemma binary; `stemma mcp Font.stemma` is the MCP server
```

## 3. Project instructions (verbatim, from the claude.ai project settings)

These are Kim's standing rules. If the new session is a claude.ai project, paste them into its project instructions.

> Stemma is an agentic type design editor, modelled on Glyphs, that runs in the web browser as an installable app and works offline from v1 (fonts stored in the Origin Private File System). Tools run as runtime JS functions behind one composable API, with Web Workers for heavy, font-wide work. SVG is the live rendering surface for both the UI and glyph shapes.
>
> Architecture rules
> - One operation kernel. Every edit is { op, args } data applied through the registry, whether it comes from the canvas, the agent, the CLI or a worker. Only L0 operations change geometry; L1 measures, L2 treatments, L3 font jobs and L4 intent compile down to L0.
> - Every tool has a CLI spelling, so a chat transcript replays as a script.
> - Address things by stable id (a/Bold/p2/n14) or by selector, never by name or point index.
> - The main thread owns the model, history and SVG rendering and stays inside the 4 ms frame budget. Workers get typed-array snapshots and send back steps keyed by id.
> - Vocabulary is runtime JSON (SKOS-style schemes). The UI uses Glyphs terms, with UFO names as alt labels. Labels are English only, structured for more languages. Unknown words are queued, never guessed.
>
> Settled decisions (reopen only if Kim asks)
> - Native format is UFO 3 inside a .stemma project folder. Data about a glyph goes in its UFO lib under com.stemma.* keys; data about the work (settings, history, proposals, evals, cache) goes in .stemma. .glyphs is import and export only.
> - Cubic editing only. Quadratics are read and preserved; Hobby curves come later.
> - The agent edits directly, as one undo step labelled with its why. It proposes instead when a change touches more than 20 glyphs or uses an operation in alwaysPropose (overlap removal, export).
> - Treatments are live by default. Defaults are per font; each request can override them.
> - Each master is edited on its own; "move in all masters" is opt-in. Structural edits always run in every master.
> - Rounding on commit is a per-font setting, on by default. "Sharp" with no number means a turn of 85° or more; a number in a request is a parameter.
> - The agent infers anatomy tags from geometry, and Kim confirms them once per glyph.
> - Path booleans and curve fitting sit behind one interface: pure JS first, then benchmark WebAssembly.
> - Smart and corner components come before multiple masters.
>
> Code and checks
> - No build step and no runtime dependencies unless Kim approves one. Node 22 or later.
> - Run npm test and npm run validate before pushing. New agent-facing behaviour gets a case in evals/geometric.json, and evals check geometry, not call text.
> - When behaviour or a decision changes, update the README and docs/design/ in the same PR, and add new decisions, dated, to the doc's Decisions section.
> - Cite sources, with the date checked, for any claim about Glyphs, UFO, OpenType or browser APIs.
>
> Working with Kim
> - Work on a branch and open a PR assigned to Kim with their review requested. Never push to main.
> - Collect open questions into one batch (a worksheet or decision cards) rather than asking one at a time, and keep working on the recommended option meanwhile.
> - Write design docs as Claude Docs first; they land in docs/design/ through a PR.

## 4. Architecture in brief

- **One kernel.** `src/kernel/` holds the one registry. `src/ops/` has about 60 L0 operations in twelve namespaces (node, handle, segment, path, treatment, glyph, metrics, shape, component, smart, anatomy, anchor). Measures (`src/measure/`), treatments (`src/treatments/`, e.g. live ink traps, line-fill), font jobs and intent all compile to L0.
- **Stable ids and selectors.** `src/select/` is the selector language (`n / all >> corner[concave][sharp]`), read back in plain English.
- **One session, many callers.** `src/agent/` holds the session; `src/tools/` is the tool surface every caller shares (the model's tool list and the CLI command table). The caller policy (`decide` in `src/core/policy.js`) is one table that says who applies directly and who proposes. `src/surfaces/` declares what each surface (web, node, claude-code, mcp, webmcp) can do; a call needing what the surface lacks is refused up front.
- **Doors.** `bin/stemma.mjs` (shell caller on a .stemma folder), `src/doors/mcp.js` (MCP server over stdio; clients only propose), `src/doors/webmcp.js` (the page's tools for a browser agent, where the browser ships WebMCP).
- **Storage.** UFO 3 + designspace inside a `.stemma` folder, in OPFS in the browser or a linked folder on disk. `.glyphs` import and export. Export: OTF (CFF), TTF, variable TTF, compared against fontmake.
- **UI.** SVG canvas, Solid 2.0 panels (vendored), the screen layout Kim chose on 11 December (rail, canvas with scenes Letter/Line/Masters/Proof/Grid/Table and split view, right pane with Chat/Decisions/Changes/Problems).
- **Gateway.** `gateway/` is a local model gateway: system prompt, config, replay. Raw HTTP to the Messages API.
- **Evals.** `evals/geometric.json` (geometric cases, run by `npm run eval`), agent request sets (`evals/agent-run.mjs`), recorded live runs in `evals/runs/`, and the keyed Agent live workflow (`.github/workflows/agent-live.yml`, `evals/live-ci.mjs`).

Design docs, one per area, each with dated Decisions: `docs/design/` (agent-tool-api, app-as-cli, bezier-editor-spec, code-rubric, glyph-creation, lettering-seeds, line-fill, model-gateway, reference-images, screen-layout, stemma-project-folder, and more; see `docs/INDEX.md`).

## 5. What shipped recently (13 to 15 December)

**Lettering as a system** (design: `docs/design/lettering-seeds.md`, `docs/design/glyph-creation.md`, `docs/design/reference-images.md`):

- `setSystem` and the system spec: stems, thin, overshoot, width factor, sidebearings, spur, counter per case and master, curve fullness, one terminal (#344, #345).
- `draw` keeps the skeleton it used in the glyph lib, `com.stemma.skeleton` (#348); skeleton hash on a fine grid, redraw refusal advice (#353).
- `system show`, `system set`, `system redraw` (#351): redraw redraws every skeleton-drawn letter as one undo step, skipping and naming hand-edited ones.
- `reference letter`: measure a letter of a lettering piece in pens and score a drawing facet by facet (#346, #350, #352); diagonals in N, V, W, Z (#356).
- `system score` pools every copy of each letter in a piece and scores the drawing (#357); `system fit` proposes spec values from a piece, judged on held-out letters (#358).
- Named parts in skeletons: stem, bar with spur, arch, bowl, G turn-in (#354).
- Letter recipes: letters as parts at named positions and relations to other letters (`{"like":"n","stems":3,"counters":2,…}` is an m) (#359).
- Named values, `system name barHeight=H*0.5 …` (#360).
- Rebuild letters from a reference as type rather than auto-trace (#340, #341); the `draw-from-reference` skill.

**The CLI, MCP and WebMCP surfaces** (#355; design: `docs/design/agent-tool-api.md` "Doors", `docs/design/app-as-cli.md`, `docs/design/cli-ideas.md`): the `stemma` binary on a .stemma folder (`-e` lines, `--json`, prompt, `--new`, `--from`), `stemma mcp FOLDER` as an MCP server, and WebMCP registration in the page.

**Later on 15 December** (#368 to #406):

- Letter recipes take the named values; flip boxes are compared by value (#368). Create and Happy letters as recipes, and `system fit` on synthetic pieces (#371); `system fit` walks across plateaus and says when it is stuck (#390).
- Parts: max and min in expressions and a bowl that cannot fold back (#375); a diagonal leg and a closed round, so R, O and o come from recipes (#392); `diagonal` and an open round `arc` (cut), with b/d, V and C evals (#406).
- Doors: the review fixes for #355 (#369), WebMCP checked in a real browser (#370), a save re-reads a changed folder and held exports are saved (#372), a `picture` tool for MCP hosts (#373), the `ci` caller (`stemma --ci`, `check --strict`, `init --ci`) (#374).
- MCP 2026-07-28: serverInfo in every modern result (#377), a modern request without clientCapabilities is refused (#388), and one with a missing or non-string protocolVersion gets -32602 (#404).
- UI: one geometry system, Phosphor icons and 24 px point targets (#376); one generated light and dark colour system held to APCA floors (#389, #401); one Flat material for the chrome (#393); every control's states and keyboard (#394, #402).
- Agent: the live evals recorded on main (#399); a bare rename in the stylistic-set skill is a rename, not a question (#400); "that curve" with several candidates asks which one, pointing at each (#403).

Earlier work (11 to 14 December) covers the editor itself, export, masters and axes, brace layers, components and anchors, kerning and spacing, derived italics, the Problems tab and tickets, chat skills, question cards, split view, Glyphs shortcuts, line-fill and ink traps, specimen ingestion and the code rubric. The README describes all of it.

## 6. What's open

**Pull requests (stemma-project)**

- **#407** `reference score` reports type quality (extremes, handle triangles, smoothness, stem consistency, superfluous nodes, notches) before fidelity; the first half of #339's remainder. Merge when `check` is green.
- **#408** #343 (Rebuild lettering from its strokes, `reference strokes`, Zhang-Suen medial axis) brought up to date with main. If it merges, close #343. Its outliner still makes zero-length handles and handle-triangle breaks where width varies in tight curves (`src/core/stroke.js`); finishing that needs Kim's five lettering pieces.
- **#343** the original branch; superseded by #408.

**Issues (stemma-project)**

- **#339** Drawing from a reference: only the stroke reader is left (#408); the type-quality rows are #407.
- **#405** A part states its limits (follow-up from #406).
- **#386** Needs Kim's Create and Happy images.
- **#384** A live `init --ci` run; deferred.
- **#87** CFF autohinting as an explicit output option. Its body says it is blocked by #85, but #85 closed on 12 December; the remaining blocker is the engine choice. Research on 15 December: no JS or WASM CFF autohinter exists. psautohint is archived (Apache-2.0); otfautohint (afdko, Apache-2.0) is Python and would need Pyodide, which was already rejected; FontForge is GPL-3; ttfautohint is TrueType only. Recommendation: a pure-JS hinter in Stemma using otfautohint as the algorithm reference, with no hintmask at first. It can reuse `stems()` (`src/measure/anatomy.js`) and the blue zones (`zonesOf()` in `src/core/checks.js`, and `zonesToBlues()` in `src/store/ufo.js`, which would need exporting); it still needs zone-anchored hints, StdHW/StdVW, hint ordering and overlap handling, and a charstring and Private DICT writer, because `cffTable()` in `src/export/compile.js`, built on the vendored opentype.js, emits no hint operators.

**Keys and accounts**

- **The Anthropic API keys need credit.** Live chat and live evals fail until the account behind the key is topped up. The repository's key for the keyed `live` CI job has no credit either, so that job fails on every PR; it is not a required check, and PRs merge on `check`.
- **Live eval key.** In a Claude Code cloud environment `ANTHROPIC_API_KEY` is reserved and passed empty, so set the key as `STEMMA_ANTHROPIC_API_KEY` (and `STEMMA_ANTHROPIC_WORKSPACE_ID` if the key is not workspace-scoped) in the environment's variables. Locally, `ANTHROPIC_API_KEY` in the environment or a git-ignored `.env` works. In GitHub, the Agent live workflow needs `ANTHROPIC_API_KEY` as a secret of the `agent-live` environment. See `docs/design/model-gateway.md`.
- **On a new account:** connect GitHub with an account that can see both repos, install the Claude GitHub App on them, and attach both repos to the new project or environment.

## 7. Suggested next steps

1. Merge #407 and #408 if they are not merged yet, then close #343.
2. Top up the API keys and re-run the live agent evals (`npm run eval:agent`), recording runs in `evals/runs/` with model and effort; then #384.
3. Get Kim's Create and Happy images for #386, and the five lettering pieces to finish the stroke outliner (#339).
4. #405, then more letters as recipes with the new parts.
5. #87 as a pure-JS hinter (see above), once Kim accepts that engine choice.

## 8. How Kim likes to work

- **Fable reviews.** Have Fable sessions review plans and PRs before they merge. Send findings back to the thread or session that owns the PR.
- **Merge when good.** Kim wants PRs merged once they pass review and `npm run check`, without waiting for Kim; a dedicated review thread has been doing this. Never push to main directly.
- PRs are assigned to Kim with Kim's review requested.
- Batch open questions into one worksheet or set of decision cards; keep working on the recommended option meanwhile.
- Design docs start as Claude Docs, then land in `docs/design/` by PR.
- Plain, full-sentence replies; lead with the result.

## 9. Where everything is

- **Artifacts:** `/mnt/project-files/artifacts/INDEX.md` lists a local copy of every artifact and Claude Doc the project published (saved 15 December), with each original claude.ai link. Docs are Markdown; pages are HTML with their images beside them. These project files do not move with an account switch, so copy the folder if the new session is elsewhere.
- **Design docs in the repo:** `stemma-project/docs/design/`.
- **Lettering traces and scripts:** `/mnt/project-files/lettering-traces/`.
- **Code-grade patches:** `/mnt/project-files/code-grade/patches/` (already applied in the repo; kept for reference).
- **This file:** `/mnt/project-files/HANDOFF.md` and `stemma-project/docs/HANDOFF.md` (#367).
