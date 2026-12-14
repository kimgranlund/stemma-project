---
name: vertical-metrics
description: Set the line metrics (typo, hhea and win) from the font's own tallest and deepest glyphs, with Use Typo Metrics on, so lines space the same in every app and nothing is clipped.
tags: [property:ascender, property:descender, property:units-per-em, model:font]
triggers: ["vertical metrics", "line height", "accents get clipped", "line spacing differs between apps", "typo metrics"]
tools: [context, metrics, edit]
ops: [setLineMetrics]
---
# Vertical metrics

A font carries three sets of line metrics: typo (OS/2 sTypo*), hhea (macOS and most browsers) and win (OS/2
usWinAscent and usWinDescent, which Windows also uses to clip). They should agree, and Use Typo Metrics tells apps to
use the typo set.

## Steps

1. Call `context` for the masters and units per em. Read every glyph in every master with `metrics`
   (`glyphs: ["all"]`): the highest yMax (often a stacked accent such as Abreveacute) and the lowest yMin (g, j, a
   cedilla). Name the glyphs they come from.
2. Work out the values. A line height or a value in the request wins; otherwise default to a line of 1.2 em:
   - typo ascender = the higher of the master ascender and the tallest accented capital (Abreveacute, Aring) if the
     font has one; typo descender = the lower of the master descender and the deepest descender (g, j, p);
   - if ascender - descender is less than 1.2 times the units per em, add the difference, half above and half below
     (rounded), so the line is 1.2 em with line gap 0. Never shrink a span that is already taller;
   - hhea ascender, descender and line gap = the typo values, so every platform sets the same line;
   - win ascent = at least the highest yMax, win descent = at least minus the lowest yMin (a positive number), so
     no glyph is clipped;
   - Use Typo Metrics on.
   Say which default you used and that 1.25 to 1.3 em is common for text faces if the designer wants more air.
3. One `edit`: `setLineMetrics {typoAscender, typoDescender, typoLineGap, hheaAscender, hheaDescender, hheaLineGap,
   winAscent, winDescent, useTypoMetrics: true}`. It writes every master and moves no outline.
4. Report each value and where it came from, and the line height that results (typo ascender - descender + gap,
   over the units per em).

## Rules

- Descenders are negative except win descent, which is positive.
- One set of line metrics for the family: the same numbers in every master.
- Line gap stays 0 unless the designer asks for one: the space goes into the ascender and descender instead.
