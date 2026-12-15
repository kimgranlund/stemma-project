# Glyphs study for Stemma

Status: study.
Purpose: What Stemma takes from Glyphs: its data model, its node and handle editing grammar, and its file format.

> Exported from the live design doc: https://claude.ai/artifact/6V18yvyABXMcUy8xxdH4er

2026-12-11 · Kim Granlund

## Summary

Stemma should copy three things from Glyphs: its data model, its node and handle editing grammar, and the rule that path operations run across all masters at once. Glyphs 4 came out in July 2026, and its file format v4 is published with JSON Schemas, so Stemma can read and write `.glyphs` files and doesn't need a format of its own.

- **Data model.** A font has masters, glyphs and layers. Each layer holds shapes (paths and components), anchors, guides and hints. Every operation acts on this tree.
- **Bezier editing comes first.** It has three node kinds (corner, smooth, star or G2), handles that belong to segments, and a dense set of modifier-key gestures. Stemma should express each gesture as a named operation that both a person and the agent can call.
- **Every edit must keep compatibility.** Interpolation depends on every master having the same node count, node order and start points, so path operations need an "all masters" variant.
- **SVG is the rendering surface.** Stemma draws both its UI and the glyph outlines in SVG, while the data model stays the source of truth. Glyphs draws its canvas natively, so Stemma's rendering design is its own.
- **The agentic layer fits on top of the operations.** The agent calls the same operations the UI does, so every agent edit can be undone, reviewed and shown in the canvas.

## Data model

In Glyphs, an edit never changes a glyph directly. It changes one of the glyph's layers, and every master has its own layer of every glyph. A `.glyphs` file is an OpenStep property list, either one file or a `.glyphspackage` folder with one file per glyph. Format v4 adds gradients, masks, opacity and new stroke fields, and Glyphs 4 still creates v3 files by default.

_Diagram: Glyphs data model · font to node (see the live doc)._

A node is a tuple of x, y and a type code, with an optional attribute dictionary. The format also defines codes for quartic (`u`), Hobby (`h`) and spiral (`r`) curves, and flags for tangent (`t`) and locked (`X`) nodes.

## Bezier editing

In Glyphs, handles belong to a segment, not to a node. Every curve segment has exactly two handles, and node type decides only how the handles on either side of a node are constrained. Good outlines follow a short set of rules, and the editor helps enforce them.

### Node kinds

| Kind | Look | Constraint | How to set it |
|---|---|---|---|
| Corner | Blue square | The two handles move independently and can meet at any angle | Double-click, or Return, to toggle between corner and smooth |
| Smooth | Green circle | The two handles stay on one line (G1 continuity) | Same toggle. Option keeps the outline unchanged |
| Star (super-smooth) | Star between two curves, raindrop between a curve and a line | The node sits at the G2 position, where curvature is equal on both sides | Shift-double-click, or Opt-Shift-Return |
| Off-curve (handle) | Small circle on a gray line | A control point of a cubic segment | Opt-click a line segment to turn it into a curve |

### Gestures that change geometry

| Gesture | Effect |
|---|---|
| Drag a node | Its handles move with it, even when they aren't selected |
| Option-drag a node | Only the node moves. Its handles stay put |
| Ctrl-Opt drag, or Ctrl-Opt with arrow keys | Nudge. Nearby unselected handles adjust in proportion, so curvature is kept |
| Option-drag a handle | The handle keeps its angle and changes only its length |
| Ctrl-Opt drag a handle on a smooth node | The opposite handle mirrors its length and angle |
| Drag a segment | Both nodes and their handles move |
| Option-drag a segment | Handle lengths change and angles are kept, which reshapes the curve's fullness |
| Arrow keys | Move the selection 1 unit, 10 with Shift, 100 with Cmd |
| Tab and Shift-Tab | Select the next or previous point along the path |

### Path operations

| Operation | Shortcut | All-masters variant |
|---|---|---|
| Delete a node and keep the path closed | Delete | Opt-Delete |
| Break the path at a node | Shift-Delete | Opt-Shift-Delete |
| Insert a node at the nearest extremum or inflection | Shift-click with the Draw tool | None |
| Add extremes | Path menu | None |
| Correct path direction (outer paths counterclockwise, counters clockwise) | Cmd-Shift-R | Cmd-Opt-Shift-R |
| Tidy up paths (remove extra and duplicate nodes) | Cmd-Shift-T | Cmd-Opt-Shift-T |
| Align selected points | Cmd-Shift-A | None |
| Make a node the first node, reverse contours | Context menu | None |
| Set handle lengths for even curvature | Fit Curve in the Palette, Option-Ctrl-1 to 8 (Handbook, Palette > Fit Curve, checked 13 December 2026); the Handbook names no balance-handles key | None |
| Fit Curve presets (curve tension) | Ctrl-Opt with 1 to 8 | None |
| Connect two open ends, or close open paths | Context menu | None |
| Cut with the Knife | E | None |

### Rules for good paths

- Each curve stays inside the triangle formed by its two nodes and the point where its handle extensions cross. Crossed handles cause kinks and loops.
- Put nodes at horizontal and vertical extremes, and remove the other intermediate nodes.
- Avoid inflections and zero-length handles, because both interpolate badly.
- Keep the two handles of a segment roughly balanced, about 60 to 70 percent of the way to the crossing point, so the curve doesn't bend unevenly between masters.
- Open paths are dropped at export, and overlaps are removed at export, so they can stay while drawing.
- Glyphs marks problems on the canvas: duplicate nodes show in red, and nodes on a metric line or inside an alignment zone are highlighted.

## Drawing tools and the edit view

The Glyphs edit view is a set of tabs, each showing a line of glyphs in the canvas. It has two modes. Text mode (T) types and spaces glyphs, and edit mode changes the glyph under the cursor. Pressing Escape, double-clicking a glyph or choosing any drawing tool switches to edit mode.

### Drawing tools

| Tool | Key | How it works |
|---|---|---|
| Select | V | Rectangle selection. Option selects nodes only, Shift adds to or removes from the selection. Shift-V switches to the Lasso |
| Draw (pen) | P | A click places a corner node. A drag pulls out handles to make a curve. Option while dragging moves only the outgoing handle, Cmd changes only its length, and Space moves the node. Clicking the first node closes the path |
| Pencil | B | Freehand drawing for a tablet or Apple Pencil. It makes too many nodes, so the Simplify filter in Glyphs 4 cleans them up |
| Primitives | F | Draws rectangles and ellipses (Shift-F switches between them). A single click lets you type the dimensions. Shift constrains the shape, Option draws from the center |
| Knife | E | Cuts paths along a line |
| Rotate and Scale | R, S | Shift snaps to 90-degree steps or scales in proportion. In Glyphs 4 you can also rotate from the bounding box |
| Text | T | Text mode for spacing and kerning |

### Panels around the canvas

- **Info box (Cmd-Shift-I).** Shows the selection's position and size as numbers. You can type into it to move, scale or align, and a lock keeps scaling proportional.
- **Palette (Cmd-Opt-P).** Holds transformations, alignment, Fit Curve and the layer list.
- **Left sidebar (new in Glyphs 4).** Tabs for a mini font overview, the shapes list and interpolation sliders, so you can preview between masters while editing.
- **Layers.** Master layers, background layers for reference outlines, and brace and color layers.
- **Guides and metrics.** Magnetic guides, local and global, snap to metric lines and alignment zones. Nodes sitting on them are highlighted.
- **Path display.** Closed paths show a start arrowhead and open paths show blue end lines. A focused path hides the controls of other paths, and a locked path can't be edited.

### UI model worth keeping

- **Direct manipulation, then numbers.** Every drag has an exact counterpart in the Info box or Palette.
- **Modifier keys change the constraint, not the tool.** Option, Ctrl-Opt and Shift switch between keeping length, keeping angle and keeping curvature in the middle of a drag.
- **Every glyph is shown in context.** You edit a glyph inside a line of text, so spacing and shape are judged together.

## Interpolation and components

Interpolation means a font is drawn only at its masters, and every style between them is computed. That only works when each glyph's outlines match across masters. This one requirement shapes most of how Glyphs edits.

- **Masters and axes.** A new file has one master, Regular. Adding masters such as Thin and Bold along axes like Weight and Width creates a designspace. Instances are points in that designspace, exported as static fonts or as one variable font. Glyphs 4 adds "Add Masters…" built from named particles, and CFF2 variable export.
- **Compatibility.** Every master of a glyph needs the same shapes, in the same order, with the same node count, node types and start points. Commands with an all-masters variant exist so that one edit doesn't break the others.
- **Brace layers.** These are intermediate layers at a designspace coordinate, shown as `{90}`. They fix one glyph's interpolation without adding a master.
- **Bracket layers.** These are alternate layers that swap a glyph's shapes past an axis threshold. The handbook calls this "Switching Shapes".
- **Components.** A glyph can place another glyph by reference, with position, scale and an anchor. Accented letters are built by attaching marks to anchors.
- **Smart components.** Glyphs named `_smart.` or `_part.` have their own glyph axes, such as Width and Height, with layers at each axis's minimum and maximum. Each placement sets its own axis values, and the shape interpolates between those layers. Glyphs 4 renames "smart properties" to "glyph axes" and adds sliders in the sidebar.
- **Corner components.** Open paths in glyphs named `_corner.` are fitted onto a node, usually as serifs or ink traps. They have alignment modes for diagonal stems, `left` and `right` anchors for where they enter and leave the stem, and scale fields.
- **Strokes (Glyphs 4).** Open paths can carry a stroke with pen points that set width, angle and easing, and corners can be rounded dynamically.

## SVG as the rendering surface

Stemma renders everything with SVG: the editor UI and the letter shapes being drawn and edited. The data model stays the source of truth, and SVG is only a view of it that is rebuilt as the model changes. Glyphs draws its canvas natively, so this is where Stemma's design departs from Glyphs.

### Scene structure

| SVG layer, bottom to top | Contents | How it's drawn |
|---|---|---|
| Metrics | Baseline, x-height, cap height, ascender, descender, alignment zones, sidebearings | Lines and tinted bands in font units |
| Background | Background layer and reference outlines | Gray `<path>` |
| Glyph line | The glyphs around the one being edited, in context | `<use>` of one `<symbol>` per glyph |
| Active outline | The layer being edited: fill plus outline | One compound `<path>` of the closed contours, `fill-rule="nonzero"`, like a font rasterizer; strokes per contour |
| Handles | Lines from each node to its handles | Thin lines, `vector-effect="non-scaling-stroke"` |
| Nodes | Corner as a square, smooth as a circle, star as a star, handle as a small circle, plus start arrows | Drawn in a screen-space group so they keep their pixel size at any zoom |
| Selection and guides | Marquee, selected nodes, magnetic guides, measurements | Screen-space group |
| Panels | Info box, palette, sidebar | SVG or HTML in the same document |

### Rules that follow from it

- **One coordinate system.** Glyph geometry lives in font units, y up. One group transform, `scale(1,-1)` plus a baseline offset, maps it to SVG's y-down space, so the model never stores flipped values.
- **Zoom and pan change the viewBox or one root transform.** They don't touch the geometry, so a zoom costs one attribute change.
- **Constant-size controls.** Nodes and handles are placed at `toScreen(x, y)` in an overlay group, so a node is the same number of pixels at every zoom.
- **A drag rewrites one `d` string.** It re-renders only the contour being edited and its handles, not the whole scene.
- **Hit testing in model space.** Find the nearest node, handle or segment by distance in font units, with a tolerance set in screen pixels. Don't rely on SVG pointer events on every small shape, because that gets slow and imprecise with thousands of nodes.
- **Components map onto `<use>`.** A component is a `<use href="#glyph-a">` with a transform, so editing the base glyph updates every use at once. This is the same reference model Glyphs uses.
- **Node types map to the `d` string.** `l` becomes `L`, `c` with two `o` handles becomes `C`, and `q` becomes `Q`. Smooth and star are editor constraints and don't appear in SVG.

Importing SVG files is still useful, but it comes second. It needs the y flip, viewBox to units-per-em scaling, conversion of shapes and arcs to cubics, and winding correction.

## Implications for Stemma

Stemma should build a small, typed set of path operations first. Both the canvas gestures and the agent then call those operations. Bezier editing is the core of that set, so the first build should be the node and segment model plus about 15 operations.

### Recommended build order

1. **Data model.** Font, master, glyph, layer, path and node, mirroring the v4 shapes and node types (`l`, `c`, `o`, smooth flag). Read and write `.glyphs` v3 and v4 through the published JSON Schema.
2. **Operation layer.** Pure functions from one layer state to the next, such as `setNodeType`, `moveNode(keepHandles)`, `moveHandle(keepAngle)`, `nudgeNodes`, `insertNodeAtExtremum`, `addExtremes`, `correctDirection`, `tidyPaths`, `balanceHandles` and `openPathAtNode`. Each takes an `allMasters` flag and an undo record.
3. **Canvas.** Gestures map to the same operations: drag, the modifier keys from the Bezier editing tables, and the Info box as typed input.
4. **Checks.** Compatibility across masters, the triangle rule, missing extremes, inflections and zero handles. These are the same checks Glyphs marks on the canvas.
5. **SVG canvas.** A layered scene that renders the model, with a screen-space overlay for controls and hit testing in model space. Build it together with step 3, because every gesture draws through it.
6. **Agent actions.** Plain-language asks such as "make the bowl of b rounder in all masters" become a plan of operations. The plan runs through the checks and is shown as a diff on the canvas before it is applied.

### Decisions

Kim Granlund decided these on 11 December 2026.

- **Platform:** Stemma is a browser app that can be installed and works offline. Its tools run as JS functions and Web Workers.
- **File format:** UFO is the native format, with a `.stemma` project folder alongside it, similar to Glyphs, for other project properties. .glyphs files come in through import and export.
- **Agent autonomy:** the agent edits directly, with undo. Above the review threshold (settled decision SD3, `docs/INDEX.md`) it proposes changes for you to accept.
- **Curves:** v1 is cubic only. Quadratics are read and preserved, and Hobby curves come later.
- **Order:** smart and corner components come before multiple masters.

## Decisions

- **2026-12-14. This study records what Glyphs does; it decides nothing itself.** Its "Implications for Stemma" became decisions in the docs that act on them (bezier-editor-spec.md, agent-tool-api.md, stemma-project-folder.md), which hold them dated. The section exists so the `decisions` lint check (F5) can tell a study from a doc that lost its decisions.

## Sources

All checked on 11 December 2026.

- [Glyphs news](https://glyphsapp.com/news) and [Glyphs 4: Create. Love the process.](https://glyphsapp.com/news/glyphs-4-create-love-the-process)
- [Glyphs File Format v4](https://github.com/schriftgestalt/GlyphsSDK/blob/Glyphs4/GlyphsFileFormat/GlyphsFileFormatv4.md) and the [format announcement](https://forum.glyphsapp.com/t/glyphs-file-format-documentation-version-4/36742)
- Handbook: [Drawing Paths](https://handbook.glyphsapp.com/drawing-paths/), [Editing Paths](https://handbook.glyphsapp.com/editing-paths/), [Edit View](https://handbook.glyphsapp.com/edit-view/), [Smart Components](https://handbook.glyphsapp.com/components/smart/), [Corner Components](https://handbook.glyphsapp.com/components/corner/), [Interpolation](https://handbook.glyphsapp.com/interpolation/), [Intermediate Layers](https://handbook.glyphsapp.com/intermediate-layers/), [SVG Color Fonts](https://handbook.glyphsapp.com/color-fonts/svg/)
- Tutorials: [Drawing good paths](https://glyphsapp.com/learn/drawing-good-paths/), [Importing from Illustrator](https://glyphsapp.com/learn/importing-from-illustrator)
