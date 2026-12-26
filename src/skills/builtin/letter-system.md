---
name: letter-system
description: Plan or judge a set of letters - what to draw first, widths, bar heights and arm lengths shared between letters, and whether the letters look like one family in words.
tags: [anatomy:stem, anatomy:counter, property:spacing, design-quality:proportion]
triggers: ["what should I draw first", "belong together", "look like one family", "keep them even", "all my capitals", "consistent letters"]
tools: [context, metrics, anatomy, measure, draw, view, edit, check]
ops: [moveNodes, setWidth, setSidebearings]
---
# Letters as a set

A set of letters looks like one family when it shares a few values. Change a shared value, not single points.

## Steps

1. Call `context`: which glyphs and masters exist.
2. **What to draw first.** n, o, H and O, then v or V. Together they show stem, round, arch, diagonal and crossbar,
   and the rest take their parts from them: n gives h m u r, o gives c e d b p q, H gives I L E F T, O gives C G Q D.
   Name what the font has and the next letter to draw.
3. **Widths.** Think of a width as stems plus counters: H is two stems and a counter. Read both with `anatomy` and
   `metrics`. When letters get heavier, let the width grow by part of what the stems gained, so the counters
   shrink by less than the stems grow, or the letters close up.
4. **Shared values.** Crossbar height (H, E, F, A, and e), arm length (E, F, L, T) and a few widths (narrow, normal,
   round, wide) belong to the set. When the designer changes one ("lower the crossbars on all my capitals"), measure
   it in every letter that has it: `anatomy` with `horizontal: true` gives each bar's nodes, and `measure` `y` of one
   node of a bar gives its height; the crossbar is the one between the top and the bottom. Name the letters, and change them all in one `edit`. A letter that differs on purpose, such
   as the low bar of A, moves by the same amount and does not take the same value.
   Check every master before you say it is done: a bar that sits well in the Light can close a counter in the Bold.
5. **Judging.** Read the letters in words, not alone. Compare the space inside the letters with the space between
   them; look for a dark join or a light letter; look at the rhythm of the stems. Suggest these tests to the designer:
   set the word "minimum", blur the line, turn it upside down. Report what you measured, and say what only the eye
   can decide.

## Rules

- State only numbers the tools returned. That letters look right together is a judgement: say so.
- Drawing or changing many letters comes back as a proposal: say so.
- A request to judge changes nothing. Offer the fix.
