---
name: add-weight-axis
description: Turn a one-master font into a weight family - a wght axis, a second master at the far end with the same point ids, named instances between, and a compatibility check.
tags: [model:axis, model:master, model:instance, design-quality:weight]
triggers: ["add a weight axis", "make it variable", "light to bold", "set up masters", "a bold master"]
tools: [context, metrics, anatomy, edit, check, interpolate]
ops: [addAxis, setAxis, setMaster, setLocations, addMaster, addInstance, offsetPaths, transformPoints, setSidebearings]
---
# Add a weight axis

A weight family needs an axis, a master at each end, and named instances between them. Every master must have the
same paths, points and point order, so the second master starts as a copy of the first and is then made heavier or
lighter.

## Steps

1. Call `context`. Its `designspace` lists the axes, masters and instances. If a `wght` axis and two masters already
   exist, say so and only add what is missing.
2. Ask for the range and the second master if the request does not say (`ask`). Recommend: the current master as
   Regular at 400 and a Bold at 700, or a Light at 300 when the current master is already heavy. Say which you assumed.
3. One `edit`, labelled with the why, in this order:
   - `addAxis` `{tag: "wght", minimum, default: 400, maximum}` (skip if the axis exists; `setAxis` to widen it);
   - `setMaster` `{master, location: {wght: 400}}` for the current master, if it is not there already;
   - `addMaster` `{name: "Bold", location: {wght: 700}, from: <current>, copy: "outlines"}`: same point ids, so the
     masters start compatible;
   - `addInstance` `{styleName, location: {wght: N}}` for each named style inside the range: Thin 100, ExtraLight 200,
     Light 300, Regular 400, Medium 500, SemiBold 600, Bold 700, ExtraBold 800, Black 900.
4. The new master is a copy. Offer to make it heavier: measure the stem with `anatomy` on n and H, then
   `offsetPaths {horizontal: d, vertical: e}` in the new master only (each step's `master` set to it), with
   d = (target stem - stem) / 2. Thin strokes need less than stems: with e = d they gain as much, and the letter loses
   its contrast. Take e = d x (thin stroke / stem), which keeps the contrast, unless the designer gives a number.
   An offset also raises tops and lowers bottoms by e. Put heights back only in glyphs that span one band, bottom
   on the baseline and top on the x-height or cap height with no other line inside (n, o, x, H, O): `transformPoints`
   on the whole layer, `matrix: [1, 0, 0, k, 0, f]` with k = h / (h + 2e) and f = yMin - k (yMin - e), where yMin
   and h are the glyph's bounds and height in that master from `metrics` before the offset. Do not scale glyphs
   that cross a second line (h, b, d, p, g, accented letters): one scale cannot keep both the x-height and the
   ascender, and the shoulder would drift. Leave them and list them with how far each line moved (e). The offset also cuts each
   sidebearing by d: end each glyph's steps with `setSidebearings {left: L, right: R}`, its sidebearings read from
   `metrics` before the offset, unless the designer wants the Bold looser. A request that changes more than 20
   glyphs in all comes back as a proposal: say so.
   This is a first draft: counters shrink by 2d. When the designer wants to keep them, move only the outside: in a
   letter with a closed counter, `offsetPaths` with `paths` set to the outer path and the whole difference as its
   distance. The letter then gets wider, or its sidebearings tighter; say which.
5. `check` with `glyphs: "all"` for compatibility, then `interpolate` n and o at the instances; report the stem at each
   and any glyph that will not interpolate or whose counter collapses (`collapsed`, areaRatio near 0).

## Weights that are not 100 to 900

A master may sit at the stem width it has, such as 17 or 220. Apps read the user weight as CSS
does, with Regular at 400 and Bold at 700, so map it:
one `setAxis {axis: "wght", minimum: 300, default: 300, maximum: 700, map: [[300, 17], [700, 220]]}`, where each pair
is [user, design]. The default is the user weight of the default master. Masters stay where they are.

## Rules

- Axes, masters and instances are structural: they apply to the whole font in one step.
- Leave overlapping strokes overlapped. Merging them in each weight can break the match between masters; a static
  export merges them itself. If the designer asks for it, do it last and `check` compatibility after.
- Outline changes go in the new master only. Never offset the master the designer drew.
- Report the axis range, the masters and their locations, the instances, the glyphs whose heights moved by e, and
  what still needs drawing.
