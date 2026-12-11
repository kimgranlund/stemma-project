# Stemma

Stemma is an agentic type design editor that runs in the web browser. This is the first prototype: one operation kernel shared by the canvas, the agent and Web Workers; the vocabulary (lexicon, taxonomy and ontology) as runtime JSON; and an SVG canvas for node and handle editing.

![Stemma prototype: the n with the ink-trap selector highlighted and a proposal ghost](docs/prototype.png)

## Run it

No build step and no dependencies. You need Node 22 or later.

```sh
npm start          # http://localhost:5173
npm test           # 107 unit tests (node:test)
npm run validate   # vocabulary checks
npm run eval       # 63 geometric eval cases (evals/geometric.json)
npm run check      # all three
```

`scripts/browser-smoke.cjs` drives the page in Chromium with Playwright (not a dependency), runs a find in real workers, drags a node and a handle, and times a 500-node glyph against the 4 ms frame budget, for a drag preview and for a pan. It fails when either median goes over.

In the page, `window.stemma` exposes the agent surface: `await stemma.tools.find('all / all >> corner[concave][turnAngle>=80]')`, or `await stemma.run('edit insertNode segment=s7 at.arc=0.5')`.

## How it fits together

```
src/
  core/        model (plain data), geometry, registry, schema checks, compose, checks, SVG path data
  ops/         27 L0 operations in four namespaces: node, handle, segment, path
  vocab/       15 SKOS-style JSON schemes + the term resolver, taxonomy and glossary
  measure/     L1 measures (turnAngle, cornerAngle, side, continuity, tension ...) as pure functions
  select/      the selector language: parse, read back in plain English, evaluate
  workers/     snapshot (typed arrays, transferable), pool, worker entry, font-wide jobs
  agent/       session (the 12 tools, direct edits, proposals, history) and the CLI
  canvas/      view, render layers, hit testing, Select tool
  store/       save and load: UFO 3 + designspace, the .stemma project folder, zip, OPFS store worker
  data/        a two-master test font (n, o, v in Light and Bold)
```

- **One registry.** Each operation is declared once: a pure function, a JSON Schema for its arguments, effect hints and its default master scope. `registry.apply(layer, { op, args })` returns `{ layer, undo, warnings, info }` and never mutates its input. A canvas drag, a CLI command, an agent step and a worker result are all the same `{ op, args }` data, and the step log in the page shows that.
- **Composition.** `pipe` runs steps as one undo record, `withConstraint` is a modifier key, and `forAllMasters` lifts a layer op to a glyph op and checks compatibility once. Structural edits run in every master by default; moves stay in the current master.
- **Vocabulary as data.** Each scheme is a JSON module the app imports at startup. Tool enums come from scheme notations, and selector words resolve through the lexicon ("BCPs", "inside corners", "ink-bleed well"). Unknown words are queued, not guessed. `npm run validate` fails on duplicate labels, dangling links, cycles, and any mismatch between `operation.json` and the registry.
- **Selectors.** `glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]` reads back as "inside corners where the outline turns 80° or more (an opening of 100° or less) in all glyphs, every master". The lexicon spelling `glyphs(case=lower).masters(all).corners(side=concave, turnAngle>=80)` parses to the same thing.
- **Workers.** A font-wide find splits glyphs across `hardwareConcurrency - 1` workers (at most 4). Layers go as transferable typed arrays; workers send back ids, never a model.
- **Direct edits, with undo.** An agent `edit` applies directly as one undo step labelled with its why. It becomes a proposal instead when it touches more glyphs than the review threshold (20), when its operation is listed in `alwaysPropose`, or when the caller asks (`propose ...` or `--propose`). The canvas draws a proposal as a dashed ghost. An accepted proposal is one undo step, partial accept works by glyph, and a proposal rebases by stable id if the glyph changed while it was open.
- **Keyed redraws.** The canvas keeps one SVG element per contour, handle line and point, keyed by id, and writes an attribute only when its value changed. Screen layers sit under one pan transform. On a 500-node glyph in headless Chromium, a 20-node drag preview renders in about 1.6 ms (142 DOM writes) and a pan in about 1.5 ms (5 writes), down from 7 to 9 ms.
- **Masters.** Structural edits always run in every master. Moves stay in the current master unless the **All masters** toggle is on (`masters all` in the CLI, `--all-masters` on one edit).
- **Font settings.** `font.settings` follows the `.stemma` project folder draft: `font.rounding {enabled, grid}` (on, grid 1: committed coordinates are rounded), `font.sharpCornerTurn` (85), `font.moveInAllMasters` (off), `agent.reviewThreshold.glyphs` (20) and `agent.alwaysPropose` (`removeOverlap` and `export`; delete and decompose stay direct with undo).
- **Evals.** `evals/geometric.json` holds 63 requests, each with the reference calls that carry it out and assertions on the result and on the font afterwards. The assertions check geometry, not call text, so an agent's own translation of a request can be graded against the same case. A negative-control test confirms wrong calls fail them.

## Saving and opening

A project is a `.stemma` folder with the UFO masters inside it, laid out as the [.stemma project folder](https://claude.ai/artifact/Bm7v8ruX6dDvjnJbAg417f) design describes:

```
Atlas.stemma/
  stemma.json                 manifest: format 1.0, project id (ULID), where the designspace is
  sources/Atlas.designspace   always written, even for one master
  sources/Atlas-Light.ufo/    one UFO 3 per master; builds with fontmake on its own
  settings/font.json, agent.json, treatments.json
  history/index.jsonl         one line per change (committed to git)
  history/sessions/*.jsonl    full detail per session, dropped after 90 days
  cache/                      disposable: save journal, linked-folder hashes; never zipped or committed
  .gitignore                  cache/
```

- **The UFO stays clean.** Point and contour identifiers are the stable ids (`p1`, `n7`, `h5`); Stemma adds only `com.stemma.*` glyph lib keys (`glyphId`, `category`, `case`, `anatomy`, `treatments`, and `nodeTypes` for tangent and G2 nodes, which UFO's smooth flag cannot say) and `com.stemma.masterId` in each UFO's lib. Components, anchors, guidelines, background layers, quadratic curves, axis maps, instances and every lib or fontinfo key Stemma does not model are kept and written back unchanged. A UFO opened without identifiers gets them in point order, so compatible masters match.
- **Offline first.** Every project's working copy lives in the browser's Origin Private File System, written only by the store worker (`src/store/storeWorker.js`) with `createSyncAccessHandle()`. A save writes each changed file as a temp file and renames it, with `cache/journal.jsonl` recording the batch; an interrupted save is finished or rolled back on the next open. Unchanged files are not rewritten, so git diffs stay small.
- **In the page.** **Save** (Cmd-S) saves to the browser. **Projects** lists what is saved there. **Open folder** opens a `.stemma` folder, a designspace folder or loose UFOs (a plain UFO folder is copied into a new project). **Open zip** and **Download zip** move a project as one `.stemma.zip`. In Chrome and Edge, **Link folder** (or opening a `.stemma` folder) keeps a folder on disk in sync on every save; a file changed on disk since the last sync is never overwritten and is reported instead.
- `window.stemma.files.store` exposes the store: `save`, `load`, `list`, `exportZip`, `importZip`, `importFiles`, `syncLinked`.

`test/fixtures/external` holds UFOs written by fontTools (`scripts/make-ufo-fixture.py`) that the tests open and save back. To check output with fontTools by hand: save the sample font, download the zip, unzip it, and run `fontmake -m sources/*.designspace -o variable`.

## Corner angles

`turnAngle` is signed (-180 to 180°, positive bends toward the ink) and `cornerAngle` is the opening (180 minus the absolute turn). In selectors, `turnAngle>=80` compares the size of the turn, and `[concave]` or `[convex]` carries the side. "Sharp corners 80° or more" means corners turning at least 80°: a number in the request is a parameter, never a fixed value. With no number, `[sharp]` and "sharp corners" use the font's `sharpCornerTurn`, which defaults to a turn of 85°. `[acute corner]` is the strict geometric term, an opening under 90°.

## Design docs

The four design documents behind this prototype are in `docs/design/`, each with the decisions Kim made on 11 December 2026: the [Glyphs study](docs/design/glyphs-study.md), the [Bezier editor spec](docs/design/bezier-editor-spec.md), the [lexicon, taxonomy and ontology](docs/design/lexicon-taxonomy-ontology.md) and the [agent tool API](docs/design/agent-tool-api.md).

## Not in this prototype yet

- L2 treatments (`apply inkTrap ...`) and code mode (`script`) return an error that says so.
- The knife `cut` operation, and editing components, anchors and kerning (they are kept when a UFO is opened and saved, not edited or drawn).
- In the `.stemma` folder: checkpoints and `objects/`, saved proposals, recipes, the project eval set, JSON Schemas (`$schema`), the full open check, and remembering a linked folder across page reloads (the folder is picked again after a reload). `.glyphs` import and export.
- The boolean and curve-fitting interface, live treatments, and multiple masters beyond the two-master test font. These are decided and come next.
- Dragging 20 nodes of a 500-node glyph spends about 23 ms in the `moveNodes` operation, so the drag misses 60 fps even though the canvas render takes under 2 ms. The operation is the next thing to speed up.
