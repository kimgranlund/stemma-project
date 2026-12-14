# Line-fill treatment (#295)

> Exported from the live design doc: https://claude.ai/artifact/Kpg78B2ZseaDyQ3fENS7GU

14 December 2026 · Kim Granlund. Built in slices: slice 0 (the shape target kind) is PR 321; slice 1 (the concentric pattern) is `src/treatments/fillLines.js`.

## Goal and scope

A live treatment, `fillLines`, draws a glyph's shape as thin lines instead of solid ink, as in engraved or op-art display type (issue #295). Kim chose on 14 December 2026 that the lines follow the glyph's **skeleton** (its centre line, computed from the outline), with a second **concentric** mode of offset rings for shapes like 0.

In scope: attach, tune, bake and export the treatment, with the same strand count in every master so the result interpolates.

Out of scope for now: a colour-font output (outline layer plus line layer), guide strokes drawn by the designer, splitting a figure into regions (ball, bowl, spine, tail) with a rule each, which moved here from #299 and comes after slice 4, and merging strands across a junction.

## Model

The treatment attaches the way `inkTrap` and `serif` do: one entry in `layer.treatments`, drawn live and baked to ordinary paths by `bakeTreatments`. Export already draws live treatments in, so OTF, TTF and the variable font get closed paths, and `omitSkipped` keeps working.

- **Target.** A new target kind, `shape`: the whole glyph (`{ shape: '*' }`) or one path (`{ shape: 'p2' }`). Adding a target kind touches `treatments/index.js` and `targets.js`, which are a shared contract (rule X9), so that change lands in its own small PR first.
- **Drawn result.** The target's contours are replaced by the strands. Each strand is a thin closed ribbon, so the glyph stays an ordinary filled outline.
- **Parameters.**

| Parameter | Meaning | Default |
| --- | --- | --- |
| `pattern` | `concentric` (closed lines across the stroke) or `flow` (along the skeleton) | `concentric` (open question: switch the default to `flow` once junctions are built) |
| `count` | Lines across a stroke, 1 to 40 | 8 |
| `weight` | Line weight: units, `'0.05stem'`, `'0.5%em'` or per master | `'0.08stem'` |
| `inset` | Gap left at the outline and the counter (concentric) or at both walls (flow) | 0 |

`count` is one number for every master, so every master draws the same strands. `spacing` is not a parameter in v1, because a fixed spacing would give different counts in different masters.

## Concentric mode

The concentric pattern draws `count` rings inside the outline, each one a band `weight` wide at an even step inward. It suits round shapes and the balls of op-art figures.

1. Flatten the target to polygons. For the whole glyph, take its ink outline first, so overlapping paths are one shape. Group the polygons into parts: each outer contour with the counters inside it.
2. Lay 64 spokes across each part. A spoke runs from a point on the outline to the matching point on the counter, paired by length along each from the point below the part's centre, counterclockwise. A part with no counter gets spokes to its deepest point.
3. On each spoke, solve for the point where the share of the way across the stroke is `(j − ½) / count`. The share is `a / (a + b)`, where `a` and `b` are the exact distances to the outline and to the counter, each less the inset. With no counter it is `a` over the deepest point's depth.
4. The 64 points of line `j` are its centre line. Offset them by half the weight each way to get a ribbon of two closed contours. The outer edge runs the way the glyph's outer contours do, the inner edge the other way.

Every master therefore gives the same contours with the same point counts, starting at the same place. The treatment reports `drawn: false` with the reason, rather than drawing an outline that cannot interpolate, when a part has two counters (8, B), when a spoke leaves the part (a waist, as in n), or when a line folds back on itself. On the sample o a frame redraws in about 1 ms with 8 lines, inside the 4 ms budget.

A line's two edges are offset from its centre line with mitred corners, so a ring in a square shape keeps its corners sharp. Where a corner is tighter than half the weight, the few edge points that run backwards past it collapse onto the corner, keeping the point count. A line whose edge would lose more than a quarter of its points, or loop back over itself, is refused as too tight for the weight. An inset must stay under half the shape's thinnest stroke (or under its deepest point when it has no counter).

**Targets.** `shape:*` fills every closed path of the glyph. `shape:p2` fills that path and the counters directly inside it, which the lines replace too; a counter on its own is refused. A line-fill and any other treatment on the same paths refuse each other, in either order: the line-fill would throw the other one away.

## Flow mode

Flow mode runs `count` strands along each stroke, spread across its width, so they fan out where the stroke swells and pinch where it thins. That gives the issue's reference look: the 2's spine fanning into its swash foot.

1. **Skeleton.** From the same distance field, thin the shape to its medial axis. Prune spurs shorter than their own width, then read the axis as a graph: branches between end points and junctions, each with its centre line `c(s)` and half-width `w(s)`.
2. **Strands.** Along each branch, strand `k` of `count` sits at `c(s) + n(s) · t_k · (w(s) − inset)`, where `t_k` runs evenly from −1 to 1 and `n(s)` is the normal. Each strand is a ribbon `weight` wide, sampled at a fixed number of points per branch.
3. **Terminals.** At an end point the strands run on along the branch's tangent until they meet the outline, so a ball or a flat ending is filled to its edge.
4. **Junctions.** Strands stop at the edge of the junction's widest inscribed circle, leaving a small open joint. Merging strands from two strokes across a junction is later work (open question 2 in the issue).

Branches are ordered by where they start (bottom to top, then left to right), so the same drawing gives the same strand order in every master.

**Built in slice 2: one stroke.** A stroke with no counter and no junction is one branch, so slice 2 needs no skeleton yet: it splits the outline at its two ends into two walls and runs the strands between them.

1. **Ends.** A corner is where the outline turns 40° or more, measured between chords 1% of an em long either side, so a slightly rounded corner or a repeated node still counts. The ends are the two runs between corners that do not touch and whose lengths add up least: an I's top and bottom, a c's two cut ends. A stroke with no corners has round ends at the two points farthest apart; one with one to three corners is refused, since it has no clear pair of ends. The lower end comes first, then the left one.
2. **The same ends in every master.** The ends are chosen once, in the glyph's first master, and named by the ids of their corner nodes. Every master runs its strands between those nodes, the same way, so a bar that leans the other way in Bold, or a stroke that is taller in one master and wider in another, still interpolates strand by strand.
3. **Walls.** Both walls are walked from the first end to the second and cut into 48 points of equal length. Cross-line `i` joins point `i` of each wall.
4. **Strands.** Strand `k` sits `(k + ½) / count` of the way along each cross-line, after `inset` is taken off both walls. So the strands end on both caps and fan with the walls, and the outer strands sit inside the outline, as concentric lines do. `count × weight + 2 × inset` must fit across the thinnest cross-line, or the request is refused (lighter weight or fewer strands). At a round end the strands stop together where the stroke is still that wide, rather than meeting in a point.
5. **Outline.** Each strand is one closed contour `weight` wide, with mitred bends, turning the outline's way. Its ends lie along the end cross-lines, so a strand stops on a slanted cap instead of poking past it.

A cross-line that leaves the shape (a junction, as in n, or a bowl) is refused with its reason, as is a part with a counter; slice 3 brings the skeleton for those. On the I a frame redraws in well under the 4 ms budget (budget test).

## Masters and compatibility

Every master draws the same strands with the same point counts, or the treatment is not drawn there. The lines take the place, in the path list, of the first path they replace, and get fresh ids as every other treatment's new paths do. Masters correspond by path order and point count, which are the same in every master by construction, so instances blend the lines like any other compatible paths.

- The skeleton graph is compared across masters: the same number of branches and the same end points and junctions, in the same order. A master whose graph differs gets `drawn: false` with a reason such as "the skeleton of n has 3 branches in Light and 4 in Bold", and the other masters still draw. That is the rule other treatments already follow.
- `weight` and `inset` may differ per master (`{ Light: 4, Bold: 7 }`). `count` and `mode` may not.
- Interpolated instances blend the strands point by point, since the masters' strands correspond by id.
- `tune` changes `count`, `weight` and `inset` live, and cut mode draws the strands over the outline, as for other placed treatments.

## Slices

Five slices, each its own PR. Each is done when its checks pass and `npm run check` is clean.

| # | Slice | Done when |
| --- | --- | --- |
| 0 | `shape` target kind (shared contract, rule X9) | A treatment can attach to `{ shape: '*' }` or `{ shape: 'p2' }`; `targets.js` lists them; existing treatments unchanged |
| 1 | Concentric mode, live and baked | `apply fillLines * --pattern concentric --count 5` on o gives 10 contours in Light and Bold with equal point counts; the instance between them draws; bake and OTF export keep them (eval and unit test) |
| 2 | Flow mode on one stroke | On I and on a curved stroke, 6 strands run end to end and fan where the stroke widens (strand gap measured at two places); compatible across masters |
| 3 | Junctions and terminals | On n and 2: strands stop at junctions and reach the outline at terminals; a master whose skeleton differs reports `drawn: false` with the reason |
| 4 | Tune, cut mode and result sets | `tune` changes count and weight live; cut mode shows the strands; `apply fillLines $set` attaches to many glyphs as one undo step |

Registering the treatment leaves what the model sees unchanged: `node evals/modelView.mjs` gives the same hashes as main, so slice 1 needs no keyed live run (rule X10).

## Decisions

- **2026-12-14. Strands follow the skeleton, with a concentric mode for round shapes (Kim, on a decision card).** The skeleton is computed from the outline, so it needs no extra drawing and stays live when the outline is edited.
- **2026-12-14. `count` is fixed across masters; strands are resampled polylines in v1 (recommended, open to review).** A fixed count and fixed point counts make the strands compatible by construction. Fitting them to cubics with a fixed segment count is a later refinement.
- **2026-12-14. The strands replace the target's outline when live (recommended, open to review).** A `keepOutline` option, for a solid letter with lines cut into it, can come later.
- **2026-12-14. The concentric pattern is solved on spokes with exact distances, not on a raster.** A distance field traced by marching squares took about 12 ms a frame on o and folded lines on a coarse grid. Spokes give exact, fold-checked lines in about 1 ms, and need no import from `src/reference/`.
- **2026-12-14. A path target brings its counters, and a line-fill refuses to share paths with another treatment (review of PR 322).** Filling an o's outer path round its counter but leaving the counter as a stray contour drew a filled disc; and a line-fill drawn after an ink trap silently threw the trap away.
- **2026-12-14. Lines keep their place in the path list; ids stay fresh (review of PR 322).** The earlier promise of ids such as `lf1/s3/n12` is dropped: every treatment makes its new paths with fresh ids, and order plus point count already make the masters compatible.
- **2026-12-14. Flow on one stroke runs between its two walls; the skeleton waits for junctions (slice 2).** A single stroke has one branch, so its walls give the strands directly, exactly and fast. Strands sit at `(k + ½) / count` across, not evenly from −1 to 1 as first planned, so the outer strands stay inside the outline and both patterns space lines the same way.
- **2026-12-14. Flow's ends come from the first master, by node id; strands must fit; round ends stop short (review of PR 323).** Choosing the ends in each master let a leaning or stretched master run its strands the other way while still passing as compatible. A weight wider than the stroke allows overlapped the strands and pushed them past the outline, and round ends gathered every strand into one solid point.
- **2026-12-14. The treatment is `fillLines`, and its first parameter is `pattern`.** The vocabulary already has `lineFill` as the specimen trait (#299), and `apply --mode` already means live or bake. The default pattern is `concentric` until flow is built.
