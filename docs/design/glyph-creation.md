# Glyph creation in Stemma

> Exported from the live design doc: https://claude.ai/artifact/RWg36e4gxe1kxRWULLiw81

2026-12-11 · Kim Granlund

"Create the letter K" becomes one call: `draw K` makes the glyph in every master, measures the font's stems, heights and overshoots, expands a skeleton to those weights and spaces it. Each step compiles down to L0 operations in the one registry.

## Plan

The work lands in four PRs, each usable on its own and each with eval cases that check geometry.

1. **Glyphs and metrics** (built). Create, delete and rename glyphs and set their unicodes, in every master at once. Set the advance width and the sidebearings. The kernel learns font-level operations, and one edit can create a glyph and draw in it.
2. **Shapes and strokes** (built). Rectangle, ellipse, and a stroke: a skeleton of lines and curves expanded to a weight, with caps and joins. Numbers can be given per master, so one call draws compatible outlines in every master.
3. **Components** (built). A glyph placed in another by reference, with a transform: add, move, remove and decompose. Read from and written to UFO as `<component>`.
4. **Draw letter** (built). `draw K` measures the font (stems, thin strokes, diagonals, x-height, cap height, overshoot, sidebearings), fills a letter skeleton with those numbers and compiles it to L0 steps in every master. A starter set of letters ships; the agent can pass its own skeleton for any other letter.

## Glyph and metrics operations

Glyph operations act on the font, not a layer, so the registry has a second scope: `scope: 'font'` operations run on a copy of the font and may add, replace or remove glyphs. They always cover every master. Undo and proposals record each glyph's before and after; a glyph that did not exist before (or no longer exists after) is recorded as absent, so creating, deleting and renaming undo as one step, and undo puts the glyph order back.

| Operation | Namespace | Arguments | Masters |
| --- | --- | --- | --- |
| createGlyph | glyph | glyph or char, unicodes, category, case, width | all (font) |
| deleteGlyph | glyph | glyph | all (font) |
| renameGlyph | glyph | glyph, to | all (font) |
| setUnicodes | glyph | glyph, unicodes | all (font) |
| setWidth | metrics | width | local |
| setSidebearings | metrics | left, right (either or both) | local |

- `createGlyph { char: 'K' }` fills in the name (`K`, or the Adobe Glyph List for New Fonts name such as `zero` or `Aacute` for ASCII and Latin-1, else `uniXXXX`), the unicode, the category and the case. A new glyph's width defaults to 60% of the em.
- Sidebearings are measured on the outline's exact bounding box: curve extrema count, handles do not. Setting the left side moves the outline and keeps the right side; setting the right side changes the width.
- An edit step may name its glyph and master (`{ op, glyph, master, args }`). A step with no glyph runs on the glyph the same edit created last, else on the glyph in view, so `createGlyph` then `addPath` reads naturally. Layer operations get the font in their context (`ctx.env.font`), for operations that need other glyphs.
- After an edit that creates a glyph, the canvas shows it. Undoing a rename or a delete brings the glyph back into view.
- `context` reports the unicodes, width and both sidebearings of the glyph in view, per master.
- CLI: `edit createGlyph char=K -- New K`, `edit setSidebearings left=60 right=60 --glyph K`, `edit renameGlyph glyph=K to=K.alt`.

## Shapes and strokes

Shapes are structural, so they run in every master, as the settled decision says. Any number in a shape's arguments can be one value or one per master (`{ Light: 40, Bold: 110 }`), which is how one call draws compatible outlines with different weights.

| Operation | Arguments | Result |
| --- | --- | --- |
| addRectangle | x, y, width, height | one closed path, 4 corner nodes, counterclockwise |
| addEllipse | cx, cy, rx, ry, squareness | one closed path, 4 smooth nodes at the extremes |
| addStroke | points (a skeleton like addPath's, lines and curves), width or one width per node, cap, join, closed | an outline around the skeleton: one path for an open skeleton, an outer and an inner path for a closed one |

- **Caps:** `butt` (square to the stroke), `square`, `round`, and `horizontal` or `vertical`, which cut the end along y or x at the end point. A `round` cap has a smooth node wherever its half circle is level or plumb, so a slanted end keeps its extremes on nodes; the plan records those turns (`capTurns`) so every master gets the same nodes. A diagonal that ends on the baseline uses `horizontal`, so it sits on the baseline instead of poking through it.
- **Joins:** `miter`, `bevel` or `round`. Where a miter would run past 4 widths it becomes a bevel. That choice is made once, in the master being edited, and used in every master, so the masters keep the same structure.
- **Curves** keep their offset ends exact and their tangent directions; the two handle lengths are solved so the curve's midpoint lands on the exact offset of the skeleton's midpoint. A circle of radius 200 stroked 20, 80 or 160 units wide stays within 0.1 unit of the true offset. Where that solve has no good answer, each control-polygon leg is offset and its neighbours intersected (Tiller and Hanson's method). A width per node gives contrast: an O with thin tops and thick sides is one closed stroke.
- **All or nothing.** A shape that cannot be drawn in one master (a width given for Light only) is drawn in none, and the error names the master.
- Strokes overlap where they meet, as drawn strokes do in Glyphs. Removing overlap stays a separate step that always proposes first.

## Components

A component is stored on the layer as `{ id, base, transform }`, with the transform as UFO's six numbers `[xScale, xyScale, yxScale, yScale, xOffset, yOffset]`. Ids are `c1`, `c2` from the layer's id counter, so they match across masters like point ids.

| Operation | Arguments | Masters |
| --- | --- | --- |
| addComponent | base, x, y, scale or transform, useWidth | all |
| moveComponent | id, dx, dy | local |
| setComponentTransform | id, transform | local |
| deleteComponent | id | all |
| decomposeComponents | ids (all when left out) | all (font) |

- Operations get the font through their context, so `addComponent` refuses a base that does not exist or that would make a loop (a glyph that ends up containing itself).
- Deleting a glyph that other glyphs use as a component is refused, and the error names those glyphs and says to decompose first. Renaming one updates every component that uses it.
- The canvas fills components as part of the glyph's ink, under the editable paths; they are not editable as points. Compatibility checks add components: same count and the same bases in every master.
- `useWidth: true` sets the layer's advance width to the base's, master by master, so a glyph built from n and an accent spaces like n.
- Adding, removing and decomposing components are all or nothing across masters, like shapes.
- UFO: `<component>` elements are read into the model and written back with their `identifier`, in place of being kept as raw XML.

### Anchors

An anchor is stored on the layer as `{ id, name, x, y }`, plus `attrs` for UFO attributes Stemma does not use (`color`, and anything unknown), which are written back. Ids are `a1`, `a2` from the layer's id counter. A glif's anchors without an identifier get theirs after the outline's, so point ids do not depend on whether a master has anchors.

| Operation | Arguments | Masters |
| --- | --- | --- |
| addAnchor | name, x, y (one value or one per master) | all |
| moveAnchor | id, dx, dy | local |
| setAnchor | id, x, y | local |
| renameAnchor | id, name | all |
| deleteAnchor | id | all |
| addMissingAnchors | none | all |

- A name the glyph already uses is refused by `addAnchor` and `renameAnchor`, so names stay unique per layer. A glif that arrives with two anchors of one name keeps both.
- `addMissingAnchors` adds what a glyph is expected to have and lacks: a letter gets `top` (cap height for upper case, x-height otherwise) and `bottom` (baseline); a mark gets `_top` (x-height) and `top` (top of its ink); both centred on the ink. Existing anchors are left alone.
- `setSidebearings` with `left` moves the anchors by the outline's rounded displacement; `setWidth`, and `right`, leave them in place.
- `.glyphs` export writes the model's anchors as `anchors` with `pos`; import goes through the glif, so names and positions round-trip.

### Anchored composites

A placement can carry `bind: { mode, anchor?, width? }` (`src/core/bindings.js`). With `anchor: 'top'` the placed glyph's `_top` is put on the `top` anchor of the nearest earlier placement, in the host's coordinates, so U, dieresis and acute stack: dieresis `_top` (100, 0) on U `top` (300, 700) gives (200, 700); its `top` (100, 120) is then at (300, 820) and the acute's `_top` (40, 0) lands at (260, 820). Marks below use `bottom`, a separate chain. With `width: true` the host's advance is the placed glyph's. Only moves are resolved; a placement that scales or skews is reported and left alone.

- **When it runs.** After the steps of every edit (`runStepsOnFont`), every glyph with a live placement that the edit can reach, through any depth of components, is resolved, users after the glyphs they use. The moves are part of the same edit, so one undo step takes them back, and a proposal shows them.
- **Modes.** `live` follows; `manual` keeps the binding but freezes the offset (the base is still a reference, so drawing in it still shows); no `bind` is an ordinary placement and is never moved. A live placement can't be moved by hand until it is set to manual.
- **Unresolved.** A missing `_top`, no earlier `top`, or two anchors of one name leave the placement where it is, with a `bindingUnresolved` warning.
- **Stored.** The resolved offset is in the `<component>` transform, so other readers see it; the binding is in the layer lib under `com.stemma.componentBindings`. A `.glyphs` export writes the positions and notes that the live link stays in Stemma.

Recipes (`src/agent/recipes.js`) use Glyphs' recipe form, `U+dieresiscomb+acutecomb=Udieresisacute`: components joined by `+` on the left of `=`, the glyph to build on the right. `mark@bottom` names the anchor; that part is Stemma's own spelling, since the Glyphs page does not describe one. `recipes` classifies each one, in this order, and only a `ready` one gets steps: `invalid`, `cycle`, `missing` (a glyph; a `...comb` name is suggested as a combining slot), `empty` (draws nothing in a master), `dotless` (i or j under a top mark), `missingAnchor`, `ambiguous` (two anchors of one name, or a different anchor per master), `custom` (the target has its own drawing; `replace` rebuilds it), `duplicate` (two recipes in one call build the same glyph, so neither is built), `ready`. A build is `createGlyph` (with the code point from the name when it has one), the base with `useWidth` and `live`, then each mark with its anchor.

## Draw letter

Drawing a lettering piece as a system, from seed glyphs and a saved spec, is its own workflow: [lettering-seeds.md](lettering-seeds.md).

`draw` is a session tool (L3 and L4) like `apply`: it changes nothing itself and emits one edit of L0 steps, so it lands as one undo step labelled with the numbers it used.

1. **Measure the font, per master** (L1). Rays across the ink, counting overlaps by nonzero winding, give: the stem (a horizontal ray through n, l, i, H or I), the round stem and the thin stroke (rays through the middle of o or O), the diagonal (two rays through v or V, turned into a width square to the stroke), the overshoot (how far o or O goes past the baseline and x-height) and the sidebearings of straight, round and diagonal sides (n, o, v). Heights come from the master's metrics. Anything the font cannot show falls back to a ratio of the em and is reported as assumed.
2. **Fill the skeleton.** A skeleton is data: strokes whose points are small arithmetic expressions in `W` (body width), `H` (cap height or x-height), `stem`, `roundStem`, `thin`, `diag`, `os`, `xh`, `cap`, `asc`, `k` (curve fullness), `spur` (how far a bar runs past its stem, 0 by default) and `counter` (the white between two stems, 1.8 stems by default). `W` is the letter's width ratio times `H`, times the font's own width factor from n. Expressions are parsed, never run as code.
3. **Compile to L0 steps.** `createGlyph` (unless the glyph exists and `replace` is set), one `addStroke` or `addEllipse` per stroke with one value per master, then `setSidebearings` per master from the kinds of side the skeleton names.
4. **Report** the measurements used, which were assumed, and the undo label.

The font is measured without the glyph being drawn, so redrawing o with `--replace` measures the font's other letters, not the old o. A glyph that already has an outline or components is drawn over only with `replace`; the edit then removes them first, in the same undo step.

Evals grade a drawn letter by its ink. `inkRuns` (L1) casts a horizontal or vertical line through the layer and returns the runs of ink by nonzero winding, so the stems of K read as 40 and 110 units in Light and Bold whatever calls drew them.

As built, a drawn letter is a starting point. Its joins are plain overlaps, and its curves are the skeleton's, with no optical corrections such as thinning a stem where an arch leaves it.

**The system spec.** `setSystem` (a font op, CLI and API only for now) saves the values `draw` builds from: stem, thin, round stem, diagonal, overshoot, width factor, sidebearings, `spur` (how far a bar runs past the stem it crosses, 0 by default) and `counter` (the white between two stems, 1.8 stems by default; skeletons use both by name), per case and master, plus `curve` (the handle length of round strokes as a share of the radius, the `k` of the skeletons, 0.56 by default) and `terminal` (the cap on every free stroke end; a level cut at the baseline or a zone, and an end that lies inside another stroke's ink, like the apex of a V or the top of E's stem, keep the skeleton's own cut). `draw` takes a value from the spec when it has one and measures the font only for the rest; the report says which values came from the spec. It is kept in the font's settings (`font.settings.font.system`), so it is reviewed, undone, saved and restored from checkpoints like the derived italics; a new master takes its donor's spec and a deleted master's spec goes with it. For now `curve` shapes the round letters drawn with ovals (O, o); the arches of n, h, m and r keep their own handles. This is the first step of drawing lettering from seed glyphs: the spec is the system, and the seeds and the letters derived from them are drawn from it (`edit [{"op":"setSystem","args":{"case":"upper","values":{"stem":120,"thin":120,"roundStem":120,"diag":120},"terminal":"butt"}}]`, then `draw H`).

**The stored skeleton.** `draw` keeps the skeleton it built a glyph from, in the same edit (`setSkeleton`, a glyph op, CLI and API only for now), so undo takes the skeleton back with the strokes. It goes in the glyph's lib under `com.stemma.skeleton` as `{ skeleton, values, drawn }`: the skeleton as given or built in, the values it was drawn with per master (stem, thin, width factor, sidebearings and the rest, to a thousandth of a unit), and a short hash of the outline it gave in each master. The hash puts coordinates on the font's rounding grid and reads x from the outline's left edge, so spacing the glyph again leaves it "as drawn" and a change to its drawing does not. A later `system redraw` reads all three: it redraws a glyph from its skeleton and its kept values, with any value the system spec now sets taking their place, and skips one whose outline was edited since. A master with a layer but no hash, one added after the glyph was drawn, counts as edited. Other editors ignore the key and read the outline as usual. `setSkeleton { glyph, skeleton: null }` forgets it.

The starter set is H I L T E F K V A X Y Z N O and l i v x z k o n h m u r. For any other letter the agent writes a skeleton in the same format and passes it to `draw`. CLI: `draw K`, `draw K --replace`, `draw Q --skeleton '{...}'`.

## Decisions

- **2026-12-14. draw reads a system spec before it measures (setSystem).** Kim set the goal of drawing lettering from a few seed glyphs and a shared system of lines, curves and weights, then deriving the rest and iterating. `draw` already built letters from shared values, but only values measured from glyphs the font had. `setSystem` lets the designer, or the agent reading a reference, set those values directly, along with curve fullness and one terminal for every stroke end. Changing a value and drawing again is one iteration of the system. The spec is kept in the font's settings beside the derived italics, not in a UFO lib: it is Stemma's own drawing data, and nothing outside Stemma reads it. The op is marked `agent: false`, so it stays out of the model's tool list until a keyed run adds it (rule X10); the CLI, the API and the canvas run it.
- **2026-12-14. The system spec has a spur.** Drawing the Create piece's seeds over its own letters showed a decision the spec had no word for: the bars of A and H run past the stems they cross. `spur` is that length, read once from the piece and used by every skeleton that draws such a bar (`0 - spur` to start a bar left of the stem). It is 0 unless the spec sets it, so no built-in letter changes. Letter proportions stay in each letter's skeleton, not the spec, because they differ letter by letter. A spur that starts left of the stem (`0 - spur`) is ink, so the side's sidebearing is measured from the spur's end and the stem sits that much further in; that is intended, as the bar is the letter's edge. (Noted 2026-12-15 after review.)
- **2026-12-14. The system spec has a counter.** Kim saw the weights of the Create letters as random: an H read off the larger THING line kept its outer width but took CREATE's heavier pen, so its counter closed up and it read darker than its neighbours. In monoline lettering the counter moves with the pen, so a straight letter's width is written as stems plus counters (`2*stem + counter` for an H), and `counter` is one spec value. Changing the pen then keeps every letter's colour in step.
- **2026-12-14. Seeds are scored against the piece in pens.** In the seed workflow (still a draft for Kim's review, not yet a section here), drawing the seeds now ends with `reference {"action":"letter","glyph":…,"against":…}` for each seed, which scores the drawing against the piece's letter facet by facet (see reference-images.md). Only the spec's numbers are adjusted from the score; a letter's structure (an arch A, a one-stroke G) comes from reading the piece, never from climbing a score.
- **2026-12-14. Stroke outlines keep their extremes on nodes (#339).** Rebuilding lettering from strokes showed two leaks. A round cap had one node at its tip, so a slanted end put its lowest or leftmost point inside a curve: it now has a node at each point where its half circle is level or plumb, more than 3 degrees from a side. And rounding on commit snapped a handle and its node apart when both sat off the grid, so a level handle came out a unit off level: a handle level or plumb with its node now stays so. On the monoline lettering piece rebuilt from 157 strokes, missing extremes fell from 53 to 1 with these two fixes.

- **The recipe preview resolves a throwaway layer (12 December 2026).** The Recipes pane draws a ready recipe by placing its components on a layer that is never added to the font and resolving it with the same `resolveLayerBindings` the build uses, so the preview and the built glyph can't disagree. Which glyphs have a live placement is cached per glyph object and, per font, carried from the font before an edit by looking only at the glyphs it touched (`liveGlyphs` in `src/core/bindings.js`), in place of walking every placement on every edit. Anchors are drawn on the canvas in the screen layer that holds the selection; dragging them is a later canvas-tool slice.

- **Marks follow anchors only when bound (12 December 2026)**, per placement, live or manual, and the resolved offset is written into the UFO (issue #81). Old placements are never reinterpreted as automatic. Bindings resolve inside the edit that moved a source, so one undo step covers the stack. Only translation is followed in this slice.

- **Anchors are model data (12 December 2026)**, edited by id through the six anchor operations, in place of raw XML kept on the layer (issue #80). Adding, renaming and deleting run in every master so the masters keep the same set; positions are per master. The left sidebearing moves them with the ink, so the warning that they stayed behind is gone. Canvas display and mark previews wait for the move to Solid.

- **The plan (11 December 2026).** Kim approved building glyph creation in this order: glyph operations, metrics, shapes and strokes, components, then a draw-letter tool that reads the font's own measurements and works across masters.
- **Font operations share the one registry (11 December 2026).** They are declared like layer operations, with `scope: 'font'`, so `describe`, the CLI, the model's `edit` tool and the vocabulary check see them with no extra code.
- **A step with no glyph runs on the glyph its edit created (11 December 2026)**, so one edit can create a glyph and draw in it.
- **A component takes its base's width only when asked (11 December 2026)**, with `useWidth: true`. Glyphs' automatic alignment of the first component could not be checked from the build session, so Stemma does not copy it silently.
- **`draw` is a session tool, not an operation (11 December 2026).** It plans and measures, then runs ordinary L0 steps as one edit, so the canvas, the CLI and the model see the same steps and undo restores everything at once.
- **Skeletons are data, and their arithmetic is parsed, never run (11 December 2026).** The agent can pass a skeleton for any letter without being able to run code.
- **A path is a counter only when all of it lies inside another (11 December 2026).** Strokes overlap where they meet, so a K's leg starts inside its arm; reading that as a counter flagged a wrong direction on every overlapping stroke.
- **Decomposing a mirrored component reverses its paths (11 December 2026)**, keeping each start node, so outer contours stay counter-clockwise. Component offsets are rounded on commit by the same rule as points.
- **A letter's width comes from n or H only (11 December 2026).** The width factor was read from the first stem letter found, so with l or i drawn and n being redrawn, a new n came out as narrow as a stem. It is now read from n, h or u (H or N for capitals), else borrowed from the other case and reported. Found in review of PR 17.
- **Mirroring is judged on the composed transform (11 December 2026).** A component path is reversed on decompose when an odd number of the transforms that place it mirror it, so a mirrored component nested in an unmirrored one comes out counter-clockwise, and two mirrors cancel.
- **Names outside ASCII and Latin-1 are `uniXXXX` (11 December 2026).** `createGlyph` with ń names the glyph `uni0144`, not `nacute`, because the name table covers only what was checked against AGLFN. Pass `name` to choose another.
- **Shapes are all or nothing across masters (11 December 2026).** Other structural operations skip a master where they fail, with a warning; a shape that skipped a master would leave the masters incompatible, so it fails instead.
- **Kim confirmed the four glyph-creation defaults (11 December 2026)**, which the build already used: `draw` leaves overlapping strokes, as drawn strokes in Glyphs do, and overlap removal stays a proposal; the canvas switches to a glyph the agent just created, so the next request applies to it; an empty new glyph is 60% of the em wide; and the starter set has skeletons for the 23 letters listed above, the agent writing the others.
- **2026-12-12. A glyph set is prepared by one op, additively (#78, first half).** `createGlyphs {chars}` reads characters and ranges ("A-Z") and plans every one before writing: missing (created, empty, encoded, named by `glyphNameFor`), existing (the glyph is there with its code point: kept untouched, reported as a warning) and conflicting (a glyph of the name it would get holds other code points or none). A code point another glyph already holds, under another name such as `A-cy`, counts as existing, so a fully present repertoire runs clean. One conflict refuses the whole set, so nothing is half made; the designer resolves it with `renameGlyph` or `setUnicodes` and runs it again. It never deletes or redraws. The spec is read after NFC, a hyphen beside a hyphen is never a range end, and spaces only separate. A proposal of a font op is now run again at accept time whenever the font changed since, not only when a glyph it writes changed, since a font op reads the whole font (another glyph may have taken a code point meanwhile). The review the issue asks for is the existing proposal: a set past the review threshold (20 glyphs) is shown as a proposal listing each glyph before anything is written, and accepting is one undo step. The new-family flow and the Grid's preview are the next decision.
- **2026-12-12. A new family starts from the Grid or the `new` command (#78).** `new "Brisa" [--master Regular] [--upm 1000] [--chars A-Z] [--discard]` (the files service's `newFamily`) makes a family with one master named as given, its units per em (a whole number from 16 to 16384), vertical metrics in proportion to the em (ascender 0.75, cap height 0.7, x-height 0.5, descender −0.25, baseline 0; no zones), and the set's glyphs through `createGlyphs`, so names and code points match preparing the same set in an open family. It is refused over unsaved work unless saved first or `--discard` is given, and a refusal or a bad argument leaves the open family as it was. It is not saved until `save`. It is not a model tool: replacing the open family is the person's act, as `--discard` is. The Grid has a bar for both: "Add characters" previews what would be created, what is already there and what clashes (names and code points) before anything is written, and adds the set as one undo step once the person presses Add, so the preview is the review and no second proposal follows; "New family…" opens a small form that, over unsaved work, asks "Save, then create", "Discard them and create" or Cancel.
- **2026-12-12. Converting paths to a component is one font operation (#79, the operation half).** `convertPathsToComponent` takes the host, path ids and a new name, and runs in every master or not at all: a path missing in any master (a stale selection, or masters that differ) refuses the whole step, and so does an open path, a path whose point count differs between masters, a live treatment on those paths (a junction of two of their segments included) or a confirmed stroke ending on them, because neither can follow the paths into another glyph safely (bake or detach the treatment, retag the endings). A glyph that is the profile of corner components is refused too, since its corners read its one path. The paths keep their ids and coordinates in the new glyph, which has only them, so no id clashes; the host gets one identity placement with the same id in every master, and keeps its width, unicodes and anchors. The new glyph has no unicode unless given, and takes the host's width. It is not named after Glyphs' menu command, because which Glyphs command does this has not been checked. Placement controls in the Components pane follow in their own pull request.
- **2026-12-12. "The same id in every master" is now true when the masters' id counters differ.** The first version gave each master the next id of its own counter, so after a one-master edit the placement was `c31` in one master and `c27` in another, and `decomposeComponents`, which names one id for every master, was refused. The placement now takes the id after the highest counter of all the masters, and every master's counter, in the host and in the new part, moves to it.

- **2026-12-15. draw keeps the skeleton with the glyph (setSkeleton).** Kim chose to make the system spec live: after a spec change, the font has to know which glyphs to draw again and from what, and `draw` threw its skeleton away. The skeleton is glyph data, so it goes in the glyph lib (`com.stemma.skeleton`, in the default master's glif, beside the other per-glyph keys), not in the .stemma project with the spec. It is stored whole, built-in or given, so a later change to a built-in skeleton does not change how an old glyph redraws. With it go the values it was drawn with, so a redraw changes only what the spec changes: measuring the font again made a redraw depend on the order letters were redrawn in (an O measured its width on the old H) and drift on every run when drawn letters were the ones measured (a Fable review found n growing 11 units a redraw). And an outline hash per master, taken when the step runs, so a redraw can tell a glyph still as drawn from one edited by hand. `setSkeleton` is its own small change because the glyph lib is a shared contract (rule X9); the `system` command that reads it comes next. It is `agent: false` (rule X10), and `describe()` now leaves `agent: false` ops out of its list as the edit tool already did, since the model cannot run them.

## Sources

- [Recipes, Glyphs Learn](https://glyphsapp.com/learn/recipes), checked 12 December 2026 through a search summary only, not read in full: the glyph to build is right of `=`, and `+` joins the components on the left.
- [GLIF format, UFO 3 specification, anchor](https://github.com/unified-font-object/ufo-spec/blob/gh-pages/versions/ufo3/glyphs/glif.md), read 12 December 2026: `<anchor>` has `x`, `y`, an optional `name`, `color` and `identifier`; an identifier, once assigned, must not be changed and is unique among all the glyph's identifiers.
- [GLIF format, UFO 3 specification](https://github.com/unified-font-object/ufo-spec/blob/gh-pages/versions/ufo3/glyphs/glif.md), read 11 December 2026: `<component>` attributes and defaults (identity matrix `[1 0 0 1 0 0]`), no circular references, `<advance width>`; glyph names need at least one character and no control characters.
- [Glyphs study for Stemma](glyphs-study.md): components by reference, Glyphs 4 strokes, and the decision that smart and corner components come before multiple masters. The Glyphs Handbook itself could not be reached from the build session on 11 December 2026.
- [Adobe Glyph List for New Fonts](https://github.com/adobe-type-tools/agl-aglfn/blob/master/aglfn.txt), checked 11 December 2026: every ASCII and Latin-1 name in `src/core/unicode.js` matches it; the five Latin-1 characters it leaves out (U+00A0, U+00AD, U+00B2, U+00B3, U+00B9) get `uniXXXX`.
- Tiller and Hanson, "Offsets of two-dimensional profiles", IEEE Computer Graphics and Applications, 1984: offsetting a curve by offsetting its control polygon (from memory, not re-read).
