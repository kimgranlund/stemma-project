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
2. Ask whether the designer wants a fixed line height (for example 1.2 em); a number in the request wins. Otherwise:
   - typo and hhea ascender = the master ascender, descender = the master descender, line gap = the line height
     minus (ascender - descender), or 0 with no line height given. Split any extra evenly when the ascender and
     descender are taken from the extremes instead;
   - win ascent = at least the highest yMax, win descent = at least minus the lowest yMin (a positive number), so
     nothing is clipped;
   - Use Typo Metrics on.
3. One `edit`: `setLineMetrics {typoAscender, typoDescender, typoLineGap, hheaAscender, hheaDescender, hheaLineGap,
   winAscent, winDescent, useTypoMetrics: true}`. It writes every master and moves no outline.
4. Report each value and where it came from, and the line height that results (typo ascender - descender + gap,
   over the units per em).

## Rules

- Descenders are negative except win descent, which is positive.
- One set of line metrics for the family: the same numbers in every master.
