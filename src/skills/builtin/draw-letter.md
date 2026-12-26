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
3. Call `draw` with the letter. Built-in skeletons: H I L T E F K V A X Y Z N O and l i v x z k o n h m u r. For another
   letter, take its parts from a letter it is related to (below), or explain that it has no built-in skeleton. Pass a skeleton
   (`describe draw` shows the shape) when the designer described the construction or asked for related letters.
   Build it from the ready-made parts `describe skeleton` lists (stem, bar, arch, bowl, round, arc, leg, diagonal)
   before you write a curve of your own: their joins, handles and widths are already right in every master.
4. Read the result: the measurements used in each master and every value it had to assume (for example capitals
   measured on the lowercase because the font has no H, O or V). Report them; never present an assumed value as
   measured.
5. Look at every master before you say the letter is done, not only the one in view: a bowl that is open in the Light
   can be closed in the Bold. Call `anatomy` on the new glyph to confirm the stem widths it ended up with, and `check` for compatibility between
   masters. Report both in a sentence each.

## One outline

`draw` leaves the strokes overlapping, so each part can still be changed. Only when the designer asks for one outline,
join them with `edit` `removeOverlap` as a second step. It comes back as a proposal; once it is accepted the letter
is one outline, with one more for each counter.

## Which letters give which

- n gives h, m, u and r. o gives c, e, d, b, p and q. H gives I, L, E, F and T. O gives C, G, Q and D.
- s, g, a and k need shapes of their own. S takes its endings from C and its weight from O.
- In b, d, p and q, take the `bowl` part and start it at the stem's centre line, so the two overlap. The bowl
  opens to the right: for d and q write the b or p and give each part `flip: "mirror"`. A bowl that only
  touches the stem makes the join too heavy. A whole `round` over the stem is clean only while its round stroke is no
  wider than the stem; in a Bold it is often wider and shows as a lump on the stem.

## Rules

- Use this skill only when the letter should come from the font's measurements. When the designer gives the shape
  itself ("a rectangle from x 60 to 120"), the numbers are parameters: don't load this skill, use `edit` instead.
- A drawn letter is a starting point built from straight and oval strokes: its joins are plain overlaps and it has no
  optical corrections. Say so if the designer asks how finished it is, and name what is left to do by eye: thin the
  arch where it leaves the stem (n, h, m, r), thin a bowl where it meets its stem, and open joins that look clogged.
- State only numbers the tools returned.
