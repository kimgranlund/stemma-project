---
name: spacing-from-sides
description: Set a glyph's sidebearings from the font's straight and round sides, one master at a time.
tags: [property:sidebearing, property:spacing, anatomy:stem]
triggers: ["space the", "sidebearings", "fix the spacing", "too tight", "too loose"]
tools: [context, metrics, anatomy, inspect, measure, edit, check]
ops: [setSidebearings, setWidth]
---
# Spacing from sides

Classic spacing starts from two control glyphs: a straight-sided one (n for lowercase, H for capitals) and a round
one (o, O). A straight side of a new glyph takes the control's straight sidebearing; a round side takes the round one.

## Steps

1. Call `context`. It lists the width and the left and right sidebearings of the glyph in view in every master.
   Ask which glyph to space if the request does not say and nothing is in view.
2. Read the control glyphs' sidebearings per master with `metrics` (any glyph, every master, without changing the
   view). To give one glyph another's sidebearings ("space the v like the o"), read the other glyph the same way.
   If a control glyph does not exist, say so and ask which glyph to take the values from. Never invent a value.
3. Decide each side of the target from its shape: `anatomy` reports vertical stems; a side whose outermost points sit
   on a vertical stem is straight, and a side made of a curve's extreme is round. A diagonal side (w, y, k, x and
   the capitals like them) takes the sidebearing of v, or of V for capitals: the third control. When the font has
   neither, or the target is v itself, say so and ask, or use the value the designer gave.
4. Apply with one `edit` per master: `setSidebearings` with `left` and `right`, the step's `master` set to that
   master's name. Sidebearings are measured on the outline's exact bounding box, and setting the left moves the
   outline and keeps the right.
5. Report the values per master, which control each came from, and `check` the glyph.

## Rules

- Each master is edited on its own; that is why there is one edit per master.
- "Set to 60" and "add 10" are different requests. For "add 10", read each master's value and set it plus 10. One
  number set in every master removes the difference between them: do that only when the designer asks for it.
- A number in the request is a parameter: "60 on the left" means left 60, whatever the controls say.
- Only setSidebearings and setWidth may change the font while this skill is active.
