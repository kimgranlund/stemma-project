# Stemma code rubric

> Exported from the live design doc: https://claude.ai/artifact/776jwKuDJ5cdP2HFfRPsxG

Kim Granlund, 12 December 2026. The rules it produces are in `.claude/rules/`, one file per group.

## How the rubric works

The rubric has 59 criteria in eleven groups, and each one either passes or fails. It applies to every pull request in stemma-project during the cleanup, and afterwards it becomes the `.claude/rules/*.md` files.

- **Pass or fail, never a score out of 5.** A criterion names what a reviewer can point at: a file, a line, a check that exits non-zero. Each one has an example of good and bad code from this repo.
- **Severity.** *Blocker* criteria guard the architecture rules in the project instructions: one kernel, stable ids, Glyphs terms, workers. A PR that fails one does not merge. *Major* criteria fail the PR unless the PR body says why and files a follow-up. *Minor* criteria are noted and fixed in the next slice.
- **Mechanical where possible.** Criteria marked **check** get a script in `scripts/lint/`, run by `npm run validate`. A check never fails a PR on its own: existing violations are listed in a baseline file (`scripts/lint/baseline.json`), and only new ones fail. Each cleanup slice shrinks the baseline. When it is empty, the check becomes strict.
- **Scoring a PR.** The PR body carries a table with one row per criterion the diff touches: id, pass or fail, and evidence (file:line or check output). Criteria the diff does not touch are left out.
- **Grades for the whole codebase.** A group's grade comes from its failures on main. A means no failures. B means minor failures only. C means one or more major failures. D means a blocker failure. The baseline section below grades main as of today.
- **From rubric to rules.** Each group is one file in `.claude/rules/` (landed early, see Decisions). A rules file keeps the rule, the good and bad example, and the check name, and drops the history.

## A. Abstraction and layering

Only L0 operations change geometry, and every higher layer compiles down to them. Imports point down the stack: core, then ops (L0), then measure (L1), then treatments (L2), then jobs and tools (L3), then the agent (L4), then the UI.

| Id | Severity | Passes when | Good | Bad | Check |
| --- | --- | --- | --- | --- | --- |
| A1 | Blocker | Font data changes only through `registry.apply`. Code outside `src/ops/` never assigns to `paths`, `points`, `x`, `y`, `components` or `layers` on a live font. | `src/canvas/selectTool.js:46-51` turns a drag into `moveHandle` and `moveNodes` steps | none found today | **check** `no-direct-geometry`: grep for those assignments outside `src/ops/`, `src/store/` (importers) and `src/treatments/` (L2 drafts) |
| A2 | Blocker | An edit is `{ op, args }`. Routing (which glyph, which masters) is one envelope, `{ op, args, glyph, masters }`, the same everywhere. | `session.edit` steps | `allMasters: true` beside `args` in `src/agent/session.js:502`, while drags use `s.allMasters` | test: every step that reaches `runStepsOnGlyph` validates against one step schema |
| A3 | Major | Each layer imports only from its own layer or below it. There are no import cycles. | `src/core/` imports nothing above itself | `src/measure/index.js:15` (L1) imports `tunni` from `ops/util`; `src/treatments/inkTrap.js:21` imports `ops/util`, while `ops/treatment.js` imports treatments | **check** `layers`: an allowed-imports table per folder, plus cycle detection |
| A4 | Major | Geometry helpers that two layers need live in `src/core/geometry.js` or `src/core/model.js` (structural path edits in `src/core/pathEdit.js`), not in `ops/util.js`. | `cubicAt`, `segmentById` in core; `splitSegmentAt` in `core/pathEdit.js` | (fixed 12 December 2026: `tunni`, `splitSegmentAt` were in `src/ops/util.js`, used by L1 and L2) | covered by `layers` |
| A5 | Major | An L2 treatment has a `plan()` that reads only, and its bake is an L0 op. Live treatments are derived output, never saved geometry. | `inkTrap.plan` / `bakeTreatments` | none today; this guards new treatments | test per treatment: `plan()` leaves its input deep-equal |
| A6 | Major | A session tool (draw, apply, script) returns L0 steps and runs them through `edit`. It never writes to a layer itself. | `draw` compiles a skeleton to `createGlyph` and `addStroke` steps (`docs/design/glyph-creation.md:96`) | none today | test: each tool's undo entry holds only registry ops |
| A7 | Minor | Every format (UFO, .glyphs, designspace, OTF) maps to and from the model in one adapter folder, and no adapter imports another's internals. | `src/store/glif.js` | `src/export/sources.js:15-18` imports `store/xml`, `store/plist`, `store/ufo`, while `src/store/store.js:20` imports `export/compile` | covered by `layers` |
| A8 | Major | Another folder under `src/` imports only the files a folder lists in its `module.json` `public`. To share a new file, add it to `public` in the same PR, on purpose. | `ops/index.js` | (seeded from today's imports, so none) | **check** `layers` |

## I. Stable ids and addressing

Things are addressed by stable id or by selector, never by name or by index. A name is a label that can change; an id cannot.

| Id | Severity | Passes when | Good | Bad | Check |
| --- | --- | --- | --- | --- | --- |
| I1 | Blocker | Every stored reference (result sets, proposals, undo entries, the selection, the glyph in view) holds ids for glyph, master, path and point. Names appear only at the edge: as input, resolved once, and as labels in output. | point and path ids (`n14`, `p2`) survive edits | `parseAddress` puts the glyph name and the master name in the address (`src/core/model.js:56-66`); glyphs have ids (`com.stemma.glyphId`, `src/store/glif.js:22`) but `font.glyphs` is keyed by name | test: rename a glyph and a master, then every open result set, proposal and history step still resolves |
| I2 | Blocker | A rename changes one field (`name`) and nothing that refers to the thing. Exception: component bases and kerning hold glyph names, as UFO and .glyphs do, and `renameGlyph` rewrites them in the same step. | open sets, proposals and history steps resolve after a glyph and a master rename (`test/ids.test.js`) | | `test/ids.test.js` |
| I3 | Major | No code reads a point by its index in `path.points` across an edit. Indexes are used only inside one op run. | `handleOwner` works on indexes within one run (`src/ops/util.js:24`) | none found today | **check** `no-index-address`: refuse `points[` in `src/agent/`, `src/ui/` and `src/canvas/` |
| I4 | Major | Every id kind has one prefix, one generator and one parser. | `newId` in `src/core/model.js`; segment ids are `s` plus the end node's number | `src/measure/whitespace.js:99` builds segment ids its own way | **check** `duplicates` |

## N. Naming and language

A name says what a designer would say in Glyphs, says it the same way everywhere, and means one thing. The vocabulary in `src/vocab/schemes/` is the dictionary: code, CLI and UI take their words from it.

| Id | Severity | Passes when | Good | Bad | Check |
| --- | --- | --- | --- | --- | --- |
| N1 | Blocker | Words a person sees (UI labels, op summaries, errors, CLI help) are Glyphs terms. UFO terms appear only as `altLabel` or `exactMatch`, and in the UFO reader and writer. | `nodeType.json`: prefLabel "smooth node", `exactMatch` "ufo:smooth=yes" | the scheme `contour` (`src/vocab/schemes/contour.json:2`) uses the UFO word for a scheme whose concepts are Glyphs paths (`closedPath`) | **check** `glossary`: a list of UFO-only words (contour, offcurve, glif, glyph set) refused in labels, definitions, op summaries and string literals outside `src/store/`, `src/formats/` and `src/vendor/` |
| N2 | Major | Op names are camelCase verbNoun. The verb comes from one list: add, insert, delete, move, set, convert, split, join, close, open, reverse, align, balance, round, attach, detach, bake, create, rename, restore, decompose, remove (overlap only), correct, connect, reshape, line, curve, tag, and Glyphs' own nudge, tidy and transform. | `insertNode`, `setNodeType`, `reversePath` | `split`, `nudge`, `tidy`, `transform`, `retract`, `pullOut`, `breakAt` (`src/ops/*.js`) | **check** `op-names`: regex plus the verb list, read from `operation.json` |
| N3 | Major | One verb per meaning. `delete` takes out something the person made. `remove` is kept only for Glyphs' own menu term, Remove Overlap. | `deleteNodes`, `deletePath`, `deleteGlyph` | `removeComponent`, `removeSmartLayer`, `removeGlyphAxis` beside them | covered by `op-names` |
| N4 | Major | Argument names come from one dictionary, the `S` schemas in `src/core/schema.js`: `id`/`ids` for points, `segment`/`segments`, `path`/`paths`, `glyph`/`glyphs`, `matrix`, `at`. An op adds its own names only for its own parameters. | `moveNodes { ids, dx, dy }` | `retract { handleIds }` and `pullOut { nodeId }` (`src/ops/handle.js:116,143`); glyph ops call the glyph `name` but smart ops call it `glyph`; `transform { matrix }` vs `setComponentTransform { transform }` | **check** `arg-names`: each op's argument keys are in the dictionary or listed as the op's own parameters |
| N5 | Major | Each model tool has one CLI verb, the same word in lower case. Aliases are listed in one place and printed by `help`. | `find`, `inspect`, `edit`, `draw` | `context` is `status` on the CLI; `project` is spelled save, open, export and checkpoint; `writeSkill` is `writeskill` | **check** `cli-parity`: each tool's `cli()` output starts with its name or a declared alias |
| N6 | Major | One name, one meaning: no two exported functions in `src/` share a name. | `findPoint` in `src/core/model.js` only | `resolveTarget` (`src/core/model.js:386`, `src/export/sources.js:189`); `checkCompatibility` (`src/core/checks.js:10`, `src/store/ufo.js:252`) | **check** `unique-exports` |
| N7 | Minor | Ids are camelCase in code (ops, treatments, tools, arguments). Vocabulary concept ids are `scheme:kebab-id`, as in the prototype (`geometry:g1-continuity`), by Kim's decision of 12 December 2026. Names that become file names (skills, projects) are kebab-case, and a skill named after a concept uses that concept's kebab id. | `inkTrap` treatment, `ink-trap` skill | the skill `ink-traps` for the treatment `inkTrap` | **check** `op-names` also checks skill names |
| N8 | Minor | A comment or doc that lists names (tools, ops, files) lists them all, or says it lists examples. | `src/core/registry.js:3-9` | the header of `src/agent/session.js:6` lists 12 tools, but the file has 17 | test: the header list equals `Object.keys(tools)` |

## S. Asymmetry and consistency

If something can be done, it can be undone, read back, and reached the same way from the canvas, the CLI and the agent. Where two parts do mirror jobs, they have mirror names and shapes.

| Id | Severity | Passes when | Good | Bad | Check |
| --- | --- | --- | --- | --- | --- |
| S1 | Blocker | An op whose `effects.structural` is true has `masters: 'all'`. This is the settled decision that structural edits always run in every master. | `addRectangle`, `deleteNodes`, `addComponent` | `addPath` is structural but `masters: 'local'` (`src/ops/path.js:253-254`) | **check** `op-effects`: read from `registry.list()` |
| S2 | Major | Every op that adds a kind of object has an op that deletes it, and the pair uses the same argument names. | `attachTreatment` / `detachTreatment`; `addGlyphAxis` / `removeGlyphAxis` | `insertNodeAtExtremum`, `addExtremes`, `addRectangle`, `addEllipse` and `addStroke` name no inverse; the inverse is `deleteNodes` or `deletePath`, but nothing records that | **check** `op-pairs`: each add, insert, create or attach op names its inverse in a `inverse` field |
| S3 | Major | Each file format has a reader and a writer with mirror names (`readX` / `writeX`), and a round-trip test. | `src/store/ufo.js`: `readSources` / `writeSources`; `readGlyphs` / `writeGlyphs` | none since 12 December 2026 (`.glyphs` used `fontToGlyphs` beside `toUFO.js`, and `openstep.js` exported `parse` / `write`) | test: `test/roundTrip.test.js`, a table of formats, each with read, write and a round-trip fixture |
| S4 | Major | The same act takes the same path from the canvas, the CLI and the agent: one session method that all three call. | `session.edit`, called by the CLI `edit`, the model tool `edit`, and drags through `commitSteps` | the agent's `project` tool and the CLI's save/open/export reach the files service through different code (`src/agent/cli.js:204-229` vs `src/agent/session.js:693`) | test: each CLI command and each model tool resolves to one session method |
| S5 | Major | Result shapes match across tools: an id list is `ids`, a created list is `created`, a warning is `{ code, message, ids }`. | registry warnings (`src/core/registry.js:59`) | `removeOverlap` returns `{ junctions, paths }`, `bakeTreatments` returns `{ baked, added }`, `addPath` returns `{ created }` | test: op `info` keys come from a short list |
| S6 | Minor | Siblings are organised the same way. If one domain folder has `index.js` as its entry, they all do. | `src/measure/index.js`, `src/treatments/index.js` | `src/ops/index.js` only registers ops, while `src/store/` has no index and `store.js` is the store | judgement |

## M. Module size and boundaries

A file does one job, which its name says, and fits on a few screens. Shared code exists once.

| Id | Severity | Passes when | Good | Bad | Check |
| --- | --- | --- | --- | --- | --- |
| M1 | Major | A source file does one job and reads in one sitting. There is no line limit: size is judged in review (Kim, 12 December 2026). | `src/ops/node.js` (325 lines) | `src/agent/session.js` (1,105), `src/select/selector.js` (499), `src/core/model.js` (497), `src/app.js` (474), `src/pathops/js/boolean.js` (458), `src/export/tables.js` (420) | judgement in review |
| M2 | Major | A function does one thing. A factory that returns many methods builds them from smaller modules. No line limit; judged in review. | `createRegistry` (`src/core/registry.js:36-117`, 82 lines, near the limit) | `createSession` (`src/agent/session.js:40`) is one closure about 1,000 lines long | judgement in review |
| M3 | Major | A module's job matches its folder. Folders hold one layer's code: `store/` reads and writes files, `ui/` touches the DOM, `ops/` defines ops. | `src/store/glif.js` | `src/store/ui.js` builds the File menu inside `store/`; `src/ops/treatment.js` defines `removeOverlap` with namespace `path` | **check** `layers`: DOM globals (`document`, `window`) refused outside `ui/`, `canvas/`, `app.js` and `agent/chatPanel.js` |
| M4 | Major | A helper exists once. A second copy is a failure even when it is small. | `findPoint` in `src/core/model.js:80` | `esc` in four files (`src/app.js:474`, `src/ui/decisionCards.js:111`, `src/ui/problems.js:32`, `src/store/ui.js:156`); `mustGlyph` in `src/ops/glyph.js:17` and `src/ops/smart.js:18`; `reversePoints` in `src/ops/path.js:35` and `src/core/smart.js:125`; `findSegment` and `lookupPoint` (`src/measure/whitespace.js:99`, `src/measure/index.js:131`) re-implement core lookups; two ports of fontTools' VariationModel (`src/core/variation.js`, `src/export/varmodel.js`) | **check** `duplicates`: hash each function body with names and whitespace stripped, and refuse a repeat over 3 lines |
| M5 | Minor | A folder or file name does not reuse a domain word for something else. | `src/pathops/` (operations on Bezier paths) | `src/store/glyphs/` means the Glyphs app format, not glyphs; `src/store/paths.js` means file paths, not Bezier paths | judgement; suggested names `store/glyphsApp/` and `store/filePaths.js` |

## W. Workers

The main thread owns the model, history and SVG, and stays inside the 4 ms frame budget. Font-wide work goes to workers, which get typed-array snapshots and send back ids, numbers or L0 steps keyed by id.

| Id | Severity | Passes when | Good | Bad | Check |
| --- | --- | --- | --- | --- | --- |
| W1 | Blocker | A tool that loops over many glyphs and masters sends the work to the pool when one exists, and says where it ran (`ranIn`). | `find` (`src/agent/session.js:272-284`) | `apply` (`src/agent/session.js:457`) finds targets and plans traps for every glyph on the main thread; `measure` and `check` have worker tasks (`src/workers/tasks.js`) that no tool calls | test: with a fake pool, font-wide `find`, `apply`, `measure` and `check` each call `pool.run` |
| W2 | Blocker | A worker never sends back a model: results hold ids, numbers, warnings or L0 steps, never `paths`, `layers` or `glyphs`. | `src/workers/snapshot.js:1-4` states it, and `find` returns ids | none today | test: walk each task's result and refuse those keys |
| W3 | Major | Each task handler is a pure function of its message, so the same code runs in a worker, in tests and inline as a fallback. | `src/workers/tasks.js:1-2` | none today | test: `handleTask` gives the same answer inline and through the pool |
| W4 | Major | No job or task is defined without a caller in `src/`. | `findInPool` | `inkOutlineInPool` (`src/workers/jobs.js:29`) has no caller | **check** `unused-exports` |
| W5 | Minor | Snapshot encodings come from the vocabulary, not from a list typed again. | none today | `src/workers/snapshot.js:8-9` types the node types again instead of reading `nodeType.json` | test: the snapshot's type list equals the scheme's notations |
| W6 | Major | An interactive op on the glyph in view fits the 4 ms budget, measured by a benchmark in the tests. | the 500-node drag test from PR #6 | no benchmark yet for `apply` live treatments or smart-component redraws | test: one budget test per live feature |

## C. Code craft

Code is plain, pure where it can be, and honest about what it does. Errors tell the caller, whether the agent or a person, what to do next. Most of this group passes on main today.

| Id | Severity | Passes when | Good | Bad | Check |
| --- | --- | --- | --- | --- | --- |
| C1 | Blocker | There is no build step and no runtime dependency unless Kim has approved one. Vendored code sits in `src/vendor/` with its licence. | `package.json` has no `dependencies`; `src/vendor/opentype/LICENSE` | none today | **check** `deps`: no `dependencies` in `package.json`, and every import resolves inside the repo |
| C2 | Major | An error names the argument or thing, the valid values, and an example or a next step. | `OperationError` (`src/core/registry.js:13-24`); `mustSegment` explains what a segment id is (`src/ops/util.js:20`) | 36 plain `throw new Error` calls in `src/agent/session.js`, some with no next step | test: a sample of bad calls per tool, each error naming valid values or a next step |
| C3 | Major | Ops and measures are pure. The registry hands an op a draft, and a measure never writes to its input. | `src/core/registry.js:64-71` clones before `run` | none today | test: one fuzz test over the registry, checking every op leaves its input deep-equal |
| C4 | Major | A caught error is handled or explained in a comment. Nothing is swallowed silently. | all 9 empty catches carry a comment, such as `src/workers/pool.js:14` | none today | **check** `silent-catch` |
| C5 | Minor | A font constant comes from the font. A fallback, such as 1,000 units per em, is defined once. | `settingsOf(font)` for rounding | `?? 1000` for units per em typed again in `src/ops/glyph.js:83`, `src/treatments/index.js:51`, `src/treatments/inkTrap.js:146` and `src/draw/measure.js:85` | **check** `duplicates` catches the literal pattern |
| C6 | Major | New agent-facing behaviour has a case in `evals/geometric.json` that checks geometry, not call text (project rule). | the `draw` evals grade stems by ink runs | none found today | judgement at review |
| C7 | Major | A source of truth is cited with the date it was checked when code ports or follows it. | `src/core/variation.js:1-5` cites fontTools 4.69.1, checked 11 December 2026 | none today | judgement at review |
| C8 | Minor | Comments say why, not what. A header comment says the module's job and its main exports. | `src/treatments/index.js:1-17` | headers that list exports go stale (see N8) | judgement |

## T. Types: TypeScript checking JavaScript

The recommendation is plain JavaScript with JSDoc types, checked by TypeScript 7 (`tsc --noEmit` with `checkJs`). The code that runs stays the code we write: no build step, nothing new at runtime. It needs one approval from Kim: `typescript` as a **devDependency**, used only by `npm run validate` and CI.

### The options compared

|  | JSDoc + `checkJs` | `.ts` files with Node type stripping |
| --- | --- | --- |
| Runs in Node 22 | Yes, it is JavaScript | Yes, since Node 22.18.0 type stripping is on by default, and it is marked Stable from Node 24.12.0 and 25.2.0 ([Node TypeScript docs](https://nodejs.org/api/typescript.html), checked 12 December 2026) |
| Runs in the browser | Yes, as served | No. Browsers do not run TypeScript, so `serve.mjs` and the GitHub Pages preview would have to strip types first, for example with `module.stripTypeScriptTypes`, which is still a release candidate ([Node module docs](https://nodejs.org/api/module.html), checked 12 December 2026). That is a build step. |
| Type checking | `tsc` reads JSDoc in `.js` files | Node does no type checking at all; `tsc` is still needed |
| Syntax limits | none | Erasable syntax only: no `enum`, no runtime `namespace`, no parameter properties, no decorators, and imports must spell `.ts` ([Node TypeScript docs](https://nodejs.org/api/typescript.html)) |
| Cost of the change | Add comments where types matter, file by file | Rename every file and import, and add stripping to the server and the preview |

JSDoc wins because the project rule is that what we write is what the browser runs, and Workers, OPFS and the dev server all load `src/` as is.

### How it works

1. **Shared types in declaration files.** `src/types/*.d.ts` holds the model (`Font`, `Glyph`, `Layer`, `Path`, `Point`), steps (`Step`, `StepResult`), addresses and the session's tool results. A `.d.ts` file holds only types, so it is never loaded at runtime. Code pulls them in with `/** @import { Layer, Step } from '../types/model' */`.
2. **Types from the registries, not by hand.** Each op's JSON Schema already describes its arguments. `scripts/build-types.mjs` writes `src/types/ops.generated.d.ts`, with one argument type per op, so `registry.apply(layer, { op: 'moveNodes', args })` is checked against the schema. The same goes for vocabulary ids (a union type per scheme) and model tool inputs. `--check` fails when the generated file is out of date, like `build-skills.mjs --check` today.
3. **One `tsconfig.json`**: `allowJs`, `checkJs`, `noEmit`, `module: nodenext`, `target: es2024`, the `dom` and `webworker` libraries, and `skipLibCheck`. `src/vendor/` is left out.
4. **Strict in steps.** `include` starts with the folders that already pass, and each cleanup slice adds folders. The order goes up the stack: `core`, `ops`, `measure`, `treatments`, `select`, `workers`, `store`, `export`, `agent`, `ui`. A folder joins `strict: true` once it passes without errors.
5. **Run by `npm run validate`.** It runs `tsc -p .` and fails on any error in an included folder.

### Where it starts

I ran TypeScript 7.0.2 (the current `latest` on npm, published 8 July 2026) over `src/` with `checkJs` and `strict` off, as a dry run outside the repo. It found **193 errors in our own code**, plus 123 inside the vendored opentype.js, which the real config leaves out. Most are TS2339, a property missing on an options object typed as `{}` by a default parameter. The most errors are in `src/agent/session.js` (34), `src/app.js` (33), `src/ui/layout.js` (13) and `src/select/selector.js` (13). Each is fixed with a JSDoc type on the options parameter, not by changing the logic.

TypeScript 7 is the compiler ported to Go, and it is several times faster than 6. Secondary sources (not yet checked against the TypeScript blog, which this session cannot reach) report that it checks `.js` files more strictly: `@enum` and `@class` are no longer special, and closure-style function types are gone ([summary](https://typescriptdocs.com/release-notes/TypeScript%207.0), checked 12 December 2026). Today `src/` has no JSDoc type tags at all (no `@param`, `@typedef` or `@returns`), so nothing needs migrating, and new code should use `@typedef` and `class`.

| Id | Severity | Passes when | Check |
| --- | --- | --- | --- |
| T1 | Major | Every exported function in an included folder has typed parameters and a typed return, or its types are inferred without `any`. | `tsc` with `noImplicitAny` per strict folder |
| T2 | Major | Model and step shapes are imported from `src/types/`, never typed again inline. | **check** `duplicates` on `@typedef` names |
| T3 | Major | Types that a registry can generate (op arguments, vocabulary ids, tool inputs) are generated, never written by hand. | `build-types.mjs --check` |

## R. Manifests and registries

Every list of things that code, the agent or the CLI looks up (ops, treatments, measures, tools, commands, skills, vocabulary schemes, modules) is a registry, and every registry works the same way. Each item is declared once, next to its code. A builder writes a generated index that is committed and checked for freshness, and checks across registries keep them in step. Today the repo does this for skills, and for treatments, vocabulary schemes and CLI commands through `scripts/build-registries.mjs` (12 December 2026).

### Registries today

| Registry | Declared in | Index | Cross-checked against |
| --- | --- | --- | --- |
| Ops (L0) | `registry.define` in `src/ops/*.js` | runtime only (`registry.list()`) | `operation.json`, by `scripts/validate-vocab.mjs` |
| Treatments (L2) | each treatment's module, `export const <file name>` | `src/treatments/registry.generated.js`, with `--check` | `treatment.json` (a concept per treatment) |
| Measures (L1) | `measures` in `src/measure/index.js` | none | `property.json`, partly |
| Model tools | `src/agent/modelTools.js` | none | none |
| CLI commands | the keys of `COMMAND_TABLE` in `src/agent/cli.js` | `src/tools/commands.generated.js`, with `--check` | model tools (`cli-parity`), skill names |
| Skills | `src/skills/builtin/*.md` front matter | `src/skills/registry.json`, generated, with `--check` | tools and ops |
| Vocabulary | `src/vocab/schemes/*.json` | `src/vocab/schemes.generated.js`, with `--check`; concepts built in memory | the validator |
| Modules | nowhere | none | none |

The skills registry is the model: one file per item, a generated index whose first key says `generated ... do not edit by hand`, and `node scripts/build-skills.mjs --check` in `npm run validate`.

### The registry contract

1. **One declaration per item, beside its code.** An op is declared by its `registry.define` call; a treatment by its module's exported descriptor; a skill by its `.md` file. Nobody types a second list.
2. **Each entry carries the same fields**: `id`, `layer` (L0 to L4, or ui), `summary` (one sentence, Glyphs terms), the argument `schema`, `effects`, `inverse` (S2), `cli` (its spelling, N5), `concept` (the vocabulary concept it implements) and `kb` (the prototype concept, where one exists).
3. **A generated index per registry**, `src/<folder>/registry.generated.json`, built by `scripts/build-registries.mjs`, committed, and checked with `--check`. The page imports the index instead of walking the folder; the agent's system prompt lists names and summaries from it; details load on demand through `describe` (progressive disclosure, as `describe` does for ops today).
4. **Cross-registry checks** in `npm run validate`: every op, treatment and measure names a concept that exists; every model tool has a CLI command and the reverse; every skill's `tools` and `ops` exist; every generated type (T3) matches its registry.

### Module manifests

Each folder under `src/` gets a `module.json`, the one home for facts about the folder that a check or an agent needs:

```json
{
  "id": "measure",
  "layer": "L1",
  "mayImport": ["core", "vocab"],
  "runsIn": ["page", "worker", "node"],
  "dom": false,
  "public": ["anatomy.js", "index.js", "ink.js"]
}
```

- The `layers` check (A3) reads `mayImport` from here; there is no table in the script.
- `dom` says whether the folder's code may touch the page; `layers` refuses `document` and `window` elsewhere (M3).
- `runsIn` lists where the code runs (page, worker, node). `layers` walks the imports from the Web Worker entries and fails a folder they reach that does not list `worker` (R3).
- An optional `note` says why a dependency is there.
- The folder's job is not repeated here: it lives in the hand part of the folder's `INDEX.md` (F5).
- `public` lists the files, relative to the folder, that other folders may import. `layers` fails an import of any other file (A8), and `modules` fails an entry that names no file. It was seeded from the imports of 12 December 2026, so it records what is shared today; it shrinks as folders grow an `index.js`.

| Id | Severity | Passes when | Check |
| --- | --- | --- | --- |
| R1 | Major | Every registry item is declared once, beside its code; no hand-typed second list. | `build-registries.mjs --check` keeps the generated lists fresh; review keeps hand lists from coming back |
| R2 | Major | Every generated index is fresh and says it is generated in its first key or line. | `build-registries.mjs --check` |
| R3 | Major | Every folder in `src/` has a valid `module.json`, and its `mayImport`, `dom`, `runsIn` and `public` hold. | `modules`, `layers` |
| R4 | Major | Registries agree with each other (ops and concepts, tools and CLI, skills and tools). | `validate-vocab` (ops and concepts), `cli-parity`, `build-skills.mjs --check`, and `build-registries.mjs --check` (treatments and concepts) |

## F. Folder structure and entry files

There is one `CLAUDE.md`, at the root, and it is a routing index: one line per key folder saying what lives there and which file to read first. Each key folder has an `INDEX.md` that lists its files and subfolders, or routes to a subfolder's own `INDEX.md`. A folder adds `CONTEXT.md` (for anyone using it) and `INSTRUCTIONS.md` (for anyone writing in it) when an index line is not enough, and `CONTRIBUTING.md` stays the human entry point for contributing. `AGENTS.md` at the root says to read `CLAUDE.md`, so other agents find the same map. Kim chose this over a `CLAUDE.md` in every folder on 12 December 2026. The trade: Claude Code loads a subfolder's `CLAUDE.md` on demand but looks for no other name (Claude Code memory docs, checked 12 December 2026), so loading is by instruction, not automatic. The root file therefore tells the agent to read a folder's `INDEX.md` before editing there, and `check entry-files` keeps every route resolving. stemma-project has no `CLAUDE.md` and no `.claude/` folder today.

### What goes where

| File | Reader | Holds | Never holds |
| --- | --- | --- | --- |
| `README.md` (root) | a person new to Stemma | what it is, how to run it, a map of the folders | rules, decisions |
| `CLAUDE.md` (root) | every agent session | the project in five lines, the commands, and the routing index: each key folder, what lives there, and the file to read first (INDEX.md, CONTEXT.md, INSTRUCTIONS.md or CONTRIBUTING.md); short, as the docs advise | anything only one folder needs |
| `docs/design/*.md` | anyone asking why | decisions with dates, alternatives, sources | how-to steps |
| `src/<folder>/CONTEXT.md` | code or an agent that uses the folder | its job in one sentence, its layer, its public API (a generated block from `module.json`), its invariants, the first file to read, the design doc it follows | how to change it |
| `src/<folder>/INSTRUCTIONS.md` | an agent or person adding to the folder | the recipe for the folder's usual change (add an op, add a treatment, add a scheme), the checks to run, one good example file to copy, known traps | why the design is so (that is `docs/design/`) |
| `<folder>/INDEX.md` | anyone, person or agent, entering the folder | one line per file and subfolder, or a route to each subfolder's INDEX.md, and which of CONTEXT.md or INSTRUCTIONS.md to read next | rules, recipes, or why |
| `.claude/rules/*.md` | agents, scoped by path | the rubric's rules, one file per group, with `paths` front matter so each loads only for matching files | folder-specific recipes |
| `.claude/skills/*/SKILL.md` | agents, by task | multi-step procedures that cross folders (add a treatment end to end, run a cleanup slice) | rules that must always hold |
| `.claude/settings.json` hooks | the harness | rules with zero exceptions, for example a `Stop` hook that runs `npm run validate` | preferences |

### The tree

```
CLAUDE.md                 project, commands, routing index to key folders
AGENTS.md                 one line: read CLAUDE.md
.claude/
  rules/                  layering.md, ids.md, naming.md, asymmetry.md,
                          modules.md, workers.md, craft.md, types.md
  skills/                 add-op/, add-treatment/, cleanup-slice/
  settings.json           Stop hook: npm run validate
src/
  INDEX.md                routes to each folder below
  core/                   INDEX.md  CONTEXT.md  INSTRUCTIONS.md  module.json
  ops/                    the same, plus registry.generated.json
  measure/  treatments/  select/  workers/  store/  export/
  agent/  ui/  canvas/  vocab/  skills/  ...   INDEX.md each, the others where needed
  types/                  *.d.ts, plus ops.generated.d.ts
docs/
  INDEX.md
  design/                 why, with dated decisions
  MODULES.md              generated from module.json files
```

The entry files also go in `evals/`, `gateway/`, `scripts/` and `test/`.

### Why this split

- **Use and authoring are different jobs.** An agent calling `measureLayer` needs the API and invariants; an agent adding a measure needs the recipe. Separate files keep each read short.
- **Routing keeps context small.** The root `CLAUDE.md` carries only the map, an agent reads a folder's `INDEX.md` when its task takes it there, and Claude Code loads path-scoped rules only for matching files ([Claude Code memory docs](https://code.claude.com/docs/en/memory)). That fits Anthropic's advice to find "the smallest set of high-signal tokens" ([Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents), 29 September 2025, checked 12 December 2026).
- **Rules that cannot have exceptions go in hooks, not prose.** Claude Code's guidance is that `CLAUDE.md` holds guidelines Claude may judge do not apply, while a hook runs every time ([Claude Code best practices](https://code.claude.com/docs/en/best-practices), checked 12 December 2026).

| Id | Severity | Passes when | Check |
| --- | --- | --- | --- |
| F1 | Major | The root `CLAUDE.md` routes to every key folder, every folder in `src/`, `docs/`, `evals/`, `gateway/`, `scripts/` and `test/` has an `INDEX.md`, and no folder below the root has a `CLAUDE.md`. | **check** `entry-files` |
| F2 | Major | Every file, function and command an entry file names exists. | **check** `entry-files` resolves paths and exported names |
| F3 | Major | The public API block in `CONTEXT.md` matches `module.json`. | `build-registries.mjs --check` |
| F4 | Minor | Entry files stay short enough to read in one go. No line limit; judged in review (Kim, 12 December 2026). | judgement in review |
| F5 | Major | A fact lives in one of these files only. A rule is in `.claude/rules/`, a decision in `docs/design/`, a recipe in `INSTRUCTIONS.md`. | judgement, helped by `/doctor prompt-audit` in Claude Code |

## X. Context engineering and agentic coding

Ten practices, each tied to something in this repo. Several are already half there (`describe`, teaching errors, recorded eval runs). The rest answer what went wrong today, when parallel threads each added their own helpers and names.

| Id | Practice | What it means here | Source |
| --- | --- | --- | --- |
| X1 | **A check the agent can run** | `npm run validate` stays under 30 seconds and covers lint, types, vocabulary and registries; `npm run check` stays the full run. Each `INSTRUCTIONS.md` names the exact command for its folder. | [Claude Code best practices](https://code.claude.com/docs/en/best-practices): "give it a check to run" |
| X2 | **Hooks for rules with no exceptions** | A `Stop` hook runs `npm run validate` and sends failures back before a session can finish. Preferences stay in rules. | same page: "If something has to happen every time, make it a hook" |
| X3 | **Checks that bite** | Every lint check ships with a fixture that must fail (a negative control), run by `node scripts/lint/index.mjs --selftest` (part of `npm run validate`), as the prototype's `check_all.py --selftest` already does. A check that never fails proves nothing. | stemma-prototype `CLAUDE.md`, Commands |
| X4 | **Progressive disclosure** | The agent's prompt lists names and one-line summaries from the generated registries; arguments, examples and recipes load on demand through `describe`, skills and folder entry files. | [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents): agents "incrementally discover relevant context through exploration" |
| X5 | **Lightweight, stable identifiers** | The agent holds ids and `$c1` handles, not copies of geometry, and resolves them when it acts. This is why I1 is a blocker: a reference that breaks on rename breaks the agent. | same article: "lightweight identifiers (file paths, stored queries, web links, etc.)" |
| X6 | **Tools that do not overlap** | One verb per job across ops, tools and CLI (N2 to N5). Two tools that can do the same thing make the model guess. | same article: tools "extremely clear with respect to their intended use" |
| X7 | **One home per fact, the rest generated** | A fact lives in one file; indexes, types, module tables and API blocks are generated and freshness-checked (R, T3, F3). This is already rule 1 in the prototype. | stemma-prototype `CLAUDE.md`, Rules |
| X8 | **Plan in a doc, build in a fresh session** | A slice starts from its section here, and a long slice is built in a fresh session with a written definition of done. | [Claude Code best practices](https://code.claude.com/docs/en/best-practices): start a fresh session to build from the spec |
| X9 | **Parallel threads own folders** | A thread changes one folder's internals freely; a change to a shared contract (`core/`, `types/`, a registry, the vocabulary) goes in its own small PR first, and other threads rebase on it. The lint baseline makes drift show up as a failing check instead of in review. | today's drift: two VariationModel ports from PRs #30 and #32 |
| X10 | **Evals check outcomes** | New agent-facing behaviour gets a case in `evals/geometric.json` that checks geometry, and runs are recorded in `evals/runs/` with the model and effort used. | project instructions; `evals/runs/` |

| Id | Severity | Passes when | Check |
| --- | --- | --- | --- |
| X1 | Major | `npm run validate` finishes in under 30 seconds on CI. | timed in CI |
| X3 | Major | Every lint check has a negative-control fixture that fails. | `--selftest` |
| X9 | Major | A PR that changes `core/`, `types/`, a registry or a scheme changes nothing else. | **check** in CI: changed paths |

## P. Patterns and data model

One model, changed one way, with everything else derived from it. Ops are the only writers, signals tell the screen what to redraw, and workers get copies. Most of this is already half there; the change is in how the screen learns that something changed.

### What the code does today

| Pattern | Today | Verdict |
| --- | --- | --- |
| Commands as data | Every edit is `{ op, args }` applied through the registry (`src/core/registry.js:103`), and transcripts replay as CLI | Keep. This is the spine |
| Copy-on-write model | A commit builds a new `glyphs` map and new glyph records and shares the rest (`src/agent/session.js:223`); undo entries hold the `before` and `after` records | Keep, and make it a rule (P4). Reference equality is what makes derived state cheap |
| Change notification | One listener set with 14 string reasons such as `emit('glyph')` (`src/agent/session.js:83`). `src/app.js:392-401` redraws five panels on every reason except `preview`. A second hand-rolled pub-sub lives in `src/diag/capture.js:19` | Change. It is coarse, and the reasons are a dependency graph kept by hand |
| Frame scheduling | `requestRender` folds draws into one `requestAnimationFrame` (`src/app.js:62`) | Keep, as the one effect scheduler |
| DOM writes on the canvas | `src/canvas/keyed.js` keeps an element pool keyed by point and path id and writes only changed attributes | Keep. Signals decide when to draw; the keyed pool decides what to write |
| View state | `glyph`, `master`, `selection`, `preview`, `highlight` and `line` are mutable fields on one object, and `selection` is a `Set` cleared in place at 5 sites | Change: each becomes a signal whose value is replaced, never mutated |
| Worker hand-off | Layers travel as transferable typed arrays with ids alongside, and workers send back ids, numbers and L0 steps (`src/workers/snapshot.js:12`) | Keep. Add the font revision to each job so a stale result is dropped |
| Cleanup | `subscribe` returns an unsubscribe, but the `mount*` functions in `src/ui/` return no way to tear down | Change: every mount returns `dispose` |

### Signals: three options

The question is which reactive core holds the view state and drives the panels. In every option the font stays outside it: the op kernel and history own the model, and the core only holds a reference to the current font record and derives from it.

|  | Hand-rolled core | Solid 2.0 signals only | Solid 2.0 with its DOM layer |
| --- | --- | --- | --- |
| What it is | About 150 lines in `src/core/reactive.js`: `signal`, `memo`, `effect`, `batch`, `untrack`, `onCleanup`, `root` | `@solidjs/signals` 2.0.5 vendored, used from plain JS | `solid-js` 2.0.5, `@solidjs/web` and `@solidjs/html` for panels written as tagged templates |
| Runtime dependency | None | One, needs Kim's approval | Four, need Kim's approval |
| Size the page loads, no build step | Under 5 KB | About 650 KB of unminified ES modules | About 800 KB, plus `seroval` if any import pulls it in |
| Maturity | Ours; tested here | 2.0.0 shipped 17 November 2026; five patch releases since | Same |
| Read after write | Synchronous: a tool that sets the glyph and then measures sees the new glyph | Batched: a read right after a write returns the old value until `flush()` | Same |
| Effects | One per render edge, run once per animation frame | Two phases (compute, then effect), flushed on a microtask | Same, plus render effects for the DOM |
| Templates | Today's DOM code, per panel | Today's DOM code, per panel | `html` templates; JSX would need a compiler, so a build step |
| Canvas | Keyed pool inside one effect | Same | Same; Solid's templates would be slower than the keyed pool for thousands of points |
| Migration | One slice: replace the 14 reasons and 4 subscribers | One slice, plus vendoring and an import map | Several slices: every panel in `src/ui/`, `src/agent/chatPanel.js` and `src/store/ui.js` rewritten as components |

**Decision (12 December 2026): full Solid 2.0 with `html` templates.** Kim chose it over the recommended hand-rolled core. This approves four runtime dependencies: `solid-js`, `@solidjs/signals`, `@solidjs/web` and `@solidjs/html`, pinned to exact versions. How it fits the rest of Stemma:

- **No build step.** The packages are vendored as ES modules under `src/vendor/solid/` with their bare imports rewritten to relative paths, so no import map is needed (see Decisions; the import map was the first plan). Panels use `html` templates; JSX is never used, because it needs a compiler.
- **The session stays the source of truth, and it stays synchronous.** Solid 2 holds a write until it flushes, so tools never read Solid signals. The session keeps the font and view state in plain fields, and on each commit or view change it sets the matching Solid signals in one batch. The UI reads only the signals. The flow is one way: session, then signals, then panels.
- **The canvas keeps the keyed pool.** One Solid effect per canvas layer calls the pool's draw, so Solid decides when to draw and the pool decides what to write. Thousands of points never become Solid nodes.
- **Workers and the op kernel do not change.** Workers never import Solid.
- **Risk.** Solid 2.0 is 25 days old. The versions are pinned, and an upgrade is its own PR with the browser smoke and budget tests.

Budget: with `@solidjs/signals` in Node 22, one write that invalidates 2,000 memos and one effect took 0.75 ms. A hand-rolled core of the same push-pull design is in that range, inside the 4 ms frame, and the budget tests in slice 8 will hold it there.

Native signals are not an option yet: the TC39 Signals proposal is Stage 1, with its last committee notes in June 2024. Its README leaves effects out on purpose, because scheduling belongs to each framework.

### The rules

- **State roots are few and coarse; detail is derived by id.** There is one signal each for the font, the glyph in view (by id), the master, the selection (a frozen set of point ids), the preview, the highlight, the text line and the panes. There is no signal per point. A memo per glyph id returns the same object until that glyph's record changes, so reference equality stops the work.
- **Writers.** Only the session writes signals. A commit sets the font signal once, after the op kernel has built the new records. A memo never writes.
- **Effects live only at render edges** (`src/ui/`, `src/canvas/`, `src/app.js`, `src/agent/chatPanel.js`). Each schedules into the one frame scheduler, and none writes a signal.
- **Immutable after commit.** Ops build new records on a private working copy; once committed, a record never changes. Tests deep-freeze the font, so a write in place throws.
- **Workers** get typed-array snapshots tagged with the font revision and send back steps keyed by id. A result for an older revision is dropped or rebased, never applied blind.
- **Lifetimes.** Every `mount*`, `subscribe` and effect root returns `dispose`. DOM listeners take an `AbortSignal`, so one `abort()` removes them all.

### Patterns weighed and left out

- **Full event sourcing**, with the model rebuilt by replaying every step, is left out. Snapshots plus steps (today's history) give replay and undo without replay cost on open.
- **An entity-component store** fights the UFO shape the native format uses. Index by id through memos instead.
- **Proxies or Immer** for immutability hide where writes happen, and Immer is a dependency.
- **A virtual DOM** is left out: the keyed pool is a targeted diff already.

### Criteria

| Id | Severity | Passes when | Check |
| --- | --- | --- | --- |
| P1 | Blocker | Geometry and font data change only through ops; signals hold the model by reference | `no-direct-geometry`, plus a new `signal-writes` check: `.set(` on a state signal only in the session |
| P2 | Major | Derived state is a memo, not a copy kept in sync by hand or by a switch on event names | judgement; after slice 7, lint refuses `why ===` |
| P3 | Major | Effects appear only at render edges and never write signals | `layers`: importing `effect` is allowed only in those folders |
| P4 | Major | A committed record is never changed; a change builds new records and shares the rest | tests run with a deep-frozen font |
| P5 | Major | State roots are coarse; fine detail is a memo keyed by stable id | judgement |
| P6 | Major | Worker jobs carry the font revision, and stale results are dropped or rebased | a test that commits during a job |
| P7 | Minor | Every mount, subscription and effect root returns `dispose`; DOM listeners use an `AbortSignal` | judgement |
| P8 | Major | Every op's args survive `JSON.stringify` and `structuredClone` unchanged | a test over every registered op's examples |

Sources, checked 12 December 2026: the npm registry for `solid-js` (latest 2.0.5, published 6 December 2026; 2.0.0 on 17 November 2026), `@solidjs/signals` 2.0.5, `@solidjs/web` 2.0.5 and `@solidjs/html` 2.0.3; the `@solidjs/html` README; the [TC39 Stage 1 proposals list](https://github.com/tc39/proposals/blob/main/stage-1-proposals.md) and the [Signals proposal README](https://github.com/tc39/proposal-signals); [MDN, EventTarget.addEventListener](https://developer.mozilla.org/en-US/docs/Web/API/EventTarget/addEventListener), `signal` option, read from MDN's source repository. The read-after-write result and the 0.75 ms figure were measured in this session.

## Mechanical checks for npm run validate

Thirteen checks cover 23 of the first 44 criteria; sections T, R, F and X add `tsc`, `registries`, `entry-files` and a changed-paths check for their 15. They go in `scripts/lint/`, each a plain Node script with no dependencies, and run from one entry, `scripts/lint/index.mjs`, which `npm run validate` calls. The counts are today's violations from my reading of main, and they become the starting baseline.

| Check | Criteria | How it works | Today |
| --- | --- | --- | --- |
| `layers` | A3, A4, A7, A8, M3 | A table of the folders each folder may import from, plus cycle detection on the import graph, plus DOM globals refused outside the UI folders | 5 |
| `no-direct-geometry` | A1 | Assignments to geometry fields outside `src/ops/`, `src/store/` and `src/treatments/` | 0 |
| `op-names` | N2, N3, N7 | Op names against a verbNoun pattern and the verb list in `operation.json`; skill names against kebab-case concept ids | 11 |
| `arg-names` | N4 | Each op's argument keys against the `S` dictionary plus the op's declared own parameters | 6 |
| `cli-parity` | N5 | Each model tool's `cli()` starts with its name or a declared alias | 3 |
| `unique-exports` | N6 | No two modules in `src/` export the same name | 2 |
| `op-effects` | S1 | Structural ops run in every master | 1 |
| `op-pairs` | S2 | Each add, insert, create or attach op names its inverse | 5 |
| `duplicates` | M4, I4, C5 | Function bodies hashed with names and whitespace stripped; repeated literal fallbacks | 9 |
| `unused-exports` | W4 | Exports from `src/` with no importer in `src/`, `test/` or `scripts/` | 1 or more |
| `deps`, `silent-catch`, `no-index-address` | C1, C4, I3 | Simple greps | 0 |
| `signal-writes` | P1 | `session.state` written outside `src/agent/`; Solid imported outside `src/ui/`, `src/canvas/`, `src/app.js` and `src/agent/chatPanel.js`; a signal seeded from session state outside `src/ui/viewState.js` | 0 (added 12 December 2026) |

The `glossary` check (N1) refuses UFO-only words (contour, offcurve, glif, glyph set) in op summaries, vocabulary labels and definitions, and every string literal in `src/` outside `store/`, `formats/` and `vendor/`; it found none left on 12 December 2026. The other 21 criteria are tests in `test/` (A2, A5, A6, I1, I2, N8, S3 to S5, W1 to W3, W5, W6, C2, C3) or judgement at review (C6 to C8, S6, M5).

## Baseline and cleanup slices

Under the rubric's strict rule, where any major failure makes a C, main grades C or D in every group today. That is harsher than the B− judgement in the review, because one copied helper fails a whole group. The goal of the cleanup is B or better in every group.

| Group | Today | Failing criteria |
| --- | --- | --- |
| A. Abstraction and layering | C | A2, A3, A4, A7 |
| I. Stable ids | D | I1, I2, I4 |
| N. Naming and language | D | N1, N2 to N6, N7, N8 |
| S. Asymmetry and consistency | D | S1, S2 to S5, S6 |
| M. Module size and boundaries | C | M1 to M4, M5 |
| W. Workers | D | W1, W4, W5, W6 |
| C. Code craft | C | C2, C5 |

Each slice is one pull request, scored against the rubric in its body, and shrinks the lint baseline. Slices that rename public names (ops, arguments, tools) keep the old names as aliases for one release, so saved transcripts and skills still replay.

1. **Stable ids for glyphs and masters** (I1, I2, I4). Stored references (result sets, proposals, undo entries, the glyph in view) hold glyph and master ids; names are resolved at the edge and printed as labels; a rename changes one field. Updates `docs/design/agent-tool-api.md` with a dated decision.
2. **Checks, types and registries harness** (all lint checks, T, R2, X1, X3). Adds `scripts/lint/` with negative controls, `tsconfig.json` with `typescript` as a devDependency (approved by Kim, 12 December 2026), `scripts/build-registries.mjs`, and a baseline so only new violations fail. No size checks, per Kim's answer on limits.
3. **One copy of everything** (M4, N6, C5). One VariationModel module, shared `esc`, `mustGlyph`, `reversePoints` and point lookups; distinct names for the two `resolveTarget` and two `checkCompatibility`.
4. **Op and argument names** (N2, N3, N4, N7, S1, S2, S5). Renames with aliases, an `inverse` field per op, `addPath` in every master, and the operation scheme updated to match.
5. **Layers, folders and manifests** (A3, A4, A7, A8, M3, M5, R1, R3). `module.json` per folder; shared geometry from `ops/util.js` to core; `store/ui.js` to `ui/`; shared format code in one place; hand-written lists replaced by registries.
6. **Split the session and align the CLI** (M1, M2, N5, N8, S4, C2). `session.js` into tool families; one CLI verb per tool; errors that say what to do.
7. **State and signals** (P1 to P8). Solid 2.0 vendored with an import map, the session-to-signals bridge, and the first panels as html components (later panels follow one PR each); view state as signals; the 14 event reasons and app.js's blanket redraw replaced by memos and per-panel effects; dispose on every mount; a deep-frozen font in tests; the font revision on worker jobs.
8. **Workers** (W1, W4, W5, W6). Font-wide `apply`, `measure` and `check` in the pool; dead jobs removed; budget tests for live treatments.
9. **Entry files** (F1 to F5). The root `CLAUDE.md` as a routing index, `AGENTS.md` pointing to it, an `INDEX.md` per key folder (with `CONTEXT.md` and `INSTRUCTIONS.md` where an index is not enough), and the `Stop` hook (X2).
10. **Vocabulary across the two repos** (N1 and the cross-repo split). Concept ids switch to the prototype's `scheme:kebab-id` (`geometry:g1-continuity`), with the old camelCase ids kept as aliases for one release.
11. **`.claude/rules/*.md`**. One file per group, path-scoped, distilled from this doc once slices 1 to 9 have landed.

## Not built yet

Named above, not in the repo as of 12 December 2026: `scripts/build-types.mjs` (T3; the model types of T2 are in `src/core/types.js`), generated indexes for ops, measures and model tools (R2's per-registry part, F3), per-folder `CONTEXT.md` files (folded into each `INDEX.md`'s hand part by Kim's entry-file decision) and the check `entry-files` (its job is done by `build-indexes.mjs --check`). The rule files say which of their rules have no check yet.

## Decisions on the open questions

Kim answered all seven on 12 December 2026. Three went against the recommendation (vocabulary ids, limits, entry files), and the sections above now follow the answers.

- **Addresses.** Yes, as recommended: tools print readable names, everything stored holds ids.
- **Vocabulary id style.** Switch the project to the prototype's `scheme:kebab-id` (`geometry:g1-continuity`). Changes N's id rule and slice 9.
- **Limits.** No hard limits; review by judgement. M1, M2 and F4 are now judged in review, and the `file-size` check is gone.
- **Alias lifetime.** One release, with a warning in the step's result each time an alias is used, as recommended.
- **Severity of N1.** Blocker, as recommended: Glyphs-first wording blocks a merge.
- **TypeScript as a devDependency.** Yes: nothing at runtime and no build step.
- **Entry files.** No per-folder `CLAUDE.md`; keep one root `CLAUDE.md`. Kim's note: the root `CLAUDE.md` / `AGENTS.md` gives a routing index to the key folders and says to read their INDEX.md, CONTEXT.md, INSTRUCTIONS.md or CONTRIBUTING.md, and those files may route on to subfolders or list everything directly. Section F now says this.

## Status of the slices

Updated 12 December 2026, when this doc landed in the repo.

| Slice | State |
| --- | --- |
| 1. Stable ids | Merged, PR #45 |
| 2. Checks, types and the lint harness | Merged, PR #91 |
| 3. One copy of everything | Merged, PR #93 |
| 4. Op and argument names | Merged, PR #95 |
| 5. Layers and folders (`formats/`, `tools/`) | Merged, PRs #109 and #152; `public` lists in review |
| 6. Split the session | Merged, PR #118 |
| 7. Solid 2.0 and signals | Part 1 merged, PR #117. Part 2 in review: Info, Log, Changes and Layers as components, `solidPanel` for rail panels, tests on a deep-frozen font. The chat, the glyph list and the scene views still draw by hand |
| 8. Workers | Merged, PR #119 |
| 9. Entry files | Merged, PR #97 |
| 10. Vocabulary ids as `scheme:kebab-id` | Merged, PR #119 |
| 11. `.claude/rules` | Merged, PR #113; each later slice updated its rule file, and a closing pass re-checked them all against this doc |

## Decisions

- **2026-12-12. The rubric lands as `.claude/rules/`, before every slice is done.** Slice 11 was planned for after slices 1 to 9. It comes earlier because parallel threads are writing code now and need the rules while they do. Each group is one rule file with `paths` front matter, so it loads only for matching files (Claude Code memory docs, https://code.claude.com/docs/en/memory, checked 12 December 2026); `entry-files.md` has no `paths` and always loads. A rules file keeps the rule, an example and its check, and leaves the reasons here.
- **2026-12-12. Solid is vendored with its imports rewritten, not through an import map.** Slice 7, first part. `scripts/vendor-solid.mjs` fetches solid-js 2.0.5, @solidjs/signals 2.0.5, @solidjs/web 2.0.5 and @solidjs/html 2.0.3 from the npm registry, checks each tarball's SHA-512 integrity, copies the browser builds into `src/vendor/solid/`, and makes two mechanical changes: bare specifiers become relative paths, and each file starts with `// @ts-nocheck`. Node has no import maps (it resolves bare names through `node_modules` and package.json `imports`; Node ES modules docs, https://nodejs.org/api/esm.html, checked 12 December 2026), and the unit tests load the same files the page does, so rewriting once beats a map in `index.html` plus a second resolution for Node. `VERSIONS.json` records the versions, publish dates, integrity and a hash per file, and `npm run validate` checks the hashes. The session stays synchronous and is never read through signals: `src/ui/viewState.js` copies 16 coarse roots into signals on each emit, `app.js` redraws each panel from an effect over the roots it reads instead of a switch on event names, and the Decisions list is the first panel written as an `html` component. The browser smoke's drag stays inside the 4 ms budget (frame work median 2.7 ms).
- **2026-12-12. The session is one file per tool family.** Slice 6. `src/agent/session.js` keeps the state, the shared helpers and the API, and composes the tools from `readTools.js` (read-only and view tools), `editTools.js` (tools that change the font), `projectTools.js` and `questionTools.js`; the canvas calls are in `canvasSide.js` and shared number and text formatting in `toolOutput.js`. Each family is a function of one `shared` object (the state and helpers), so a family never reaches into another's closure. The split was made by a script and checked against the full test suite and evals, so no tool's behaviour changed. JSDoc types on the tool options clear the type errors the old file carried, and `test/toolFamilies.test.js` checks that every tool has a CLI command and comes from exactly one family.
- **2026-12-12. Font-wide tools run as worker jobs that carry the font revision.** Slice 8. `src/workers/jobs.js` has one runner, `runOverLayers`, that splits layers by glyph across the pool, or runs the same task handler inline when there is no pool, and returns the font revision it read. `find`, `apply` (its targets, now found on the ink outline of only the glyphs the selector names, where it used to union every glyph in the font), `measure` over ids in many glyphs (it used to refuse more than one glyph) and `check` over named glyphs or `all` (new; the model's check tool takes `glyphs`) all use it. The session's `whileCurrent` reruns a job whose revision an edit has overtaken, up to three times. The tasks nothing called (`measure`, `check`, `inkOutline`) are gone. New tests: each font-wide tool calls the pool (W1); no task answers with `paths`, `layers`, `glyphs` or `points` (W2); a find that a commit overtakes runs again (P6, with a negative control); and a drag frame on a glyph with live ink traps redraws its treated outline in under 4 ms (W6, median 0.4 ms in Node).
- **2026-12-12. Vocabulary ids are stored as `scheme:kebab-id`; code keeps the camelCase name as `code`.** Slice 10. Each concept in `src/vocab/schemes/*.json` now has `id` (`treatment:ink-trap`, made from the scheme id and the code name, both in kebab case) and `code` (`inkTrap`), and its graph links (`broader`, `related`, `relations.to`) use stored ids. Fields code reads as names (`of`, `appliesTo`, `unit`, `default.property`, `properties`, `params`) keep code names, so measures, treatments and selectors did not change. `buildVocabulary` keys concepts by code name and keeps the stored id as `uid`; `get`, `isA`, `branch`, `describe` and `resolve` take either spelling, and `vocab.uid()` and `vocab.code()` convert. Tool enums and the glossary stay in code names, so the agent's calls and the evals are unchanged. Skill `tags` are stored data, so built-in skills now write stored ids; a code name in a tag is still read until the next release, with a warning each time it is read. `idProblems()` checks every id against its scheme and code, and `npm run validate` runs it. Treatment types and anatomy tags saved in a font's UFO lib moved to stored ids afterwards, with project format 2.0 (see below).
- **2026-12-12. Rail panels mount through `solidPanel`, and Solid's `html` module loads only where there is a DOM.** Slice 7, second part. Info, Log, Changes and Layers are now Solid components that draw a pure model (`infoModel`, `logLines`, `undoItems`, `layersModel`), and those models are tested on a deep-frozen font (`test/support/freeze.js`), so a panel that writes to the font fails at once (P4). `@solidjs/html` 2.0.3 creates a template element as it loads, so importing it in Node throws `document is not defined`; `src/ui/panels/solid.js` imports it with a top-level `await import()` only when `document` exists and exports the one `tpl` tag and `solidPanel(Component)`, which returns the disposer from `render` as the panel host expects. A panel file therefore loads in Node for its model tests. Measures stay out of `ui/` (MAY_IMPORT): `app.js` passes `measureLayer` to the Info panel. The chat, the glyph list, the scene views and the problems list still draw by hand; each moves when its thread next changes it.
- **2026-12-12. Each folder's rules live in its `module.json`; `public` waits.** The rest of slice 5. `src/<folder>/module.json` holds `id`, `layer`, `mayImport`, `runsIn` (page, worker, node), `dom` and an optional `note`, written from the old `MAY_IMPORT` table with no change in what may import what. The `layers` check reads them, so the table in `scripts/lint/checks.mjs` is gone; it also refuses DOM use where `dom` is false (the hard-coded folder list before), and walks the imports from the two worker entries (`workers/worker.js`, `store/storeWorker.js`) to fail a folder a worker loads that does not list `worker`. A new `modules` check (R3) refuses a missing manifest, unknown keys, a layer or place outside the lists, an id that is not the folder name, `mayImport` naming no folder, and `dom` with `worker`. The manifest has no `summary`: the folder's job already has its home in the hand part of its `INDEX.md` (F5). The `public` list from the design above is not in it yet: enforcing it would fail many deep imports that parallel threads write every day, so it waits for Kim's call.
- **2026-12-12. Closing pass: rules re-distilled from this doc, and `CLAUDE.md` only routes.** After slices 5 to 11, every rule file, `CLAUDE.md`, the folder `INDEX.md` hand parts and the `INSTRUCTIONS.md` files were checked against this doc and the code (Fable audit). Rules that named unbuilt things (`src/types/`, generated types) now say so; each `*Check:*` names what the check really covers; facts with two homes keep one (C6 points to X10, P6 to W1, the verb list to `VERBS`, the panel recipe to `src/ui/panels/INSTRUCTIONS.md`); `paths` front matter covers every folder a rule governs (workers.md gains the folders workers load, state.md the agent, ops and workers, naming.md all of `src/`); X4 and X8 get a line in `entry-files.md`. `CLAUDE.md` drops its "Rules that hold everywhere" list, which repeated rule files, and keeps the routes and the pointer to `.claude/rules/`. A "Not built yet" section above lists what the rubric names that does not exist.
- **2026-12-12. Stored treatment types and anatomy tags use the vocabulary ids.** Kim's call on the follow-up from slice 10: fonts now store `treatment:ink-trap` and `anatomy:serif-part`, and the project format is 2.0. The decision and its details are in `docs/design/stemma-project-folder.md`.
- **2026-12-12. Each folder lists its public files, seeded from today's imports.** Kim's call on the open question above. `module.json` gains `public`, the files other folders may import, written by a one-off script from every cross-folder import in `src/` that day, so nothing fails on the day it lands. The `layers` check fails an import of a file not listed (A8), naming the file to import instead or the line to add; `modules` fails an entry that is not a file in the folder, or is listed twice. Listing a file is a deliberate act in the PR that shares it. The lists are wide (core lists 26 files): they record the surface as it is, and shrink as folders put their API behind an `index.js`.
- **2026-12-12. The glossary check reads the strings people see.** From the re-grade's first weakness (N1 failed in UI labels no check read). `glossary` now also reads every string literal in `src/` outside `store/`, `formats/` and `vendor/` (the folders whose job is the UFO words), through `proseStrings` in `scripts/lint/checks.mjs`: a one-pass scanner that skips comments and regex literals and reads nested templates, with `${...}` read as "…". Strings shaped like ids or module paths (`'contour'`, `'./schemes/contour.json'`) are left out; one-word labels such as `'Contours'` are read. Vocabulary definitions and scope notes are read as well as labels. What it found now says "path": the Components pane's Extract, `correctDirection`'s summary and definition, selector, measure and export messages, three tool descriptions and nine vocabulary definitions. The `contour` scheme and its outer, counter and treatment concepts take Glyphs-style prefLabels ("path kind", "outer path", "counter path", "path treatment") with the old words as altLabels; concept ids do not change, and the selector matches a path role by any of its labels. `test/lint.test.js` pins the scanner's behaviour. The baseline drops to 182, which also removes about twenty entries other PRs had already fixed. Not changed: the `interpolate` tool's result key `contours` (`core/interpolate.js`), a shared contract that gets its own PR.
- **2026-12-12. CI runs `npm run check` on every pull request.** From the re-grade's third weakness (X: nothing enforced the checks after a session ended). `.github/workflows/check.yml` runs `npm run check` itself (validate, the unit tests, the geometric evals and the reference agent evals) on each pull request and each push to main, with read-only permissions and no secrets, using `pull_request` so a fork's code never sees a token. The same job prints X9's report (`scripts/shared-paths.mjs`): a pull request that changes a shared contract (`src/core/`, a vocabulary scheme, `ops/index.js`, a `module.json`, the skills registry; renames count as a delete and an add) together with other code gets a warning; tests, docs, evals and entry files may change alongside. It warns instead of failing because most feature PRs today add to `core/` with their feature, and threads run in parallel; Kim chose to keep it a warning (see below). Browser smokes stay local: they need Playwright and a running server.
- **2026-12-12. apply's dry run runs in the pool.** From the re-grade's W1 finding: `apply` found its targets in the pool but tried every treatment in every master on the main thread (three rounds of `liveLayer` per glyph and master). The dry run is now a worker task, `treatmentDryRun` in `src/workers/tasks.js`, sent through `runOverLayers` by `dryRunInPool` in `jobs.js`; each glyph's masters stay in one chunk so its rounds run together, and the answer is ids, master ids and reasons (W2). The result says where it ran (`dryRunIn`). A corner component reads its profile from another glyph, which a worker does not hold, so the dry run runs the same task inline when the treatment is a corner component or one is already on a glyph in scope. Each chunk gets only its own glyphs' treatments, and the treatments to try are read again when an edit makes the run start over. Snapshots now carry each layer's `seq`, so ids a treatment makes in a worker don't collide. Tests check that the pool and the main thread place, replace and skip the same targets (W3), and that an edit or a deletion during the run neither reuses an id nor edits a deleted glyph.
- **2026-12-12. Strict types start in core and ops, as a ratchet.** From the re-grade's second weakness (T: strict off, 140 baselined errors). Under `strict`, `src/core/` and `src/ops/` had about 1,900 errors on 12 December 2026, about 1,550 of them untyped parameters (TS7006 and TS7031), too many for one slice. So `tsconfig.strict.json` turns `strict` on for those two folders, and a new lint check, `types-strict`, counts its errors per file and error code there with a baseline: a count may only go down, so fixing one kind of error cannot pay for adding another, and a new file starts clean. The check runs tsc from the repository root and fails if tsc exits with errors it cannot read. The model's shapes are typed once in `src/core/types.js` (T2; the rubric's `src/types/` folder is folded into it for now). `src/core/geometry.js` is the first file at zero; typing it brought the `types` baseline from 140 to 120, clearing five of the eight files that call it. `Cubic` is an array of four `Vec`, not a tuple, so callers that build one inline need no cast. The plan: one folder file at a time, starting with `model.js` and `ops/util.js`, and `noImplicitAny` for the whole of `src/` once core and ops reach zero.
- **2026-12-12. Three hand lists become generated registries.** From the re-grade's R finding (R1, R2). `scripts/build-registries.mjs` writes `src/treatments/registry.generated.js` (each file in the folder that exports a const of its own name), `src/vocab/schemes.generated.js` (each scheme file) and `src/tools/commands.generated.js` (the case labels of `runCommand`, in source order, spelled as the model tool of the same name), and `--check` runs in `npm run validate`. The outputs are JavaScript modules, not the JSON the contract above names, because the page imports them as code; they are committed, so there is still no build step. The builder also fails a treatment with no concept of the same code in `treatment.json` (R4). Treatments and schemes are now listed alphabetically. Label resolution, senses and collisions are the same for all 882 labels, but two texts the model sees change order: the glossary and the `attachTreatment` type enum (now cornerComponent, inkTrap, serif). No test or eval depended on the old order. Commands keep their source order in `runCommand`, which is also the command palette's order. The command scan stops at the end of `runCommand` and reads only its top-level cases; a treatment is a file exporting a const of its own name with `plan` and `apply`, and a file with both declared any other way fails the build. Ops, measures and model tools keep their runtime lists for now.
- **2026-12-12. editTools splits into three families.** From the re-grade's M1 finding (`editTools.js`, 801 lines, nine tools). `editTools.js` keeps the tools that make a change (edit, apply, draw, script); `commitTools.js` settles it (commit, history); `tuneTools.js` adjusts what is drawn through edit (recipes, spacing, tune). Tools in different families call each other only through `shared.tools`, as before, so the move changed no behaviour; `idEpochsOf`, which edit and commit both need, lives in `commitTools.js` and edit imports it. The file service (`src/store/files.js`) and `session.js` are the next splits.
- **2026-12-12. The file service sheds three self-contained parts.** From the same M1 finding (`src/store/files.js`, 718 lines). Saved proposals (`savedProposals.js`, the save and open hooks that keep open proposals on disk), derived italics (`derivedStyles.js`, the derive tool) and checkpoints (`checkpointFiles.js`: checkpoint, checkpoints, restore) move out; each is a function of the parts of the service it uses (session, store, now, hooks, save, projectId). Save, open, export and proof samples stay together, because they share the save state and the sample book, which open replaces. The bodies moved unchanged; JSDoc on checkpoint, restore and `makeCheckpoint` cleared five type errors that came with them, so the lint baseline went from 2,100 to 2,095.
- **2026-12-12. The session's change helpers move to `changes.js`.** The last part of the M1 finding (`src/agent/session.js`, 665 lines, now about 500). The twelve helpers that say what an edit changes (normalizeSteps, stepMasters, diffGlyphs, kerningPreview, applyGlyphChanges, newlyBrokenComponents, componentRefusal, the project-field diffs and staleReads) read the session state and `masterName` (only `applyGlyphChanges` writes the state, replacing `s.font`), so `changeHelpers(s, { masterName })` builds them and `session.js` passes them on in `shared` as before. The view helpers (what is in view, the selection, the proof gap) stay in `session.js`, because the canvas side and the API share their closure state.
- **2026-12-12. Path edits shared by ops and treatments live in `core/pathEdit.js`.** From the second re-grade's A3/A4 finding: ink traps and serifs imported `splitSegmentAt` from `ops/util.js`. It and `replaceBetween` move to `src/core/pathEdit.js`, strict-clean, which ops and treatments both import; this is A4's rule for a helper two layers need, applied to a structural edit rather than pure geometry, so it gets its own file instead of `geometry.js`. The store now imports `ulid` from `core/ids.js` directly, so `formats/filePaths.js` drops its re-export and the `formats -> core` entry goes. One layer exception is left: the `.glyphs` export (`store/glyphsApp/toGlyphs.js`) bakes live treatments, so it imports `treatments/`; moving the bake to the caller is a later slice.
- **2026-12-12. `core/model.js` is strict-clean, and a typed module may move its callers' errors.** From the second re-grade's T1 finding (`model.js` had 139 strict errors). Every export has typed parameters and returns from `core/types.js`, which gains `Segment` and `Transform`, `Master.ufo`, and nothing narrower than the data: `segmentCubic` returns `any[]`, because a cubic's points are the path's own `Point`s and a line's are computed `Vec`s, and callers read ids from the first. Typing a module's returns turns some of its callers' strict errors from implicit `any` (TS7006) into possibly `null` or `undefined` (TS18047, TS18048, TS2532, and TS2345 where such a value is passed on): `findPoint` really can return null. Those were hidden, not new, so the PR that types a module rewrites the `types-strict` baseline once; its body shows the total going down (here 1,927 to 1,794 in core and ops) and lists every new file-and-code pair outside the null family, with why (here `core/interpolate.js` and `ops/anatomy.js` TS2345, and `ops/path.js` TS2532: a possibly undefined layer, a `string | null` after `ctx.fail`, and a `Map.get`). The loose `types` errors are unchanged; five call sites in ops and treatments gained a `Point` annotation to keep it so.
- **2026-12-12. Operations are typed through the registry, and `ops/path.js` is strict-clean.** From the second re-grade's T1 finding (path.js had 164 strict errors). `createRegistry`'s `define` takes an `OpDef`, a union of a layer operation and a font operation (`scope: 'font'`), so an op module that names its `register(registry)` parameter as `Registry` gets `layer` or `font`, `args` and `ctx` typed in every `run` without annotating each one. `core/types.js` gains `OpContext`, whose `fail` returns `never`, and the `must*` helpers in `ops/util.js` take `Pick<OpContext, 'fail'>` and return a found value that cannot be null. TypeScript narrows after a call that never returns only when the callee's type is declared, and `run`'s `ctx` gets its type from context, so a guard inside `run` that must narrow is written `if (!hit) return ctx.fail(...)`. The behaviour is the same on every reachable path, because `fail` throws. A layer operation's optional `resolveArgs` is part of `OpDef`. `Layer.idEpoch` and `Glyph.smartLayers` join the types. The casts to `PointRun` and `NodeType` in `addPoints` stand for checks the code does not make yet (a point's type string is not validated), and that check is a follow-up. The strict total in core and ops goes from 1794 to 1561, with no new file and code pair and the loose set unchanged. Typing the other op modules' `register` the same way is next, one module at a time.
- **2026-12-12. The CLI's commands are a table, and the command list is read from it.** From the second re-grade's M2 and R1 findings: `runCommand` was a 51-case switch of about 390 lines, and `build-registries` found the commands by scanning its `case` labels as text. `src/agent/cli.js` now exports `COMMAND_TABLE`, one handler per lowercased command word, in the order the unknown-command message lists them, and each handler takes `{ session, t, rest, cmd }`. An alias (context, propose, commit, redo, describe) calls the command it spells another way, and `cmd` still tells the two apart where it matters (`accept` confirms anatomy tags, `commit` cannot). `runCommand` parses the line, looks the word up and keeps its two refusals (a skill's name, an unknown word). `scripts/build-registries.mjs` imports the table and writes its keys, spelled as the model tools, to `src/tools/commands.generated.js`, so the list can no longer drift from what the CLI answers through a label the scan missed. The generated list is byte for byte the same, apart from its comment.
- **2026-12-12. Third re-grade: B, and five small fixes.** An independent review (Claude Sonnet 5.5, a different model from the one that wrote the cleanup) graded main at 0c2e7d4 a B overall: A in F, B in N, C, R, W and X, C in A, S, M, T and P, and D in I only for glyph rename by name, which waits on Kim's decision. This PR fixes the small findings. `unused-exports` now follows `export * from` (six skill exports it called unused were used through `skills/index.js`), and the other 32 lose their `export` keyword, so the baseline for W4 is empty. The `.glyphs` writer draws live treatments with `treatedLayer` from `export/sources.js` instead of importing `treatments/`, which empties the `layers` baseline (A3) and the copy of the skipped-treatment record. "No glyph" errors come from one `noGlyph` helper that names the glyphs (the first 40 in a large family) and where to see the rest (C2). `interpolate` reports `paths`, not `contours`, and `glossary` now reads the keys of tool results in `src/agent/` and `src/tools/` (N1). What stays between B and A−: glyph rename by id (I1, I2), strict types beyond `core/` and `ops/` (T1 to T3), the size of `createSession`, `readTools` and `editTools`, and of `export/feaBuild.js` (M1, M2), mirror reader and writer names for `.glyphs` with a round-trip table (S3), and a `signal-writes` check and a stale-revision test (P1, P6).
- **2026-12-12. A `signal-writes` check for P1, and a stale-answer test for every pooled tool (P6).** From the third re-grade's P finding. The check has three rules: code outside `src/agent/` must not write `session.state` (the file service pushed log entries and dropped accepted exports itself; it now calls two new session methods, `record(entry)` and `settleExport(id, entry)`, which write and emit); Solid is imported only at the render edges, so nothing below the screen makes or sets a signal; and a signal seeded from session state exists only in `src/ui/viewState.js`, the bridge. It reads `session.state` by that spelling only, so a write through an alias is left to review. The P6 test runs find, measure, check, apply and interpolate against a pool that lands an edit during every job: each must rerun, give up after three runs with the `whileCurrent` error, and apply must attach nothing. It caught a real gap: `interpolate` in the pool did not go through `whileCurrent`, so it could report a font an edit had replaced. `glyphAtInPool` now returns `rev` like the other jobs, and `interpolate` waits for a current answer.
- **2026-12-12. Reader and writer names mirror for every format, and each format has a round-trip row (S3).** From the third re-grade's S finding. The `.glyphs` reader and writer are `readGlyphs` and `writeGlyphs`, in `store/glyphsApp/readGlyphs.js` and `writeGlyphs.js` (they were `glyphsToUFO` and `glyphsDataToUFO` in `toUFO.js`, now `readGlyphs` and `readGlyphsData`, and `fontToGlyphs` in `toGlyphs.js`). The OpenStep syntax exports `parseOpenStep` and `writeOpenStep`, as `formats/plist.js` exports `parsePlist` and `writePlist`. These are internal names, so they get no aliases. `test/roundTrip.test.js` holds one row per format, with its reader, its writer and a round trip: UFO and designspace, `.glif`, `.glyphs`, `.glyphspackage`, the OpenStep and XML property lists, `.stemma.zip` and the `.stemma` project folder. A first test checks that each row's names are a mirror pair (`read`/`write`, `parse`/`write`, `load`/`save`, `unzip`/`zip`, with the same suffix). Formats that keep ids (UFO, the project folder) must keep them; `.glyphs` must keep outlines, widths and components, and writing the read-back font again gives the same text apart from the date. The feature file is left out: it is read (`parseFea`) and compiled, but saved as the person's text, never written from a model.
- **2026-12-12. `createSession`, `readTools` and the feature compiler are split by job (M1, M2).** From the third re-grade's M finding (`createSession` 443 lines, `readTools` 505, `export/feaBuild.js` 1,206). `createSession` is now about 120 lines that compose the session: its state object and find highlight come from `createState` (`sessionState.js`), the helpers about what is in view and pointed at (glyphs in view, occurrence, referents, selection summary, Proof runs and gap, live outline, keeping the view valid) from `viewHelpers(s, { masterName })` (`sessionView.js`), and the API beside the tools from `sessionApi(shared, ...)` (`sessionApi.js`). This undoes the earlier note that the view helpers must stay in `session.js`: their only closure state was the runs cache, which moved with them, and the highlight setter, which `createState` returns. `readTools.js` keeps context, find, inspect, measure, uses, metrics, render, check and describe; anatomy, cuts, interpolate and landmarks, which read one glyph's outline across masters, move to `outlineTools.js`, and kerning and sample to `textTools.js`; `test/toolFamilies.test.js` lists the two new families. `feaBuild.js` keeps the blocks, GDEF, names, aalt and `compileFeatures`, as `class Builder extends RuleBuilder`; `feaRules.js` holds `RuleBuilder` (the state, how rules group into lookups and register, script, language, lookupflag and every GSUB and GPOS rule), `feaLookups.js` the lookup builders by glyph name, and `feaSubtables.js` the binary subtable writers by glyph id. Every body moved unchanged, so the tests and evals pass as before and no lint count moved. `editTools.js` (about 460 lines, four tools) is left as it is.
- **2026-12-12. Strict types cover every folder below the session, and core and ops drop from 1,561 to 1,144 errors (T1).** From the third re-grade's T finding. Every op module now names its `register(registry)` parameter as `Registry`, as `ops/path.js` already did, so `layer`, `args` and `ctx` are typed in every `run`; the one-line guards `if (...) ctx.fail(...)` across `src/ops/` became `return ctx.fail(...)`, which narrows (behaviour is the same, because `fail` always throws: every `fail` in `src/` was checked); and empty maps that are filled by key (`const glyphs = {}`) are typed `Record<string, any>` there and in the newly strict folders. `core/types.js` gains `Layer.backgroundImage` and `Component.bind.width`, and `REGISTERED_AXES` is a `Record<string, string>`. Typed `run` parameters exposed possibly-undefined reads that `any` had hidden (a layer's `glyph` and `masterId`, `font.designspace`); each was fixed, mostly with `?? []` where the op had already checked the value exists, so no new file-and-code pair is left in core or ops. Strict mode now also covers `measure`, `treatments`, `select`, `workers`, `pathops`, `formats`, `draw`, `vocab`, `skills`, `tools`, `diag` and `data`: their 1,292 errors are the new folders' starting baseline, and from now on a file there may only lose errors and a new file starts clean. `types-strict` reads the folder list from `tsconfig.strict.json`'s `include`, so the config is its one home. The loose `types` count went from 114 to 113. Still loose: `agent`, `ui`, `canvas`, `store` and `export`, next in the order above.
- **2026-12-13. Component bases and kerning keep glyph names; I2 gets a written exception.** Kim chose this on the decision card (2026-12-13). Both file formats Stemma reads and writes store a component's base and kerning by glyph name, so keying them by id would add a translation at every edge (store, export, import) for no gain in what the person sees. `renameGlyph` keeps rewriting them in the same undo step. The risk I2 names is the stored references a rename could break, and an end-to-end test in `test/ids.test.js` covers it: after a glyph rename and a master rename, a named result set prints and inspects with both new names, an open proposal commits to the renamed glyph in the renamed master, and undo and redo walk back and forward through both renames.
- **2026-12-13. Fourth re-grade: B−, and the first fixes (I2, I4, W1).** An independent review (Claude Fable 5.2, a different model from the one that wrote the code) graded main at ccfa934 a B− overall: A in R, X and F; C in A, N, S, M, T, P and C; D in I and W, each for one finding. I2: a proposal whose arguments name a glyph (`addComponent { base: 'n' }`, `setUnicodes { name: 'n' }`) could not be accepted after that glyph was renamed, because commit followed only each step's routing `glyph`. An op argument that names a glyph now says so in its schema with `format: 'glyph-name'` (the `glyphName` schemas in `ops/glyph.js` and `ops/smart.js`, a component's `base`, the `glyph` of `makeComponentFromPaths`, `linkSidebearing` and the anatomy op, and a kerning side). A proposal keeps the ids of the glyphs its arguments name (`argGlyphIds`), and commit follows a renamed one to its current name in the arguments as well as the routing, the same way `renameGlyph` rewrites component bases; `test/ids.test.js` covers both cases. A treatment's `source` glyph inside `attachTreatment`'s params is not followed yet: it is stored by glyph id once attached. I4: the five segment ids built by hand use `segIdFor`, `nodeIdForSeg` and `isSegId`. W1: `metrics` with named glyphs or `all` runs in the pool (`boundsInPool`, task `outlineBounds`) and says `ranIn`; a worker sees only a layer's own paths, so the main thread adds component bounds, and the glyph in view is still measured inline and answered at once. Named-glyph `metrics` now returns a promise, like `check`.
- **2026-12-13. Small fixes from the fourth re-grade (A3, M4, C2, C5, W5).** `textHash` moves from `skills/hash.js` to `core/digest.js`, so the store no longer imports `skills/` and `store/module.json` drops it from `mayImport` (A3); `skills/skill.js` still re-exports it. Copied helpers have one home each (M4): `round1` joins `round2` in `core/geometry.js` (the treatments' one-decimal rounding, the canvas readouts) and `round2` replaces five local two-decimal copies; `export/outlines.js` imports `lerp` from core; `otRoundPoint` lives beside `otRound` in `export/tables.js`; `STYLE_MAP` and `titleCase` are exported once from `export/derive.js`; `perMasterNumber` is one schema in `ops/util.js` (anchor and component ops now show its example too); `sortKeys` is exported from `store/glif.js`. `unitsPerEmOf(font)` in `core/model.js` replaces sixteen copies of `unitsPerEm ?? 1000` (C5). A missing proposal or question names the open ones, or says how to make one, and `spacing` uses `noGlyph` (C2). A test encodes every node type in the `nodeType` scheme through a snapshot, so the worker encoding cannot fall behind the vocabulary (W5). The strict baseline drops by two.
- **2026-12-12. X9 stays a warning (Kim's choice).** A pull request that changes a shared contract together with other code gets the CI warning from `scripts/shared-paths.mjs` and still passes. Most feature PRs add to `core/` with their feature, and the merge thread reviews each one, so failing would mostly split PRs in two.
- **2026-12-12. The `check` job is a required status check on main (Kim's choice).** So nothing merges red, whichever thread merges. Kim set it on 13 December 2026 as the repository ruleset `require-status-checks` (target `main`, check `check` from GitHub Actions, branches must be up to date, no deletion or force-push); the session's GitHub proxy refuses writes to rulesets, so changes to it are made in GitHub's settings.
- **2026-12-13. The loose `types` check reaches zero (T1).** From the stricter re-grade that put main at B. The 106 errors left under `tsconfig.json` (non-strict, all of `src/`) are fixed with JSDoc only, so no runtime behaviour changes, with one exception: `expandStroke` drops its `= {}` default, because it read `widths.length` straight away and so already threw without options. Most were options objects typed from their defaults (a callback default `() => {}` takes no arguments; a field with no default is missing), so each now has an `@param` naming every field. DOM lookups that return `Element` are cast once at the lookup (`$field` and `page` in `app.js`, `$` and `$$` in `ui/layout.js`, `q` in `ui/fileMenu.js`), and `showDirectoryPicker`, which the DOM library leaves out, is typed on a local `picker`. The store worker's `postMessage` passes `{ transfer }` instead of a bare transfer list, the spelling both `Window` and worker scopes accept. The `types` baseline is now empty, so any loose type error fails `npm run validate`. The same JSDoc cleared 24 file-and-code pairs in the strict baseline and added none.
- **2026-12-13. The glyph an op works on is always `glyph` (N4).** From the stricter re-grade that put main at B. `createGlyph`, `deleteGlyph`, `renameGlyph` and `setUnicodes` called their glyph `name`, while the smart, metrics, intermediate and anatomy ops called it `glyph`. All four now take `glyph` (`renameGlyph { glyph, to }`). The old spelling stays readable for one release through a new op field, `formerArgs: { name: 'glyph' }`. The registry rewrites a former argument wherever the op runs, through `apply`, `runStepsOnFont` or `runOnGlyph`, and adds a `renamed` warning, as an old op name already does. So saved history, open proposals, skills and the recorded runs in `evals/runs/` and `gateway/replay/` replay unchanged. `session.edit` stores the new spelling, because it already passes every step through `registry.renamed`. `registry.argName` knows former arguments, so the CLI's `edit renameGlyph name=o to=o.alt` still coerces lists and checks ids. The tests, `evals/geometric.json`, `evals/agent.json`, the README and `glyph-creation.md` use the new spelling. Recorded runs are records and are left as they are. `arg-names` gains a rule that an argument with `format: 'glyph-name'` is never called `name`, with a negative control. `convertPathsToComponent { glyph, name }` keeps `name`, because there it is the new component glyph's label and not a glyph the op reads.
- **2026-12-13. The files service and the project store are split by job (M1, M2).** From the stricter re-grade that put main at B. `createFileService` was one closure of about 550 lines and `createProjectStore` one of about 500. The earlier note kept save, open, export and proof samples together because they share the save state and the sample book. They now share them through two small objects that own that state. `fileSave.js` (`saveState`) holds the saved revision, the session id, the history lines already written and the linked folder, with `save`, `link`, `dirty` and `pendingHistory`, plus `startOpen` and `finishOpen` for loading another font. `proofSamples.js` holds the sample book and the bytes of the last build, with `sample`, `compare`, `clear`, `addBuilds` and its save and open hooks. `fileOpen.js` (`openingTools`) holds the project list, open, save as, a new family, and the open hooks for feature code and traced images. `fileExport.js` (`exportTools`) holds export and accept. `files.js` is now about 70 lines that compose these parts and keep the hooks in their old order: saved proposals, then feature code and images, then samples. The store keeps its locks, list, save, load, read, delete, copy and storage. Imports move to `storeImport.js` (`createImporter`, which owns the deferred copy and its retry), built files to `storeExport.js` (`zipProject`, `buildExportFile`, `compareSavedSample`, each a function of one project folder), and the linked-folder sync to `storeLinked.js` (`syncToLinked`). Every body moved unchanged, apart from the handful of lines that now reach shared state through those objects. The public API of both is the same, so no caller changed, and no lint count moved.
