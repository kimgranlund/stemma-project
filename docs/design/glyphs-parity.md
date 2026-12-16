# Glyphs parity: which Glyphs features Stemma lacks

Status: study.
Purpose: A first map of the 165 sourced Glyphs feature records against this repo's code, naming the likely gaps to triage into issues.

2026-12-15 · drafted by Claude for Kim, from the overnight goal "the tools should let the user do anything they could do in Glyphs UI"

## Summary

The stemma-prototype registry holds 165 Glyphs feature records, each sourced from Glyphs' handbook or site. This study searched this repo's `src/` and `bin/` (main at d74b470) for a hand-chosen pattern per record:

- **27 records: nothing found.** These are the likely gaps, listed below as the first search left them; a second pass and where each stands now are in [Build plan for the gaps](#build-plan-for-the-gaps).
- **104 records: a pattern matched.** A match is a lead, not proof: a word like `measure` or `preview` matches code that does something else. Each needs checking before it counts as built.
- **34 records: not searched.** Mostly Glyphs' scripting API, its app chrome (plug-ins, shortcuts, the iPhone viewer) and hinting tools with no single word to search for.

Every row is an **estimate** from a text search; nothing here was tested. The record summaries come from the stemma-prototype registry (`registry/features/glyphs/*.json`, commit d6aadbf, read 15 December 2026), where each carries its own sources and dates.

## Likely gaps (nothing found)

The first search's result, kept as it was. A second pass on 15 December 2026 found five of these partly built, and many are now in open PRs: see the build plan below.

| Record | What Glyphs does |
|---|---|
| `batch-rename-glyphs` | Find and Replace on the names of the selected glyphs, with optional regular expressions. |
| `contextual-anchors` | Anchors that replace their plain counterpart for mark attachment in a given context. |
| `copy-glyph-names` | Copying selected glyph names or Unicode values in several text formats. |
| `extrude-filter` | A solid shadow offset of the outline at a length and angle. |
| `font-view-search` | Finding glyphs by name, Unicode value, character or note, with case and regex options. |
| `glyph-labels-tags-notes` | Organising glyphs with colour labels, tags and free-text notes that do not affect exports. |
| `glyph-naming-rules` | Which glyph names can be exported, and the conventions for script suffixes, dot suffixes and ligatures. |
| `head-components` | A _head glyph whose anchors attach it to the end of an open stroke. |
| `higher-order-interpolation` | Gives nodes a curved or rotating path between layers. |
| `image-export` | Exporting glyphs as images (PNG, SVG, PDF) and as SF Symbols. |
| `import-outlines` | Bringing vector files into glyphs, one at a time or matched by file name. |
| `info-box` | The panel under the current glyph: name, Unicode, metrics, kerning, and the selection's coordinates and sizes. |
| `interpolate-with-background` | Blends or extrapolates the foreground toward a compatible background. |
| `kerning-window` | A list of every kerning pair, with search, sorting, editing, copying between masters and cleanup. |
| `mark-cloud` | A superimposition of the combining marks a glyph can take, shown while editing. |
| `metrics-files` | Exporting and importing a master's spacing and kerning. |
| `opening-compiled-fonts` | Opening OTF, TTF, TTC and PFB fonts, and what survives the trip. |
| `paste-special` | Pasting glyphs into another font with relinked components, as replacements, into a selection or as components, in whole or in part. |
| `rounded-font` | Rounds stem endings using the master's stem values. |
| `sbix-fonts` | PNG, JPEG or TIFF images per glyph at several pixel sizes, in Apple's sbix table. |
| `segment-components` | An open path bent along a straight or curved segment, keeping its node count. |
| `shapes-sidebar` | Lists a layer's paths and components, synchronised with the selection, for reordering. |
| `smart-filters` | Saved rule-based filters of Font View, with nested any, all and none groups. |
| `svg-color-fonts` | OpenType-SVG from converted formats, placed SVG files, or colour layers drawn with fills, strokes and gradients. |
| `truetype-autohinting` | Autohinting TrueType exports with ttfautohint, replacing any manual TrueType hints. |
| `url-scheme` | glyphsapp:// links that open files in Glyphs with a tab of chosen glyphs and layers. |
| `view-options` | Toggles for what Edit View shows, and glyph and layer colour labels. |

## Build plan for the gaps

A proposal for Kim, not a decision (see Decisions). The 27 gaps were searched again on 15 December 2026 with wider patterns, and each was read where something matched. Nine are built in open PRs (the first table below), five were partly built and are extended there (the second), and thirteen had nothing (the third); five of those thirteen now have code in an open PR, and two more have a design doc.

**What each kind of change costs.** Four gates decide how cheaply a gap can land, so they decide the order:

- **An op** adds its name to the `edit` tool's op list. That changes the `tools` hash in `evals/modelView.mjs`, so rule X10 needs a live run recorded with a key. It also takes about 15 characters of the tool-list budget (`PROMPT_BUDGET.toolChars` in `scripts/lint/checks.mjs`), which had 7 to spare on 15 December 2026.
- **A treatment, an op or any vocabulary concept** adds a line to the session glossary, whose cap is 52,000 characters (`test/vocab.test.js`); `main` was at 51,772.
- **A selector filter, an export target, or a canvas or panel feature** reaches the model only through `describe`, skills or the UI, so it changes neither hash. Some still need a concept.
- **A file format** changes neither, but needs a parser of Stemma's own: no runtime dependencies without Kim (CLAUDE.md).

### Built or in review

| Gap | Where |
|---|---|
| `batch-rename-glyphs` | op `renameGlyphs`, PR #437 (waits on a live run) |
| `rounded-font` | treatment `roundEnding`, PR #436 |
| `font-view-search` (name, Unicode value, character) | glyph-scope filters, PR #438; notes wait on `glyph-labels-tags-notes` |
| `copy-glyph-names` | the Grid's bar, PR #439; every glyph in the Grid, since the Grid selects one at a time |
| `info-box` (horizontal layout) | the Info panel's glyph line and a selection's size, PR #440; kerning stays in the Spacing pane |
| `view-options` | a View menu in the canvas bar hiding nodes and handles, metrics, anchors, the background image and the fill, PR #442; label colours still to come |
| `image-export` | the File menu exports the glyph in view, or every glyph zipped, as SVG, PR #443; PNG, a precision option and SF Symbols still to come |
| `mark-cloud` | a selected anchor draws the font's marks that attach to it, PR #445; marks come from the font, not a glyph info database |
| `url-scheme` | `#show?project=ID&glyphs=n,o,v&master=Bold` opens a saved project and a line of glyphs, PR #447; a page cannot open a file by path |

### Partly built: extend what exists

| Gap | What exists | What is missing | Proposed change | Gates |
|---|---|---|---|---|
| `smart-filters` | named result sets `$c1` (`src/agent/resultSets.js`), held by glyph id | saved, nested any, all and none rules | a saved selector, stored in the font's lib, listed in the glyph grid | a concept |
| `paste-special` | copy and paste of outlines within a glyph (`src/canvas/selectTool.js`) | glyphs into another glyph or font, as components, as replacements | paste modes in the canvas, as `addPath`, `addComponent` and `restoreGlyphs` steps | none if built from existing ops |
| `truetype-autohinting` | CFF stem hints for OTF (`src/export/autohint.js`) | TrueType instructions | a TrueType hinter of Stemma's own, by the CFF precedent | none; export only |
| `kerning-window` | the Kerning pane (`src/ui/panels/kerning.js`): one picked pair explained in every master, and every pair of a master searchable, sortable and editable (PR #441) | copying pairs between masters, Clean Up, Compress | built in draft PR #456 (`tidyKerning`, and `from` on `transformKerning`) | the live-run answer and the caps |
| `metrics-files` | kerning held per master (`src/core/kerning.js`) | export and import of spacing and kerning as a file | read and write a metrics file in the store | a concept |

### Nothing yet, in proposed order

Cheapest first: no gate, then a concept only, then an op, then a new format.

| # | Gap | Proposed home | Gates |
|---|---|---|---|
| 1 | `shapes-sidebar` | the core built in PR #457 on the existing `setPathOrder`: the Layers pane's shapes select, follow the selection and move up or down; path attributes, grouping, one mixed path-and-component order and dragging are not built | none for what is built (reordering uses an existing op) |
| 2 | `glyph-naming-rules` | a check that names are exportable, with Glyphs' suffix conventions | a concept |
| 3 | `head-components` | draft PR #458: a live treatment that docks a `_head.` glyph by its origin and direction anchors | a concept; the glossary cap |
| 4 | `extrude-filter` | built as `convertPathsToShadow` in draft PR #453 (a destructive op, as in Glyphs, not a treatment) | an op |
| 5 | `glyph-labels-tags-notes` | colour label, tags and note as glyph fields, kept out of exports; built as `setGlyphProperties` in draft PR #451 | an op, a concept |
| 6 | `interpolate-with-background` | an op blending the layer toward its compatible background | an op, a concept |
| 7 | `segment-components` | a stroke component bent along a segment, keeping its node count | an op, a concept |
| 8 | `contextual-anchors` | anchors that replace their plain counterpart in a context, compiled into mark features | an op, a concept, export |
| 9 | `higher-order-interpolation` | a node's path between masters as a curve, in the designspace | an op, a concept; a design doc first |
| 10 | `import-outlines` | SVG, then PDF, into a glyph, one at a time or by file name | an op; a parser |
| 11 | `opening-compiled-fonts` | open OTF and TTF as projects; design doc in PR #448; slice 1 (static CFF .otf) built in PR #450, stacked on #448 | a parser |
| 12 | `svg-color-fonts` | OpenType-SVG from colour layers; design doc in PR #448 | a concept, ops, export |
| 13 | `sbix-fonts` | bitmap glyphs in the sbix table; design doc in PR #448 | a concept, ops, export |

**What the order unblocks.** Row 1, the only row in this table with no gate, is in PR #457. Rows 2 and 3 need a concept, so each lands only with room under the glossary cap (#459). Rows 4 to 10 add an op, so each needs a recorded live run and room under both caps; row 9 also needs a design doc and row 10 a parser. Rows 11 to 13 have their design docs in PR #448; Kim accepted its five proposed answers on 16 December 2026.

**Merge order.** As of 16 December 2026 none of the parity PRs has merged. Several add lines at the same spots, so each one after the first needs `main` merged in again:
- #442 and #445 change the same lines of `src/canvas/stageHalf.js` (the hidden parts and the mark cloud). Merge #442 first.
- #439, #441, #442 and #447 each add a decision at the top of the Decisions section in `docs/design/screen-layout.md`. #436, #437, #438, #443 and #458 do the same in `docs/design/agent-tool-api.md`. Both are conflicts of order only: keep every entry, newest first.
- #436 and #437 together push the session glossary past its cap, so the second of them waits for the raised caps (#459).
- #458 (head components) adds a treatment, not an op: what the model sees is unchanged, so it needs no live run, but it puts the glossary 69 characters over its cap, so it waits on the raised caps (#459) like #451, #453 and #456.
- #451, #453 and #456 each add an op, so each changes `src/vocab/schemes/operation.json`, `src/kernel/steps.generated.js` and `evals/geometric.json`. #451 and #453 insert their eval cases at the same spot. Each alone is a few characters over the tool-list cap, and only one of them fits under the glossary cap (52,000) at a time, so after the first, each waits for the raised caps (#459). #456 and #443 both add a decision to `docs/design/agent-tool-api.md`, and #457 one to `docs/design/screen-layout.md`: order-only conflicts, as above.

**Head components: the sources.** The Glyphs 4 Handbook (single page, read 15 December 2026) has no text on them. Two other pages, read the same day, do. The Glyphs 4.0 changelog (updates.glyphsapp.com/Glyphs4.0-4000.html) says heads are "Similar to corners but places on top of the path without fitting in". The tutorial "Creating icons" (glyphsapp.com/learn/creating-icons) draws an "upward facing arrowhead" in `_head.arrow`, with a direction anchor below the origin anchor, where origin "is where the arrowhead will dock onto the open path end". PR #458 builds them from those two pages. It records as Stemma's own what neither says: what the Add Head dialog asks, and how a head interpolates when masters move the end.

**Who carries the PRs.** On 16 December 2026 Kim chose to have the Claude session then coordinating the work take over the parity PRs, since the session that opened them had stopped. It fixes their review findings and keeps each current with `main`.

**Questions for Kim, in one place.**
1. Live runs for PRs that add an op (#437, #451, #453, #456): answered. They are recorded with `STEMMA_ANTHROPIC_API_KEY`, the project's runtime key in the cloud environment (CLAUDE.md, "Working with Kim").
2. Should the glossary cap (52,000 characters) and the tool-list cap rise as gaps land? Answered: Kim chose on 16 December 2026 to raise both (PR #459: 39,400 and 53,000).
3. The five questions in PR #448 (Stemma's own table readers or opentype.js at run time; a compiled font as a new project only, or also as a master; images copied in by hash, or referenced by path; a bitmap strike as a field, or a layer named by size; SVG before sbix): answered. Kim accepted the five proposed answers on 16 December 2026: Stemma's own readers, a new project only at first, images by hash, a strike as a `ppem` field, SVG before sbix.

## Matched (needs checking)

| Record | Files with a match (first three) |
|---|---|
| `add-extremes` | src/agent/referenceTools.js, src/kernel/steps.generated.js, src/ops/path.js (4 files) |
| `add-glyphs` | src/agent/cli.js, src/agent/editTools.js, src/agent/recipes.js (18 files) |
| `align-selection` | src/kernel/steps.generated.js, src/ops/node.js, src/vocab/schemes/operation.json (3 files) |
| `alternate-layers` | src/kernel/steps.generated.js, src/ops/alternates.js, src/skills/builtin/stylistic-set.md (6 files) |
| `anchors` | src/kernel/steps.generated.js, src/ops/anchor.js, src/vocab/schemes/operation.json (3 files) |
| `annotation-tool` | src/canvas/render.js, src/doors/mcp.js, src/doors/webmcp.js (3 files) |
| `automatic-feature-generation` | src/core/nameFeatures.js, src/export/feaBuild.js, src/export/feaLookups.js (18 files) |
| `axes-and-masters` | src/kernel/steps.generated.js, src/ops/designspace.js, src/ops/master.js (9 files) |
| `background-layer` | src/agent/chatPanel.js, src/agent/images.js, src/agent/referenceTools.js (28 files) |
| `boolean-operations` | src/agent/commitTools.js, src/agent/editTools.js, src/canvas/render.js (25 files) |
| `brushes` | src/reference/specimen.js, src/reference/strokes.js, src/reference/traits.js (3 files) |
| `cap-components` | src/vocab/schemes/treatment.json (1 files) |
| `cid-mapping` | src/export/cff.js, src/formats/fea.js, src/store/glyphsApp/readGlyphs.js (4 files) |
| `color-font-workflow` | src/vocab/schemes/layerKind.json (1 files) |
| `colr-cpal-fonts` | src/measure/whitespace.js, src/vocab/schemes/layerKind.json (2 files) |
| `compare-fonts` | src/skills/builtin/compare-masters.md, src/skills/registry.json (2 files) |
| `compatibility-indicators` | src/agent/changes.js, src/agent/editTools.js, src/agent/referenceTools.js (43 files) |
| `component-from-selection` | src/kernel/steps.generated.js, src/ops/component.js, src/ui/panels/components.js (4 files) |
| `component-placeholders` | src/export/layout.js, src/skills/builtin/figure-sets.md, src/skills/registry.json (15 files) |
| `components` | src/agent/recipes.js, src/kernel/steps.generated.js, src/ops/component.js (9 files) |
| `composite-recipes` | src/agent/cli.js, src/agent/commandSpecs.js, src/agent/editTools.js (36 files) |
| `conditional-feature-code` | src/export/feaBuild.js, src/export/feaRules.js, src/export/featureVars.js (13 files) |
| `conditional-glyph-substitution` | src/export/feaBuild.js, src/export/feaRules.js, src/export/featureVars.js (11 files) |
| `convert-cubic-quadratic` | src/export/cu2qu.js, src/export/outlines.js, src/export/variable.js (3 files) |
| `corner-components` | src/agent/editTools.js, src/agent/toolOutput.js, src/export/sources.js (8 files) |
| `correct-path-direction` | src/canvas/keymap.js, src/canvas/selectTool.js, src/kernel/steps.generated.js (6 files) |
| `custom-parameters` | src/store/glyphsApp/axes.js, src/store/glyphsApp/customParams.js, src/store/glyphsApp/glyphs2.js (5 files) |
| `decompose-components` | src/kernel/steps.generated.js, src/ops/component.js, src/ops/glyph.js (7 files) |
| `delete-and-break-nodes` | src/canvas/selectTool.js, src/kernel/steps.generated.js, src/ops/node.js (6 files) |
| `dimensions-palette` | src/formats/designspace.js (1 files) |
| `draw-tool` | src/canvas/module.json, src/canvas/penDraft.js, src/canvas/penTool.js (4 files) |
| `duplicate-paths` | src/agent/editTools.js, src/agent/recipes.js, src/formats/fea.js (12 files) |
| `edit-multiple-masters` | src/agent/script.js, src/agent/sessionApi.js, src/agent/sessionState.js (5 files) |
| `feature-code-tokens` | src/agent/pipeline.js (1 files) |
| `features-tab` | src/agent/canvasSide.js, src/agent/sessionState.js, src/core/alternates.js (27 files) |
| `fit-curve` | src/canvas/selectTool.js, src/canvas/tensionControl.js, src/kernel/steps.generated.js (8 files) |
| `focus-and-lock-paths` | src/agent/chatSettings.js, src/agent/tuneTools.js, src/core/correspondence.js (7 files) |
| `font-families` | bin/host.mjs, src/agent/cli.js, src/agent/projectTools.js (37 files) |
| `font-naming` | src/export/compile.js, src/export/derive.js, src/export/sources.js (13 files) |
| `font-notes` | bin/ci.mjs, bin/host.mjs, bin/stemma.mjs (99 files) |
| `font-version-and-date` | src/export/compile.js, src/export/sources.js, src/export/tables.js (5 files) |
| `font-view-batch-editing` | src/agent/sessionView.js, src/app.js, src/canvas/selectionActions.js (14 files) |
| `glyph-classification` | src/agent/chat.js, src/agent/diffFormat.js, src/agent/recipes.js (31 files) |
| `glyph-info-database` | src/agent/canvasSide.js, src/store/glyphsApp/readGlyphs.js (2 files) |
| `glyphs-file-formats` | src/store/glyphsApp/glyphs2.js, src/store/glyphsApp/package.js, src/store/glyphsApp/readGlyphs.js (7 files) |
| `glyphs-mcp` | bin/host.mjs, bin/stemma.mjs, src/agent/cli.js (20 files) |
| `grid-spacing` | src/agent/editTools.js, src/agent/session.js, src/canvas/selectTool.js (23 files) |
| `guides` | src/agent/chat.js, src/agent/images.js, src/agent/referenceTools.js (25 files) |
| `hatch-outline-filter` | src/agent/chat.js, src/agent/editTools.js, src/agent/images.js (13 files) |
| `images` | src/agent/chat.js, src/agent/chatPanel.js, src/agent/editTools.js (10 files) |
| `instances-and-variable-font-settings` | src/agent/designspacePreview.js, src/kernel/steps.generated.js, src/ops/designspace.js (8 files) |
| `intermediate-layers` | src/agent/canvasSide.js, src/kernel/steps.generated.js, src/ops/intermediate.js (5 files) |
| `kerning-exceptions` | src/agent/chat.js, src/agent/editTools.js, src/agent/textTools.js (11 files) |
| `kerning-in-edit-view` | src/agent/cli.js, src/kernel/steps.generated.js, src/ops/kerning.js (6 files) |
| `knife-tool` | src/ops/segment.js, src/vocab/schemes/operation.json (2 files) |
| `layers-palette` | src/agent/editTools.js, src/ui/panels/layers.js (2 files) |
| `make-node-first` | src/agent/cli.js, src/agent/outlineTools.js, src/core/correspondence.js (7 files) |
| `manual-kerning-code` | src/agent/outlineTools.js, src/export/feaRules.js, src/export/features.js (5 files) |
| `masking` | src/reference/bitmap.js, src/reference/brief.js, src/reference/calibrate.js (15 files) |
| `master-compatibility-view` | src/agent/changes.js, src/agent/editTools.js, src/agent/referenceTools.js (43 files) |
| `master-metrics-and-zones` | src/core/checks.js, src/core/projectFields.js, src/export/autohint.js (11 files) |
| `master-stems` | bin/ci.mjs, bin/host.mjs, bin/stemma.mjs (101 files) |
| `masters-tab` | src/kernel/steps.generated.js, src/ops/master.js, src/skills/builtin/add-weight-axis.md (8 files) |
| `measurement-tool` | bin/ci.mjs, src/agent/cli.js, src/agent/commandSpecs.js (93 files) |
| `metrics-keys` | src/agent/cli.js, src/kernel/steps.generated.js, src/ops/metrics.js (5 files) |
| `move-nodes-and-handles` | src/agent/cli.js, src/agent/script.js, src/agent/scriptFile.js (15 files) |
| `node-corner-radius` | src/vocab/schemes/treatment.json (1 files) |
| `node-position-highlights` | src/agent/canvasSide.js, src/agent/pipeline.js, src/agent/readTools.js (15 files) |
| `offset-curve` | src/agent/referenceTools.js, src/diag/ticketKinds.json, src/kernel/steps.generated.js (10 files) |
| `open-and-close-paths` | src/canvas/selectTool.js, src/kernel/steps.generated.js, src/ops/path.js (4 files) |
| `open-corner` | src/canvas/keymap.js, src/canvas/selectTool.js, src/canvas/selectionActions.js (6 files) |
| `opentype-export` | src/agent/editTools.js, src/agent/systemTools.js, src/core/letterRecipes.js (34 files) |
| `paste-from-vector-apps` | src/agent/images.js, src/agent/ticketTools.js, src/canvas/keymap.js (11 files) |
| `pencil-tool` | src/skills/builtin/draw-from-reference.md, src/skills/registry.json (2 files) |
| `pixel-tool` | src/agent/referenceTools.js, src/agent/systemFit.js, src/agent/systemTools.js (34 files) |
| `postscript-hinting` | src/agent/cli.js, src/agent/commandSpecs.js, src/agent/projectTools.js (11 files) |
| `preview-area` | src/agent/canvasSide.js, src/agent/changes.js, src/agent/chat.js (46 files) |
| `primitives-tool` | src/draw/index.js, src/kernel/steps.generated.js, src/ops/shape.js (4 files) |
| `remove-glyph` | src/kernel/steps.generated.js, src/ops/glyph.js, src/ops/smart.js (4 files) |
| `replace-glyphs-at-export` | src/agent/changes.js, src/core/registry.js (2 files) |
| `reverse-contours` | src/agent/outlineTools.js, src/core/correspondence.js, src/kernel/steps.generated.js (6 files) |
| `rotate-and-scale-tools` | src/canvas/boundsControl.js, src/canvas/selectionActions.js, src/core/correspondence.js (17 files) |
| `roughen-filter` | src/vocab/schemes/treatment.json (1 files) |
| `round-corners-filter` | src/vocab/schemes/treatment.json (1 files) |
| `select-and-lasso-tools` | src/app.js, src/canvas/hittest.js, src/canvas/navTool.js (11 files) |
| `shape-order` | src/agent/diffFormat.js, src/core/correspondence.js (2 files) |
| `sidebearing-editing` | src/agent/cli.js, src/core/spacing.js, src/draw/index.js (14 files) |
| `simplify-filter` | src/reference/contours.js, src/vocab/schemes/operation.json, src/vocab/schemes/treatment.json (3 files) |
| `slanter-filter` | src/core/designspace.js, src/core/stroke.js, src/export/autohint.js (31 files) |
| `smart-components` | src/kernel/steps.generated.js, src/ops/smart.js, src/tools/modelTools.js (5 files) |
| `smooth-and-corner-nodes` | src/app.js, src/canvas/selectTool.js, src/kernel/steps.generated.js (7 files) |
| `strokes` | src/agent/referenceTools.js, src/core/parts.js, src/draw/index.js (9 files) |
| `super-smooth-nodes` | src/canvas/keymap.js, src/canvas/render.js, src/canvas/selectTool.js (26 files) |
| `text-tool` | src/store/store.js, src/store/storeExport.js (2 files) |
| `tidy-up-paths` | src/canvas/keymap.js, src/canvas/selectTool.js, src/kernel/steps.generated.js (5 files) |
| `transformations-filter` | src/canvas/boundsControl.js, src/canvas/selectionActions.js, src/kernel/steps.generated.js (9 files) |
| `transformations-palette` | src/agent/designspacePreview.js, src/agent/explain.js, src/canvas/boundsControl.js (35 files) |
| `truetype-instructions` | src/agent/chat.js, src/agent/history.js, src/agent/images.js (19 files) |
| `ufo-source-and-export` | src/core/checks.js, src/store/glyphsApp/customParams.js, src/store/glyphsApp/package.js (5 files) |
| `unicode-and-production-names` | src/agent/commitTools.js, src/kernel/steps.generated.js, src/ops/glyph.js (5 files) |
| `units-per-em` | src/agent/cli.js, src/agent/editTools.js, src/agent/outlineTools.js (30 files) |
| `variable-font-options` | src/core/variation.js, src/export/feaBuild.js, src/export/feaScalars.js (12 files) |
| `variable-gpos` | src/agent/images.js, src/export/feaBuild.js, src/export/feaLookups.js (11 files) |
| `visual-kerning-groups` | src/agent/cli.js, src/kernel/steps.generated.js, src/ops/kerning.js (6 files) |

## Not searched

`api-app-and-documents`, `api-color-layers`, `api-components-and-anchors`, `api-edit-view`, `api-font-object`, `api-glyphs-and-layers`, `api-hinting`, `api-interpolation`, `api-metrics-and-kerning`, `api-opentype-features`, `api-paths-and-nodes`, `edit-view-left-sidebar`, `external-preview`, `feature-syntax-extensions`, `filter-menu`, `font-view-modes`, `font-view-sidebar`, `glyph-inspector`, `glyphs-plugins`, `glyphs-projects`, `glyphs-scripts`, `icon-sets`, `keyboard-increments`, `keyboard-shortcuts`, `layered-color-fonts`, `list-filters`, `list-view-columns`, `magnetic-guides`, `plugin-manager`, `testing-exported-fonts`, `text-tokens`, `truetype-hinting-parameters`, `truetype-instructor-tool`, `truetype-zones-and-stems`.

## How it was made

1. The prototype's 165 records were read from a shallow clone of kimgranlund/stemma-prototype.
2. Each record got one case-insensitive regular expression, chosen by hand from the record's summary (for example `addExtremes` for add-extremes, `knife|cutPath` for knife-tool).
3. The expressions were run over the tracked `.js`, `.mjs`, `.json` and `.md` files in `src/` and `bin/`, leaving out `vendor/` and generated `INDEX.md` files.

The patterns are a judgement call: a record in "nothing found" may exist under another name. To re-run with better patterns, this doc is the place to record them.

## Decisions

- **2026-12-16. The parity PRs pass to the session Kim named.** Kim chose this on 16 December 2026, after the session that opened them stopped. Op PRs record their live runs with `STEMMA_ANTHROPIC_API_KEY`; on the same day Kim chose, on decision cards, to raise the caps (#459) and to accept #448's five proposed answers.
- **2026-12-15. The build plan orders gaps by the gates they pass, cheapest first.** Gaps that change nothing the model sees and add no concept go first, because each lands without a live run or a raised cap. The order is a proposal; Kim decides which become issues.
- **2026-12-15. This study decides nothing itself.** It is a triage list. A gap becomes work only as an issue that Kim accepts, starting from its section in the design doc for its area (rule X8).

## Sources

- stemma-prototype, `registry/features/glyphs/*.json`, commit d6aadbf, read 15 December 2026: the 165 records and their summaries. Each record cites Glyphs' own pages with their dates.
