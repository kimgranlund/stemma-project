---
name: ink-traps
description: Add ink traps to the sharp inside corners of a glyph, live, so the joins stay open at small sizes.
tags: [treatment:ink-trap, geometric-detail:concave-corner, anatomy:crotch]
triggers: ["ink trap", "ink-bleed well", "fills in at small sizes", "open up the joins"]
tools: [context, find, inspect, cuts, apply, tune, check]
---
# Ink traps

An ink trap is a notch cut into an inside corner, so ink that spreads in print or on screen fills the notch instead of
rounding the corner shut. Stemma draws traps as a live treatment: each one follows its corner while the designer edits,
and it is only turned into ordinary nodes when someone asks to bake it.

## Steps

1. Call `context` to learn the glyph in view, its masters and the selection. "These corners" means the selection;
   with no selection, work on the glyph in view.
   To change traps that are there already, read them with `cuts` and change them with `tune`.
2. Find the targets before changing anything:
   `find` with `@current / all >> corner[concave][sharp]` (sharp means a turn of 85 degrees or more, the font's
   `sharpCornerTurn`). If the designer gave an angle, use it as `turnAngle>=N`. Tell the designer the count and the
   reading `find` returned. If nothing matches, say so and stop.
3. In a font drawn with overlapping strokes, the join where a shoulder meets a stem is only a corner of the ink
   outline. `apply` already looks at the ink outline, so pass the same selector to `apply` rather than a node id.
4. `apply` with treatment `inkTrap`, the `$c` handle from step 2 as target, and only the parameters the designer
   named. Depth and aperture take units (`30`), stems (`0.5stem`) or em (`4%em`); shape is `notch` or `round`.
   Leave the rest to the font's defaults (`describe inkTrap` shows them). Keep the mode `live` unless the designer
   asked to bake.
5. Read the result: how many traps were placed per master, and every skipped corner with its reason (outside corner,
   smooth point, a trap that would cut through the stroke). A target that fails in one master is skipped in all of
   them, so masters stay compatible.
6. Call `check` and report anything new it found.

## Rules

- Treatments run in every master; never place traps master by master.
- Baking a trap at an overlap removes overlap, so it comes back as a proposal: say so and let the designer accept it.
- Report the count, the depth and aperture used, and the skips in two or three sentences.
