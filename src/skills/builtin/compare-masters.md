---
name: compare-masters
description: A read-only scrub of the designspace - every glyph checked for compatibility and at each instance and axis end, flagging collapsing counters and paths that flip.
tags: [model:master, model:instance, check:incompatible, model:axis]
triggers: ["check interpolation", "does it interpolate", "compare masters", "what happens at", "will it export"]
tools: [context, check, landmarks, interpolate]
---
# Compare the masters

Masters interpolate only when every glyph has the same paths and points in the same order and direction. Even then a
counter can collapse or a path flip between masters, at an instance or past the end of an axis.

## Steps

1. Call `context` for the axes, masters and instances.
2. `check` with `glyphs: "all"`. List incompatible glyphs first: nothing else is meaningful for them.
3. `landmarks` on each glyph that fails or looks twisted: it names the start node, direction or path order that fits
   the reference master and the steps that would repair it.
4. `interpolate` the glyphs with counters (a b d e g o p q and the capitals with bowls) at every instance
   (`at: ["instances"]`) and at the axis ends; collect `collapsed` paths and areaRatio below 0.25.
   When one letter blends badly and its masters are compatible, suggest an intermediate layer in that letter alone
   (`addIntermediate`, at the location where it fails), not a new master for the whole font.
5. Report a short table: glyph, where, what. Change nothing; offer the repairs from `landmarks` and any intermediate layer as one batch for the
   designer to approve.

## Rules

- This skill cannot edit: it lists only read-only tools.
