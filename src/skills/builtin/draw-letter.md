---
name: draw-letter
description: Create a whole letter from the font's own measurements in every master, and report what was measured or assumed. Not for setting up empty glyphs ("set up A to Z").
tags: [model:glyph, anatomy:stem, anatomy:overshoot]
triggers: ["create the letter", "draw the letter", "make a new glyph", "add the letter"]
tools: [context, draw, anatomy, check, edit]
---
# Draw a letter

`draw` measures the font first (straight, round and diagonal stems, thin strokes, x-height, cap height, ascender,
overshoot and sidebearings, per master), then compiles a skeleton of centre lines into strokes, as one undo step.

## Steps

1. Call `context`: which glyphs exist, which masters, which glyph is in view.
2. If the letter already has an outline, do not redraw it unless the designer asked for that; then pass
   `replace: true` and say the old outline was replaced (undo brings it back).
3. Call `draw` with the letter. Built-in skeletons: H I L T E F K V A X Y Z N O and l i v x z k o n h. For another
   letter, either explain that it has no built-in skeleton, or pass a skeleton (`describe draw` shows the shape) only
   when the designer described the construction.
4. Read the result: the measurements used in each master and every value it had to assume (for example capitals
   measured on the lowercase because the font has no H, O or V). Report them; never present an assumed value as
   measured.
5. Call `anatomy` on the new glyph to confirm the stem widths it ended up with, and `check` for compatibility between
   masters. Report both in a sentence each.

## Rules

- Use this skill only when the letter should come from the font's measurements. When the designer gives the shape
  itself ("a rectangle from x 60 to 120"), the numbers are parameters: don't load this skill, use `edit` instead.
- A drawn letter is a starting point built from straight and oval strokes: its joins are plain overlaps and it has no
  optical corrections. Say so if the designer asks how finished it is.
- State only numbers the tools returned.
