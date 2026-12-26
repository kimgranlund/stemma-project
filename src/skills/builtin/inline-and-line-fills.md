---
name: inline-and-line-fills
description: Cut an inline channel along a letter's strokes, or draw the letter as lines instead of solid ink - choose the pattern, the end and the widths, and explain a refusal.
tags: [treatment:inline, treatment:fill-lines]
triggers: ["inline", "engraved", "line fill", "fill with lines", "multiline", "op art", "hatching", "lines instead of solid"]
tools: [context, find, anatomy, cuts, apply, tune, edit, check, view]
ops: [detachTreatment]
---
# Inline and line fills

Both are live treatments: they follow the letter while it is edited, and the solid outline stays under them.

## Which one

- **`inline`** cuts one channel of paper colour along the middle of each stroke. An outline drawn round a letter is
  not an inline.
- **`fillLines`** replaces the solid ink with lines:
  - `flow` (the default) runs lines along each stroke, through joins and round counters;
  - `concentric` draws rings inside each other: it suits rounds and shapes with one counter at most;
  - `hatch` draws straight parallel lines at one angle. It ignores the strokes, so it works on any shape, but its lines
    do not blend between weights: not for a variable font.

## Steps

1. Call `context`. The scope is the selection, the glyph in view, or the glyphs the designer named.
   If the letter already has an inline or a line fill, read it with `cuts` and change it with `tune`, giving only what
   the designer asked to change: a second `apply` would draw it again at the default sizes. `detachTreatment` in `edit`
   takes it off.
2. Pick the treatment and pattern from the words above. If two fit, take the first and say which.
3. For an inline, read the stems with `anatomy`: the thinnest stroke must be at least twice as wide as the
   channel. A curved stroke can be thinner than the stems, and then the result refuses the channel and says so. Choose the end: `stop` (the default) keeps a bridge of ink at each end; `through` opens every end, so the
   letter can fall into pieces. If the designer asked for the line to run out, do it and say afterwards which ends
   opened and that it is one undo; if not, offer it.
4. `apply` with the treatment, the target and only the parameters the designer named.
5. Read the result per master. A letter that is refused in one master says why: take the cure the reason names (a
   lighter weight, fewer lines, another pattern) and offer it; do not try values until one passes.
6. `check`, then report the pattern, the widths used, and every glyph that was left out with its reason.

## Rules

- Never bake unless the designer asks.
- State only numbers the tools returned.
