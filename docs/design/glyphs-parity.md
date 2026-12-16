# Glyphs parity: which Glyphs features Stemma lacks

Status: study.
Purpose: A first map of the 165 sourced Glyphs feature records against this repo's code, naming the likely gaps to triage into issues.

2026-12-15 · drafted by Claude for Kim, from the overnight goal "the tools should let the user do anything they could do in Glyphs UI"

## Summary

The stemma-prototype registry holds 165 Glyphs feature records, each sourced from Glyphs' handbook or site. This study searched this repo's `src/` and `bin/` (main at d74b470) for a hand-chosen pattern per record:

- **27 records: nothing found.** These are the likely gaps, listed below.
- **104 records: a pattern matched.** A match is a lead, not proof: a word like `measure` or `preview` matches code that does something else. Each needs checking before it counts as built.
- **34 records: not searched.** Mostly Glyphs' scripting API, its app chrome (plug-ins, shortcuts, the iPhone viewer) and hinting tools with no single word to search for.

Every row is an **estimate** from a text search; nothing here was tested. The record summaries come from the stemma-prototype registry (`registry/features/glyphs/*.json`, commit d6aadbf, read 15 December 2026), where each carries its own sources and dates.

## Likely gaps (nothing found)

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

- **2026-12-15. This study decides nothing itself.** It is a triage list. A gap becomes work only as an issue that Kim accepts, starting from its section in the design doc for its area (rule X8).

## Sources

- stemma-prototype, `registry/features/glyphs/*.json`, commit d6aadbf, read 15 December 2026: the 165 records and their summaries. Each record cites Glyphs' own pages with their dates.
