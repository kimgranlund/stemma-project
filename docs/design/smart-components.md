# Live smart components

Status: spec.
Purpose: Live smart components: the model, operations, rendering and .glyphs mapping of components whose base glyph has its own axes.

11 December 2026 · Kim Granlund. Written as a Claude Doc first, then landed here.

## Summary

A smart component is a component whose base glyph has its own axes, so each placement can stretch or reshape it. Stemma stores those axes, the extra layers that define them, and each placement's values as data. The canvas draws every placement interpolated, live, in every master. Import and export with `.glyphs` keep all three, so a Glyphs file round-trips with its smart parts intact.

This doc sets out the model, the operations, the rendering, the file mapping and a build order. Part 1 (model, drawing, file mapping) is built; part 2 (editing) is next. Kim chose live smart components over drawing them out on import (11 December 2026). The choices marked **Proposed** are open to Kim's review.

## How Glyphs stores smart components

Glyphs keeps smart components in three places in its file. glyphsLib draws them out the same way fontmake does.

| Where | Glyphs 3 key | Glyphs 2 key | What it holds |
| --- | --- | --- | --- |
| Part glyph | `partsSettings` | `partsSettings` | Its axes ("smart properties"; "glyph axes" in Glyphs 4): `name`, `bottomValue`, `topValue`, whole numbers |
| Part glyph's layers | `partSelection` | `userData.PartSelection` | For each axis, `1` if the layer is at the bottom value or `2` if it is at the top. An axis is left out when the layer is at neither |
| Placement (component) | `piece` | `piece` | The placement's value on each axis; an axis left out sits at the part's default |
| Part layer, Glyphs 4 | `coordinates` | none | Glyph-local axis coordinates, so a smart layer can sit between the poles |

How glyphsLib 6.17.2 draws a placement (`builder/smart_components.py`):

1. It takes the part's layers that have a pole mapping and belong to the placement's master. The master layer joins them when its own mapping is empty.
2. The first of those layers is the default. Each axis's default is its bottom or top value, whichever pole that layer sits on; an axis it omits counts as top.
3. Every layer's location is normalised to -1, 0 or +1 per axis. fontTools' `VariationModel` builds the deltas between them, with extrapolation on.
4. The placement's values are normalised against (bottom, default, top). Node coordinates are interpolated, with nested smart parts drawn out first.
5. The placement's transform is applied, and paths are reversed when it mirrors.

If no layer of a part has poles, glyphsLib uses it as a plain component. It raises an error when some masters have poles and others do not.

Sources (checked 11 December 2026): [GlyphsFileFormatv3.md and GlyphsFileFormatv2.md](https://github.com/schriftgestalt/GlyphsSDK/tree/Glyphs3/GlyphsFileFormat) in the Glyphs SDK; [glyphsLib 6.17.2](https://pypi.org/project/glyphsLib/6.17.2/), `builder/smart_components.py` and `classes.py`. The [Glyphs Handbook](https://handbook.glyphsapp.com/en/single-page/), section Reusing Shapes > Smart Components, read in full on 13 December 2026, for how Glyphs presents them.

What the Handbook says Glyphs does (13 December 2026):

- A part is a *smart glyph*: any CJK radical or Korean base glyph, or one named `_smart.` or `_part.`. Its forms sit on *smart layers*, which must be compatible with the master layer.
- *Smart glyph properties* have a name and a minimum and maximum, any range, negative values allowed; the Handbook calls them properties, not glyph axes. A layer is marked as belonging to a property's minimum or maximum, or to neither. Not every corner of the design space needs a layer: Glyphs infers a missing one from the others.
- Placements interpolate and extrapolate: a value below the minimum or above the maximum is allowed, as Stemma does.
- A selected smart component shows a Smart badge in the Info box. The settings, also at the foot of the Palette, are a slider per property plus a number field that may extrapolate; a property ranging 0 to 1 shows a checkbox instead.
- Properties named Width and Height follow the bounding box: resizing it changes them.
- *Smart handles*: an anchor named after a property on every smart layer shows a gray handle on the placed component, and dragging it sets that property.

Stemma has the sliders; the number field, the 0-to-1 checkbox, Width and Height on the bounding box, and smart handles are not built (see Build order).

What the Handbook says about editing components (Reusing Shapes > Components, read 16 December 2026): "Click to select a component." "Move a selected component with the mouse or the arrow keys." "Delete all selected components by pressing the Delete key." "Double-click a component to edit its glyph." "When a component is selected, the Info box of the base letter appears." Stemma does all five.

## The model

A part is an ordinary glyph with axes and extra layers; a placement is an ordinary component with values. Nothing new is needed for glyphs that do not use them.

| Thing | In Stemma's model | In the saved UFOs | Glyphs |
| --- | --- | --- | --- |
| Glyph axes | `glyph.axes = [{ name, min, max }]` | default master's glyph lib, `com.stemma.glyphAxes` | `partsSettings` |
| Where the master layer sits | `layer.location = { Height: 100 }` | that layer's glyph lib, `com.stemma.glyphLocation` | the master layer's `partSelection` |
| Smart layers | `glyph.smartLayers[masterId] = [layer]`, each layer with `smartId` (`s1`, `s2` …) and `location` | UFO layers `com.stemma.smart.1`, `.2` … in each master's UFO; each `.glif` carries its own location in `com.stemma.glyphLocation` | layers with `partSelection` (Glyphs 4: `coordinates`) |
| Placement values | `component.values = { Height: 80 }` | glyph lib `com.stemma.componentValues`, keyed by the component's UFO `identifier` | `piece` |

**Proposed:**

- **Locations are values, not poles.** A smart layer can sit anywhere on its axes, as in Glyphs 4. Glyphs 3 poles are the case where every value is `min` or `max`. One interpolation model covers both.
- **Values are per master.** A placement in Bold can have its own values, as `piece` is per layer in Glyphs. Setting them in every master is opt-in, like moving a node in all masters.
- **Default value.** An axis a placement leaves out sits at the part's default, which is where the master layer sits. A part with axes and no smart layers draws as a plain component.
- **Ids.** A smart layer has a stable id, so points in it are addressed as `_part.stem/Bold~s2/p1/n4` (the master, then the smart layer). This keeps the rule that nothing is addressed by index or name.
- **Compatibility.** Each smart layer must match its master layer: the same paths, node count, node types and point ids. The open check reports a break (the edit checks will too, in part 2), and the placement then draws its master shape with a warning, never a broken outline.

## Operations, drawing and the agent

Everything is L0 operations through the one registry, so the canvas, the agent and the CLI make the same edits.

| Operation | Scope | What it does | CLI spelling |
| --- | --- | --- | --- |
| `addGlyphAxis` | the glyph, every master | Adds an axis with its range | `edit addGlyphAxis name=Height min=0 max=100` |
| `setGlyphAxis` | the glyph | Renames an axis or changes its range; placement values are clamped to the new range | `edit setGlyphAxis name=Height max=120` |
| `deleteGlyphAxis` | the glyph, every master | Removes the axis and its values from placements; refused while a smart layer still sits off its default | `edit deleteGlyphAxis name=Height` |
| `addSmartLayer` | every master | Copies each master layer to a new smart layer at a location; it starts as the same shape, so it stays compatible | `edit addSmartLayer location.Height=100` |
| `setSmartLayerLocation` | every master | Moves a smart layer on the axes | `edit setSmartLayerLocation id=s2 location.Height=120` |
| `deleteSmartLayer` | every master | Removes it | `edit deleteSmartLayer id=s2` |
| `setComponentValues` | this master; all masters opt-in | Sets a placement's values | `edit setComponentValues id=c3 values.Height=80` |

Node, handle and path operations already work on any layer. They reach a smart layer through its address, so no new geometry operation is needed. Structural edits to a part (adding a node, a path) run in its master layer and every smart layer together, as they already do across masters.

**Drawing (Proposed).** `componentPaths` draws a smart placement from its part, interpolated at the placement's values. The model is a port of fontTools' `VariationModel` in `src/core/variation.js`. It is built once per part and master, and rebuilt only when one of those layers changes, because layers are immutable. Interpolating is one weighted sum per point, well inside the 4 ms frame. Nested parts are drawn out first, then the placement's transform; a mirror reverses direction, as components do today.

**Measures and the agent.** Measures, anatomy and checks read the drawn outline, so they see what the canvas shows. Selectors get `component[smart]` and `component[base=_part.stem]`. The vocabulary gets *glyph axis*, *smart component* and *smart layer* (Glyphs terms), with *smart property* and *part* as alternative labels. New agent behaviour gets cases in `evals/geometric.json` that check the drawn geometry, for example: "make the h's stem 20 units taller" must move the stem's top points by 20 and nothing else.

## Import and export

`.glyphs` keeps smart components live both ways. A UFO export draws them out, because no other UFO tool reads Stemma's keys.

| Route | Smart components |
| --- | --- |
| `.glyphs` / `.glyphspackage` import (Glyphs 2 and 3) | `partsSettings` become glyph axes. Each layer with `partSelection` becomes a smart layer at the bottom or top value. `piece` becomes placement values. Glyphs 2 `userData.PartSelection` is read the same way |
| `.glyphs` / `.glyphspackage` export | The reverse. A smart layer between the poles has no Glyphs 3 spelling, so that axis is left out of its `partSelection` (as Glyphs reads "at neither pole") and the export notes list it |
| Native save (`.stemma`) | The `com.stemma.*` keys and the `com.stemma.smart.N` UFO layers above |
| UFO zip export, for fontmake and other tools | **Proposed:** placements are drawn out into outlines, as glyphsLib does, and the notes say so. Treatments stay undrawn in that export today, so this is the one place the two differ |

**Checked against glyphsLib.** After import, Stemma's drawn outlines for h, m and n in GlyphsUnitTestSans (Glyphs 2 and 3) must match glyphsLib's `to_ufos` within 10⁻⁶. That closes the gap the current tests skip. glyphsLib's `NestedSmartComponent.glyphs` and `SmartComponentMissingPoles.glyphs` test files become fixtures too. A small Glyphs 2 file of our own, with a flipped, scaled and extrapolated placement, will cover the transform path, which none of glyphsLib's files test.

## Build order and open questions

There are two PRs after PR 28 merges. Each one is usable on its own.

1. **Model, drawing and file mapping.** The model fields, UFO save and open, `variation.js` (tested against values from fontTools), drawing in `componentPaths`, the compatibility check, and `.glyphs` import and export. Done when h, m and n match glyphsLib on both test files, and a `.glyphs` round trip keeps `partsSettings`, `partSelection` and `piece`.
2. **Editing.** The seven operations, smart-layer addressing, selectors, vocabulary, the sidebar sliders for a selected placement, and geometric eval cases. Done when the agent can say "make the stem taller" or "add a Height axis to \_part.stem" and the evals pass on geometry.

Open questions for Kim. Work goes ahead on the recommendation until you say otherwise.

1. **UFO export: draw smart placements out?** Recommended: yes, so fontmake builds what the canvas shows. The other choice is to keep them as plain components plus Stemma lib keys, which other tools draw at the default shape.
2. **Values per master or shared?** Recommended: per master, as in Glyphs, with setting them in every master as an opt-in.
3. **Smart layers between poles?** Recommended: allow them, as Glyphs 4 does. The Glyphs 3 export then draws them out at the nearest pole and notes it.
4. **Sliders in the UI.** Recommended: a slider per axis in the info panel when a placement is selected, as Glyphs' Info box and Palette do (Handbook, checked 13 December 2026), and nothing else new in the UI.

## Decisions

- **11 December 2026: smart components are live (Kim's choice).** They are a Stemma feature, not drawn out on import.
- **11 December 2026: UFO export draws smart placements out** (open question 1, on the recommendation). The project keeps them live; the UFO zip for fontmake and other tools gets outlines, and the export notes say how many glyph layers were drawn out.
- **11 December 2026: smart layers are stored as extra UFO layers** `com.stemma.smart.1` … in each master's UFO, one per smart layer of any part, so each smart layer is an ordinary `.glif` that UFO tools can read and that Stemma's ids reach.
- **11 December 2026: interpolation follows glyphsLib.** `src/core/variation.js` is a port of fontTools' `VariationModel`, `supportScalar` and `normalizeValue`, tested against values fontTools 4.69.1 computes. Drawing a placement follows `builder/smart_components.py`, so Stemma's outlines and glyphsLib's agree.
- **11 December 2026: open questions 2 to 4 go ahead on the recommendation.** Placement values are per master, with all masters as an opt-in; smart layers may sit between the poles; the info panel shows a slider per axis.
- **11 December 2026: sliders show for every smart component in the glyph while no point is selected,** because components cannot be selected on the canvas yet. Releasing a slider runs `setComponentValues` in the master in view, as one undo step.
- **11 December 2026: structural edits to a part glyph run in its smart layers too** (insert or delete a node, add a path …), the same way they run in every master, so smart layers stay compatible. Geometry edits with "all masters" do not reach smart layers; a smart layer is edited through its address.
- **11 December 2026: values outside an axis's range are allowed and extrapolate,** as glyphsLib does, with an `outsideAxis` warning. `setGlyphAxis` clamps placement values to a new range, and refuses a range that would leave a smart layer outside it.
- **13 December 2026: the Handbook's UI is now checked** (Reusing Shapes > Smart Components). Stemma's sliders and extrapolation match it. Glyphs also has a number field per property, a checkbox for 0-to-1 properties, Width and Height driven by the bounding box, and smart handles from anchors named after properties; these are follow-ups, not built.
- **16 December 2026: components are selected and moved on the canvas, and selectors reach them** (wave 1, plan reviewed by Fable). The selection holds component ids (`c3`) beside point and anchor ids; they never collide, since every id comes from the layer's `seq`. A component is hit on the drawn outline (`session.live`, so a smart placement is hit where it is drawn): inside its ink by nonzero winding, or near its outline. The layer's own points and segments and its anchors come first, so editing the glyph's own outline is unchanged, and the component comes before a point's wider 24 px pointer target, since inside a component's ink is not open space. A drag or an arrow key runs one `moveComponent` per selected component, plus `moveNodes` or `nudgeNodes` for selected points, as one undo step; a placement that follows an anchor is refused with the operation's own message. With "All masters" on, a master whose layer gives the placement another id is skipped and named (`skippedMaster`), as for a point; placement ids are per layer, which stays a follow-up. Delete removes selected components (`deleteComponent`, every master) and keeps points selected with them, saying so. This supersedes the 11 December decision only while one component is selected: the Info panel then shows that placement's sliders alone; with nothing selected it still lists every smart placement. Selectors: `component` is an element whose predicates are `[smart]` and `[base=NAME]` (`=` or `!=`), with `:not(...)`; any other predicate is refused, naming the two. `smart components` is the same as `component[smart]`. A component's address is `glyph/Master/c3`. Which glyphs are smart is sent to the worker with a component selector only. `apply` refuses a component selector or set, and `measure` a component selector, set or id (a canvas selection included), naming `moveComponent` and `setComponentValues`.

## Built so far

Part 1:

- The model fields above, saved and opened through the UFO keys and smart layers.
- `src/core/variation.js` and `src/core/smart.js`: `componentPaths` draws a placement interpolated at its values, nested smart parts first, mirrored placements reversed. Incompatible layers draw the master shape, and the open report lists the part and masters.
- `.glyphs` and `.glyphspackage` import (Glyphs 2 and 3) and export keep `partsSettings`, `partSelection` and `piece`.
- UFO zip export draws placements out.
- Checked: h, m and n of GlyphsUnitTestSans (Glyphs 2 and 3) drawn live in every master match glyphsLib 6.17.2's `to_ufos` within 10⁻⁶, and so do they after a `.glyphs` round trip and after a UFO export opened again. glyphsLib reads Stemma's `.glyphs` export and draws the same h, m and n. A negative control (the part's axes removed) fails the comparison.

Part 2:

- The seven operations in `src/ops/smart.js`, through the one registry, so the canvas, the agent and the CLI make the same edits.
- Smart-layer addressing: a layer target `Bold~s1`, so `_part.stem/Bold~s1/p1/n4` names a point in smart layer s1 of Bold and every point operation works there (`src/core/compose.js`, `resolveTarget` in `src/core/model.js`).
- Vocabulary: `glyph axis`, `smart component` and `smart layer`, with Glyphs' `smart property` and `pole layer` as alternative labels, and the seven operations.
- Sliders in the info panel.
- Eval cases `smart-*` in `evals/geometric.json`, checked on the drawn bounds of the placement; tests in `test/smart-ops.test.js`.
- The selectors `component[smart]` and `component[base=…]` (`src/select/selector.js`), in the worker pool and on the main thread alike; eval cases `select-smart-components`, `select-components-by-base`, `select-component-predicate-refused` and `smart-move-found-component`.
- Components on the canvas (`src/canvas/selectTool.js`, `hitComponent` in `src/canvas/hittest.js`): click to select, Shift-click to toggle, drag and arrow keys to move (`moveComponent`), Delete (`deleteComponent`), double-click to open the base glyph; a selected placement is drawn in the selection colour and one a find matched in the highlight colour. The Info panel shows one selected placement's base, offset, binding and sliders. Tests in `test/componentCanvas.test.js`, and a drag frame in `test/budget.test.js`.

Not built yet: the marquee and the Lasso picking components, drawing a smart layer on the canvas, smart handles and Width and Height on the bounding box, and glyphsLib's `NestedSmartComponent` and `SmartComponentMissingPoles` files and a flipped, scaled placement fixture as tests.

