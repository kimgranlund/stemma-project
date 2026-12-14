---
name: harmonize-curves
description: Find kinked smooth nodes and curves whose curvature jumps or whose handles are uneven, and fix them so curvature runs on through each node.
tags: [node-type:smooth-node, node-type:super-smooth-node, property:continuity, property:tension]
triggers: ["smooth the curves", "kinks", "harmonize", "even out the tension", "lumpy curves", "bumps"]
tools: [context, find, measure, inspect, edit, check]
ops: [setNodeType, balanceHandles, setTension]
---
# Harmonize the curves

A smooth node can still show a bump: its handles are out of line (a kink, continuity G0), or they are in line but the
curvature on each side differs (G1). Harmonizing slides the node along its handle line until the curvature matches
(G2), which `setNodeType` with type `g2` does; the handles do not move.

## Steps

1. Call `context`. The scope is the selection, the glyph in view, or the glyphs the designer named.
2. Kinks first: `find` `<glyphs> / <master> >> node[smooth][continuity=G0]`. Fix them with `setNodeType {ids, type:
   "smooth"}`, which lines the handles up on their length-weighted mean angle.
3. Uneven handles before harmonizing, since balancing changes curvature: `find` `... >> segment` and `measure tension`
   on the set. Where a segment's two tensions differ by more than 0.1, `balanceHandles {segments}`. If the designer
   said "rounder" or "flatter", use `setTension` toward 0.75 or 0.55 instead.
4. Curvature jumps last: `find` `... >> node[continuity=G1]` (only smooth joins can be G1) and report the count per glyph. Harmonize them
   with `setNodeType {ids, type: "g2"}`, after any balancing in the same edit. This moves each node a little along
   its tangent; say so.
5. Node types and harmonizing are structural, so they run in every master; balancing and tension are per master.
   Batch the steps into one `edit` with the why. More than 20 glyphs comes back as a proposal.
6. `find` the G0 and G1 nodes again with `node[continuity=G1]`: a harmonized node is typed g2, so `node[smooth]` no
   longer matches it. A g2 node that still measures G1 is off by the rounding to whole units on commit; do not repeat
   the edit for it. `check` the glyphs. Report nodes lined up, nodes harmonized, segments balanced, and anything left
   (a node between a line and a curve stays G1 by design).

## Rules

- Never harmonize a node the designer typed as a corner.
- Run per-master steps in every master only when the designer asks.
