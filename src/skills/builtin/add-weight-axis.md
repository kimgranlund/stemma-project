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
   `offsetPaths {distance: d}` in the new master only (each step's `master` set to it), with d = (target stem - stem) / 2.
   An offset also raises tops and lowers bottoms by d. Put heights back only in glyphs that span one band, bottom
   on the baseline and top on the x-height or cap height with no other line inside (n, o, x, H, O): `transformPoints`
   on the whole layer, `matrix: [1, 0, 0, k, 0, f]` with k = h / (h + 2d) and f = yMin - k (yMin - d), where yMin
   and h are the glyph's bounds and height in that master from `metrics` before the offset. Do not scale glyphs
   that cross a second line (h, b, d, p, g, accented letters): one scale cannot keep both the x-height and the
   ascender, and the shoulder would drift. Leave them and list them with how far each line moved (d). The offset also cuts each
   sidebearing by d: end each glyph's steps with `setSidebearings {left: L, right: R}`, its sidebearings read from
   `metrics` before the offset, unless the designer wants the Bold looser. More than 20 glyphs comes back as a
   proposal: say so.
5. `check` with `glyphs: "all"` for compatibility, then `interpolate` n and o at the instances; report the stem at each
   and any glyph that will not interpolate or whose counter collapses (`collapsed`, areaRatio near 0).

## Rules

- Axes, masters and instances are structural: they apply to the whole font in one step.
- Outline changes go in the new master only. Never offset the master the designer drew.
- Report the axis range, the masters and their locations, the instances, the glyphs whose heights moved by d, and
  what still needs drawing.
