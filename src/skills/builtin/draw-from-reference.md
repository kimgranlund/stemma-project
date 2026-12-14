---
name: draw-from-reference
description: Draw glyphs from a reference image (a logo, lettering, a specimen) - exact trace or style - calibrated, traced, compared until IoU passes 0.90, then derived to every master and reported.
tags: [model:glyph, model:master, geometric-detail:corner, geometric-detail:extremum, operation:add-path, operation:offset-paths, check:incompatible]
triggers: ["like this", "from this image", "trace this", "match this logo", "draw it like", "in this style", "from the reference", "copy this lettering"]
tools: [context, reference, edit, check, interpolate, draw, anatomy, ask, view, find, inspect, measure, history]
---
# Draw from a reference

Never estimate coordinates by eye. Every number comes from `reference`: calibrate, trace, compare. Never call a
drawing done without a compare score.

## 1. Read the request: exact trace or style

"Like this" can mean three things. If the request does not say which, ask once with `ask`, and recommend one:

- **Exact**: the glyphs should match the image. Trace them, and judge them on geometry (IoU).
- **Style**: new letters that look like they belong with the image. Measure it with `brief`, and build the letters
  with `draw` from those numbers.
- **Alphabet**: the image shows a few letters and the designer wants the rest. Trace the letters you can see, then
  draw the rest in their style.

## 2. Decompose the reference, outside-in and inside-out

Do both passes before drawing, and write each down in two or three lines. Where they disagree, say so; that is
where the drawing will go wrong.

**Outside-in (structure: whole to parts).**
1. The image: how many letters, which glyph each one is, the baseline, and whether the marks are dark on light
   or reversed.
2. Each letter: its box, and the region to calibrate and trace it from (pixels for calibrate, font units after).
3. Each letter's parts: its stems, bowls, diagonals, and any freeform shapes such as bolts, swashes or ornaments
   that have no stems.
4. Each part's outlines: an outer path and its counters (`trace` returns their roles).
5. Their nodes: corners and extremes, and how many each outline needs (`trace` returns its corners and extremes).

**Inside-out (behaviour: details up to rules).**
1. Details: corner angles and sharpness, terminal shapes, joins, how thick each stroke is.
2. The repeats among them: one stem width, one slant, one corner rule. `brief` measures them.
3. The rules they add up to: weight, contrast, slant, corner sharpness, spacing.
4. Which parts those rules can build (`draw` skeletons: stems and bowls), and which they cannot (bolts, swashes).
   Trace the parts the rules cannot build.

The check: every part from the outside-in pass is either traced or covered by a rule from the inside-out pass.
If a part is neither, it gets traced.

## 3. Calibrate

`reference calibrate` with the image's sha256 (the chat names it) and the glyph. The glyph is created if it is
missing.

- `region`: the letter's pixel box, when the image holds more than one letter.
- `height`: the font height the letter's top stands for. The default is the cap height; give the x-height for
  lowercase.
- `baseline` and `top`: pixel rows, when the designer gave them, or when the letter is round. A round letter
  overshoots the baseline, so the lowest ink is not the baseline.
- `left`: the left sidebearing.

The result lists what it `assumed`. Keep those for the report.

## 4. Trace, then check

`reference trace` traces the image placed behind the layer, so it needs no image argument once calibrated. Use
`mode: polygon` for straight-edged freeform shapes (bolts, stencils, pixel letters), and `curves` for everything
else. `points` caps nodes per path when a simpler outline is wanted. The paths go into every master with the same
points, as one undo step. Pass `replace: true` to trace over an existing drawing, and say that undo brings the old
one back. Then run `check` on the glyph.

## 5. Compare and fix, and repeat

`reference compare` returns the IoU, the edge gap, up to five difference regions (`missing` is ink the reference
has and the outline lacks; `extra` is the reverse), and a diff image. In the image, dark grey is shared ink, blue
is missing, red is extra, and the grey line is the baseline. Look at the image as well as the numbers.

- Fix the largest difference first, with `edit` on the nodes inside its box (find them in the trace result, or
  with `inspect`). A missing region next to an edge usually means moving nodes outward. An extra region means
  moving them in. A whole stem missing means the trace region was too small: trace again with a wider region.
- Compare again after every fix. Stop when it passes (IoU of 0.90 or more), or after 4 rounds, and say which.
- For style requests, IoU against the image does not apply. Run `reference score` instead: the scoring matrix
  sets the reference's style beside the outline's, one row per facet (weight, stroke widths, contrast, slant,
  proportion, corner sharpness, spacing), each with both values and whether it matches. Fix the facets listed
  as off, starting with stroke width, and score again. Proportion compares the first letter's width, so it only
  applies when the letter is the same one.

## 6. Derive the other masters

Traced paths start out the same in every master. To make another master bolder or lighter, run
`edit offsetPaths { distance }` in that master only (`master: "Bold"`). A positive distance moves away from the
ink. Size it from the stem difference between the masters (`anatomy`), halved, because both sides of a stem move.
Point count and order stay the same, so the masters stay compatible. Then run `check` (compatibility) and
`interpolate` at the middle of the axis to see that nothing collapses.

## 7. Report

In a few sentences:
- the final IoU and worst edge gap per glyph, and how many rounds it took; for a style request, the scoring
  matrix rows that match and the ones that do not;
- the closest classes, judged from the image and named from the vocabulary (`describe genre`,
  `describe historical class`, `describe IBM family class`): say they are judged, not measured;
- what was traced, what was drawn from rules, and what was assumed (calibration rows, heights, the region);
- which masters were derived, and by what offset;
- anything that did not pass, and why.
