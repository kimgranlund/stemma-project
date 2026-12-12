# Stemma

Stemma is an agentic type design editor that runs in the web browser. This is the first prototype: one operation kernel shared by the canvas, the agent and Web Workers; the vocabulary (lexicon, taxonomy and ontology) as runtime JSON; and an SVG canvas for node and handle editing.

![Stemma prototype: the n with the ink-trap selector highlighted and a proposal ghost](docs/prototype.png)

## Run it

No build step and no runtime dependencies. You need Node 22 or later; `npm install` adds the one devDependency, TypeScript, which only checks types (Kim approved it on 12 December 2026).

```sh
npm start          # http://localhost:5173, with the chat live if ANTHROPIC_API_KEY is set
npm start -- --replay gateway/replay   # the chat replays the recorded live run: no key, no network
node scripts/chat-run.mjs "request" ...   # chat requests headlessly through the gateway; prints every tool call
npm test           # unit tests (node:test)
npm run validate   # vocabulary, skills, lint checks and types (scripts/lint/); only violations newer than scripts/lint/baseline.json fail
npm run lint -- --selftest   # each lint check must flag its negative control
npm run eval       # geometric eval cases (evals/geometric.json)
node evals/agent-run.mjs --reference   # the agent request set: every case solvable, none vacuous (no key)
npm run eval:agent -- --effort medium  # score the live agent on 58 plain-language requests (needs a key)
npm run eval:agent -- --cases evals/agent-hard.json  # 12 multi-step requests, built to separate effort levels
npm run check      # all of the above that need no key
npm run kb-coverage   # which operations link to the prototype's sourced ontology, both ways
```

`scripts/browser-smoke.cjs` drives the page in Chromium with Playwright (not a dependency), runs a find in real workers, drags a node and a handle, and times a 500-node glyph against the 4 ms frame budget. The drag is a real mouse drag of 20 selected nodes, and each frame counts the whole main-thread cost: the pointermove handler (build the step, run `moveNodes` through the registry, hand over the preview) plus the render. It fails when the median drag frame or the median pan render goes over 4 ms, or when the drag does not commit as one undo step. On the cloud test machine a drag frame takes about 3 ms (0.7 ms pointermove, 2.2 ms render) and a pan 0.1 ms.

`scripts/scenes-smoke.cjs` checks the six scenes in both themes: which surface each shows, editing inside a typed line, the linked Masters scene, the proof, opening a glyph from Grid and Table, each scene's own zoom, split view and its focus edge, and contrast.

`scripts/layout-smoke.cjs` checks the screen layout in the light and the dark theme: the rail and its pane, the pane resizers by pointer and keyboard, canvas sizes at four window widths, a decision card from arrival to Undo, and 4.5:1 contrast for every visible piece of text.

## The screen

![Stemma's screen: the rail and the Glyphs pane on the left, the n on the canvas with the master axis below it, and the chat on the right with a decision card](docs/screen.png)

The layout Kim chose in the screens exploration (11 December 2026). The **header** carries the file menu under the Stemma name (Save, Open, Export), the font's name, a Saved dot, the Problems bell, and Undo and Redo. The **rail** on the left opens one pane at a time: Glyphs, Layers (masters, paths, live treatments), Selection (the keys) and Find (the command line). The selection's numbers are pinned at the foot of that pane, with the same point in the other masters; type a coordinate to move it. The **master axis** floats at the bottom of the canvas. The **right pane** has four tabs: Chat, Decisions (open proposals and exports, with a count), Changes (the undo steps, the chat's tool calls as a script, and the step log) and Problems (below). Both panes resize from their inner edge, and the layout is remembered.

The **scene buttons** in the header choose what the canvas shows. **Letter** is one glyph with its neighbours as ghosts. **Line** is a line of text you type (`/name` spells a glyph by name); every glyph is drawn in full and a click on one edits it, without the view moving. **Masters** puts the glyph in every master side by side, labelled, with the selected points marked in the other masters; a click on another master edits it. **Proof** draws what you type in every master at three sizes and names any character the font lacks. **Grid** shows every glyph as a cell, and **Table** lists each glyph's unicode, widths, nodes, master compatibility, components and live treatments. In Proof, Grid and Table a click selects a glyph and a double-click (or Enter) opens it in Letter. Letter, Line and Masters each keep their own zoom, and the scene is remembered. **Split** opens a proof, grid or table beside the canvas (55% and 45%); press in a half and the scene buttons change that half, which gets a blue edge. The editing scenes stay in the main half, and a double-click in the split half opens the glyph there. The command line spells it too: `scene line nonvon`, `scene proof "von nov"`, `scene table`, `scene split grid`, `scene focus split`, `scene split off`.

A decision (a proposal or an export) arrives in the chat as a full card. Once you send anything else it shrinks to a one-line link, with an "1 open" chip above the input, and once answered it reads "Decided: …" with Undo. ⌘K, canvas threads and agent annotations come next; the spec, what is built and what is not are in [screen layout](docs/design/screen-layout.md).

## Problems and diagnostics

Every error lands in one place. A notice at the foot of the canvas says something failed, a bell in the header counts what you haven't seen, and the **Problems** tab lists every error from the page, the workers, the chat, the gateway and the canvas, with repeats merged (×38) and traces folded. **Report…** (also in the Stemma menu, and as "Report just this" on a row) opens a form with what you expected, what to include and a live JSON or issue-text preview, then copies the JSON or opens a prefilled GitHub issue. **Export all** saves the whole session as `stemma-diagnostics-….json` and copies it. That file is what to paste back to Claude. No report holds the API key or paths on your disk, and outline points become counts unless you tick **Include outlines (for exact replay)**, which keeps them in the JSON and the export but never in the GitHub issue. The report format is `stemma.report/1` (`src/diag/reportSchema.js`), and the details are in [problems and diagnostics](docs/design/problems-and-diagnostics.md). `scripts/problems-smoke.cjs` checks it all in Chromium in both themes.

In the page, `window.stemma` exposes the agent surface: `await stemma.tools.find('all / all >> corner[concave][turnAngle>=80]')`, or `await stemma.run('edit insertNode segment=s7 at.arc=0.5')`.

## How it fits together

```
src/
  core/        model (plain data), geometry, registry, schema checks, compose, checks, SVG path data
  ops/         45 L0 operations in nine namespaces: node, handle, segment, path, treatment, glyph, metrics, shape, component
  pathops/     path booleans and curve fitting behind one interface (pure JS backend), and the ink outline
  treatments/  L2 treatments (inkTrap), live outlines and baking
  vocab/       15 SKOS-style JSON schemes + the term resolver, taxonomy and glossary
  measure/     L1 measures (turnAngle, cornerAngle, side, continuity, tension ...) as pure functions, and ink runs along a line
  draw/        letter skeletons, font measurement and the skeleton compiler behind draw
  select/      the selector language: parse, read back in plain English, evaluate
  workers/     snapshot (typed arrays, transferable), pool, worker entry, font-wide jobs
  diag/        problems: the buffer, redaction, the stemma.report/1 report and its schema, page hooks
  skills/      chat skills: the built-in Markdown files, their generated registry, the parser and checker
  agent/       session (the 17 tools, direct edits, proposals, history), the CLI, the model's tool list and the chat loop
  canvas/      view, render layers, hit testing, Select tool
  store/       save and load: UFO 3 + designspace, the .stemma project folder, zip, OPFS store worker
  export/      font binaries: OTF (CFF) and TTF per master and instance, a variable TTF, the OpenType tables, cu2qu, the variation model
  vendor/      opentype.js 2.0.1 (MIT), which builds the CFF table
  data/        a two-master test font (n, o, v in Light and Bold)
gateway/       the model gateway (Node): holds the API key, adds the model, system prompt and tools, streams the Messages API
```

- **One registry.** Each operation is declared once: a pure function, a JSON Schema for its arguments, effect hints and its default master scope. `registry.apply(layer, { op, args })` returns `{ layer, undo, warnings, info }` and never mutates its input. A canvas drag, a CLI command, an agent step and a worker result are all the same `{ op, args }` data, and the step log in the page shows that.
- **Composition.** `pipe` runs steps as one undo record, `withConstraint` is a modifier key, and `forAllMasters` lifts a layer op to a glyph op and checks compatibility once. Structural edits run in every master by default; moves stay in the current master.
- **Vocabulary as data.** Each scheme is a JSON module the app imports at startup. Tool enums come from scheme notations, and selector words resolve through the lexicon ("BCPs", "inside corners", "ink-bleed well"). A word may have one sense per scheme, and the slot it appears in picks the sense (`resolve('serif', { expect: 'anatomy' })`); ids always resolve to themselves, and a tie with no context is never guessed. `vocab.scan(sentence)` finds the known phrases in a request. Unknown words are queued, not guessed. `npm run validate` checks record shape (unknown keys, typed `default` and `params`, parseable `test`), labels within a scheme, dangling links, cycles, and that `operation.json` matches the registry's operations, effects and master scope.
- **Selectors.** `glyphs(all) / masters(all) >> corner[concave][turnAngle>=80]` reads back as "inside corners where the outline turns 80° or more (an opening of 100° or less) in all glyphs, every master". The lexicon spelling `glyphs(case=lower).masters(all).corners(side=concave, turnAngle>=80)` parses to the same thing.
- **Workers.** A font-wide find splits glyphs across `hardwareConcurrency - 1` workers (at most 4). Layers go as transferable typed arrays; workers send back ids, never a model.
- **Direct edits, with undo.** An agent `edit` applies directly as one undo step labelled with its why. It becomes a proposal instead when it touches more glyphs than the review threshold (20), when its operation is listed in `alwaysPropose`, or when the caller asks (`propose ...` or `--propose`). The canvas draws a proposal as a dashed ghost. An accepted proposal is one undo step, partial accept works by glyph, and a proposal rebases by stable id if the glyph changed while it was open. It follows a glyph that was renamed meanwhile, and named sets (`$c1`) do too: they hold each glyph's id and print its current name.
- **Keyed redraws.** The canvas keeps one SVG element per contour, handle line and point, keyed by id, and writes an attribute only when its value changed. Screen layers sit under one pan transform. On a 500-node glyph in headless Chromium, a 20-node drag preview renders in about 1.6 ms (142 DOM writes) and a pan in about 1.5 ms (5 writes), down from 7 to 9 ms.
- **Masters.** Structural edits always run in every master. Moves stay in the current master unless the **All masters** toggle is on (`masters all` in the CLI, `--all-masters` on one edit).
- **Font settings.** `font.settings` follows the `.stemma` project folder draft: `font.rounding {enabled, grid}` (on, grid 1: committed coordinates are rounded, but only the points an edit moved or added, so off-grid points it did not touch stay put; a point moved by whole grid steps keeps its offset, and setting the left sidebearing shifts the outline by whole grid steps), `font.sharpCornerTurn` (85), `font.moveInAllMasters` (off), `agent.reviewThreshold.glyphs` (20) and `agent.alwaysPropose` (`removeOverlap` and `export`; delete and decompose stay direct with undo).
- **Evals.** `evals/geometric.json` holds 136 requests, each with the reference calls that carry it out and assertions on the result and on the font afterwards. The assertions check geometry, not call text, so an agent's own translation of a request can be graded against the same case. A negative-control test confirms wrong calls fail them.

## Creating glyphs

"Create the letter K" is one edit: `edit createGlyph char=K -- New K`. The glyph gets its name, unicode, category and case from the character (Adobe Glyph List names such as `zero` and `Aacute` for ASCII and Latin-1, `uniXXXX` otherwise) and an empty layer in every master, 60% of the em wide, and the canvas switches to it.

- **Glyph operations work on the font.** `createGlyph`, `deleteGlyph`, `renameGlyph` and `setUnicodes` are registry operations with `scope: 'font'`: they run on a copy of the font and may add, replace or remove glyphs, always in every master. Undo restores the glyph and its place in the glyph order. A rename keeps the glyph's place.
- **Metrics.** `setWidth` sets the advance width; `setSidebearings` sets the left, the right or both, measured on the outline's exact bounding box (curve extremes count, handles do not). Setting the left moves the outline and keeps the right; setting the right changes the width. Both edit one master, like moves. `context` reports the width and sidebearings of the glyph in view, per master.
- **Create and draw in one edit.** An edit step may name its `glyph` and `master`. A step with no glyph runs on the glyph the same edit created last, else the glyph in view: `edit [{"op":"createGlyph","args":{"char":"I"}},{"op":"addPath","master":"Light","args":{...}},{"op":"setSidebearings","master":"Light","args":{"left":60,"right":60}}]`. On the command line, `--glyph K` names the glyph for a one-step edit.

- **Shapes and strokes.** `addRectangle`, `addEllipse` and `addStroke` add closed paths in every master. Any number can be one value or one per master (`"width": {"Light": 40, "Bold": 110}`), so one call draws compatible outlines with different weights; if a shape cannot be drawn in one master, it is drawn in none.
- **addStroke** expands a skeleton (points as in `addPath`, lines and curves) to a width, or to one width per skeleton node for contrast. Caps: `butt`, `square`, `round`, and `horizontal` or `vertical`, which cut the end along the y or x of the end point, so a diagonal sits on the baseline. Joins: `miter` (a bevel past 4 widths), `bevel` or `round`. Offset curves keep their ends exact and their tangents, with handle lengths solved so the midpoint is exact too: a circle stroked at 160 units stays within 0.1 unit of the true offset. The joins and caps are chosen once in the master being edited and reused in the others. Strokes overlap where they cross, like drawn strokes. The direction check counts a path as a counter only when all of it lies inside another path, so a stroke that starts inside another stays an outer contour.

```sh
edit addStroke points=[[100,0],[100,750]] width={"Light":40,"Bold":110} cap=horizontal -- Stem
```

- **Components.** `addComponent` places another glyph by reference, offset by `x` and `y` (one value or one per master), scaled, or with a full UFO transform; `useWidth: true` also takes the base's advance width. `moveComponent` and `setComponentTransform` edit one master; `removeComponent` and `decomposeComponents` (nested components included) run in every master. A base that does not exist, or one that would make a loop, is refused. Renaming a glyph updates the components that place it; deleting a glyph other glyphs place is refused until they are decomposed. The canvas, `render`, sidebearings and neighbouring glyphs include components, and `context` lists the components of the glyph in view. Component offsets are rounded on commit by the same rule as points: only offsets an edit set or moved by part of a unit. Decomposing a mirrored component reverses its paths, so outer contours stay counter-clockwise; nested components count, and two mirrors cancel. Components are read from and written to UFO `<component>` elements with their identifiers (`c1`, `c2` ...).
- **Smart components.** A part glyph has glyph axes (`addGlyphAxis`, `setGlyphAxis`, `removeGlyphAxis`) and, in every master, smart layers at locations on them (`addSmartLayer`, `setSmartLayerLocation`, `removeSmartLayer`); a placement sets values on them (`setComponentValues`, this master or all masters) and is drawn interpolated, live. A smart layer's points are addressed with a tilde after the master, `_part.stem/Bold~s1/p1/n4`, so every point operation works there, and structural edits to a part run in its smart layers too. With nothing selected, the info panel shows a slider per axis for each smart component in the glyph. Design and decisions: `docs/design/smart-components.md`.

```sh
edit [{"op":"createGlyph","args":{"name":"nacute","unicodes":["U+0144"]}},{"op":"addComponent","args":{"base":"n","useWidth":true}},{"op":"addComponent","args":{"base":"acutecomb","x":280}}] -- Build nacute
```

### Draw a letter

`draw K` (the model calls `draw { glyph: "K" }`) creates K if it is missing and draws it in every master as one undo step. It works in three stages:

1. **Measure.** It measures the font first, per master: straight, round and diagonal stem widths, thin strokes, x-height, cap height, ascender, overshoot, and the sidebearings of straight, round and diagonal sides. The measurements are taken on H, O and V for capitals and n, o and v for lowercase. A value the font cannot give is borrowed from the other case or from the em, and the result lists each value it had to assume.
2. **Skeleton.** A skeleton is data: the centre lines of the letter's strokes, with coordinates and widths written as expressions in `W`, `H`, `stem`, `roundStem`, `thin`, `diag`, `os`, `xh`, `cap` and `asc`. The expressions are parsed by hand and never run as code.
3. **Compile.** The skeleton compiles to `createGlyph`, one `addStroke` per stroke with one value per master, and `setSidebearings` per master. These are the same L0 operations an edit uses.

Skeletons are built in for H I L T E F K V A X Y Z N O and l i v x z k o n h m u r. `help skeleton` (or the model's `describe("skeleton")`) gives the format and an example, and `help draw` describes the tool. Any other letter needs a skeleton passed in. A glyph that already has an outline is redrawn only with `--replace`.

```sh
draw K
draw o --replace -- Redraw o from the font's measurements
draw J --skeleton '{"case":"upper","width":"stem","sides":["straight","straight"],"strokes":[{"points":[["stem/2",0],["stem/2","H"]],"width":"stem","cap":"horizontal"}]}'
```

The result reports the measurements used in each master and anything assumed. In the two-master test font, for example, the capitals are measured on the lowercase because the font has no H, O or V. The evals grade a drawn letter by the runs of ink a horizontal line crosses, which gives its stem widths in each master, not by the calls it made. A drawn letter is a starting point built from straight and oval strokes. Its joins are plain overlaps, and its curves follow the skeleton rather than optical corrections.

## Ink traps and the ink outline

`apply('inkTrap', target, params, { mode })` puts ink traps on inside corners. With no target it uses the sharp inside corners of the current glyph (a turn of 85° or more, the font's `sharpCornerTurn`).

![Live ink traps on the v, Bold master](docs/ink-traps.png)

- **Live by default.** A trap is stored on each master's layer as `{ id, type, target, params }` and redrawn on every edit, so it follows its corner while you drag. The canvas fills the treated outline under the editable source line. `--bake` (or the `bakeTreatments` operation) turns traps into ordinary nodes, compatibly in every master.
- **Defaults per font, overrides per request.** `params` keeps only what the request set; depth, aperture and shape fall back to `settings.font.treatments.inkTrap`, then to the vocabulary (0.6 stem deep, 0.35 stem wide, notch). Lengths take units (`30`), stems (`'0.5stem'`, measured at each corner), em (`'4%em'`) or one value per master.
- **Inside corners only.** Outside corners, smooth points and traps that would cut through the stroke are skipped with a reason. A target that fails in any master is skipped in all of them, so masters stay compatible.
- **The ink outline.** Selectors given to `apply` run on the union of each layer's paths, so in a font drawn with overlapping strokes the crotch where a shoulder crosses a stem is a corner (`nx4x7`, named after the two segments that cross) and can carry a trap. Baking such a trap removes overlap, so it is proposed first, like `removeOverlap`.
- **Path booleans** (`src/pathops`): union, intersection, difference and xor under nonzero winding, plus curve fitting, behind `pathOps`. The pure-JS backend keeps curves exact (it splits the source curves at the crossings instead of refitting) and maps every output node back to its source. `pathOps.use(backend)` swaps in another implementation; `node scripts/bench-ink-outline.mjs` times the 200-glyph, 2-master ink-outline pass for that comparison (about 0.25 s in pure JS in a cloud container).

CLI: `apply inkTrap $c1 --depth 0.5stem --shape round`, `apply ink traps`, `apply inkTrap 'all / all >> corner[concave][turnAngle>=80]' --bake`.

## Saving and opening

A project is a `.stemma` folder with the UFO masters inside it, laid out as [the .stemma project folder](docs/design/stemma-project-folder.md) design describes:

```
Atlas.stemma/
  stemma.json                 manifest: format 1.0, project id (ULID), where the designspace is
  sources/Atlas.designspace   always written, even for one master
  sources/Atlas-Light.ufo/    one UFO 3 per master; builds with fontmake on its own
  settings/font.json, agent.json, treatments.json
  history/index.jsonl         one line per change (committed to git)
  history/sessions/*.jsonl    full detail per session, dropped after 90 days
  history/checkpoints/*.json  named checkpoints: glyph ids, names, order, a hash per master layer
  objects/ab/cdef….glif       content-addressed layer snapshots the checkpoints point at
  proposals/*.json            open proposals, saved as their steps
  vocab/unknown.json          words the vocabulary did not know, with the requests they came from
  skills/*.md                 the project's own chat skills (read on open; written only when you save a skill proposal)
  cache/                      disposable: save journal, linked-folder hashes; never zipped or committed
  .gitignore                  cache/ and vocab/ (the designer's own requests stay out of git)
```

- **The UFO stays clean.** Point, contour and component identifiers are the stable ids (`p1`, `n7`, `h5`, `c2`); Stemma adds only `com.stemma.*` glyph lib keys: `glyphId`, `category`, `case` and `anatomy` in the default master, and in every master `treatments` (that layer's live treatment stack, so ink traps stay live after a reload) and `nodeTypes` (tangent and G2 nodes, which UFO's smooth flag cannot say) and `com.stemma.masterId` in each UFO's lib. Anchors, guidelines, background layers, quadratic curves, axis maps, instances and every lib or fontinfo key Stemma does not model are kept and written back unchanged. A UFO opened without identifiers gets them in point order, so compatible masters match.
- **Offline first.** Every project's working copy lives in the browser's Origin Private File System, written only by the store worker (`src/store/storeWorker.js`) with `createSyncAccessHandle()`. A save writes each changed file as a temp file and renames it, with `cache/journal.jsonl` recording the batch; an interrupted save is finished or rolled back on the next open. Unchanged files are not rewritten, so git diffs stay small.
- **One file service.** Save, open, export, checkpoints and restore live in `src/store/files.js`, which the header, the CLI and the agent's `project` tool all call. It owns the save state (which undo steps are already in history, the session id, the linked folder), so a typed `save` and a header Save never write the same history twice.
- **In the page.** The **Stemma** menu at the left of the top bar holds Save (Cmd-S), Open (projects saved in this browser, a folder, a `.stemma.zip`, a `.glyphs` file, and in Chrome and Edge, Link a folder for saving) and Export (`.stemma.zip`, UFO zip, `.glyphs`, OpenType `.otf`, TrueType `.ttf`). The save state sits beside it. A plain UFO folder is copied into a new project; a linked `.stemma` folder is kept in sync on every save, a file changed on disk since the last sync is never overwritten and is reported instead, and a file Stemma removed (a deleted glyph, a closed proposal) is removed from disk too unless it changed there.
- **Commands.** `save`, `projects`, `open Atlas` (refused with unsaved changes unless `--discard`), `export zip|ufo|glyphs|otf|ttf|variable` (`--only Bold`, `--masters`, `--keep-overlaps` for fonts), `checkpoint "before serifs" -- why`, `checkpoints`, `restore "before serifs"`. The agent has the same actions in one `project` tool, except dropping unsaved changes: `--discard` is the person's step, as accepting an export is.
- **Export always proposes first.** While `alwaysPropose` lists `export` (the default), `export` from the CLI or the agent holds an export proposal and writes nothing. The person accepts it with **Accept and download** or `accept $p3`; the agent's `commit` cannot. An export from the header menu is the person's own click, so it downloads at once.
- **Font binaries.** `export otf` and `export ttf` build one static font per master and per designspace instance, zipped when there is more than one: live treatments drawn in, smart components drawn out at each placement's values, components decomposed for CFF and kept as composites in TrueType where they can be, overlaps merged, curves converted to quadratics within 0.001 em for TrueType, kerning from `kerning.plist` and `groups.plist`, ufo2ft's defaults for every font-info value the UFO leaves out, and an OS/2 weight class from the style name when an unmapped `wght` axis holds values that are not weight classes (Glyphs' 17 to 220, say), so the result matches what fontmake builds. Instances are interpolated with a port of fontTools' variation model. `features.fea` is not compiled yet, and the export notes say so. opentype.js 2.0.1 (MIT, 68 KB gzipped, in `src/vendor/`, loaded only when an OTF export runs) builds the CFF table; Stemma writes every other table. `test/export.test.js` compares 16 fonts with fontmake's builds of `test/fixtures/export`; `node scripts/export-fonts.mjs Font.designspace --format ttf --out DIR` builds fonts from a designspace on disk, `python3 scripts/check-fonts.py DIR` runs OTS and fontTools over them, and `node scripts/export-smoke.cjs` checks the export in Chromium. Details: [the .stemma project folder](docs/design/stemma-project-folder.md#font-binaries-otf-and-ttf).
- **Checkpoints.** `checkpoint` saves and snapshots every glyph layer into `objects/`, in the same journaled write, so a crash never leaves a checkpoint without its objects. Objects are content-addressed (SHA-256 of the `.glif`), so unchanged glyphs are stored once. `restore` matches glyphs by glyph id, puts back names, outlines, widths and glyph order, deletes glyphs made since and brings back glyphs deleted since, as one `restoreGlyphs` edit labelled "Restore …". A restore is exact (no rounding), is one undo step, becomes a proposal over the review threshold like any edit, and is preceded by an automatic "Before restore …" checkpoint.
- **Variable fonts.** `export variable` (and **Variable font (.ttf)** in the Export menu) builds one variable TrueType font, `Family-VF.ttf`, from every master, as `fontmake -o variable` does: the designspace axes in `fvar` with the instances as named instances, `avar` from the axis maps, a `STAT` that names the axes, outline deltas in `gvar`, advance deltas in `HVAR`, vertical-metric deltas in `MVAR`, and kerning from every master as `GPOS` values with `GDEF` deltas. Overlaps are kept, contour directions come from the default master, and cubics become quadratics with the same number of points in every master. A glyph that is not compatible between masters stops the export with its name and the reason; a glyph missing from some masters varies between the ones that have it. Like every export, the agent's request is a proposal. `test/export-variable.test.js` compares it with fontmake's variable font of `test/fixtures/export` at every master, every instance and two locations between (`scripts/make-variable-fixture.py`). Details: [the .stemma project folder](docs/design/stemma-project-folder.md#variable-fonts).
- **Saved proposals.** An open proposal is saved as its steps, master and why, plus a hash of each glyph it touches. On open it is rebuilt by running its steps again, and says so when its glyph changed since (accept then rebases by stable id). One that no longer applies is reported and left on disk.
- **`.glyphs` and `.glyphspackage` import and export.** Import (Glyphs 3 or Glyphs 2 `.glyphs`, or a `.glyphspackage` folder or zip) converts the file into a designspace and UFOs on glyphsLib's mapping and opens it as a new project: masters, axes, metrics, glyphs, unicodes, categories, export flags, paths, components, anchors, kerning groups and kerning, classes and features. The open report lists what was not imported (brace, bracket and colour layers, backgrounds, hints, guides, instances, custom parameters). Export writes a Glyphs 3 file, or the same as a zipped Glyphs 3 package (`export glyphspackage`), from the saved project with live treatments drawn in, and features as one prefix. The default master is written as `Variable Font Origin`. Tangent and G2 nodes survive a round trip. Smart components are live: part glyphs keep their axes and smart layers, placements keep their values, the canvas draws each placement interpolated, and `.glyphs` export writes them back (`docs/design/smart-components.md`). A UFO zip export draws them out, for fontmake. `test/fixtures/glyphs` holds four of glyphsLib's test files (Glyphs 3, Glyphs 2 and two packages) and what glyphsLib 6.17.2 makes of each (`scripts/make-glyphs-fixture.py`); the tests check the import against them.
- `window.stemma.files` is the file service; `window.stemma.files.store` the store: `save`, `load`, `list`, `exportZip`, `exportFile`, `importZip`, `importGlyphs`, `importFiles`, `readFiles`, `syncLinked`.

`test/fixtures/external` holds UFOs written by fontTools (`scripts/make-ufo-fixture.py`) that the tests open and save back. To check output with fontTools by hand: save the sample font, download the zip, unzip it, and run `fontmake -m sources/*.designspace -o variable`.

## Talk to the agent

![The chat replaying a turn: the agent adds a point in the middle of the n's shoulder with one edit call](docs/chat.png)

The **Chat** tab in the right pane talks to Claude. A line that starts with `>` runs as a command instead, so the chat box is also the command line; a line that starts with `/` runs a command when it names one (`/undo`) and otherwise calls a skill (`/ink-traps on the n`, see [Skills](#skills)).

- **The page runs the tools; the gateway holds the key.** `npm start` also serves a model gateway at `/api/messages`. The page sends the conversation and the model and effort picked in the chat composer; the gateway accepts only picks on the allow-list in `gateway/config.json` (Opus 5.5, Sonnet 5.5 or Haiku 5.5; low, medium or high), and the default stays Opus 5.5 at medium. The pick is kept in this browser and named in the chat header. The gateway (`gateway/`) adds the system prompt (`gateway/system.md`), the tool list and the request settings (`gateway/config.json`), and streams the answer back. Each tool call runs in the page against the same session the canvas uses, so a chat edit is the same registry operation as a drag, with the same undo.
- **Fourteen tools, from the registry.** The model sees `context`, `metrics`, `find`, `inspect`, `measure`, `anatomy`, `edit`, `draw`, `apply`, `check`, `commit`, `history`, `describe` and `project` (`src/agent/modelTools.js`). `edit`'s operation list is the registry's, so a new operation reaches the model with no extra code. A bad call comes back as a teaching error the model can fix.
- **"This" and "these" always mean something.** `context` returns `inView`, the glyphs the canvas shows (the text line; for now the glyph in view between its neighbours in font order, such as v n o), and `referents`, what "these" and "this" point at: the selection; else the result of the last `find` while it is highlighted; else the glyphs in view for "these" and the glyph in view for "this" or "it". The agent states its reading in a few words ("Taking 'these' as v, n and o") and carries on, instead of stopping because nothing is selected.
- **The selection goes with the message.** When points, segments or components are selected, the composer shows a chip such as "16 points selected · n / Light" that follows the selection as it changes. Sending puts a note listing the selection by address ahead of the message, and the log shows "with 16 points selected · n / Light" under it. The chip's × leaves the selection out (the agent then reads "these" as the glyphs in view) until the selection changes.
- **Endings: the agent infers them, you confirm them once per glyph.** `anatomy` lists the square stroke endings it infers from the outline (the flat end of a stem, where the outline turns back) and `endingTags`, the ones you have confirmed. `anatomy n --tag` proposes the inferred endings as n's tags. Tags are always a proposal that only you can accept, with **Confirm** on the card or `accept $p1`: the agent's `commit` (and a replayed `commit` line) is refused, though it may reject one. Tags live on the glyph by segment id (`com.stemma.anatomy` in the default master's glif lib), since ids match across masters; an empty list confirms a glyph has none (an o). `find n / all >> ending` lists the tagged ending segments, and `node[ending]` their corners. The layers panel lists a glyph's confirmed endings.
- **Serifs.** `apply serif` adds a live slab serif at each stroke ending, like an ink trap: `extend` (how far it reaches past each side of the stroke, default `0.75stem`), `thickness` (default `0.3stem`), `bracket` (0 for a slab, or a length that curves the join into the stem) and `sides` (`both`, or `left`/`right` on a horizontal ending, as on the top of an n's stem). Lengths take units, stems, `%em` or one value per master, and font defaults come from `settings/treatments.json`. A serif that would run into other ink, or is too thick for its stroke, is skipped in every master with the reason. On a glyph whose endings are not confirmed yet, `apply serif` puts the inferred tags and the serifs in one proposal, so one **Confirm** does both; after that, serif edits apply directly with undo. `--bake` turns them into nodes.
- **A transcript is a script.** Every tool call is logged as its CLI line (`stemma.chat.script()`), and a test replays each line through `runCommand` to the same font. A named result set has a spelling too: `find n / all >> corner[concave] --as $traps`.
- **The key.** Put `ANTHROPIC_API_KEY` in the environment or in the repo's `.env` (git-ignored; add `ANTHROPIC_WORKSPACE_ID` for a key not scoped to a workspace). In a Claude Code cloud environment, which passes `ANTHROPIC_API_KEY` on empty, use `STEMMA_ANTHROPIC_API_KEY` and `STEMMA_ANTHROPIC_WORKSPACE_ID` instead; the standard names win when both are set. It never reaches the page, a log or a recording. With no key, the chat says how to add one and commands still work.
- **Local only.** The dev server binds to 127.0.0.1, answers only to its own Host, refuses a POST from another Origin, and never serves dotfiles or `gateway/`.
- **Replay and record.** `--replay DIR` serves recorded upstream streams in order with no key and no network; `--record DIR` saves each live stream. `gateway/replay/` holds the first live run, recorded on 11 December 2026: 16 model calls over four requests (add a point in the middle of the n's shoulder, which half, add an ink trap where the shoulder joins the stem, which corner). The replay serves the calls in order whatever you type, so type those four requests to see it as recorded.
- **Unknown words are queued, not guessed.** When the agent looks up a word the vocabulary doesn't know (through `describe`, a selector or `apply`) and the word is in the designer's request, it goes into the session's queue with that request. Save keeps the queue in `vocab/unknown.json`, which the project's `.gitignore` keeps out of git, Open brings it back, and `words` lists it.
- **Scored on plain language.** `evals/agent.json` holds 58 requests in a designer's words (no ids, no selector syntax), each with a reference solution and assertions on the font afterwards, plus a check that nothing the request didn't name changed. `evals/agent-run.mjs` sends them through the real chat loop and gateway and reports the pass rate by category, how often the agent asked first, tokens, time and cost; `--effort` compares effort levels, and `--cases evals/agent-hard.json` runs 12 harder multi-step requests. Results and what they found are in [agent evals](docs/design/agent-evals.md).
- **History.** The chat history is append-only and only a completed turn is added to it. A refusal, a cut-off tool call or a stream error keeps nothing in the chat; edits the tools already made stay in the font as undo steps.
- **A budget of 20 model calls per request.** Two calls before the end, the tool results carry a note that says how many are left, so a long request ends with a report instead of being cut off. A request that still reaches the limit is kept in the chat, closed with a note naming the edits it made (they are already in the font and in undo).
- **Any glyph's metrics.** `metrics o,v --master Bold` (CLI) or the `metrics` tool reads advance width, sidebearings and outline bounds of any glyph in any master, so "How wide is the Bold o?" doesn't need the o on screen. Width means the advance width, as in Glyphs. `measure` also takes full addresses of another glyph (`measure tension o/Bold/p1/s5`).
- **Long tool lines are cut.** A tool line longer than 140 characters (a skeleton, a long edit) shows its start and its error; a click shows the whole line.

The design and its decisions, including why the API key stays in this local gateway, are in [the model gateway](docs/design/model-gateway.md).

## Skills

A skill is a short how-to guide for a common request, one Markdown file with frontmatter: `name`, `description`, `tags` from the vocabulary, `triggers`, the `tools` it may call and optionally the `ops` its edits may use. The chat model sees only the names and descriptions, in a block at the start of the conversation, and loads a skill's full text with the `skill` tool when a request matches; the designer can call one with `/name`. While a skill is active, the model can call only the tools it lists (and `skill`, `context` and `describe`); undo and the propose rules apply as always.

- **Built-ins** are `src/skills/builtin/*.md`: `ink-traps`, `draw-letter`, `spacing-from-sides`, `outline-review` and `make-skill`. `npm run skills` regenerates `src/skills/registry.json` from them, and `npm run validate` fails when a skill breaks a rule (an unknown tag, tool or operation, a name that is a command) or the registry is stale.
- **Project skills** are `skills/*.md` in the `.stemma` folder, read when the project opens. One with a built-in's name replaces it. A broken one is reported, not loaded, and a tag the vocabulary does not know is queued as an unknown word.
- **The chat writes skills too.** Ask "make a skill from what we just did" or "create a skill for adding slab serifs", or ask it to change or delete one. It loads `make-skill`, drafts the file with the `writeSkill` tool (whose `draft` gives the format, the tools and operations, and a record of the work since the project opened), checks it against the same rules, and proposes it. The proposal card shows the description, tools and tags, with the file or the diff one click away; only **Save skill** (or `accept $p4`) writes `skills/<name>.md`, with the font. The agent cannot accept it, and a tag the vocabulary does not know is refused and queued.
- **Commands:** `skills`, `skills ink trap` (match), `skill ink-traps` (print), `writeskill draft [name]`, `writeskill {"action":"create","text":"...","why":"..."}` (a proposal).

The file format, the limits and how they differ from Claude Code's skills are in [skills](docs/design/skills.md). `scripts/skills-smoke.cjs` checks the chat side in Chromium.

## Previews

Every pull request gets a link to try it in the browser, posted as a comment on the pull request, and main is always at https://kimgranlund.github.io/stemma-project/ (pull request N at `.../pr/N/`). `.github/workflows/previews.yml` rebuilds them on every push to main and, through `preview-request.yml`, every pull request event, and publishes them with GitHub Pages; it needs Settings > Pages > Source set to **GitHub Actions**.

A preview is the same app with no gateway and no key: the chat replays the recorded run (the four requests above), commands work as usual, and projects saved in a preview stay in that preview's own browser storage. `node scripts/build-preview.mjs --src . --out /tmp/site --scope main` builds one locally and `node scripts/preview-smoke.cjs /tmp/site` checks it in Chromium. Details and limits are in [the model gateway](docs/design/model-gateway.md#static-previews). A pull request from a fork gets no preview, and one branched before 11 December 2026 needs a rebase on main for its chat to replay.

## Corner angles

`turnAngle` is the size of the turn (0 to 180°), `signedTurn` keeps its sign (-180 to 180°, positive bends toward the ink) and `cornerAngle` is the opening (180 minus the turn). `[concave]` or `[convex]` carries the side. "Sharp corners 80° or more" means corners turning at least 80°: a number in the request is a parameter, never a fixed value. With no number, `[sharp]` and "sharp corners" use the font's `sharpCornerTurn`, which defaults to a turn of 85°. `[acute corner]` is the strict geometric term, an opening under 85°; acute, right-angle (85° to 95°) and obtuse corners do not overlap.

## The prototype's knowledge

[stemma-prototype](https://github.com/kimgranlund/stemma-prototype) is the sourced knowledge base: a registry of FontLab, Glyphs and RoboFont features, a tool-neutral ontology with operation contracts, and reference geometry in Python. This repo tests against it without running Python or needing the prototype:

- **Snapshots.** `test/fixtures/prototype/` holds JSON exported from one prototype commit (505cec7, 11 December 2026): the operation concepts with their contracts, every concept id, `geom.py` outputs on fixed curves and contours, and the counter and stem detectors' outputs on test shapes and the prototype's letters. Regenerate with `python3 scripts/export-prototype-fixtures.py ../stemma-prototype`; it refuses a dirty checkout and stamps the commit, so the same commit gives the same bytes.
- **Crosswalk.** An operation's `kb` field names the prototype concept it implements, the same job or a narrower one (`moveNodes` is `operation:move-points`). `npm run validate` checks every `kb` id against the snapshot, and `npm run kb-coverage` lists 25 of our operations linked and the 48 prototype operations not built yet.
- **Contracts.** `test/contracts.test.js` runs each linked operation on 24 seeded random layers and the sample font, with arguments that plant its precondition, and checks every unconditional invariant the contract says is preserved (point count, order, start point, segment types, direction, shape, positions, sidebearings, tangent continuity) and the effects that must happen. Evals can assert a contract too: `{ "contract": "operation:insert-point", "layer": "n/Light" }`.
- **Geometry.** `test/geometry-parity.test.js` checks `src/core/geometry.js` against `geom.py` function by function, with the tolerance and the deliberate differences written in the test. Contour area is now exact (Green's theorem on the curves, not a flattened polygon), a closed path with no area has no direction (`zeroArea` in check), and containment casts a ray against the curves from a point inside the longest segment.
- **Anatomy.** `anatomy n` (CLI) or the `anatomy` model tool returns the counters and stems of a glyph in every master, with stem widths and their sides as node addresses. The detectors are ports of the prototype's, matched to its outputs: they find straight stems (vertical, horizontal with `--horizontal`, diagonal) and closed counters, not curved stems, and they read overlapping strokes as drawn.
- **Counter side and outer side.** Every segment faces either a counter, open (n, u, v, c) or closed (o), or the space around the letter. `anatomy` lists them as `counterSide` and `outerSide`, `inspect` shows `faces` on a segment, and selectors take `segment[faces=counter]`, `[counter side]` and `[outer side]`. It is read from the glyph's white space (`src/measure/whitespace.js`): a white area with ink on at least three of its four sides, and big enough not to be a notch, is a counter. So "the counter side of the n's arch" is the curve under it, never the outer curve. On a segment, `[counter]` alone is refused with a hint, since it would mean the contour's role.

## Code checks

`npm run validate` runs 15 checks from the [code rubric](https://claude.ai/artifact/776jwKuDJ5cdP2HFfRPsxG) (`scripts/lint/checks.mjs`): layering between folders, op and argument names, structural ops in every master, inverse ops, model tools with a CLI command of the same name, one meaning per exported name, copied functions, unused exports, runtime dependencies, silent catches, points read by index, direct geometry writes outside the ops, UFO words in Glyphs labels, and TypeScript over `src/` with `checkJs` (`tsconfig.json`, no emit). Each check flags an inline negative control under `--selftest`. `scripts/lint/baseline.json` lists the violations main had when the checks were added; only new ones fail, and each cleanup slice shrinks the list (`npm run lint -- --update-baseline` after fixing some). File and function size have no check: Kim chose review by judgement (12 December 2026).

## Design docs

The ten design documents behind this prototype are in `docs/design/`, each with its dated decisions: the [Glyphs study](docs/design/glyphs-study.md), the [Bezier editor spec](docs/design/bezier-editor-spec.md), the [lexicon, taxonomy and ontology](docs/design/lexicon-taxonomy-ontology.md), the [agent tool API](docs/design/agent-tool-api.md), [the .stemma project folder](docs/design/stemma-project-folder.md), [the model gateway](docs/design/model-gateway.md), [glyph creation](docs/design/glyph-creation.md), [agent evals](docs/design/agent-evals.md), the [screen layout](docs/design/screen-layout.md) and [skills](docs/design/skills.md).

## Not in this prototype yet

- L2 treatments other than inkTrap and serif (roundCorner, chamfer) and code mode (`script`) return an error that says so. Serifs go on square endings only: flared, round and angled endings are not found or tagged yet, and serifs drawn as corner components are not built.
- The ink-outline worker job (`inkOutlineInPool`) exists but `apply` still computes ink outlines on the main thread.
- The knife `cut` operation, and editing anchors and kerning (they are kept when a UFO is opened and saved, not edited or drawn). Components cannot be selected or dragged on the canvas yet; edit them with `edit` steps.
- In the `.stemma` folder: recipes, the project eval set, JSON Schemas (`$schema`), the full open check, cleaning up unused `objects/`, and remembering a linked folder across page reloads (the folder is picked again after a reload).
- In font binaries: OpenType features other than kerning (`features.fea` is not compiled), hinting, WOFF2, a CFF2 (PostScript-outline) variable font, STAT axis values from designspace labels, and IUP optimisation of the variable font's deltas.
- `draw` skeletons for letters other than the 23 built in (a, b, c, e, g, s, S, R, B, P, D, G, Q and the rest), overlap removal after drawing, and optical corrections such as thinning stems where they join.
- The boolean and curve-fitting interface, and multiple masters beyond the two-master test font. These are decided and come next.
