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
3. Uneven handles: `find` `... >> segment` and `measure tension` on the set, and report segments whose two tensions
   differ by more than 0.1. Uneven tension is often deliberate (a shoulder, a terminal), so balance only when the
   designer asks ("even out the tension", "balance the handles"): then `balanceHandles {segments}` before harmonizing,
   since balancing changes curvature. For "rounder", "squarer", "fuller" or "flatter", follow the
   section below instead.
4. Curvature jumps last: `find` `... >> node[continuity=G1]` (only smooth joins can be G1) and report the count per glyph. Harmonize them
   with `setNodeType {ids, type: "g2"}`, after any balancing in the same edit. This moves each node along its
   tangent; say how far. A large move means that one handle is far out of place, or that the tension on the two sides
   differs a lot: name that curve, since evening it out first may be what the designer wants.
5. Node types and harmonizing are structural: typing a node g2 slides it in every master, not only the one in view.
   When the font has more than one master, say so before the edit and report how far each node moved in each master;
   if the designer wants only the master in view, stop and say harmonizing cannot be limited to one master yet.
   Balancing and tension are per master, in the master in view. Batch the steps into one `edit` with the why. A
   request that changes more than 20 glyphs in all comes back as a proposal.
6. `find` the G0 and G1 nodes again with `node[continuity=G1]`: a harmonized node is typed g2, so `node[smooth]` no
   longer matches it. A g2 node that still measures G1 is off by the rounding to whole units on commit; do not repeat
   the edit for it. `check` the glyphs. Report nodes lined up, nodes harmonized, segments balanced, and anything left
   (a node between a line and a curve stays G1 by design).

## Rounder, squarer, fuller and flatter

- **Rounder** is closer to a circle: `setTension` to 0.55. A curve above that gets shorter handles, one below it
  longer ones.
- **Squarer** is the opposite of rounder: `setTension` toward 0.75. **Fuller** asks for the same longer handles.
- **Flatter** is below a circle: `setTension` toward 0.45, so the curve runs closer to its chord.
- A number in the request wins. Read the tension first: a curve that is already at the value needs no edit; say so.
- Changing only the outer curve changes the stroke too: longer handles make it heavier at the shoulder, shorter ones
  lighter. To keep the weight, set the inside curve as well. No tool measures the width of a curved stroke: report the
  tension before and after, and say which way the weight went.

## Rules

- Never harmonize a node the designer typed as a corner.
- The designer who calls this skill on a glyph wants its jumps harmonized: do it. If something else would also help, such
  as one handle longer than its siblings, do not stop to ask; name it in the report. That it runs
  in every master is no reason to stop either.
- Run per-master steps in every master only when the designer asks.
- Never balance handles the designer did not ask to balance.
