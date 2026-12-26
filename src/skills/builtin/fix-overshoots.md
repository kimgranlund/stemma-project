---
name: fix-overshoots
description: Make round and pointed letters reach past the baseline and x-height or cap height into the master's overshoot zones, so they look as tall as the flat letters. Sets the zones first if there are none.
tags: [anatomy:overshoot, geometric-detail:extremum, property:x-height, property:baseline]
triggers: ["overshoots", "the o looks small", "rounds too short", "alignment zones", "overshoot"]
tools: [context, metrics, find, inspect, edit, check]
ops: [setMaster, moveNodes]
---
# Fix the overshoots

A round letter that stops exactly at the x-height looks smaller than the n beside it, so rounds and points reach a
little past each line, often around 2% of the x-height or cap height. Each master stores a signed zone per metric line
(`zones.xHeight: 12` reaches 12 above it, `zones.baseline: -12` 12 below).

## Steps

1. Call `context`. Each master in `designspace` shows its `metrics` and any `zones`. If a master has none, propose
   them once for the whole batch: about 2% of each height, rounded (10 at an x-height of 500, 14 at a cap height of
   700, and the x-height's value below the baseline); keep every zone under 25 units. A number in the request wins.
   Set them with `edit` `setMaster {master, zones: {...}}`.
2. Find the rounds that stop short, per master, with one `find` per line, for example the x-height of 500:
   `o,c,e,s,a,g,q,d,b,p,n,m,h,u / Light >> extremum[y>=495][y<=505]`, and the baseline: `... >> extremum[y>=-5][y<=5]`.
   The round arch of n, m and h and the bowl of u overshoot too, usually a little less than the o. Use
   capitals with the cap height the same way. Pointed letters (A apex, v and w vertices) are corners: use
   `corner[convex]` with the same y range.
3. `inspect` the set to read each node's y. The move is dy = line + zone - y for tops and dy = zone - y for bottoms,
   rounded; never past the zone.
   Moving only the outside also makes the stroke thicker, by dy at the extreme and less at the shoulder. To keep the
   stroke, move the counter's extreme by the same dy. Say which you did.
4. One `edit` per master: `moveNodes {ids, dx: 0, dy}` per glyph, handles following, `master` set. Smaller rounds
   (c, s) often sit a little inside the o's overshoot on purpose: leave nodes that are already inside the zone.
   A request that changes more than 20 glyphs in all comes back as a proposal: say so.
5. `check` the glyphs: it flags any node past an overshoot zone of its master.
6. Report, per master, each glyph and how far it moved, and what was left because it was already in the zone.

## Rules

- Each master is edited on its own; zones are per master.
- Never move flat tops and bottoms (x, H, the ends of stems and serifs) into the zone: only round extremes and points.
- D, P, R and B are flat where their bowls run into the stem: those straight runs sit on the line. Only a curve's
  own extreme overshoots.
