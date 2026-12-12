---
name: outline-review
description: Review a glyph's outlines without changing them - direction, compatibility, open paths, handles and missing extremes.
tags: [model:check, check:wrong-direction, check:incompatible, check:missing-extremum]
triggers: ["review the outline", "anything wrong with", "is this ready", "check the glyph", "health check"]
tools: [context, check, find, inspect, measure]
---
# Outline review

A read-only pass: this skill finds problems and explains them, and never changes the font. The designer decides
what to fix afterwards.

## Steps

1. Call `context` for the glyph and masters in view.
2. Call `check`: it reports path direction, compatibility between masters, open paths and handle problems.
3. Look for missing extremes with `find` on `@current / all >> extremum` and compare with the nodes that sit on
   extremes; also run `find` for handles with low or high tension, such as
   `@current / all >> handle[tension<0.4]`, and `inspect` what it returns.
4. Group the findings by kind and master, name each node by its id, and say what each problem does to the outline
   (a wrong direction fills a counter; an incompatible master can't interpolate).

## Rules

- Never edit. If the designer asks for a fix, finish the review first; the fix is a new request.
- Report counts, then the three most important findings, in plain sentences.
