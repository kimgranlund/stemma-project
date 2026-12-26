# Stemma Bezier path editor spec

Status: spec.
Purpose: The path editor: node types, the typed operations on nodes, handles and segments, and the SVG view that draws the model.

> Exported from the live design doc: https://claude.ai/artifact/1c6GzSCCxvzPB7x8k9L4Ss

2026-12-11 · Kim Granlund

## Overview

The path editor is one model, one set of typed operations, and one SVG view. A person's drag and the agent's command call the same operation, and the SVG canvas only ever draws the model. Stemma is a browser app: operations are plain JavaScript functions that compose, and heavy work runs in Web Workers. This spec covers node types, handle behavior, curve continuity, selection, modifier gestures, path operations and SVG rendering. It builds on the Glyphs study for Stemma and follows Glyphs' editing grammar where that grammar is proven.

In scope: cubic Bezier contours on one layer, editing across all masters, and the SVG canvas. Out of scope for this spec: components, smart and corner components, strokes, spacing and kerning, and file I/O beyond what the model needs.

Principles:

- **The model is the source of truth.** SVG is rebuilt from it and never read back.
- **Every gesture is a named operation.** Each operation is a pure function from one layer state to the next, with an undo record and an `allMasters` flag.
- **Modifiers change the constraint, not the tool.** Holding a key mid-drag switches between keeping position, length, angle or curvature.
- **Compatibility is never broken silently.** An edit that would change node count, order or types in one master either runs in all masters or warns before it lands.
- **Direct manipulation has a numeric twin.** Every drag result can also be typed into the Info panel or sent as an agent command.

## Runtime architecture

Stemma runs in the browser, and every tool is runtime code built from one library of pure functions. The canvas, the agent and the Web Workers import the same ES modules, so an operation behaves the same wherever it runs.

- **Operations are functions over plain data.** Each has the signature `(layer, args) => { layer, undo, warnings }`. Layers are JSON-shaped objects with no classes or DOM references, so they can be structured-cloned to a worker and back.
- **Operations compose.** `pipe(layer, steps)` runs a list of operations as one, and its undo records merge into one. An agent proposal is a pipe. A modifier key is a wrapper such as `withConstraint(moveHandle, { keepAngle: true })`.
- **All masters is a lift, not a variant.** `forAllMasters(op)` turns a layer operation into a glyph operation by running it on each master's layer, then runs the compatibility check once.
- **Tools are thin.** A tool (Select, Draw, Knife) only maps pointer and key events to operation calls. It holds drag state but never edits geometry itself.

| Work | Runs on | Why |
|---|---|---|
| Font model, stable ids, proposals, history, hit testing, SVG render | Main thread | The model has one owner, and input must land in the same frame, under 4 ms |
| L0 operations on the glyph in view, including all-masters runs and `deleteNodes` refits | Main thread | A few layers of one glyph fit well inside a frame |
| Font-wide find, measure and check | Worker pool | Can exceed a frame and must not block input |
| The ink outline (path union) and treatments across many glyphs | Worker pool | Heavy geometry that would drop frames |
| Agent scripts (code mode) | One fresh worker per run | Isolation: no DOM, no network, a time and memory limit |
| Reading and writing `.glyphs`, UFO and designspace files | Worker | Parsing a large font takes seconds |

Worker protocol:

- **Workers never return a model.** A worker gets a snapshot of the glyphs in scope as typed arrays of coordinates plus their ids, sent as transferables. It sends back L0 steps keyed by id, plus measurements and warnings. The model on the main thread is the only one that changes.
- **A step is a record.** A step is `{ op, args }`, where `op` is an operation name from the shared registry. Applying a step means calling that operation function, so a worker's output, a gesture log and an agent plan are the same data.
- **Steps become a proposal.** The main thread wraps returned steps in a proposal with a base revision. If the person edits a glyph while it is open, the proposal rebases by stable id or marks that glyph stale.
- **One registry.** Each operation is declared once: a JS function, a JSON Schema for its arguments and its effect hints. The canvas, the agent's tool list and the CLI are all built from it.
- **Pool size.** `navigator.hardwareConcurrency - 1` workers, at most 4.
- **Input.** Pointer Events with pointer capture, so mouse, pen and touch share one code path.

## Path data model

A layer holds an ordered list of paths, and a path is an ordered, cyclic list of points. Points come in two kinds: on-curve nodes and off-curve handles. Segments are derived from the point list, never stored.

```
Path    { id, closed: boolean, points: Point[] }        // ordered, cyclic if closed
Point   { id, x, y, kind: 'node' | 'handle',
          nodeType?: 'corner' | 'smooth' | 'tangent' | 'g2',   // nodes only
          name?, tags?: AnatomyTag[] }
Segment (derived) { type: 'line' | 'cubic' | 'quadratic', from, handles, to }
```

- **Names.** Class, property and enum names are the concept ids in the Stemma lexicon: `kind` is node or handle, and `nodeType` is the controlled vocabulary corner, smooth, tangent, g2.
- **Units.** Coordinates are font units, y up, stored as numbers. Rounding to the grid is a setting applied on commit, not on every drag frame, and it rounds only what the edit moved: a new point, or a point that moved by a fraction of the grid, snaps; a point that did not move, or moved by whole grid steps, keeps its coordinates, so an imported off-grid outline is never reshaped by an edit elsewhere in it.
- **Segments.** A segment is derived from the point list. A node with no handles before it ends a line segment; a node with exactly two handles before it ends a cubic segment. Handles belong to the segment, not to a node, matching Glyphs.
- **Closed paths.** The point list wraps: the segment ending at point 0 starts at the last node. The first node is the start node and carries the start arrow.
- **Open paths.** The first and last points must be nodes. Open paths are kept while drawing and dropped at export.
- **Direction.** Outer contours run counterclockwise and counter contours clockwise, computed from the exact signed area of the curves (Green's theorem). A closed path with no area has no direction and is reported, not guessed. Direction is checked, not enforced, during editing.
- **Stable ids.** Every point has an id that survives edits, so selection, undo, agent references and cross-master matching all point at the same thing. The tool API writes them as paths such as `a/Bold/p2/n14`, and `a/*/p2/n14` for the same point in every master.
- **Masters.** Each master has its own layer for a glyph. Point _i_ of path _j_ in one master corresponds to point _i_ of path _j_ in every other master. That index match is what compatibility means.
- **Format mapping.** In `.glyphs`, a node ending a line maps to code `l`, a node ending a cubic to `c` and a handle to `o`; smooth adds `s`, and tangent adds `t` in format 4 (format 3 has only `s`, so tangent is written as smooth there). g2 is written as smooth and kept in the node's attributes. In a UFO glif, the same points are `type="line"`, `"curve"` and `"offcurve"`, and smooth, tangent and g2 nodes carry `smooth="yes"`, and tangent and g2, which that flag cannot tell apart, are kept in the glyph lib under `com.stemma.nodeTypes`. Quadratic (`q`, glif `qcurve`) is read and preserved but not editable in v1.

## Node types

Node type is a constraint on the handles either side of a node, not a property of the curve. Stemma has four on-curve types and one off-curve type.

| Type | Model | Constraint | Glyph on canvas | Set it by |
|---|---|---|---|---|
| Corner | `nodeType: 'corner'` | Handles move independently, any angle | Square | Double-click or Return toggles corner and smooth |
| Smooth | `nodeType: 'smooth'` | Both handles stay collinear through the node (G1) | Circle | Same toggle; Option keeps the outline unchanged |
| Tangent | `nodeType: 'tangent'` | Smooth where one side is a line: the handle stays on the line's extension | Circle, half-filled | Set automatically when a smooth node joins a line and a curve |
| Super-smooth | `nodeType: 'g2'` | Node slides along its tangent so curvature matches on both sides | Star (curve to curve), raindrop (curve to line) | Shift-double-click, or Opt-Shift-Return |
| Handle | `kind: 'handle'` | Control point of a cubic segment | Small circle on a gray line | Opt-click a line segment to make it a curve |

Rules:

- Toggling corner to smooth snaps both handles onto their mean angle, weighted by length. With Option held, the node keeps its handles and is marked smooth only if they are already within 0.5 degrees of collinear.
- A smooth node with zero-length handles on both sides is allowed but flagged by the checks.
- Converting a line segment to a curve inserts two handles at one third and two thirds along the line, so the shape does not change.
- Retracting a handle (dragging it onto its node, or Delete with only handles selected; Cmd-Delete in a mixed selection) turns a curve segment into a line only when both of its handles are retracted. This is the retract operation.

## Handle behavior

A handle drag always solves for the dragged handle first, then applies the node's constraint to the opposite handle. The opposite handle never changes length unless a mirror mode asks for it.

| Situation | Dragged handle | Opposite handle |
|---|---|---|
| Corner node | Moves freely | Unchanged |
| Smooth node | Moves freely | Rotates to stay collinear, keeps its own length |
| Tangent node | Slides along the line's extension only | The line, unchanged |
| G2 node | Moves freely | Rotates to stay collinear; on release the node slides along the tangent to the G2 position |
| Option held | Keeps its angle, changes only length | Unchanged |
| Ctrl-Opt held (smooth) | Moves freely | Mirrors length and angle |
| Shift held | Snaps to 0, 45 or 90 degrees from its node | Follows the node constraint |

Other rules:

- **Moving a node carries its handles.** Both adjacent handles move with the node by the same delta, selected or not. Option-drag moves the node alone.
- **Selected handles move as points.** If a node and one of its handles are both selected, the handle moves by the same delta as the node, once.
- **Pulling a handle out of a node.** Option-drag from a node with a retracted handle pulls a new handle out of it on the segment side the pointer moves toward. This is the pullOut operation.
- **Length lock.** The Info panel can lock a handle's length or angle; locked values hold during drags and nudges.
- **Handle triangle.** While dragging, the canvas draws the triangle formed by the segment's two nodes and the point where its handle extensions cross. A handle that leaves the triangle turns the warning colour.

## Curve continuity

Stemma guarantees G0 everywhere, G1 at smooth and tangent nodes, and G2 at super-smooth nodes. Continuity is enforced by the operations, not by the renderer, so the stored geometry is always correct.

| Level | Meaning | Where it holds | How it is kept |
|---|---|---|---|
| G0 | Segments meet | Every node | Structural: segments share their node |
| G1 | Tangent direction matches | Smooth and tangent nodes | Opposite handle rotates to stay collinear |
| G2 | Curvature matches | Super-smooth nodes | Node slides along its tangent after each edit |

Curvature at the start of a cubic segment, with d1 = P1 − P0 and d2 = P2 − P1:

```latex
\kappa(0) = \frac{2}{3} \cdot \frac{\lvert d_1 \times d_2 \rvert}{\lvert d_1 \rvert^{3}}
```

To place a G2 node, Stemma solves for the position on the line between its two handles where the curvatures of both segments are equal. This is a one-variable root find, done with bisection to 0.01 units.

**Handle balance (Tunni).** For each curve segment, the Tunni point is where the two handle extensions cross. Each handle's tension is its length divided by the distance from its node to that point. The checks flag tensions outside 0.55 to 0.75 and segments whose two tensions differ by more than 0.15, because uneven tension interpolates badly. Dragging the Tunni line (the line between the two handle tips) changes both tensions together; Option-drag on it equalises them. Balance handles (⌘K) sets both to their mean without moving the nodes.

## Selection model

A selection is a set of point ids on one layer. Segments and paths are never selected as objects: selecting a segment selects its two nodes, and selecting a path selects all its points. This keeps every operation working on one kind of input.

| Action | Result |
|---|---|
| Click a node or handle | Selects that point only |
| Click a segment | Selects its two end nodes (handles follow them when moved) |
| Double-click a segment | Selects the whole path |
| Drag on empty canvas | Rectangle marquee; selects every point inside |
| Option-marquee | Selects on-curve nodes only |
| Shift-V, then drag | Lasso marquee (not built yet; see Keyboard shortcuts) |
| Shift-click or Shift-marquee | Toggles points in or out of the selection |
| Tab, Shift-Tab | Moves the selection to the next or previous point (node or handle) along the path |
| Cmd-A, Cmd-C, Cmd-V | Select all points on the layer, copy and paste, with any tool in hand; whose they are after a press on text is in screen-layout.md (2026-12-22) |
| Escape | Clears the selection |

Rules:

- **Hit priority.** When several targets are within the hit radius, the order is: selected point, on-curve node, handle, segment, path fill. Ties go to the nearest in model space.
- **Hit radius.** 6 screen pixels for points and 4 for segments, converted to font units at the current zoom.
- **Hidden handles.** Handles of unselected nodes outside the focused path are drawn faint and can't be hit, which stops accidental grabs in dense glyphs.
- **Selection survives edits.** Ids are stable, so a selection stays valid across undo, redo and agent operations. Points an operation deletes drop out of the selection.
- **Agent selection.** The agent can read and set the selection by point id. An agent-set selection is drawn in its own colour until the person touches the canvas.

## Modifier gestures

Every gesture below maps to one operation, named in the last column. Modifiers are read on every pointer move, so pressing or releasing one mid-drag switches the constraint without restarting the drag. Mac keys are listed; on Windows and Linux, Cmd is Ctrl and Ctrl-Opt is Ctrl-Alt. Shortcuts the browser keeps for itself, such as Cmd-W, Cmd-T and Cmd-N, are never bound.

| Gesture | Effect | Operation |
|---|---|---|
| Drag a node | Node and its handles move | `moveNodes({ keepHandles: true })` |
| Option-drag a node | Node moves, handles stay put | `moveNodes({ keepHandles: false })` |
| Ctrl-Opt drag a node | Nearby unselected handles scale in proportion, keeping curvature | `moveNodes({ preserveCurvature: true })` |
| Drag a handle | Per the handle behavior table | `moveHandle()` |
| Option-drag a handle | Length changes, angle kept | `moveHandle({ keepAngle: true })` |
| Ctrl-Opt drag a handle on a smooth node | Opposite handle mirrors | `moveHandle({ mirror: true })` |
| Drag a segment | Both nodes and their handles move | `moveNodes()` on the segment's nodes |
| Option-drag a curve segment | Handle lengths change, angles kept (fullness) | `reshapeSegment({ keepAngles: true })` |
| Option-click a line segment | Line becomes a curve | `lineToCurve()` |
| Shift during any drag | Constrains to 0, 45 or 90 degrees | modifier on the active operation |
| Double-click a node | Toggle corner and smooth | `setNodeType()` |
| Shift-double-click a node | Make super-smooth (G2) | `setNodeType({ g2: true })` |
| Arrow keys | Nudge 1 unit; Shift 10; Cmd 100 | `nudgeNodes(dx, dy)` |
| Ctrl-Opt arrow keys | Nudge, keeping curvature | `nudgeNodes(dx, dy, { preserveCurvature: true })` |
| Space during a drag | Pans the canvas without ending the drag | view only |

A drag commits one undo step on release. Frames during the drag are previews: they update the model in a transient state and re-render, but nothing reaches the undo stack or other masters until release. Escape during a drag cancels it and restores the start state.

With the Pen (P): click places a corner node; drag pulls out a smooth node's handles; Option while dragging moves only the outgoing handle and makes the node a corner; Cmd changes only its length at the same angle; Space pressed during the drag moves the node with its handles (Space held before the press pans); clicking the first node closes the path.

## Path operations

v1 ships 22 operations, the path, node, handle and segment namespaces of the agent tool API. Each is a pure function `(layerState, args) -> { layerState, undo, warnings }`. The compatibility column says what happens when other masters exist.

| Operation | Shortcut | Changes structure? | Across masters |
|---|---|---|---|
| `insertNode(segment, at)` | Option-click a segment with Draw | Yes | Runs in all masters at the matching t; at defaults to the arc-length midpoint |
| `insertNodeAtExtremum(segment)` | Shift-click with Draw | Yes | Runs in all masters, at one extremum decided from every master (#503); warns if it is missing in one |
| `deleteNodes(ids)` (keeps path closed, refits the curve) | Delete | Yes | Opt-Delete runs in all masters |
| `openPathAtNode(id)` | Shift-Delete | Yes | Opt-Shift-Delete runs in all masters |
| `split(segment, at)` (insert a node and break the path there) | Knife click on one segment | Yes | Runs in all masters at the matching t |
| `connectEnds(a, b)` / `closePath(path)` | Context menu | Yes | Runs in all masters |
| `setStartNode(id)` | Context menu | Yes (order) | Runs in all masters |
| `reversePath(path)` | Context menu | Yes (order) | Runs in all masters |
| `correctDirection(layer)` | Cmd-Shift-R | Yes (order) | Cmd-Opt-Shift-R runs in all masters |
| `addExtremes(paths)` | Path menu | Yes | Runs in all masters, splits decided from every master (#483) |
| `tidyPaths(paths)` (remove duplicate and redundant nodes) | Cmd-Shift-T | Yes | Cmd-Opt-Shift-T runs in all masters |
| `setNodeType(ids, type)` | Double-click, Return | Yes (types) | Runs in all masters |
| `lineToCurve(segment)` / `curveToLine(segment)` | Option-click / retract both handles | Yes | Runs in all masters |
| `deleteHandles(ids)` | Drag a handle onto its node, Delete with only handles selected, Cmd-Delete | Yes, once both handles of a segment are retracted | Runs in all masters |
| `addHandle(id, side)` | Option-drag from a node with no handle | Yes | Runs in all masters |
| `addPath(points)` | Draw, Primitives | Yes | Warns; this master only unless drawn in all |
| `deletePath(path)` | Select the path, Delete | Yes | Runs in all masters |
| `transform(ids, matrix)` (move, scale, rotate, skew) | Rotate, Scale tools, Info panel | No | This master only, or all with a flag |
| `moveNodes`, `moveHandle`, `nudgeNodes`, `reshapeSegment` | Drag, arrow keys | No | This master only |
| `alignPoints(ids, axis)` | Cmd-Shift-A | No | This master only |
| `balanceHandles(segments)` | ⌘K "Balance handles" | No | This master only, or all with a flag |
| `cut(line)` | Knife (E) drag | Yes | Warns; this master only |

Rules:

- **Structural edits are all-masters by default when masters exist.** An operation that changes node count, order or types runs in every master unless the person picks "this master only", which then shows an incompatibility badge on the glyph.
- **Geometry edits stay local.** Moves never propagate between masters.
- **Delete refits.** Deleting a node between two curves fits one cubic through the removed span by least squares on 32 samples, so the shape changes as little as possible.
- **Overlap removal and boolean ops** (union, subtract, intersect) are export-time and explicit-command operations, not live ones. They are planned for v2 and always warn because they break compatibility.
- **Every operation returns warnings** from the checks: triangle rule, missing extremes, inflections, zero-length handles, open paths and incompatibility.

## SVG rendering

One SVG document draws the whole editor: glyph outlines, controls and overlays. The model is rendered into it on every change and SVG is never read back. Pointer input goes to a hit tester that works in model space, which calls an operation, which produces a new model, which is rendered.

_Diagram: editor pipeline · input to SVG (see the live doc)._

The agent's proposal is rendered as a preview first and only becomes an operation on accept.

| Render layer, bottom to top | Space | Contents | Elements |
|---|---|---|---|
| `#metrics` | Font units | Baseline, x-height, cap height, ascender, descender, alignment zones, sidebearings | `<line>`, tinted `<rect>` |
| `#background` | Font units | Background layer, reference outlines | Gray `<path>` |
| `#context` | Font units | Neighbouring glyphs in the line | `<use>` of one `<symbol>` per glyph |
| `#outline` | Font units | The active layer: fill and stroke | One compound `<path>` of every closed contour for the fill, `fill-rule="nonzero"`; one stroke `<path>` per contour |
| `#handles` | Screen | Node-to-handle lines, Tunni lines, handle triangles | `<line>` |
| `#nodes` | Screen | Node glyphs by type, start arrows, open-path end bars | `<rect>`, `<circle>`, `<path>` |
| `#selection` | Screen | Selected points, marquee, lasso, guides, measurements, warnings | Mixed |
| `#agent` | Screen | Agent proposals: ghost outline and diff markers | `<path>` with dashed stroke |

**Coordinates.** Font-unit layers sit in one group with `transform="matrix(z, 0, 0, -z, tx, ty)"`, which flips y and applies zoom and pan. Screen layers are plain pixels, and each control is placed at `toScreen(x, y)`. A node is therefore 7 px at every zoom, and outline strokes use `vector-effect="non-scaling-stroke"` for a 1 px line.

**Path strings.** Each contour becomes one `d` string: `M` at the start node, `L` for a line node, `C` with the two preceding off-curves for a curve node, and `Z` if closed. Numbers are written with up to two decimals. Smooth and G2 are editor constraints and leave no trace in SVG.

**Update cost.** Zoom and pan change one transform attribute and re-place the screen layers. A drag rewrites the `d` of the contours it touches and the controls of their points, nothing else. Rendering runs on the main thread once per animation frame, coalescing pointer events, with a budget of 4 ms per frame for a 500-node glyph. The budget covers the whole frame: the operation the pointer move runs (a drag previews `moveNodes` from the drag's start state on every move) plus the render. So operations that run per frame must stay linear in the size of the layer, and the renderer skips points, handle lines and contours that did not change since the last frame. In the prototype, a drag of 20 nodes of a 500-node glyph takes about 0.4 ms in `moveNodes` and about 3 ms for the whole frame, and `scripts/browser-smoke.cjs` checks it with a real mouse drag.

**Hit testing.** Controls set `pointer-events="none"`; one transparent rect over the canvas receives all input. The hit tester converts the pointer to font units and searches the active layer: points by distance, segments by nearest point on the curve (Newton iteration from 8 samples). A spatial grid keeps this under 1 ms for 5,000 points.

**Theming.** Colours come from CSS custom properties on the root SVG, so light, dark and high-contrast themes need no re-render. Node shapes differ by type as well as colour, so type is readable without colour. Selection on the canvas (selected points, the marquee, the handle triangle) has its own `--selection` colour, separate from the UI's `--accent`, so each theme can tune it against the canvas without changing buttons.

## Agent interface

The agent edits through the same operations as the canvas, addressed by point id, and its edits arrive as a proposal the person accepts or rejects. Nothing the agent does bypasses the checks or the undo stack. The full tool set, selectors and proposal rules are in the Stemma agent tool API; this section shows only how path editing appears in it.

```
// Read: what exists and what matches
context()                                         // font, glyph, master, selection, open proposals
find('a / all >> handle[tension<0.55]')           // -> $slack, count, per-glyph breakdown
inspect($slack)

// Write: steps become a proposal, never a direct edit
edit([
  { op: 'balanceHandles', args: { segments: ['b/*/p1/s3', 'b/*/p1/s7'] } },
  { op: 'moveNodes', args: { ids: ['b/Bold/p1/n12'], dx: 0, dy: 8, keepHandles: true } }
], { why: 'Rounder bowl: even out tension and raise the top by 8 units' })
                                                  // -> $p1, summary, warnings

// Decide
commit($p1)                                       // whole, or { glyphs, masters } for part
commit($p1, { reject: true })
```

- **Preview.** A proposal renders into `#agent` as a dashed ghost outline over the current one, with moved points marked. The person can scrub between before and after.
- **One undo step.** An accepted proposal is one undo step, labelled with its `why`.
- **Warnings block nothing but are shown.** A proposal that breaks compatibility or adds a check warning lists it before accept.
- **Same names everywhere.** Operation names and arguments in the agent API are the ones in the Path operations and Modifier gestures tables, so a gesture log can be replayed as agent steps and the other way round. Only correctDirection and setStartNode may skip the accept click, and only when the person turns that on.

## Keyboard shortcuts

Every key the canvas answers to, compared with Glyphs. The keys are read in one pure table, `src/canvas/keymap.js` (`canvasKey`), tested in `test/keymap.test.js`; the tool letters are read in `src/app.js`. A key that edits the outline works only with Letter, Line or Masters on screen, in either half of a split (Decisions, 23 December 2026). Mac keys are listed; off the Mac, Cmd is Ctrl and Option is Alt. A shortcut with Option is matched by key code, because on a Mac Option changes the character (Option-P types "π").

**Source.** The Glyphs Handbook, [single-page edition](https://handbook.glyphsapp.com/en/single-page/), read in full on 13 December 2026. It covers Glyphs 4 (its example version string is 4.0) and keeps some Glyphs 3 wording. The Glyphs column names the Handbook section each key comes from. The first pass on 12 December 2026 worked from the stemma-prototype registry's read of the same page, because the site was blocked then; every key it left unverified is settled below.

| Keys | Stemma | Glyphs ([Handbook](https://handbook.glyphsapp.com/en/single-page/), section) | Verdict |
|---|---|---|---|
| V, P, L | Select, Pen, Measure tools | Select V, Draw P, Measurement L (Selecting Nodes and Paths, Draw Tool, Measurement Tool) | Match |
| Shift-V | **New:** the Lasso; Shift-V again goes back to Select. A drag on empty canvas draws a free-form outline and selects the points inside it (Shift adds, Option takes nodes only, as with the rectangle); everything else is the Select tool | Lasso; "press Shift-V until the Lasso tool icon is shown" (Free-form Selections) | Added (13 December) |
| H; Space | **New:** the Hand tool, a drag moves the view; Space held pans with any tool | Hand tool H; Space held switches to it (Panning) | Added (13 December); Space matched before |
| Z | **New:** the Zoom tool: a click zooms in by 2, Option-click out, a drag fills the view with its rectangle | The same (Zooming) | Added (13 December) |
| Cmd-Plus, Cmd-Minus | **New:** zoom in and out by 2 about the middle of the half | View > Zoom In, Zoom Out (Zooming) | Added (13 December) |
| Cmd-0; Cmd-Option-0 | **New:** fit the scene in the half; one font unit to one CSS pixel | Zoom to Active Layer "will maximize the area between ascender and descender"; Zoom to Actual Size, one unit to one display point (Zooming) | Added (13 December). Cmd-0 fits the scene's own box, which for one glyph runs from descender to ascender. Cmd-0 is no longer free for a tenth master; Glyphs gives masters Cmd-1 to Cmd-9 only |
| Option or Cmd with the scroll wheel; Shift with it | **New:** Option zooms, as Cmd and a trackpad pinch already did; Shift scrolls sideways | Option-scroll zooms (Zooming); Shift-scroll scrolls horizontally (Panning) | Added (13 December) |
| Cmd-Option-Shift-I | **New:** invert the selection: every point and anchor that was not selected | Edit > Invert Selection (Selecting Nodes and Paths) | Added (13 December) |
| Option-Ctrl-1 to 8 | **New:** Fit Curve: the curves with a handle or both nodes selected get both handles set to 20%, 31.4% … 100% of the way to where the handle lines cross (`setTension`), one undo step, in the master in view | The eight Fit Curve buttons, "intervals of even lengths" from the left field to the right; "always works on both handles of a segment, even if only one is selected" (Palette, Fit Curve) | Added (13 December). The 20% and 100% ends come from the Handbook figure's caption, "Fit Curve from 20 % to 100 %"; Glyphs keeps the ends per font (the Fit Curve Panel Settings parameter), and Stemma has no field for them yet |
| Arrow keys | Nudge 1, Shift 10, Cmd 100, nodes or handles | The same for nodes and for handles (Moving Selected Nodes and Paths) | Match |
| Ctrl-Option arrows | Nudge keeping curvature | Control and Option nudge, adjusting the unselected handles (same section) | Match |
| Tab, Shift-Tab | **Changed:** next or previous point on the path, handles included | "the following point on the path"; the Handbook's point means node or handle (Selecting Nodes and Paths, Node and Handle terms) | Fixed: Stemma stepped through nodes only |
| Cmd-Option-A | **New:** deselect all | Edit > Deselect All (Selecting Nodes and Paths) | Added |
| Cmd-A, Cmd-C, Cmd-V | Select all, copy, paste | The same (Selecting, Duplicating Paths, Anchors) | Match |
| Return; Option-Shift-Return | Toggle smooth and corner; super-smooth | The same (Converting Nodes and Segments) | Match; Glyphs' Option-Return (convert keeping the outline) is not built |
| Delete; Shift-Delete | Delete nodes, path stays closed; break the path at one node | The same; Option does either in all masters (Deleting Nodes) | Match; Option changes nothing, structural edits always run in every master. Shift-Delete on selected segments (delete only them) is not built |
| Delete with handles selected | Retracts them | "deleting one or both of its handles" turns a curve into a line (Converting Nodes and Segments) | Match (since 12 December) |
| Cmd-1 to Cmd-9 | Show master 1 to 9 | The same (Previewing Masters) | Match |
| Pen: Option, Cmd, Space while dragging | Only the next handle; only its length; moves the node | The same (Draw Tool) | Match |
| Cmd-Shift-R, Cmd-Option-Shift-R | Correct Path Direction | The same; Option for all masters (Controlling Path Direction) | Match |
| Cmd-Shift-T, Cmd-Option-Shift-T | Tidy Up Paths | The same; Option for all masters (Converting Nodes and Segments) | Match; the Option one is the browser fallback (below) |
| Cmd-Shift-O, Cmd-Option-Shift-O | Union of the selected paths, in every master, proposed | Path > Remove Overlap, Option for all masters (Batch Commands, Remove Overlap) | Match; the canvas union always proposes it and always runs it in every master (a typed `edit removeOverlap` by the person applies directly) |
| ⌘K "Union in this master only" | **Moved:** the union in the master in view only (#76), formerly Cmd-Option-Shift-O | No one-master Remove Overlap key | Stemma's own; moved so the Glyphs key means what it does in Glyphs (Kim, 13 December 2026) |
| Cmd-Option-P | **Freed:** nothing yet; balance handles is now ⌘K "Balance handles" | Window > Palette (Palette) | Left for a palette, as in Glyphs (Kim, 13 December 2026) |
| Escape | Clear the selection; cancel a drag; leave treatment editing | Switches between typing text and editing the glyph (Entering Text) | Differs by design: the canvas has no text mode yet |
| Option-J; J | Split or rejoin a corner; treatment editing | Open Corner and Reconnect Nodes are context-menu commands (Cutting Paths) | Stemma's own |
| Cmd-Z, Cmd-Shift-Z | Undo, redo | Glyphs keeps an undo history per glyph (Glyph-Specific Undo History); the Handbook names no key, these are the standard macOS ones | Standard |
| Not bound | | Cmd-Space and Cmd-Option-Space, the Zoom tool held (Zooming) | Left out: macOS gives Cmd-Space to Spotlight, as the Handbook warns, so a page rarely sees it; Z and the zoom keys cover it. Also not built: Option-Return (convert keeping the outline), Shift-Delete on segments, the plus and minus Fit Curve buttons |

**Keys the browser keeps.** In a normal Chrome tab a page never sees Cmd-Shift-T (reopen closed tab), Cmd-T, Cmd-N, Cmd-W, Cmd-Shift-N, Cmd-Shift-W, Ctrl-Tab and on a Mac Cmd-Option-Left and Right (next and previous tab); in an installed app window none are kept (Chromium `kReservedCommandIds` in [accelerator_table.cc](https://github.com/chromium/chromium/blob/f99eef41713bd177077c5722b3f8e7764c76b716/chrome/browser/ui/accelerator_table.cc), `IsReservedCommandOrKey` in [browser_command_controller.cc](https://github.com/chromium/chromium/blob/f99eef41713bd177077c5722b3f8e7764c76b716/chrome/browser/ui/browser_command_controller.cc), Mac tab keys in [global_keyboard_shortcuts_mac.mm](https://github.com/chromium/chromium/blob/f99eef41713bd177077c5722b3f8e7764c76b716/chrome/browser/global_keyboard_shortcuts_mac.mm); read 12 December 2026). Firefox keeps Cmd-N, Cmd-T, Cmd-W and Cmd-Shift-W but not Cmd-Shift-T or Cmd-1 to Cmd-9 (`reserved="true"` in [browser-sets.inc](https://github.com/mozilla-firefox/firefox/blob/935724ec422abe78319df96b43da22a28b2f6b7d/browser/base/content/browser-sets.inc), read 12 December 2026). Safari was not checked. So:

- **Tidy Up Paths** in a Chrome tab: use Cmd-Option-Shift-T, Glyphs' own all-masters spelling, which is what Stemma does anyway. Cmd-Shift-T works in the installed app and in Firefox.
- **Cmd-1 to Cmd-9** are tab keys in Chrome and Firefox but not reserved, so the canvas takes them while it has focus and leaves them to the browser when a text field has it.
- **Cmd-Option arrows** on a Mac are left to Chrome's tab switching and do nothing on the canvas; Glyphs gives them no meaning in the sources either.
- Cmd-Shift-R (Correct Path Direction) is a hard reload in Chrome and Firefox; neither reserves it, so the canvas takes it.

## WebAssembly path booleans, benchmarked

Run on 16 December 2026 for the second half of the path-booleans decision (Decisions, 11 December 2026). This is a measurement for Kim to decide on, not a decision: nothing is adopted, and every package below would be a new dependency.

**Workload.** `node scripts/bench-ink-outline.mjs`: the union of every layer's closed paths, 200 glyphs in 2 masters (400 layers, 5,200 source nodes, 2,822 junctions). One full pass warms up, then 7 timed passes; each backend ran twice, and both medians are given. Node 22.23.5 in a 4-core cloud container; not measured in a browser (V8 there too, but WebAssembly start-up and memory differ in a page or worker).

**Fair on the contract, not just the operation.** A WebAssembly library returns bare contours. The contract in `src/pathops/index.js` also needs each output node mapped to its source node or to the two segments that cross there, the JS backend's ids (so they match across masters), exact curves and an unchanged outline when nothing overlaps. `scripts/bench-backends/recover.mjs` rebuilds all of that from the geometry (splitting lines Skia joined, re-orienting contours by nesting, refining Skia's float32 crossings on the source curves, rebuilding each run from its source curve), and its time is counted. `scripts/bench-backends/contract.mjs` runs `test/pathops.test.js` on an adapter; `--compare` checks every layer against the JS result: the area of their xor and their signed area for the shape, and, where the ids agree, every point's place, because the JS xor folds outlines closer than about 0.01 to 0.02 units into one and reads no gap there. Its negative controls (a moved path, reversed contours, every point nudged 0.005 units, renamed ids) are in `test/benchInkOutline.test.js`.

| Backend (npm, checked 16 December 2026) | Pass, median of 7 (run 1, run 2) | Operation / marshalling / recovery per pass (run 1; run 2) | Per layer p95 (run 1, run 2); max | Contract tests | Geometry vs JS | Size, start-up |
|---|---|---|---|---|---|---|
| Pure JS, `src/pathops/js` | 111, 95 ms | all in JS | 0.74, 0.59 ms; 5.5, 3.5 ms | 10 of 10 | itself | none |
| `pathkit-wasm` 1.0.0 (Skia PathOps, BSD-3-Clause, last release February 2022) | 92, 87 ms | 19 / 9 / 62; 19 / 9 / 56 ms | 0.42, 0.39 ms; 4.4, 6.9 ms | 9 of 10 | 400 of 400 layers; points within 7e-9 units; same ids (*) | 317 KB .wasm + 33 KB, 5 ms |
| `canvaskit-wasm` 0.42.0 (all of Skia, BSD-3-Clause, August 2026) | 81, 92 ms | 16 / 9 / 57; 17 / 10 / 65 ms | 0.37, 0.44 ms; 6.0, 5.1 ms | 9 of 10 | 400 of 400 layers; points within 7e-9 units; same ids (*) | 7.1 MB .wasm + 118 KB, 40 ms |
| `clipper2-wasm` 0.4.0 (polygons, BSL-1.0): speed floor only | 119, 136 ms | 7 / 20 / 93; 8 / 23 / 103 ms (recovery here is the refit) | 0.70, 0.83 ms; 6.0, 8.0 ms | 3 of 10 | 100 of 400 layers; mean gap up to 0.21 units | 209 KB + 53 KB, 7 ms |

(*) Same ids and order, except where each loop starts in the 150 of 900 output paths that are made of junctions alone: such a loop has no source start node, and the two backends trace it from a different junction. The one contract test both Skia builds fail checks that the default backend is named `js`, so it fails for any other backend by design. Clipper2 flattens curves and refits them, so it cannot keep curves exact or map nodes back; it is listed only to show that a polygon clipper's own operation (7 ms) is not where the time goes.

**What the numbers say.**

- Skia's operation alone is 5 to 6 times faster than the whole JS pass (16 to 19 ms against about 100 ms). Meeting the contract costs most of that back: the whole pass is 1.0 to 1.4 times faster across the runs in the table, within the spread between two runs of the same backend (95 and 111 ms for JS). Recovery is plain JS and not tuned; with recovery free, the floor is marshalling plus operation, about 27 ms, 3.5 times faster.
- The JS pass already costs 0.24 to 0.28 ms per layer, about a sixteenth of the 4 ms frame budget, and runs in a worker for font-wide work. The worst single layer (3.5 to 8 ms) moves between runs of the same backend, which suggests pauses such as garbage collection rather than one hard glyph; that was not checked further.
- `pathkit-wasm` has had no release since February 2022; `canvaskit-wasm` is maintained but 22 times larger, for a library whose only part used here is PathOps.
- Curve fitting was not compared: nothing outside `src/pathops/` calls `pathOps.fit` yet, and the ink-outline pass does not fit.

**Recommendation.** Keep the pure-JS backend and add no WebAssembly dependency now. Look again when a real font's ink-outline pass costs more than 2 ms per layer at p95, or a font-wide pass in the worker more than a second; then the candidate is Skia PathOps with a tuned recovery layer, measured in the browser. To reproduce: install the packages in a folder outside the repo (`npm i --no-save pathkit-wasm@1.0.0 canvaskit-wasm@0.42.0 clipper2-wasm@0.4.0`) and run `node scripts/bench-ink-outline.mjs --backend pathkit --modules <that folder> --compare --runs 7`.

## Sources

Each source below was read on 11 December 2026, and each line says what the spec takes from it. Where the published page could not be opened from Stemma's build environment, the source file it is built from was read instead, and that file is the one linked.

- **Glyphs file format.** [Glyphs File Format, Version 3](https://github.com/schriftgestalt/GlyphsSDK/blob/Glyphs3/GlyphsFileFormat/GlyphsFileFormatv3.md) and [Version 4](https://github.com/schriftgestalt/GlyphsSDK/blob/Glyphs4/GlyphsFileFormat/GlyphsFileFormatv4.md), schriftgestalt/GlyphsSDK: node codes `l`, `c`, `q`, `o` and the `s` smooth connection; format 4 adds `t` for tangent and new curve types (`u`, `h`, `r`). Used in Path data model, Format mapping. Checked 11 December 2026.
- **UFO glif.** [GLIF format, UFO 3](https://github.com/unified-font-object/ufo-spec/blob/gh-pages/versions/ufo3/glyphs/glif.md), unified-font-object/ufo-spec: point types `move`, `line`, `curve`, `qcurve`, `offcurve`, the `smooth` attribute (on-curve points only) and `identifier`. Used in Format mapping and stable ids. Checked 11 December 2026.
- **Curvature.** [Curvature of a curve](https://github.com/Pomax/BezierInfo-2/blob/master/docs/chapters/curvature/content.en-GB.md), A Primer on Bézier Curves (Pomax/BezierInfo-2): κ(t) = (x′y″ − x″y′) / (x′² + y′²)^(3/2). The spec's κ(0) for a cubic follows from it with B′(0) = 3·d1 and B″(0) = 6·(d2 − d1), which gives 18/27 = 2/3. Used in Curve continuity. Checked 11 December 2026.
- **SVG rendering.** MDN, read as source on [mdn/content](https://github.com/mdn/content): [vector-effect](https://github.com/mdn/content/blob/main/files/en-us/web/svg/reference/attribute/vector-effect/index.md) (`non-scaling-stroke`), [fill-rule](https://github.com/mdn/content/blob/main/files/en-us/web/svg/reference/attribute/fill-rule/index.md) (`nonzero`) and [pointer-events](https://github.com/mdn/content/blob/main/files/en-us/web/svg/reference/attribute/pointer-events/index.md) (`none`). Used in SVG rendering. Checked 11 December 2026.
- **Browser APIs.** MDN on mdn/content: [Element.setPointerCapture()](https://github.com/mdn/content/blob/main/files/en-us/web/api/element/setpointercapture/index.md) (pointer capture), [Navigator.hardwareConcurrency](https://github.com/mdn/content/blob/main/files/en-us/web/api/navigator/hardwareconcurrency/index.md) (logical processors, used for the pool size), [Transferable objects](https://github.com/mdn/content/blob/main/files/en-us/web/api/web_workers_api/transferable_objects/index.md) (worker snapshots) and [Origin private file system](https://github.com/mdn/content/blob/main/files/en-us/web/api/file_system_api/origin_private_file_system/index.md) (offline storage, synchronous access in workers only). Used in Runtime architecture and Decisions. Checked 11 December 2026.
- **Glyphs editing behaviour.** Node types, handle behaviour, modifier gestures, keyboard shortcuts, Tunni lines and path operations follow Glyphs as described in the Glyphs Handbook ([Editing Paths](https://handbook.glyphsapp.com/editing-paths/), [Drawing Paths](https://handbook.glyphsapp.com/drawing-paths/), [Edit View](https://handbook.glyphsapp.com/edit-view/)), which the [Glyphs study](glyphs-study.md) lists among its sources checked on 11 December 2026. **Shortcuts checked 13 December 2026** against the [single-page Handbook](https://handbook.glyphsapp.com/en/single-page/), read in full; the Keyboard shortcuts section lists each key with its Handbook section.

Stemma's own choices, with no outside source: the tension band of 0.55 to 0.75 and the 0.15 difference that the checks flag, the 0.5° tolerance for marking a node smooth, the 6 and 4 px hit radii, the 32-sample least-squares refit, bisection to 0.01 units for G2, the 4 ms frame budget, the pool limit of 4 workers, and rounding only the points an edit moved.

## Decisions

Newest first. Kim Granlund decided the entries dated 11 December 2026; a later entry names the pull request it was settled in.

- **2026-12-26. In a field of a dialog, undo and redo reach the browser only once something was typed there (#1132).** A browser keeps one undo history for all the fields of a page. So ⌘Z in the empty field of ⌘K went on to the chat box behind it, and in WebKit the message not sent yet was gone and the focus fell to the page. In a field nobody typed in since the dialog opened, the key is now kept from the browser (`harmsUnderModal`, `src/canvas/keymap.js`).
  - *What it costs.* The name typed in Save as, and "What did you expect?" in Report a problem, stay when the dialog is closed. Opened again, that text cannot be undone until something more is typed. The app cannot tell whose turn in the history is next, and a message lost costs more than an undo that waits for a key.
  - *Left as it was.* Once something was typed in the dialog's field, undo can still reach the chat box. In Chromium it does when pressed past what was typed, and a redo in the chat box afterwards can write the message twice. In Playwright's WebKit 27.2 (Safari itself not tried) one undo takes back everything typed since the last undo or redo, in every field, so the first ⌘Z after typing in the dialog's field empties the chat box and the focus falls to the page; a click into the dialog's field and a redo bring the message back. Every way to stop an undo the browser had begun left its history not fitting the text (Playwright 1.66, Chromium 160 and WebKit 27.2, measured 26 December 2026): refused in `beforeinput`, undo went dead in other fields in Chromium and a redo wrote the message twice in WebKit; taken back with the browser's own redo, text was written twice in WebKit with two fields behind the dialog. What remains is an undo history of the app's own for every field. Kim chose to keep the browser's (an answer to the lead's questions of 26 December 2026), from a question that described only the undo pressed past what was typed, so #1132 stays open.
  - *Check:* `test/keymap.test.js`, and `scripts/dialog-keys-smoke.cjs` in both engines.
- **2026-12-26. Under a modal dialog no key is for the canvas (#1128).** The shortcuts sheet and Save as stop the keys pressed in them, but only on their way up, and the Pen hears a key on its way down: its Enter ended a path behind the sheet. ⌘K and Report a problem stopped none, so with the focus on a button or on their text Delete and a tool's letter worked too. And in WebKit an undo on the sheet moved the focus to the page, past the sheet (Playwright 1.66, Chromium 160 and WebKit 27.2, 26 December 2026).
  - **One question first.** The Select tool, the Pen and the tool letters each ask `underModal` (`src/canvas/keymap.js`), whatever has the focus.
  - **Keys that would lose work are kept from the browser** outside a text field: Backspace and Cmd-Left leave the page in WebKit, Alt-Left does elsewhere, Cmd-Shift-R reloads it, and undo works in a field behind the dialog. The other keys stay the browser's, so Cmd-Down scrolls the sheet. `src/app.js` hears them before any dialog does.
  - **A key held down** ends a path, cancels one, changes a node's type or clears the selection once, so the Enter or Escape that closed a dialog does not go on into the canvas. Where the first press would have been the canvas's (nodes selected, or a path begun), a held Enter is still kept from the browser, or it would press the button that opened the dialog. With nothing selected Enter is the button's, held or not, as before.
  - *Check:* `test/keymap.test.js`, and `scripts/dialog-keys-smoke.cjs` in a browser.
- **2026-12-23. The keys that edit the outline need a letter canvas on screen (Kim, #950).** With only Proof, Grid or Table showing, alone or two of them in a split, Delete, the arrows, Return, Correct Path Direction, Tidy Up Paths, the union, Option-J, Fit Curve and the Pen's Enter changed the glyph and nothing said so. There they now do nothing. With Letter, Line or Masters in either half they work as before.
  - **One rule, in `canvasKey` (`src/canvas/keymap.js`).** It lists the commands that work anywhere, so a new command waits for a letter canvas until it is named there. Those are undo and redo, copy and paste (#920), zoom, the masters, treatment editing (J), Escape, and the keys that change only the selection.
  - **A plain key goes to the page; Backspace, and any held with Cmd, Ctrl or Alt, is kept from the browser.** So the arrows scroll a table in Chromium (Shift alone counts as plain), and Cmd-Shift-R, Cmd-Left, Alt-Left and, in WebKit, Backspace cannot reload the page or go back there: Stemma does not ask first, and edits not saved would be lost. The key is kept whatever tool is in hand. A text field keeps its own keys. Where a browser never gives the page a key, as Chrome does with Cmd-Shift-T in a tab (Keys the browser keeps, above), this cannot help.
  - **When the scene changes under a held key,** its repeats stop editing, and edit again if the letter canvas is back while it is held. A Pen draft waits: Enter leaves it, and it is there on return. Escape still drops it, and still cancels a drag.
  - **Unchanged:** the buttons and fields of the panes, commands typed in ⌘K and the agent edit in those scenes as before. ⌘K's two canvas actions already refused there, and say so. `test/keymap.test.js` holds the rule; `scripts/scenes-smoke.cjs`, run by hand, checks eight keys in six views in Chromium.
- **2026-12-15. The Info panel shows the glyph's own line, and a selection's size (Glyphs parity study, PR #431).** Glyphs' Info box shows the current glyph's name and Unicode value, its sidebearings and width (numbers or metrics keys), and the kerning on either side; for a selection it gives coordinates and a width between two selected nodes ([Glyphs 4 Handbook](https://handbook.glyphsapp.com/single-page), Edit View > Info Box > Horizontal Layout, and Edit View > Measuring > Measuring with the Info box, read 10 December 2026). The Info panel now opens with the glyph's line, whatever is selected: name, Unicode, left sidebearing, width and right sidebearing in the layer in view (`glyphInfo` in `src/ui/infoModel.js`), with a spacing link in words beside its side ("as o's left × 0.5 − 10"), not in Glyphs' key syntax. It is read-only: the Spacing pane edits sidebearings. Several selected points give the width and height of their box; selected components are left out of it, and the panel says "the points" when there are any. A link's source glyph is shown by name (the link stores its id), and a negative factor or offset takes a true minus. Kerning stays in the Spacing pane, which knows the neighbours; vertical metrics wait for vertical layout.
- **2026-12-11. Offline:** Stemma is an installable web app that works offline from v1, storing fonts in the browser's Origin Private File System.
- **2026-12-11. Masters:** each master is edited on its own by default, with an opt-in "move in all masters" mode.
- **2026-12-11. Quadratics:** v1 edits cubic curves only. Quadratics are read and preserved, and Hobby curves come later.
- **2026-12-11. Rounding:** rounding to whole units on commit is a per-font setting that defaults to on.
- **Rounding touches only edited points (11 December 2026):** commit rounds the points an edit added or moved by a fraction of the grid, and leaves every other point, and an unchanged width, exactly as it was.
- **2026-12-11. Path booleans and curve fitting:** they sit behind one interface. Start with a pure JS library, then benchmark WebAssembly on the 200-glyph ink-outline pass.
- **Dark mode selection colour (11 December 2026):** selected points use `--selection`, #6b9bff in dark mode (6.6:1 on the canvas, up from 3.0:1) and the accent #2f5bd3 in light mode. `--accent` is unchanged, so the Send button keeps white text at 5.9:1. WCAG 2.2 asks 3:1 for graphics a user needs to see (SC 1.4.11 Non-text Contrast, https://www.w3.org/TR/WCAG22/#non-text-contrast; text read from w3c/wcag `guidelines/sc/21/non-text-contrast.html` on 11 December 2026).
- **2026-12-11. File format:** UFO is the native format, with a `.stemma` project folder alongside it, similar to Glyphs, for other project properties.

Added on 11 December 2026, from the geometry parity tests against stemma-prototype's `geom.py`:

- **2026-12-11. Exact area and containment.** Contour area is exact on the curves, not a flattened polygon (the o's counter in Light is 135,560 square units, not 134,695). Whether a path is outer or a counter is decided by a ray cast against the curves from a point inside its longest segment, not from a node, where a ray can slip between two segments. A closed path with zero area has direction `undefined` and check reports `zeroArea`.
- **2026-12-11. Extrema.** A double root of the derivative (a curve that touches level without turning) is not an extremum, as in `geom.py`.

Added on 12 December 2026, with the canvas drawing tools (#74 to #77, #64a to c). These are Stemma's choices; their shortcuts were checked against the Glyphs Handbook on 13 December 2026 (see Keyboard shortcuts):

- **2026-12-11. Tools.** The canvas has a tool in hand: Select (V), Pen (P) and Measure (L), in the axis bar. The tool is canvas state, not font state, and every tool edits through the registry. Panning, zooming and undo work with any tool. The letters match Glyphs (checked 12 December 2026, see Keyboard shortcuts).
- **2026-12-11. Pen.** The draft lives in font units outside the font and reaches it once, on finishing, as one `addPath` (a new path) or one `addPathPoints` (continuing an open path from an end node) step: one undo step per finished path, in every master like any structural edit. Click places a corner, drag a smooth node with symmetric handles, a click on the first node closes without repeating it, Enter ends it open, Escape or a pointer cancel drops it, and a change of glyph or master drops it too. Continuing a path keeps its direction: points drawn from the start node are prepended reversed, never by reversing the path.
- **2026-12-11. addPathPoints takes its structure from its arguments only:** its points never repeat an existing node, and `closed` alone means "run on to the other end", so every master gets the same points and ids.
- **2026-12-25. What a paste says, and what counts as a master for it (#1030).** The status line says "Pasted …" first and then each warning, without the operation's example. A paste into a glyph with no layer for the master in view is refused with the reason. A master deleted since the copy has no say in whether the masters agree, unless none of them is left.
  - **`master Light~i1` puts an intermediate layer in view,** so a script recorded there replays on that layer. `master` with no name gives the master, and the layer beside it.
  - *Left:* an intermediate layer's id is used again after a delete, so a copy made before can give its shape to a new layer of the same master. One undo takes the paste back.
- **2026-12-24. Copy reads every intermediate layer too, and takes selected anchors with it (#992).** It read the masters only, so a paste put the master's shape into an intermediate layer, also when that layer was the one in view. Each now gives its own shape, and x and y have a value for it beside the masters', under its target (the master's id, `~` and the layer's). A step that has none for a layer gives it its master's, as before.
  - **An anchor goes as an `addAnchor` step.** A glyph has one anchor of a name, so one whose name is taken where it is pasted stays behind, and the message names it; the paths land all the same.
  - **Anchors are paired by name,** as interpolation pairs them: the ids of anchors read from a file without them count in that file's order. One that a master or an intermediate layer lacks, or has twice, is not copied, and the message names that layer. Nor is one with no name.
  - **Where the masters copied from agree, their number stands for every master there is at the paste,** so a master the copied glyph lacks, or one added since the copy, is drawn as well. Where they differ, such a master gets no path, as before, and the message says so.
  - **An intermediate layer whose selected part has another structure stops the copy,** as a master does. It used to get the master's shape.
  - **A selected component is not copied,** and the message says so.
- **2026-12-11. Copy and paste** (since widened, see 2026-12-24) carry runs of selected segments: a segment is selected when both its nodes are. A closed path with every node selected stays closed; other runs paste open, walked across the start seam, and separate runs stay separate. A lone handle or a node with no selected segment is refused. Copy reads the same ids in every master, and paste is plain `addPath` steps with x and y per master, so a paste keeps the masters compatible and replays from a transcript like any other edit.
- **Union of the selection** (Cmd-Shift-O, Glyphs' Remove Overlap key, checked 13 December 2026) proposes `removeOverlap` with the ids of the whole closed paths selected, for review like every removeOverlap. An empty, partial, open or stale selection is refused with a reason and never becomes a whole-layer union.
- **A union in one master, and what the preview says (#76; 12 December 2026).** ⌘K "Union in this master only" (Cmd-Option-Shift-O until 13 December 2026, when that key took its Glyphs meaning, see Keyboard shortcuts) proposes the same union with the step's scope "this", so only the master in view is joined and the others keep their pieces; that is the one-master structural exception Kim allowed (#61), and the proposal carries the compatibility warning. Every proposal of a union of named paths now lists, per master, the path count before and after, whether that master changes, and whether the layer's paths (all of them, not only the inputs) still overlap afterwards (`union` in the edit result, with the scope the edit resolves to), so a bar that still crosses a stem left out of the union shows as a surviving overlap. Accepting a union whose input paths changed after it was previewed is refused with `stale-inputs` and the proposal stays open, because a rebase would join shapes nobody saw; this holds however the edit would run again (a rename since, or a font operation in the same proposal), and an edit to other paths of the glyph still rebases as before.
- **2026-12-11. splitCorner and joinCorner** are an inverse pair for one concave join of two straight edges: both edges run on past the corner inside the ink, joined by a short line, so the fill is unchanged and each edge moves alone. Concave is decided by the path's own turn and direction; a cut that would cross another edge or open a hole is refused; a failure in any master refuses all (`strictMasters`). joinCorner only rejoins a crossover, where both edges already run past the point they meet. Curved joins wait for a tangent contract. On the canvas, Option-J (by key code; Stemma's own, Glyphs uses the context menu) splits one selected corner node by 20 units and leaves the crossover's two nodes selected, so Option-J again rejoins them.
- **2026-12-11. Measure** reads a horizontal slice at the pointer (vertical with Option) by nonzero winding on the drawn outline, components and live treatments included, and labels it a slice: across an oblique stroke a slice is wider than the stroke's thickness. A click pins it so it reads again after edits.
- **2026-12-11. Anchors on the canvas.** The Select tool grabs an anchor after nodes and handles and before segments, so an anchor on a node leaves the node grabbable. Dragging and arrow nudges are `moveAnchor` steps in this master (every master with All masters on), one undo step each, and a selected anchor stays selected after an edit like a point does.
- **2026-12-11. Selection bounds and resize.** With two or more points selected the canvas draws two boxes: the control points, handles included (dashed), and the exact extent of the selected curves (solid). A handle that reaches past its curve makes the first larger. Typing a width or height resizes the points box around a chosen pivot with one `transformPoints` step. A side whose points line up has no scale that reaches another size, so that is refused rather than divided by zero; keeping its own size is a no-op for that side.
- **2026-12-11. Tension slider.** One selected handle, or the two nodes of one curve, shows a slider that previews `setTension` with nothing in history, commits once on release and puts the curve back on Escape. A curve with parallel handles has no Tunni point and shows why.
- **2026-12-11. The fill is one compound path (#64a).** Every closed path of the layer goes into one `<path>` filled by nonzero winding, so the canvas fills what a rasterizer would: two nested paths running the same way show no counter until Correct Path Direction, and a missing inner path never makes a hole. Open paths are never filled; each path keeps its own stroke element for hit testing and selection. Each path's data is computed once per path object, so a drag rebuilds only the joined string.

Added on 12 December 2026, from comparing the canvas shortcuts with Glyphs (see Keyboard shortcuts):

- **2026-12-12. One key map.** Canvas keys are read in one pure table, `src/canvas/keymap.js`, so they are tested without a DOM and the Select tool only carries the command out. Option shortcuts match by key code.
- **2026-12-12. Glyphs' all-masters spellings are aliases.** Cmd-Option-Shift-R and Cmd-Option-Shift-T do what Cmd-Shift-R and Cmd-Shift-T do, because Stemma runs structural edits in every master. Cmd-Option-Shift-T is the documented fallback where Chrome keeps Cmd-Shift-T.
- **2026-12-12. Delete retracts selected handles** when no node is selected, as in Glyphs; Cmd-Delete keeps doing it in a mixed selection.
- **2026-12-12. Cmd-1 to Cmd-9 show masters 1 to 9**, taken from the browser's tab keys while the canvas has focus.
- **2026-12-12. The Pen's modifiers follow Glyphs' Draw tool**: Option moves only the outgoing handle, Cmd only its length, Space during the drag moves the node.

Added on 13 December 2026, from reading the Glyphs Handbook in full (see Keyboard shortcuts):

- **2026-12-13. Tab steps through every point**, handles included, as the Handbook's "following point on the path" says; it stepped through nodes only.
- **2026-12-13. Cmd-Option-A deselects all**, Glyphs' Edit > Deselect All.
- **2026-12-13. Two keys now mean what they mean in Glyphs (Kim's choice):** Cmd-Option-Shift-O is the union in every master, like Cmd-Shift-O, and Cmd-Option-P is left free for a palette. The one-master union and balance handles are ⌘K choices, `CANVAS_ACTIONS` in `src/ui/cmdk.js`; this replaces the Cmd-Option-Shift-O key of #76 and the Cmd-Option-P key.

Added on 13 December 2026, adding the Glyphs keys Stemma lacked (Kim chose to start the follow-ups; see Keyboard shortcuts):

- **2026-12-13.** **The Lasso, Hand and Zoom tools.** Shift-V picks the Lasso and Shift-V again goes back to Select; H is the Hand; Z is the Zoom tool. The Lasso is the Select tool with a free-form drag (`pointsInPolygon` in `src/canvas/hittest.js`); the Hand and Zoom tools are `src/canvas/navTool.js` and change only the view. The tool list is `TOOLS` in `src/ui/uiManifest.js`, so the agent's screen view lists the new tools too.
- **2026-12-13.** **Zoom keys work with any tool**, like Space: Cmd-Plus and Cmd-Minus by a factor of 2 about the middle of the half, Cmd-0 the fit the scene already used, Cmd-Option-0 one unit to one CSS pixel (a CSS pixel stands in for Glyphs' display point). Option-scroll zooms and Shift-scroll pans sideways. Cmd-0 is now zoom, not a tenth master.
- **2026-12-13.** **Invert Selection** (Cmd-Option-Shift-I) selects every point and anchor not selected.
- **2026-12-13.** **Fit Curve** (Option-Ctrl-1 to 8) is `setTension` on the curves with a handle or both nodes selected, in eight even steps from 20% to 100%, one undo step in the master in view. The ends are fixed until the font has a setting for them, as Glyphs' Fit Curve Panel Settings parameter is.
- **2026-12-13.** **Cmd-Space is left unbound**: macOS gives it to Spotlight, and Z covers the temporary zoom.
- **2026-12-15. Extrude is an operation, `convertPathsToShadow { offset, angle, subtract, paths }`.** It is Glyphs' Extrude filter (Glyphs 4 Handbook, Filters > Built-in Filters > Extrude, read 15 December 2026): the closed paths become their solid shadow, `offset` units at `angle` degrees counterclockwise from right, with the original shape subtracted unless `subtract` is false. Two choices are Stemma's own, not the Handbook's: open paths are kept as they are, and `paths` limits it to some closed paths. The sweep is the shape, the shape moved by the offset, and the strip each piece of the outline sweeps over, split where its tangent runs along the offset; the shadow is that less the shape, by the path boolean's difference. An empty shadow (an offset far below a unit) and a TrueType curve are refused, and nothing changes. Like `removeOverlap`, it runs in every master and may leave the masters incompatible.
- **2026-12-16. Extrude, after review (PR 453).** One swept curve per contour, unioned under nonzero winding, let a counter's curve cancel ink of the outer one, and the tangent split's quadratic lost its root on a quarter circle at 45 degrees; a ring at -45 degrees lost up to 30,000 square units. Subtracting by adding the shape's contours reversed lost whole outlines where edges coincide, so a square at angle 0 came back empty. The sweep is now the shape and its strips, and the shape is split where the strips start so the boolean flattens their shared curves alike. The path boolean (`src/pathops/js/boolean.js`) now breaks runs at the ends of an edge two contours share, so outlines that meet only at vertices along collinear edges keep their unshared runs, and keeps its side samples nearer than any other edge, so a sliver thinner than 0.01 units (two equal circles at 30 degrees, whose tangent points fall within a unit of their crossings) no longer leaves pieces that do not close.
- **2026-12-19. `addExtremes` tests a kink on the nodes it draws (#516; accepted by Kim on 20 December 2026).** This replaces how the 2026-12-17 #483 decision below tests `kink`. Each master's splits are paired in path order, but that test paired each extreme with itself, before rounding. Where the masters meet their extremes in another order, it judged a node that is never drawn: it left out extremes that would have been smooth, and drew some that kink. The plan now cuts each master's pieces exactly as the op does, rounds them, averages them, and counts the nodes that `outlineQuality` would call kinks. Where there are any, it tries every way to leave out extremes that only some masters have, and takes one with the fewest kinks, then the one that leaves out the fewest extremes. Every piece must round clean first, so a kink can stay where the only smooth choice has an unsound piece. Measured on 840,000 random sets of two and three curves (related and unrelated, of equal and unequal size, with short handles and with coincident points): 30,967 plans change, 6,584 that kinked are smooth, 4,631 smooth ones gain an extreme and 172 lose one. 6 smooth ones now kink, each where the plan judges that main's smooth choice has a piece that does not round clean. It can misjudge one: it rounds each point alone, while `roundLayer` keeps a level handle level with its node (one case in about 500,000, the third review). Smooth means at the instance halfway between the masters; other places are not tested. Two earlier versions, which judged one extreme at a time, let new kinks through (the reviews of PR #632); the rounded points are added before they are divided, so the order of the masters cannot change the plan.
- **2026-12-17. `addExtremes` decides its splits once, from every master (#483; plan revision 4, Fable's approval of 17 December 2026; Fable's review of PR 513).** Each master used to split at its own extrema, so a level or plumb point one master had and another lacked left them with different structures. Now `resolveArgs` reads every layer the step runs on (PR 508) and plans per segment, by key (axis and side). A key every master has is split as before, each master at its own t. A key some master lacks (also one a master merged into a neighbour 0.01 or less away in t) is left out of every master when each master that has it holds it within `SPLIT_ROOM` (3 units) of an end node (`near`); otherwise every master splits for it, a master that has it at its own t, one that lacks it at its own extremum hidden by the 2 % margin where that has room and rounds clean, else at the mean t of the others (the carried t). A reconciled split is never moved: it is left out of every master (`room`) where any master has no room for it, tested in this order: 3 units from an end node (`end`), from another split (`crowded`), pieces that keep their handles off their nodes and in their triangles once rounded (`unsound`), and a node that stays smooth at the instance halfway between the layers, within `outlineQuality`'s smoothness allowance (`kink`; a skip lengthens its neighbours' pieces, so soundness and smoothness are tested again until nothing changes; the allowance, `CORNER_TOLERANCE` and `roundingTurn`, now lives in `src/core/geometry.js` for both; added after Fable's review of PR 513 measured 245 of 6,127 carried-t nodes kinking, 4.0 % against the 2 % cap). Each skip warns `extremumSkipped` in the masters that have the extreme, with its distance. Smart and intermediate layers take part in the plan; a layer where the segment is a line or missing splits on its own. `SPLIT_ROOM` comes from Fable's probe: a split 1, 2 or 3 units from a node left a handle on its node once rounded in 40, 27 and 1 of 40 grid placements, and 0 at 4. Measured with `node scripts/stroke-fuzz.mjs --base origin/main`. Its two generators are rebuilt from their descriptions in docs/design/glyph-creation.md (the scripts behind the counts published there were not kept), so its counts on main do not reproduce those (5,624 for #462's fuzz). Two-curve seeds 1 and 2 (4,000 strokes each) and the rebuilt #462 fuzz (12,000 strokes): masters that differ 2,674 → 0, 2,729 → 0 and 3,832 → 0; no stroke gains a zero handle; handles past their triangle gained on 18, 10 and 13 strokes, and every one of those and every missing extreme gained (1,596, 1,616 and 1,608 findings) is on a piece of a segment named in the plan's skips, in a master that has the extreme; strokes whose masters agree on every key keep their rounded geometry in every master; carried-t nodes that kink halfway 9 of 2,992, 6 of 3,103 and 43 of 5,851 (0.3 %, 0.2 % and 0.7 %), nodes at a master's own hidden extremum 0 of 32, 41 and 119, and new nodes on keys every master has 79 of 1,194, 49 of 1,314 and 62 of 11,580 (main, counted only on the strokes it left compatible: 43 of 425, 32 of 459 and 590 of 8,449); segments whose masters meet their shared extremes in a different order 0, 0 and 22, with 17 kinks halfway on them on the last (main's 10 counts only the strokes it left compatible). The cost is the skips: of 5,447, 5,620 and 8,124 keys that disagree, 891, 897 and 516 are skipped as near and 1,532, 1,580 and 1,640 for room (28 %, 28 % and 20 %, against the 35 % cap); a skipped extreme lies a median 5.3, 5.8 and 10.9 units from its nearest node. How the questions were settled: Kim asked for fewer approvals and the recommended options, so where masters disagree every master is split and near-node extremes are skipped, and the scope is `addExtremes` only (the stroke's own move onto an extreme is #501, and `insertNodeAtExtremum` per master is #503); skipping and warning where there is no room was the coordinator's call, logged for Kim.
- **2026-12-19. `insertNodeAtExtremum` takes one extremum for every master (#503; accepted by Kim on 20 December 2026).** Each master used to take its own first extremum, so the node could sit on the top of a curve in one master and its side in another, or be left out of one. `resolveArgs` now picks one extremum by axis and side: the first on the segment in the master being edited, or the first another master has where that one has none. An extremum within `EXTREMUM_MARGIN` of an end is passed over while any master has one clear of the ends, since it is often only rounding. Each master splits at its own t for it. A master without it gets the node at the mean t of those that have it, and a `noExtremum` warning. Unlike `addExtremes` it never skips for room, because the person asked for this one node.

Next step: prototype the model, the 22 operations, one worker and the SVG canvas in the browser for one glyph with two masters, and test the 4 ms frame budget on a 500-node glyph.
