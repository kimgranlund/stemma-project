# CLI ideas: seven mini-specs

Status: spec.
Purpose: Seven extensions of the one command line (pipes, dry runs, man and explain, the stemma binary and more), each a mini-spec.

> Exported from the live design doc: https://claude.ai/artifact/7xLPuLSvgvRD5xGZinGpyZ

14 December 2026 · Kim Granlund

## Summary

All seven ideas are extensions of two things already on main: every act is one CLI line on one operation registry, and one session script records those lines for every caller. None of them needs a new kernel. Pipes, dry runs, and man and explain work in the page with no binary; the other four need one shared piece first: a `stemma` binary on a Node file adapter, the first item in the [Stemma as a CLI](https://claude.ai/artifact/SNcQL4JDbx2KDVSQVFHxqQ) explainer's to-build list.

Grounded in `kimgranlund/stemma-project` main at `399e65a`, read 14 December 2026. Sizes: S is a slice of a day or less, M is two or three PRs, L is a design doc of its own.

### What every spec builds on

| Piece | Where | What it gives |
| --- | --- | --- |
| Operation registry | `src/core/registry.js`, `src/kernel/index.js` | Each op declared once: a function, a JSON Schema, effect hints, an example, an inverse |
| Composition | `src/core/compose.js` | `pipe`, `runStepsOnFont`: many steps as one undo record |
| CLI | `src/agent/cli.js` | `runCommand(session, line)`, every command, a leading `stemma` accepted |
| Model tools | `src/tools/modelTools.js` | every model tool, each with a `cli()` spelling; `dispatch()` never throws |
| Session script | `src/agent/script.js` | One CLI line per act from any caller, view lines included; replays on a fresh session |
| Selectors | `src/select/selector.js` | `glyphs / masters >> element[predicates]`, `:not`, `:at`, `:within`, words through the vocabulary |
| Result sets | `src/agent/resultSets.js` | `$c1`, `--as $traps`, held by stable id |
| Proposals and diffs | `src/agent/changes.js`, `commitTools.js` | Glyph, kerning and font-field diffs; partial accept; stale reads |
| History and checkpoints | `.stemma/history/`, `docs/design/stemma-project-folder.md` | Append-only JSONL with a why per entry, committed to git |
| Headless runs | `session.js` (runs in Node), `scripts/chat-run.mjs`, `evals/run.mjs` | The whole session with no DOM |

## 1. Scripts as source

**Problem.** The UFO files say what a glyph is, not how it got there. A designer can't ask which request bent this curve, review a design change as lines of intent, or find the edit that broke a glyph across a hundred saves.

**Proposal.** Keep UFO 3 as the source of truth (a settled decision) and make saved scripts its provenance, in two stages.

- **Stage A, from what is saved today.** `log` and `blame` read the history index (`history/index.jsonl`: time, why, glyph ids per entry). Blame is per glyph and per field, not per node, because node ids are per-layer counters, not global ids.
- **Stage B, replayable provenance.** Each save writes the session's script beside its history entry. Replay from a checkpoint must reproduce the saved model's digest (`src/core/digest.js`), not its bytes. That needs three changes first: a line that mints an id (`createGlyph`, a new node) records the id and replay reuses it; scripts carry the op set's version; and any change that has no script (a linked-folder sync, a git merge, a destructive act recorded as a comment) takes a checkpoint, which starts a new chain.

```
stemma log n --since "before serifs"           # stage A
stemma blame n                                 # stage A: the requests that last changed n, per master
stemma replay --from "before serifs" --check   # stage B: fails if the digest differs
stemma bisect --good "before serifs" --bad HEAD --test 'check n'   # stage B
```

**Fits the kernel.** Only L0 steps change geometry, so a script accounts for every change it covers. Gestures are recorded as literal steps (`gesture [...]`), so canvas work replays too.

**Exists today.** The session script and its replay on a fresh session (`src/agent/script.js`, `test/script.test.js`). It lives in memory only: nothing in `src/store/` saves it. History JSONL with a why and glyph ids per entry, committed to git; session detail is pruned after 90 days (`src/store/project.js`). Checkpoints (`checkpoint`, `restore`). CI replay of recorded agent runs (`evals/agent-run.mjs --replay-runs`), with `evals/replay-drift.json` listing runs that no longer replay.

**Hard problems the review found.** Glyph ids are time-plus-random ULIDs (`src/core/ids.js`), so two replays of `createGlyph` mint different ids. (Closed on 14 December 2026: the script records the ids an act minted in a `# ids` line and a replay reuses them; see `foundation-gaps.md`.) Destructive acts are recorded as comments and never replayed (`src/agent/cli.js`). Scripts carry `# request:` lines in the designer's own words, and the folder doc keeps those words out of git (`vocab/` is git-ignored, decision of 11 December 2026).

**Open questions.**

- Decided by Kim, 14 December 2026: scripts are committed to git with the request text stripped, unlike `vocab/`, which stays local.
- The 90-day pruning of session detail limits how far `bisect` reaches. Keep scripts longer than detail?

**Size.** Stage A is S. Stage B is L: deterministic ids, saved scripts and op versioning are each a PR, and the id change touches `core/` (rule X9).

## 2. Pipes and selectors

**Problem.** A font job today takes several lines and a hand-named set: find, name the result, apply, check. Selectors can't combine two finds, and the glyph scope can't say "glyphs that have a sharp corner". Worse, some of what looks like it should work fails silently: `glyphs(case=lower, has(corner[sharp]))` is accepted as an unknown filter and matches nothing, and `[on=outer or counter]` (in the design doc) is read as one opaque value and matches nothing.

**Proposal.** Four changes to the language, none to the kernel, in this order.

1. **Strict errors first.** An unknown glyph filter, enum value or set expression is a teaching error, not zero matches. Its own small PR, since later syntax depends on it.
2. **A pipe.** `|` passes the previous command's result set to the next as `$_`. What flows is a handle of stable ids, never text. The tokenizer splits on `|` and `;` only outside quotes and brackets and before a `--` why, so whys, proof text and JSON keep their pipes. `--as $name` may stand before a pipe.
3. **Set algebra on handles and selectors.** `&` (both), `+` (either), `-` (minus), each with spaces around it, so `a-z` ranges and hyphenated words still parse: `$traps - $done`.
4. **Glyph predicates.** `glyphs(has(corner[sharp]))` and `glyphs(uses(o))` choose glyphs by what is in them.

A pipeline is one transaction, staged the way a proposal already is: the edit stages build one proposal, a `check` stage checks that proposal (`check $p1` works today), and only a clean check commits it as one undo step labelled with the line's why. A failing check leaves the proposal open and names what failed. The 20-glyph threshold applies to the whole line. After `apply`, `$_` is the set of targets that were changed, so `| check` reads only those.

```
find 'glyphs(case=lower, has(corner[concave][sharp])) / all >> corner[concave][sharp]' | apply inkTrap --depth 0.5stem | check
find a-z / all >> corner[sharp] --as $sharp ; find a-z / all >> corner[convex] --as $outer ; inspect $sharp & $outer
find glyphs(uses(o)) / all >> component | inspect
```

In the binary the whole line is one quoted argument, so the shell never sees the pipe.

**Fits the kernel.** Selectors are L1, `apply` is L2, and the pipeline is an L3 font job that compiles to L0 steps. Font-wide finds already go to the worker pool, which returns ids and steps. The pipe is parsed by `runCommand`, so the chat box, ⌘K and the binary get it at once. The model sees the pipe as one more way to call `find` and `apply`, so it needs a geometric eval (rule X10) and a check that the tool descriptions stay in budget (X4).

**Exists today.** The selector grammar with `:not`, `:at` and `:within` (`src/select/selector.js`). Named sets with `--as`, which today must end the line (`src/agent/cli.js`). `apply` takes a selector or a set. `uses` lists the glyphs that draw a glyph through components. `check` on a proposal (`readTools.js`). Quoted selectors (`find '…'`) are passed with their quotes and error today, so quoting needs fixing with the tokenizer.

**Open questions.** None for Kim. The implementer settles the lifetime of `$_` (recommend: the line only) and whether `+` or `,` spells "either".

**Size.** M. Strict errors and the tokenizer are S each; set algebra is S; glyph predicates are M because `has()` runs a find per glyph and must go to workers on a full font.

## 3. Dry runs and diffs everywhere

**Problem.** Only some commands can be previewed. `edit`, `apply`, `draw`, `recipes` and `export` take `--propose`, but a proposal is state: it stays open and takes a `$p` number until someone accepts or rejects it. A headless caller or a CI job wants to see what a line would do and throw it away. `save`, `delete` and `storage free` have no preview.

**Proposal.** One flag, `--plan`, on every command that changes anything. It builds the proposal object, as `edit` already does before it commits, prints its diff and drops it. A plan:

- consumes no `$p` or `$c` number, so later handles keep their numbers on replay;
- mints no ids a real run would not reproduce, and shows created glyphs by name;
- never takes a checkpoint or touches history;
- is written to the script as a comment, not an act.

`--propose` stays as it is: a plan you can accept later.

**One diff format** for `--plan`, proposals, `explain` (section 7) and CI comments (section 5). It is new work: `diffGlyphs` today is a before-and-after map of whole glyphs, with no per-node moves. The format lists:

- touched glyphs and masters, with counts;
- per node, the move as dx, dy in font units, keyed by stable id;
- nodes, paths and components added or removed;
- font fields, kerning pairs and designspace places, before and after;
- files written, replaced or removed, for file acts;
- warnings from `check`, and targets skipped with a reason.

It prints as text by default and as JSON with `--json`.

```
apply inkTrap $traps --depth 0.5stem --plan
save --plan                 # which .glif and plist files would change
spacing refresh --plan --json
find a-z / all >> corner[sharp] | apply roundCorner --radius 12 --plan
```

**Fits the kernel.** Every write goes through the registry, and ops never mutate their input (`(layer, args) => { layer, undo, warnings }`), so a plan is a run whose result is diffed instead of committed. Font-wide plans use the same worker path as font-wide edits.

**Exists today.** `--propose` on `edit`, `apply`, `draw`, `recipes` and `export`; `writeSkill` always proposes. Glyph, kerning and font-field diffs in `src/agent/changes.js` and the designspace preview (`designspacePreview.js`). Export already lists the files it would write (`plannedExportFiles`, `src/store/files.js`). `apply` reads unknown flags as treatment parameters (`cli.js`), so `--plan` needs a command-level flag table first (see Cross-cutting).

**Open questions.** For Kim: should the agent keep using proposals while people and scripts use `--plan`? Recommended, since it keeps one review path for the agent. The diff format is a shared contract (rule X9), so it lands as its own small PR.

**Size.** M: the diff format is one PR, the flag on edit commands another, and file acts a third.

## 4. Macros from transcripts

**Problem.** A chat that went well is lost once it scrolls away. Skills teach the model how to do a kind of work, but running one still costs a model call and can take a different path each time. A designer who found the right ink-trap recipe for the lowercase wants to run exactly that again on the uppercase, with no model.

**Proposal.** A macro is a parameterised script that runs without the model. `macro make` takes the lines of one chat request from the session script and turns them into a macro in three steps.

1. **Make every line stand alone.** Typed lines default to the glyph and master in view, so each line is rewritten with its scope spelled out, and `$c1` or `$p2` handles become named sets. A line that can't be rewritten (a `gesture` or `select --ids`, whose point ids mean nothing in another glyph) is refused and named, unless a selector matches the same ids.
2. **Lift parameters.** Glyph scopes, masters and numbers with units become named parameters. The proposal lists each lifted value and the designer can untick any of them.
3. **Propose.** It comes back as a proposal, as `writeSkill` does, and only the designer can save it. An `accept` that came after the request bracket is included if it accepted that request's proposal.

A macro runs with `run <name>`, never as a bare command name, so it can't collide with the generated command list or with skills. A run is one pipeline (section 2): one proposal or one undo step, labelled with the macro's name and the run's why. Placeholders use `${name}`, which can't be read as JSON.

```
macro make soft-traps --from last-request
run soft-traps scope=A-Z depth=0.4stem -- Same traps on the caps
run soft-traps scope=A-Z --plan
macro list        macro show soft-traps
```

A saved macro reads as plain CLI lines:

```
# macro soft-traps (scope=a-z, depth=0.5stem): soft ink traps on sharp inside corners
find ${scope} / all >> corner[concave][sharp] | apply inkTrap --depth ${depth} --shape round | check
```

**Fits the kernel.** A macro is CLI lines that compile to L0 steps, so it adds no new path into the model. Because the model can call `run`, it needs a geometric eval (rule X10).

**Exists today.** Skills, and a `writeSkill` that drafts from the session record and always proposes (`src/agent/projectTools.js`, `docs/design/skills.md`). The request brackets in the session script. The project folder already reserves `recipes/` for "saved treatment + params + selector, re-runnable" (`docs/design/stemma-project-folder.md`), not built yet. The `recipes` command already means accented-letter recipes (`src/agent/recipes.js`), so the folder and the command share a word.

**Open questions.** Decided by Kim, 14 December 2026: macros live in the reserved `recipes/` folder, with a skill able to name a macro it runs. That keeps one home for each macro (rule F5) and uses a place the folder design already set aside. The name clash with the accent `recipes` command is the implementer's to settle.

**Size.** M. Running a saved macro is S; `macro make` with the rewrite and lifting steps is M.

## 5. Headless CI for fonts

**Problem.** A font kept in git has no gate. Nothing stops a commit that breaks master compatibility, leaves a live treatment without its target, or changes a kerning pair by accident, and a reviewer can't see the letters a PR changed without opening the app.

**Proposal.** A workflow file that `stemma init --ci` writes into a font repo (the designer's, not Stemma's own), running the binary on every push and pull request. The designer can read and change it, and no new repo is needed.

1. `stemma check --strict` fails on compatibility errors, broken components, stale treatments and problems the font's checks raise.
2. `stemma eval` runs the project's own eval cases from the folder's `eval/cases/`, with geometric assertions such as "every stem of n is within 2 units of 88".
3. `stemma export otf ttf variable --out dist/` builds the fonts; `scripts/check-fonts.py` (OTS, fontTools) checks them where Python is there.
4. `stemma proof --against base/ --text "HOH nnoo"` renders the glyphs that differ from a second checkout of the base branch, before and after, and the job posts them in one PR comment with the section 3 diff. The binary never reads git itself; the workflow checks out both trees.

```
stemma check Brisa.stemma --strict --json
stemma eval Brisa.stemma
stemma export Brisa.stemma variable --out dist/
stemma proof Brisa.stemma --against base/Brisa.stemma --text "HOH nnoo" --out proof/
```

**Who CI is.** A third caller, `ci`, beside `agent` and `person`, with a fixed allow-list: read tools, check, eval, proof and export. Export to a directory is allowed for `ci` without a proposal, because the output is a build artifact, not a change to the font; anything that writes the font is refused. The script records `by: ci`, so "the person accepted" keeps meaning a human did. Export stays in `alwaysPropose` for the agent.

**Fits the kernel.** The session runs in Node with no DOM, and export, check and render are commands on it. CI is a caller like any other, so its acts go into its run's script.

**Exists today.** Export from a designspace in Node (`scripts/export-fonts.mjs`, which reads the files directly, with no session). The person's direct export (`src/store/fileExport.js`). The OTS and fontTools check (`scripts/check-fonts.py`). Stemma's own CI shape (`.github/workflows/check.yml`). The `render` command, which gives SVG, and the geometric eval runner (`evals/run.mjs`). The folder doc already names `eval/cases/` and `eval/runs/`. Missing: the Node file adapter, the binary, a `--strict` flag (`check --strict` reads `--strict` as a glyph name today) and a PNG path.

**Built (15 December 2026, issue #361).** The `ci` row, `stemma FOLDER --ci`, `check --strict`, `stemma init --ci [DIR]`, `stemma eval FOLDER [--out DIR]` and `stemma proof FOLDER --against BASE --out DIR`; the Decisions section says how each open question was settled. The spellings differ from the sketch above in two places: the folder comes after the verb (`stemma eval Brisa.stemma`), as `stemma mcp` has it, and a check is a command line (`stemma Brisa.stemma --ci -e 'check all --strict'`). Not built: `--text` on `proof` (it draws each changed glyph, not a line of text), the PR comment (the workflow keeps the specimens as an artifact), the OTS check of the exported fonts, and PNG.

**Left out of v1.** `stemma replay --check` (section 1, stage B) joins CI once replay is deterministic.

**Open questions.** For Kim: (1) Decided by Kim, 14 December 2026: a separate `ci` caller, so a human's accept stays a human's. (2) Decided by Kim, 14 December 2026: SVG by default and an opt-in PNG step using Playwright in the font repo's CI, so Stemma gains no dependency.

**Size.** M after the binary: the workflow file and `check --strict` are S, project evals are S, `proof --against` is M.

## 6. Many agents on one font

**Problem.** One agent works through a 400-glyph job one glyph set at a time. Much of the work is independent (lowercase spacing, figures, accent recipes) and could run side by side, but two writers on one font clobber each other through shared data: components, spacing links, kerning, glyph order and font info.

**Proposal.** Parallel work in lanes on git branches, with leases to prevent most conflicts and git to merge the rest.

1. **Leases on the base branch.** A lane claims a glyph set by an atomic push of a lease file to the base branch, so every other lane sees it. The lease grows to everything the set reaches: glyphs that use it as a component (`uses`), spacing-link sources and targets, smart-component parts. Overlapping leases are refused. Renames and font-wide jobs (spacing refresh, kerning by class) need a whole-font lease.
2. **Lanes are branches.** Each lane works on its own branch of the `.stemma` folder with its own session. UFO keeps one `.glif` file per glyph, so disjoint glyph sets merge in git with no help.
3. **Ids that can't collide.** Node ids are per-layer counters, so two lanes adding points to one glyph would both mint `n14`. A lease covers whole glyphs, which avoids that; a lane that creates glyphs mints ULIDs, which are already unique.
4. **A merge driver for shared files**, merging by key: `kerning.plist` and `groups.plist` (pair, group), `fontinfo.plist` and `lib.plist` (field, glyph order), `glyphs/contents.plist`, the designspace and the history JSONL (entry id). The same key changed both ways is a conflict naming the key and both values. `features.fea` stays a text merge.
5. **Check after merge.** `stemma check` on compatibility and components runs after every merge, because two clean merges can still break interpolation.

```
stemma lease take a-z --lane spacing        # prints what the lease reaches
stemma lane open spacing                    # a branch and a session
stemma lane status
stemma merge spacing --plan                 # the diff and every conflict, keeping nothing
stemma merge spacing
```

**Fits the kernel.** Steps are data keyed by stable id, and workers already return steps rather than models. The main thread still owns the one model per session. Structural edits run in every master, so a lease covers all masters of its glyphs.

**Exists today.** Glyph ULIDs (`src/core/ids.js`); node ids are per-layer counters recomputed on load. Proposals that rebase by id (`changes.js`). `uses` for component dependents. History JSONL with glyph ids per entry. The session script names `agent` or `person`, not which agent.

**Left out of v1.** Merging by replaying a lane's script. It depends on section 1, stage B.

**Open questions.** Decided by Kim, 14 December 2026: git lanes with leases come first, before in-app agents, since the merge story is simpler and the binary needs it anyway.

**Size.** L, with its own design doc. The merge driver is M; leases and lanes are M.

## 7. REPL, man pages and explain

**Problem.** The CLI has dozens of commands and ops, and the way to learn them today is `help`, the errors, or asking the agent. A designer can't see what an op does to a curve before trusting it, and nothing completes a half-typed selector.

**Proposal.** Teach the CLI the way a language is taught, from declared data so nothing drifts.

1. **A command table first.** Ops are declared in the registry, but command flags are parsed by hand in each handler of `cli.js`, and `commands.generated.js` lists names only. Each command declares its flags, effect class, whether it replays and whether it returns a set. Completion, `man`, `--plan` (section 3) and the pipe tokenizer (section 2) all read it.
2. **REPL.** `stemma repl Brisa.stemma` holds one session, with tab completion from the command table, the registry (ops, argument names), the vocabulary (element words, predicates, alt labels), the font (glyph and master names) and the session (`$` sets, open proposals). The chat's CLI box gets the same completion.
3. **man is describe.** `man <op>` is an alias of `describe` (which `help` already is), extended with the argument ranges from the JSON Schema, effects, master scope, inverse, aliases and the vocabulary terms that resolve to the op. One function, three spellings.
4. **explain.** `explain <op> [args] [--on glyph]` runs the op on a scratch copy of a sample glyph (or the named one) and shows before and after as SVG with the section 3 diff. `explain --selector '…' --on n` highlights matches and reads the selector in English. Neither touches the font.

```
man inkTrap
explain insertNode at.arc=0.5 --on n
explain inkTrap --depth 0.5stem --on n --master Bold
explain --selector 'corner[concave][sharp]' --on n
```

**Fits the kernel.** A man page is a view of the registry and the command table. `explain` is `--plan` on a clone, plus a picture. Rule X4 keeps arguments and examples out of the model's prompt and loads them on demand; man pages are that on-demand text, so the agent reads them too, and `explain` gets a geometric eval (X10).

**Exists today.** `help` and `describe`, already one function (`cli.js`). `define <word>` for the vocabulary. The selector's plain-English reading. Errors that teach with a corrected example (`toolOutput.js`). ⌘K. `render` for SVG. The sample font (`src/data/sampleFont.js`). `VIEW_FLAGS` in `modelTools.js`, the one flag table today.

**Open questions.** None for Kim. The implementer decides whether each op declares a sample glyph for `explain` (an ink trap needs a sharp inside corner) next to its `example`. Man pages are generated at run time only, never written to `docs/` (rule X7).

**Size.** M. The command table is M and a shared contract (rule X9); `man` is S; `explain` is S once `--plan` exists; the REPL is S on top of the table.

## Cross-cutting pieces

Three pieces sit under several specs and should land first, each as its own small PR because each is a shared contract (rule X9).

| Piece | Used by | Why first |
| --- | --- | --- |
| Strict selector and filter errors | 2, 4, 7 | Unknown filters and values match nothing silently today; new syntax on top would hide more mistakes |
| A declarative command table (flags, effect class, replays, returns a set) | 2, 3, 4, 7 | Flags are parsed by hand per command; the pipe tokenizer, `--plan`, completion and `man` all need one table |
| One diff format | 3, 5, 6, 7 | `--plan`, proposals, CI comments, `explain` and `merge --plan` print the same thing |

Every new agent-facing piece (pipes, `--plan`, `run`, `explain`) needs a geometric eval (X10) and must keep the tool list inside the prompt budget (X4).

### Reference lookup across the CLI

Staged delivery for [numeral evidence](ornamental-numerals.md#agent-tools) and [verbal concept mapping](numeral-grammar.md). The first command searches structured evidence (#796). The second interprets an English numeral request (#824).

```sh
stemma Font.stemma --json -e 'lookupReference {"action":"search","characters":["2"],"all":["specimen:ball-terminal"],"limit":3}'
stemma Font.stemma --json -e 'lookupReference {"action":"interpret","phrase":"Find a 2 with a ball terminal curling inward"}'
```

The second command asks for both details on the same part of one 2. Read `request` to see that scope. Each `confirmed` group carries hits with their source, occurrence and supporting readings. An empty comparison can mean that no shared instance was verified. Do not infer that the details are absent.

Use `man lookupReference` for the input fields. The phrase alone selects the action’s meaning. For find and compare, open a project with one approved collection. To narrow a project with several collections use typed search with a collection id. For another page in the same session, repeat the exact phrase with its `cursor`. For immediate inspection send `action: "inspect"`, the returned `snapshot`, its `collection` as `pin` and the hit’s `occurrenceId`. A new CLI process can inspect the durable pin and occurrence independently after checking current approvals. It cannot resume the old cursor or use the old snapshot.

**One read path.** Keep the seven existing `reference` actions and their scripts intact. The [command table](../../src/agent/commandSpecs.js) classifies that command as an edit and the [model tool](../../src/tools/modelTools.js) can change the font. The [outside doors](agent-tool-api.md#doors-the-binary-mcp-and-webmcp) derive safety hints for an entire tool. Register `lookupReference` as both a read command and a read-only tool. Use the lowercase table key `lookupreference` and regenerate the command registry as for `writeSkill`. Declare its input once. Both the CLI handler and model dispatch call the same validated session method. The shell, chat, MCP and WebMCP only adapt inputs and outputs. Apply existing caller policy, including CI, and surface checks before access.

| Delivery | Responsibility | Proof before the next step |
|---|---|---|
| [#830](https://github.com/kimgranlund/stemma-project/issues/830) after #794 | Provision approved offline collections independently of project files. Connect the [Node host](../../bin/host.mjs) and [browser file service](../../src/ui/fileMenu.js) to trusted approvals. | Reopen the same pin after a process or browser restart. Reject substitutions, caller-supplied paths and missing approvals. Keep unrelated commands usable. |
| #795 in parallel with #830 | Use one deterministic lookup function over validated snapshots. Run it in a web worker for the editor and directly on Node where the shell and MCP manifests declare `workers: false`. | Compare ordered ids and diagnostics after shuffling, reopening and switching projects. Discard stale responses. |
| #796 after #793, #795 and #830 | Ship typed search, same-instance comparison and inspection. Return a durable citation with the exact pin and evidence ids. Revalidate the project, revision and rights on each inspection. | Search in one process and inspect the citation in another. Deny a revoked preview. A session cursor expires on restart. |
| #818–#823, then #824 after #796 and #823 | Add `interpret` to that tool. Compile phrases locally. Only find and compare lower to the structured search. | Run all 48 grammar cases. Match normalized outcomes and ordered witnesses. Clarifications and edit previews perform zero searches and zero edits. |

**Composition and discovery.** Provide the schema, examples, limits and how to inspect a citation through `help`, `describe` and `man` on demand. Preserve the prompt budget. Round-trip the tool's CLI spelling through the shared JSON reader. Keep quoted separators inside the phrase. Reject unknown fields, conflicting inputs and trailing commands inside the payload. A citation identifies external evidence. It cannot supply a glyph selection, a `$c` result set or a pipeline edit target. Only a separate existing edit command can change a drawing under the usual policy, plan and undo rules.

**Results and recording.** Keep the [binary](../../bin/stemma.mjs) conventions for `-e`, stdin, `--script` and `--ci`. A valid empty search, clarification or unsupported language outcome is a result. A malformed call, unavailable installation or stale citation fails the line. In batch mode a failed line exits 1 and inhibits ordinary `--save`. Preserve one JSON object per line and keep diagnostics off protocol stdout except for the existing error field. Apply the grammar's 4,096-byte limit to the minified answer and measure wrapper bytes separately. Return metadata by default. Require an explicit inspection, a capable surface and current grants for any preview.

Keep the printable spelling for explicit scripts. Automatically recorded lookups must use a fixed, non-replayed summary. Sanitize the echoed line, error text, tool logs and saved script before recording, including failures before dispatch. Never replay an inspection to reconstruct a drawing. Replay the separate edit from its recorded steps.

**Release check.** Run one fixture table through the session, CLI, chat dispatch, stdio MCP and WebMCP. Include the 30 frozen retrieval cases in #796, then repeat them alongside the language cases in #824. Compare inner results for equivalent grants, check expected capability refusals separately, and verify read-only hints, unchanged font, selection, undo and project files. Seed private markers in a phrase, a caption and an invalid field. Check success, failure and replay for disclosure in transcripts, echoed lines and logs. Include a changed pin, a malformed pipeline and an attempted edit through lookup. Follow [agent evals](agent-evals.md) for each model-facing change.

## Build order

The three in-page ideas don't need the binary, so they come first. Replay determinism blocks more than it looks, so it comes late.

1. Strict selector errors and the command table. (S, M)
2. The diff format, then `--plan` (section 3). (M)
3. Pipes and set algebra, staged on proposals (section 2). (M)
4. `man` and `explain` (section 7). (S)
5. The Node file adapter and the `stemma` binary, from the explainer's to-build list. (S)
6. The CI workflow without `replay --check` (section 5). (M)
7. Macros (section 4). (M)
8. `log` and `blame` from history (section 1, stage A). (S)
9. Deterministic ids, saved scripts and op versioning, then `replay --check` and `bisect` (section 1, stage B). (L)
10. Lanes, leases and the merge driver, with their own design doc (section 6). (L)

## How this was reviewed

A Fable advisor read the first draft against main at `399e65a` and probed a sample-font session. It found claims that were wrong or overstated (the session script is never saved; node ids are per-layer counters, not global; `writeSkill` has no `--propose` flag; `help` and `describe` are one function). It also found syntax that would collide with what parses today (`--as` must end a line, `|` and `;` appear in whys and JSON, `-` in `a-z`), and that byte-for-byte replay can't work while glyph ids are random. Each section above was revised for those findings, and the build order was changed from binary-first to in-page-first.

## Decisions

- **2026-12-25. An export with `--ci` also fails for a glyph file that is listed and missing, for masters of different units per em, and for a value of the wrong type in a UFO's font info or for its `public.skipExportGlyphs` (#1006, #966).** In each the font that is built is another than its files describe. The refusal now says that the files are damaged. A `metainfo.plist` of the wrong type still passes, as on 24 December: every drawing in that UFO was read.

- **2026-12-24. An export with `--ci` also fails when a plist of the wrong type was taken as empty (#935).** What the file held is missing from the font, which is more than one number. A `metainfo.plist` of the wrong type is only said at the open. So is a list of layers that names a layer wrongly or lists `glyphs` twice or not at all (#965), since every drawing in it was read.
- **2026-12-23. An export with `--ci` fails when it leaves out an instance Stemma can't place, or when a number in the font's files cannot be read (Kim, #937).** It ends with status 1, writes no file and names what is wrong. Before, a CI run passed with a note that nobody reads, or with no word at all. This extends "A partial export fails" (15 December 2026) and uses its words. `stemma eval` and a line marked `# by ci` follow the same rule. Without `--ci` nothing changes.
  - **An instance** counts when it is placed by a location label, has a `yvalue`, or has a dimension that names no axis, since Stemma leaves each out for the same reason. An otf, ttf, variable or Glyphs export fails for it. An otf or ttf export with `--only` or `--masters` passes when the instance is not one of the fonts it asks for, as for an instance whose place is no number (#928).
  - **A number** counts whatever became of it: another stands in, it was left out, or it is kept as written, as a rule's limit and a pair of an axis's map are. It counts too when the fonts asked for do not use it, and when it is a coordinate, a width or font info rather than a number of the designspace. The files are damaged, and that is one rule a person can predict. The one exception is an instance's place that is kept as written, in an otf or ttf export with `--only` or `--masters`: there the rule above decides. An instance with two dimensions for one axis, the first of them no number, has the place the second gives, so it is written when it is asked for by name. A default master named in the lib is a name and no number, so it does not count, whether no master has the name or the one that has it is not at the axes' defaults; in the second case the axes take that master's place as their default.
  - **How the export knows.** It is built from the saved files, which are opened for it, and it takes the lines of that open. So a number that was mended and saved is no longer there, and nothing is checked a second time. A list kept from the session's first open would still have a pair of a map after it was mended.
  - **Copies of the files pass:** a `zip` and a `ufo` export have the file's own text, so nothing stands in for it. A UFO export that draws smart components out writes those glyphs from the font, so it fails for a number. `glyphs` and `glyphspackage` are written from the font and fail for both. `derive` only sets a derived italic, which CI may not do, and no export writes an SVG, so neither has a rule of its own.
  - **What it cannot see.** Numbers in the designspace's `<variable-fonts>` and in an axis's `<labels>` are not said at the opening, so they do not count. Bringing a `.glyphs` file in writes the number that stands in to the new project, and says so then (#910). The project's files are sound after that, so a later CI run passes. The same holds for a designspace once a save without `--ci` has written what stands in.

- **2026-12-22. `stemma proof` says what is wrong with a base folder it cannot read, and a flag goes only to the command that uses it (#881).** A base with a broken JSON file, a loop of links, no read permission or a path that runs through a file ended with status 2 before, but in Node's words; the message now names the folder as it was given and says what to do. With `--allow-missing`, an `--out` inside a base that does not exist is refused: writing there would make the base, and the next run would find a folder where there was none. Writing the proof somewhere else instead would put it where nobody asked for it. `--against` and `--allow-missing` belong to `proof` and `--force` to `init --ci`; any other command given one ends with status 2 and names its owner, since a flag that is taken and does nothing looks as if it worked. The workflow `init --ci` writes gives each flag to its own command, so it runs as before.

- **2026-12-22. `stemma proof` fails on a base folder that is missing, unless told the font may be new (#873).** This changes the entry of 15 December, by which a missing base folder made every drawing "added" and `proof` always exited 0: a mistyped `--against` passed the same way. Now a base that does not exist, is a file or holds no `stemma.json` ends with status 2, names the path and writes nothing. `--allow-missing` keeps the old behaviour for a base that does not exist or holds no project, and the output says that the font is taken as new. The workflow `init --ci` writes passes the flag, so the pull request that adds a font still gets its proof, also where the repository is itself the project and its base checkout is a folder with no `stemma.json`. In that step a wrong base path would still pass as a new font. A workflow written earlier runs the Stemma it is pinned to; one that follows `main`, or is moved to a newer commit by hand, needs the flag added for such a pull request. Differences still exit 0, and so does a folder compared with itself.

- **2026-12-22.** Keep English inside the shared session (#824). Allow only the original phrase and a session cursor for continuation. Keep typed inspection by pin and occurrence available across restarts.

- **2026-12-22.** Keep the explicit JSON spelling of `lookupReference` for authored commands. A generated script or echo contains only the comment `# lookupReference`, even when parsing fails. A lookup must occupy its own line so it cannot supply a set or an edit target (#796).

- **2026-12-22.** Use a dedicated read-only command for evidence lookup (#796, #824). Existing reference actions can edit the font and the outside doors classify an entire tool. Share the search implementation between the browser worker and Node.

- **2026-12-14. Session scripts are committed to git with the request text stripped** (Kim, decision card). Blame and bisect work from the repository, and the designer's own words stay local, as `vocab/` already does.
- **2026-12-19. Broken components are looked for on every layer (#659; accepted by Kim on 20 December 2026).** `check`, the accept of part of a proposal and the export's note read only the masters' layers, so a missing glyph or a loop on an intermediate or a smart layer was not reported. They now read every layer a glyph has (`everyLayer` in `src/core/model.js`) and name the one at fault, as in "Light {500}". A loop is followed as it is drawn at that layer: through a glyph's own layer at the same intermediate, else its masters. A plain placement on a smart layer is not drawn where the glyph is placed, so it can be missing its base but not loop; a smart one is drawn and can, and is reported where the way back runs through master layers (#664). `brokenComponent` and `outsideZone` are in the check vocabulary.
- **2026-12-19. A font export names the components it cannot draw (accepted by Kim on 20 December 2026).** A component whose glyph is missing was left out of an OTF, TTF or variable font with no word: a glyph made only of it came out empty. `check all` warns, but an export does not run it. The export's summary now names each one, with its masters, before anything is written, and each component that leads back to its own glyph. The note itself stops nothing: a font with a missing component is built, as with open paths, which are also left out with a note. What already stopped still does: a TTF or variable font with a loop that has no outlines in it, and a blend between masters where only one draws the component. `check --strict` is what fails a build on any of them. A UFO or Glyphs export gets no note. *Not chosen:* refusing the export, which would stop a proof of a half-finished font.
- **2026-12-19. The workflow has run on GitHub, and `check` now reports broken placements (#384).** Kim chose a small private repository for it, `kimgranlund/stemma-ci-test`: one 26-glyph font made with the binary. Every step of the workflow ran there on 19 December 2026 on a push ([run](https://github.com/kimgranlund/stemma-ci-test/actions/runs/50509132715)) and on a pull request that made the H's bar heavier ([run](https://github.com/kimgranlund/stemma-ci-test/actions/runs/50509766682)), whose proof drew that one glyph before and after. No token is needed while this repository is public. A second pull request placed a glyph the font does not have, as a hand edit to a file can, and its check passed ([run](https://github.com/kimgranlund/stemma-ci-test/actions/runs/50509775902)): `--strict` was said here to fail on broken components, but `check` never looked for them. It now warns `brokenComponent` for each placement whose glyph is not in the font or not drawn in that master, or leads back to the glyph that places it. No operation makes one, so it comes with a file from elsewhere or edited by hand.
- **2026-12-14. CI is a third caller, `ci`, beside `agent` and `person`** (Kim, decision card). It has a fixed allow-list (read tools, check, eval, proof, export to a folder); the script records `by: ci`, so a person's accept still means a human accepted, and export stays in `alwaysPropose` for the agent.
- **2026-12-14. Macros live in the project folder's reserved `recipes/`** (Kim, decision card), with skills able to name a macro they run. One home per macro.
- **2026-12-14. Many agents on one font start with git lanes and leases** (Kim, decision card), before several agents in one open session.
- **2026-12-14. CI specimens are SVG by default, PNG opt-in** (Kim, decision card), with the PNG step using Playwright in the font repo's own CI, so Stemma gains no dependency.
- **2026-12-14. Build order: strict selector errors and the command table, then the diff format and `--plan`, then pipes, then `man` and `explain`** (Kim: "proceed with recommendations"). The binary and the rest follow in the order above.
- **2026-12-14. One diff format, and `--plan` on `edit`, `apply`, `draw` and `recipes`** (built in the second slice; the agent keeps proposals, the recommended answer to this section's open question). `src/agent/diffFormat.js` lists, per glyph and master, nodes moved as dx, dy by stable id; points, paths, components, anchors and treatments added or removed; node types that change, and paths whose points run in another order (reversed, a new start node); width before and after; glyphs created (with what each master would hold), deleted or renamed by name; kerning pairs with their values before and after; and the font fields, warnings and skipped targets the edit carries. `--plan` runs the line, prints that diff as text (`--json` returns it as data) and keeps nothing: no `$p` number, no undo step, no history entry, and the script holds it as a `# plan:` comment, so a replay runs nothing. The plan also says whether the real run would apply directly or become a proposal, and why. `runCommand` reads `--plan` and `--json` itself, from the command table, so `apply` never reads them as treatment parameters, and refuses either one written after the `--` why, where it would be part of the why and the edit would run. The diff format and the flag landed in one PR, not the two this section planned: the format had no caller without the flag, and it lives in `src/agent/`, not in a shared folder. Not yet: the model's `edit` tool has no `plan` input (that changes what the model sees and needs a fresh recorded run), proposals and `explain` do not print the diff yet, font fields and the designspace preview print labels without their values, and file acts (`save`, `delete`, `storage free`) and `spacing`, `tune`, `derive` take no `--plan` yet.
- **2026-12-14. Pipes, sequences and set algebra on the command line** (built in the third slice; `src/agent/pipeline.js`). `a ; b` runs each part as its own line. `a | b` is one pipeline, recorded in the script as one act and replayed whole. `|` and `;` separate stages only with a space on each side, outside quotes and brackets and before the first lone `--`, and only when every part starts with a command word, so `view --proof find|check` and `answer q1 yes; check it later` read as they always did. The previous stage's set reaches the next as `$_`, a handle of stable ids; a stage that does not name it gets it where its command takes a set (`takesSet` in the command table: `inspect` first, `apply` and `measure` last). `$_` lives for the line only (the open question's recommended answer); a find stage still takes its own `$c` handle, so its highlight stays, and `find --as` refuses names starting with `$_`. A stage that names a set reads that set instead. After an edit, `$_` is the set it read, less the targets the plan says it skips. Set algebra is `&`, `+` and `-` between handles, with spaces around the operator (`+` spells "either", not `,`, since `,` already lists glyph names); each expression makes a set for the line. **One transaction per line:** an edit stage followed by `check` is planned, built as a proposal, checked, and committed as one undo step labelled with the line's why only when the check is clean and the plan says the edit would apply directly, so the review threshold holds for the whole line. Otherwise the proposal stays open and the result names the warnings or the threshold. Every stage is checked before any runs. A stage that fails after the edit takes it back (undo, or reject its proposal), so a failed line changes nothing and is recorded as failed. A pipeline has one edit stage at most, and only `edit`, `apply`, `draw` and `recipes` can be it, since those can be planned, proposed and taken back. It has no browser or project-store step; its `check` is the last stage and takes no words; and a stage that reads `$_` needs a find before it, which is checked before anything runs. A line that starts with a command taking prose or proof text (`answer`, `ask`, `view`, `sample`, `scene`, `define`, `skills`, `writeSkill`: `freeText` in the command table) is never split. `apply` now takes a why after a lone `--`, as `edit` does. Not yet: glyph predicates `has()` and `uses()` (they run a find per glyph and need the worker pool, so they get their own PR), set algebra on selectors as well as handles, and a pipe in the model's tools.
- **2026-12-14. `man` and `explain`** (built in the fourth slice). `man` is a third spelling of `help` and `describe`, one function. An op's page adds its former names and the vocabulary's label and alternative labels to what `describe` gave (arguments with their JSON Schema ranges, effects, master scope, inverse, example). A command with no model tool and no word of its own (`gesture`, `explain`, `man`) gets its declaration from the command table: effect, flags, where it reads a piped set, the command it is an alias of. A tool's page stays the model's `describe` page, since a typed line and the model's call must answer the same (rule S4), and a word the vocabulary defines (`define master`) is still defined, not read as a command. `explain <op or treatment> [args] [--on glyph] [--master M]` runs the line in a scratch session on the same font (the font is never changed in place, so nothing is copied and nothing reaches the session). The scratch session shares the session's result sets and unknown-word queue, and its selection when it is in the same glyph and master, so `explain inkTrap $c1` and an op that reads the selection work. It returns the plan's diff and text, and the glyph named with `--on` before and after as SVG (the edit is accepted in the scratch session only), naming any other glyph the edit changes. It finds a treatment the way `apply` does (several words, as in `explain ink traps`), and passes a JSON step body to `edit` as written. `explain --selector '…' --on n` reads the selector in English, lists its matches and marks them on the glyph; a selector with its own scope (`n / Bold >> …` or the lexicon spelling `glyphs(…).…`) runs as written. It refuses `--selector` with op words or a why, and `--glyph` (the glyph is named with `--on`, the one it draws). With an intermediate layer in view, a glyph that lacks that layer is shown in its master. Neither takes a `$p` or `$c` number, a set or an undo step in the session. Ops declare no sample glyph: `explain` runs on the glyph in view or the one named with `--on`, so the person picks a glyph that has what the op needs (the open question). Not yet: the REPL and tab completion, which build on the command table.
- **2026-12-15. The `ci` caller is built: a flag on the binary, a policy row that refuses every edit, and three verbs (issue #361).**
  - *The row.* `ci` reads directly, exports directly and is refused the other three columns (`src/core/policy.js`). Refused, not held: a proposal needs someone to accept it, and a CI run has nobody. An export that changes no glyph is judged on the export column alone, so CI's export is direct whether or not the font lists export in `alwaysPropose`; no other row's verdict changes, since in each the export column is at least as strict as the edit column. What the table cannot see, because a typed line is the person's spelling, is refused by the session for a caller whose row refuses a small edit (`changesNothing`): accept and reject, undo and redo, a gesture, save and save a copy, open, new, delete, free storage, checkpoint, restore, a skill proposal and `export --propose`. CI's export saves nothing: the shell's export saves the project first and writes a build receipt to `proof/builds.json`, and CI's does neither, so the folder is byte for byte as it was.
  - *A flag, not a surface.* `stemma FOLDER --ci` runs every line as `ci`. A surface manifest says what a host has (files, workers, a screen), and a CI runner has what the shell has, so it keeps the `claude-code` surface; who acts is the caller's job. `--ci` with `--save`, `--save-anyway`, `--new` or `--from` is a usage error, and so is `mcp --ci`.
  - *The script.* Every act of a CI run is written after a `# by ci` line, a refused one too, so a replay runs it under CI's row and refuses it again. The saved script stays format 3 (see the review entry below).
  - *`--strict`* (open question 2 of the issue). `check --strict` fails on every warning `check` reports: masters that do not match, broken components, a live treatment that cannot be drawn, a node outside its overshoot zone. `check` has no severities yet, so there is nothing to pick between; when it grows them, `--strict` is where "warnings fail" stays. It is a flag of the command line only; the model's `check` tool is unchanged.
  - *`stemma init --ci [DIR]`.* A verb before the folder, as `stemma mcp FOLDER` is, since `init` works on a repository, not on one `.stemma` folder; `--ci` says which file it writes and leaves room for others. It finds the `.stemma` projects at the top of DIR or one folder down, opens each as `ci` to see whether it has the two masters a variable font needs, and writes `.github/workflows/stemma-font.yml`: one job per font that runs `check all --strict`, `stemma eval`, `export otf`, `ttf` and (with two masters) `variable` into `dist/`, and on a pull request `stemma proof` against a checkout of the base commit, with the fonts and the SVG specimens kept as artifacts. A workflow already there is left alone unless `--force`. Stemma is checked out from source beside the font, since it has no package; the action versions are the commits Stemma's own workflows pin. The workflow first ran on GitHub on 19 December 2026 (that entry is above).
  - *`stemma eval FOLDER`.* The spec named the command and the folder (`eval/cases/`) but no case format, so this takes the smallest one that is not new: a case is `{ id, request, calls, expect }` as in `evals/geometric.json`, with command lines as calls and the two assertions that read a result (`error`, and `result` with `equals`, `matches`, `atLeast`, `atMost` or `exists`). Each case runs on the folder opened afresh, as `ci`, so a case measures and can never change the font. The font-state assertions of `evals/geometric.json` (`point`, `metrics`, `ink`) are not taken yet; sharing that code means moving it out of `evals/run.mjs`, a change of its own.
  - *`stemma proof FOLDER --against BASE --out DIR`.* Draws every glyph in every master of both folders with the `render` command's drawing and writes a before and an after SVG for each pair that differs, with an `index.md` that lists them; a missing base folder makes every drawing "added". It compares drawings, not files, so a glyph whose component changed shows up too. It always exits 0: a proof is for a person to read, not a gate. PNG stays out, as decided on 14 December.
- **2026-12-15. The `ci` caller after its review: a mark only tightens, and CI fails where it passed by accident (issue #361).**
  - *A `# by` mark can only tighten.* A `# by <caller>` line put the next act under the named caller's row whoever ran the line, so `stemma Font.stemma --ci -e '# by shell' -e 'edit …' -e '# by shell' -e save` edited and saved, and an MCP client's `# by shell` applied its edit directly. Now the mark counts only when the marked row is at least as strict in every column as the row of the caller running the line (`noLooser` in `src/core/policy.js`, read by `runCommand`); otherwise it is dropped and the act stays the running caller's. Per caller, the marks that count: the person and the shell, all six (their rows are the loosest, so every saved script replays as before); the agent, `agent`, `mcp` and `web`; an MCP client, `mcp` and `web`; a web page, `web`; CI, `ci`. Two rows that are each stricter somewhere (CI and a web page: one refuses edits, the other exports) leave the running caller as it is; the two are not merged column by column, since no caller kind stands for the merge and the rule that matters is that nothing gets looser. The rule holds for `-e` lines, `--script` files, a format 1 script (each act replayed under `# by agent`) and the lines of a project eval case.
  - *`policy.js` changes ship with the feature (rule X9).* The `ci` row, the export column's reading for a row that refuses edits, `callerLabel` and `noLooser` are changes to a shared contract, which rule X9 asks to land in a small PR of their own first. They are in this PR instead: the row has no reader without the `--ci` flag, and `noLooser` closes a hole the row opened, so neither would be testable alone. No other row's verdict changes (`test/policy.test.js` holds the table). Other threads that touch `src/core/policy.js` rebase on this.
  - *The saved script stays format 3.* The first build bumped it to 4 for `# by ci`. That protected nothing: a CI run cannot save, so no saved file holds the mark, while the bump made every script the shell or the app saves unreadable to a format 3 Stemma. Reverted. If a CI run's script is ever written to a file (the recorded run of `stemma replay --check`, section 1), that change brings the bump with it.
  - *What CI may still change is its session, never the disk.* `sample save` and `sample delete`, `ask`, `answer`, `ticket`, and the view lines (`glyph`, `master`, `view`) run as `ci`: they change the session's own state (a proof sample, an open question, a ticket draft, what is in view) and nothing else. None of it reaches the folder, since the only way there is `save`, which CI is refused; `test/ci.test.js` checks the folder byte for byte after them. They are left open so an eval case can set the proof text or the glyph in view before it measures.
  - *A partial export fails.* An export that builds some of its fonts and not others (a derived italic with a bad swap, one variable font of several) returns the built ones with a `failed` list to every other caller, as before. For CI it is an error, exit 1, and nothing is written (`writeExport` in `src/store/fileExport.js`): nobody reads "Not built" in a CI log, and half the fonts in an artifact would pass for all of them.
  - *`stemma eval`.* A folder that does not exist, or is not a `.stemma` project, is a usage error (exit 2), not a pass with no cases; a project with no cases still passes. An assertion that would compare nothing fails with what is wrong: a key it does not take (`equal` for `equals`), a `result` with no comparator, a comparator of the wrong type, a pattern that is no regular expression. What a case exports goes into `--out DIR`, and without it into a folder of its own under the system's temporary folder (removed again when no case exported), never the current folder.
  - *The workflow.* The Stemma checkout is pinned to the commit `init --ci` runs from (`git rev-parse HEAD` in Stemma's own checkout), with a comment above the step that says how to move it; when that commit is on no remote branch, `init` says so, since a CI run cannot check out what was never pushed, and when Stemma is not a git checkout the ref is `main` and the file says it is not pinned. The push trigger names the repository's default branch, read from `refs/remotes/origin/HEAD` (set by `git clone`), else `main`; `branches: [main, master]` was the alternative and was not taken, since it names a branch most repositories do not have and still misses `trunk` or `develop`. A repository whose top folder is itself the project (`stemma.json` at its top) is found: the workflow checks it out under the folder's own name, which must end in `.stemma` because the binary opens only such a folder, and the base branch under `.stemma-base/` with the same name; `init` refuses a top folder with another name and says to rename it. Several fonts of one format come from an export as one zip, so the Export step unpacks each zip into `dist/` and removes it, and the artifact is not a zip inside a zip. The workflow first ran on GitHub on 19 December 2026 (that entry is above).
