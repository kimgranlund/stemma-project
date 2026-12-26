---
name: draw-from-reference
description: Draw glyphs from a reference image (logo, lettering, sketch, specimen) as type - read the letters, rebuild them from strokes and shared rules with clean nodes, check the drawing, then the image. Auto-trace only on request.
tags: [model:glyph, model:master, geometric-detail:corner, geometric-detail:extremum, operation:add-path, operation:offset-paths, check:incompatible]
triggers: ["like this", "from this image", "trace this", "match this logo", "draw it like", "in this style", "from the reference", "copy this lettering", "from my sketch", "rebuild this", "vectorize", "auto-trace"]
tools: [context, reference, edit, check, interpolate, draw, anatomy, ask, view, find, inspect, measure, history]
---
# Draw from a reference

The job is to draw type, not to vectorize a picture. An auto-trace follows every wobble of the ink: it puts
nodes where the pixels bend, misses extremes, gives two stems that should match two widths, and turns a pencil
outline into a tangle of shapes. A designer reads the letter instead: which strokes it is made of, how wide
each one is, which widths repeat, and draws it again with nodes at extremes. Do that.

Never estimate coordinates by eye. Every number comes from `reference` (calibrate, brief, trace with
`{ apply: false }` for landmarks) or from `measure` and `anatomy`.

## 1. Read the request: rebuild, style or auto-trace

- **Rebuild** (the default for "draw this", "like this", "copy this lettering", "from my sketch", "match this
  logo"): the glyphs should be these letters, drawn as type. Section 3.
- **Style**: new letters that belong with the image. Measure it with `brief`, build the letters with `draw` from
  those numbers, and judge them with `reference score`.
- **Alphabet**: the image shows a few letters and the designer wants the rest. Rebuild the ones you can see,
  then draw the rest from the same rules.
- **Auto-trace**: only when the designer says "trace", "auto-trace" or "vectorize" for the outline itself.
  Section 6. Say that the result is an auto-trace and not a drawing.

If the request fits more than one, ask once with `ask`, and recommend Rebuild.

A style named with no picture ("a 2 like Ribeye's"): ask for one. A picture gets much closer than a name or a
description. If the designer has none, draw from what they describe and say that it is a guess.

## 2. Read the reference before drawing

Write each pass down in two or three lines. Where they disagree, say so.

**What the image is.** Filled letters, an outline sketch (the ink is the letter's edge, drawn as lines), a
line-fill, or lettering with effects (shadow, inline, outline around fill). Guide lines and captions are not
letters: leave them out of the region. For an outline sketch the letter is the shape the lines enclose, so
overlap with the ink means nothing.

**Outside-in (structure).** The letters and which glyph each is; the baseline, x-height or cap height (from
guides when the image has them); each letter's box; its parts: stems, bowls, arches, diagonals, crossbars,
terminals, and freeform parts (swashes, bolts, ornaments).

**Inside-out (rules).** The widths that repeat: one stem, one thin, one round stem, one overshoot. Contrast and
its axis, slant, terminal shape, corner rule, joins. `brief` measures them on filled ink; on an outline sketch
read them from the landmarks (the distance between a stem's two edges).

**Several copies.** In lettering, compare every copy of a letter before you take its measure, leave out copies with a
swash or a join, and compare in pen widths, not pixels: the copies are rarely one size.

The check: every part is built from a rule. A part no rule builds (a swash, an ornament) is drawn as its own
stroke with a width profile, or as a few nodes at its corners and extremes. A shape made only of straight edges
(a bolt, a stencil, a pixel letter) is the exception: `reference trace` with `mode: polygon` puts one corner node
at each corner and nothing else, which is how a designer would draw it; keep it when `check` is clean and the
node count is the corner count, and make edges that should match match.

## 3. Rebuild

1. **Calibrate.** `reference calibrate` with the image's sha256 and the glyph. Give `region` (the letter only,
   no guides or captions), `baseline` and `top` as pixel rows when the image has guides or the letter is round
   (a round letter overshoots the baseline), and `height`: the cap height, or the x-height for lowercase. Keep
   what it `assumed` for the report.
2. **Landmarks.** `reference trace` with `{ apply: false }` returns each outline's role, bounds, corners and
   extremes in font units without drawing anything. Read the stems' edges, the x-height and overshoot, where
   arches and bowls meet stems, and where terminals end. These are numbers to build from, not nodes to keep.
3. **Skeleton.** Write the letter as a `draw` skeleton: centre lines, with `smooth` nodes at extremes and `o`
   handles, one width per stroke (or `widths` along it for contrast and tapers), caps for the terminals. Use
   one number for every stem that should match, one for every thin, and the overshoot from the landmarks.
   Start from the built-in skeleton when the letter has one (`draw` with no glyph lists them) and change its
   numbers. The skeleton's x = 0 is the letter's left edge; `draw` then sets the sidebearings.
4. **Draw.** `draw` with the skeleton, as one undo step. Then calibrate again with `left` set to the left
   sidebearing `draw` reports, so the image sits under the drawing.
5. **Check the drawing.** `check` on the glyph: no missing extremes, no handles outside their triangle, no
   zero handles, right directions. `anatomy` (or `measure`): stems that should match do, to the unit. Count the
   nodes: a plain letter needs a dozen or two, not sixty. `reference score` gives all of this as its quality
   rows (extremes, handles, smoothness, stems, nodes, notches), each naming the nodes that fail, before its
   fidelity facets: fix every failing quality row before you look at fidelity.
6. **Check against the image.** For filled letters, `reference compare` gives the IoU and the regions that
   differ; use it to find where a stroke is too wide, too narrow or misplaced, and fix the skeleton's numbers,
   not single nodes. IoU of 0.90 is a guide, not the finish line: a drawing with clean nodes and matching
   stems at 0.85 beats a trace at 0.98. For an outline sketch, compare the landmarks instead (stem edges,
   heights, where parts meet), within a few units. Stop after 4 rounds and say what is still off.

Done means: the checks in step 5 are clean, the rules from section 2 hold (equal stems, one overshoot), and the
landmarks agree with the image.

## 4. Derive the other masters

A skeleton drawn with plain numbers is the same in every master. To make another master bolder or lighter,
draw it again with that master's widths, or run `edit offsetPaths { distance }` in that master only
(`master: "Bold"`), sized from the stem difference (`anatomy`), halved, because both sides of a stem move.
Then `check` (compatibility) and `interpolate` at the middle of the axis to see that nothing collapses.

## 5. Report

In a few sentences:
- what the image is (filled, outline sketch, line-fill) and what was left out (guides, captions);
- the rules found and used: stem, thin, overshoot, contrast, terminals;
- the drawing's checks (clean or not), its node count, and how it agrees with the image: the landmarks, or
  the IoU for filled letters, said as a guide;
- the closest classes, judged from the image and named from the vocabulary (`describe genre`,
  `describe historical class`, `describe IBM family class`): say they are judged, not measured;
- what was assumed, which masters were derived, and anything still off.

## 6. Auto-trace, only when asked

`reference trace` (applied) fits curves to the ink edge and puts the paths in every master as one undo step.
Use `mode: polygon` for straight-edged shapes, `points` to cap nodes per path, `replace: true` to trace over an
existing drawing (undo brings it back). Then `check`, `reference compare`, and say plainly in the report that
this is an auto-trace of the ink, with its check results, and offer to rebuild it.
