---
name: make-condensed
description: Start a Condensed or Extended master by scaling glyphs horizontally while the vertical stems keep the Regular's weight, then list the rounds and diagonals that need the eye.
tags: [model:master, model:axis, design-quality:proportion, anatomy:stem]
triggers: ["condensed", "narrower version", "extended", "add a width axis", "make it narrower"]
tools: [context, metrics, anatomy, kerning, edit, check, interpolate]
ops: [addAxis, addMaster, addInstance, offsetPaths, transformPoints, setWidth, setSidebearings, transformKerning]
---
# Make a condensed (or extended) master

Scaling a glyph to 80% of its width also thins its vertical stems to 80%, and the condensed style looks light. The
fix is to thicken the stems first, horizontally only, by exactly what the scale will take away, so the stems end at
the Regular's width and the horizontals stay as they were.

## Steps

1. Call `context` for the masters and axes. Ask for the width factor k if none is given (`ask`): suggest 0.8 for
   Condensed and 1.2 for Extended, and say which you assumed.
2. Measure the source master's vertical stem s with `anatomy` on n (and H for capitals). Read every glyph's width and
   sidebearings in that master with `metrics` (`glyphs: ["all"]`, `master`).
3. The new master sits at wdth = 100 k (80 for 0.8, 120 for 1.2): the wdth axis is a percentage of the normal width.
   A location in the request wins. If there is no `wdth` axis, one `edit`: `addAxis {tag: "wdth", minimum: 100 k,
   default: 100, maximum: 100}` (minimum 100 and maximum 100 k for Extended), then `addMaster {name: "Condensed",
   location: {wdth: 100 k}, from: <source>}`. The new master starts with the source's anchors, components and kerning.
4. One `edit` for the outlines, every step with `master` set to the new master and `glyph` to each glyph:
   - `offsetPaths {horizontal: h, vertical: 0}` with h = (s / k - s) / 2: stems grow so the scale brings them back to s;
   - `transformPoints {matrix: [k, 0, 0, 1, 0, 0]}` with no ids, so the whole layer scales from x = 0; its anchors and
     component offsets scale with it (components that follow an anchor stay on it);
   - `setSidebearings {left: k L, right: k R}` with the source's L and R, rounded.
   Always end with `transformKerning {factor: k, masters: [<new master>]}` so the pairs narrow with the letters. An
   edit's kerning count is the pairs that edit changed, not the pairs a master has (`kerning` counts those), so say
   the font has none only if this step warns that there is none to scale.
   Scale a composite (an accented letter) in the same edit as the glyphs it uses: its offsets and anchors scale
   with the transform, and its ink comes from them.
   A request that changes more than 20 glyphs in all comes back as a proposal: say so and let the designer accept it.
5. `check` all glyphs for compatibility and `interpolate` n and o at wdth halfway, to see that rounds do not wobble.
6. Report k, the location, h, the stem before and after and the kerning pairs scaled, and list what needs the eye:
   rounds (o, e, c, s) whose curves flatten, diagonals (v, w, k, x) whose angles change, and joins that thickened.
   A round must stay wider than its two round strokes, or its counter closes. In a heavy master that is the limit on
   k: where a tool refuses, or a counter gets very narrow, say so and offer a larger k or a lighter stroke.

## Rules

- Only the new master changes. Structural steps (axis, master) apply to the whole font.
- h comes from the measured stem, never a guess. Name each number and where it came from.
