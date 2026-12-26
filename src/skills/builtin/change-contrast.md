---
name: change-contrast
description: Thin the horizontals or thicken the stems without touching the other direction, toward high contrast or toward monoline, in one master or every master if asked.
tags: [design-quality:contrast, design-quality:thin-stroke, anatomy:hairline, anatomy:stem]
triggers: ["more contrast", "thinner hairlines", "less contrast", "monoline", "thicker horizontals"]
tools: [context, metrics, anatomy, edit, check, interpolate]
ops: [offsetPaths, transformPoints, setSidebearings]
---
# Change the stroke contrast

Contrast is the ratio between the thick (usually vertical) strokes and the thin (usually horizontal) ones.
`offsetPaths` with separate `horizontal` and `vertical` distances changes one direction and leaves the other alone.

## Steps

1. Call `context`. Measure both directions with `anatomy` (`horizontal: true`) on n, o, H and O in the master in view:
   the vertical stem and the horizontal stroke (crossbar, top and bottom of the o). Report the ratio.
2. Ask for the target if the request has none: a hairline in units, or a ratio ("hairlines at half the stem"). A
   number in the request is the target. The master is the one in view unless the designer says "in all masters".
3. Work out the offset per side: thinner horizontals use `vertical: (target - current) / 2` with `horizontal: 0`
   (negative thins); thicker stems use `horizontal: (target - current) / 2` with `vertical: 0`.
4. Read every glyph's bounds and sidebearings in that master with `metrics` (`glyphs: ["all"]`) before changing
   anything.
5. One `edit`, steps per glyph with `master` set:
   - `offsetPaths {horizontal, vertical}`;
   - with a vertical offset v, heights move too (tops drop by v when thinning). Put them back only in glyphs that
     span one band, bottom on the baseline and top on the x-height or cap height with no other line inside (n, o,
     x, H, O): `transformPoints` on the whole layer, `matrix: [1, 0, 0, k, 0, f]` with k = h / (h + 2v) and
     f = yMin - k (yMin - v), from the glyph's yMin and height h read in step 4. Do not scale glyphs that cross a
     second line (h, b, d, p, g, accented letters): one scale cannot hold the x-height and the ascender together.
     List them with how far each line moved (v).
   - with a horizontal offset h, each sidebearing shrinks by h: put them back with `setSidebearings {left: L, right:
     R}` from step 4.
   A request that changes more than 20 glyphs in all comes back as a proposal: say so.
6. Measure again with `anatomy`; `check` the glyphs for paths that turned inside out, and `interpolate` o to see that
   no counter collapsed. If a hairline is more than one unit off, say so rather than repeating the edit.
7. Report the ratio before and after, per master, and the glyphs left with heights moved by v.

## Rules

- Each master is edited on its own unless the designer asks for every master.
- A hairline thinner than about 10 units can vanish at small sizes: warn before going below it.
