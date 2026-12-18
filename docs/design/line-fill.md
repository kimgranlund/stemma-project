# Line-fill treatment (#295)

Status: spec.
Purpose: The line-fill treatment: a glyph drawn as thin lines following its skeleton, or as concentric rings, built in slices.

> Exported from the live design doc: https://claude.ai/artifact/Kpg78B2ZseaDyQ3fENS7GU

14 December 2026 · Kim Granlund. Built in slices: slice 0 (the shape target kind) is PR 321; slice 1 (the concentric pattern) is `src/treatments/fillLines.js`; slice 2 (flow along one stroke) is `src/treatments/flowLines.js`; slice 3 (the skeleton: junctions, terminals and counters) is `src/treatments/skeleton.js`. Slice 4 (tune, cut mode and result sets) adds a line-fill's own facts to `tune` and the Cuts pane, and a ghost that outlines new strands rather than marking each point.

## Goal and scope

A live treatment, `fillLines`, draws a glyph's shape as thin lines instead of solid ink, as in engraved or op-art display type (issue #295). Kim chose on 14 December 2026 that the lines follow the glyph's **skeleton** (its centre line, computed from the outline), with a second **concentric** mode of offset rings for shapes like 0.

In scope: attach, tune, bake and export the treatment, with the same strand count in every master so the result interpolates.

Out of scope for now: a colour-font output (outline layer plus line layer), guide strokes drawn by the designer, splitting a figure into regions (ball, bowl, spine, tail) with a rule each, which moved here from #299 and comes after slice 4, merging strands across a junction, and flow over overlapping paths (remove overlap first).

## Model

The treatment attaches the way `inkTrap` and `serif` do: one entry in `layer.treatments`, drawn live and baked to ordinary paths by `bakeTreatments`. Export already draws live treatments in, so OTF, TTF and the variable font get closed paths, and `omitSkipped` keeps working.

- **Target.** A new target kind, `shape`: the whole glyph (`{ shape: '*' }`) or one path (`{ shape: 'p2' }`). Adding a target kind touches `treatments/index.js` and `targets.js`, which are a shared contract (rule X9), so that change lands in its own small PR first.
- **Drawn result.** The target's contours are replaced by the strands. Each strand is a thin closed ribbon, so the glyph stays an ordinary filled outline.
- **Parameters.**

| Parameter | Meaning | Default |
| --- | --- | --- |
| `pattern` | `flow` (along the skeleton) or `concentric` (closed lines across the stroke) | `flow` (Kim, 14 December 2026) |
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

A stroke whose cross-lines would leave the shape (a junction, as in n, or a bowl), or that has a counter or one to three corners, is read as a skeleton instead. On the I a frame redraws in well under the 4 ms budget (budget test).

**Built in slice 3: junctions, terminals and counters** (`src/treatments/skeleton.js`). The skeleton is read from the outline itself, not a raster, by the shrinking-ball method (Ma, Bae and Choi, 2012):

1. **Samples.** Each loop (outer path counterclockwise, counters clockwise, so the inside is on the left) is sampled every em / 125 units from its first node. A corner sharper than 30° is a sample of its own, and a concave one (a crotch) gets a fan of samples whose normals turn from one side's to the other's, so the balls sweep round it.
2. **Balls.** From each sample a ball tangent to the outline there shrinks until no other sample lies inside it. The sample it last shrank to is the partner, and the point where the ball touches the other wall (on the outline between samples) is one end of a line across.
3. **Walls.** A pair whose contacts are less than 145° apart round the ball, or fewer than four radii apart along the outline, is a corner's spur or a cap, not two walls; those samples belong to no wall. That prunes the spurs a skeleton grows into every convex corner. A run is a stretch of wall samples whose partners move steadily along another stretch; where they jump, the outline has passed a junction, and where they come back along the run itself, it has turned round a terminal. Two runs that are each other's partners are the two walls of a branch.
4. **Lines across.** Each wall's samples give a line to their contact on the other wall; samples on a corner inside a wall take their partner from the samples either side, so the lines fan round a sharp bend (the 2's foot) instead of cutting it. The lines are kept in a steady order along both walls.
5. **Ends.** Between a branch's two walls lies a terminal: with two corners it is a cut end and the walls run on to them; otherwise it is a round end and they run to its tip, where the strands stop together once the stroke is too narrow to hold them all, as on one stroke. Where a branch's walls meet other branches' walls is a junction: the lines whose middle is inside the junction's widest inscribed circle are dropped, leaving a small open joint.
6. **Rings.** A branch whose walls run all the way round two loops (an o, or a 0 with no junction) is a ring: its strands are closed, 64 points each, drawn with two edges as concentric lines are.
7. **Strands.** Along each branch, the lines are spaced evenly by the length of their middle, 48 per strand, and strand `k` sits `(k + ½) / count` of the way across each, after `inset` off both walls, exactly as on one stroke. Where a strand bends tighter than half its weight, its inner edge's backward run collapses to its corner, as a concentric line's does.

On the sample n the skeleton is three branches (stem, the nub above the shoulder, and the arch with the right stem) and one junction, in Light and in Bold; a frame redraws in about 2 ms (budget test). Branches are ordered by where their first wall sits along the paths (segment and fraction), and wall A is the one that comes first, so they correspond in every compatible master.

**The skeleton with its joins (issue #461, slice 1).** Flow strands stop at a junction's widest inscribed circle, which leaves an open joint. An inline (a paper line down the middle of each stroke) cannot stop there: it runs through a crossing and meets a stroke it ends on. `joinedSkeleton` in `src/treatments/skeleton.js` reads the same skeleton with its joins, and `skeletonOf` now lists the branch ends at each junction for it. At each junction the ends that continue each other become one stroke through it: they turn under 50° (the stroke reader's threshold), each lies ahead of the other, and the bridge between them stays in the ink and, over 20 units long, leans off each end's line by at most half the turn plus 20° (so in one merged junction two tabs are not joined over a small counter, nor a tab to a ring's far side). The straightest pair goes first; turns within 10° of each other are a tie broken by the nearer pair, so three collinear pieces of a bar stay one stroke however the outline is sampled. So an H's stems and a plus's two strokes run unbroken, at any weight, also in an H whose counter is narrow enough that `skeletonOf` merges its two junctions into one (where direction alone would join a left foot to a right top). An acute meeting whose centre lines cross far from the junction (an apex under about 23°: a narrow or bold A, a heavy M or N) is refused for now. Each end left over meets a stroke through the junction where its own line, carried on, crosses it within twice the junction's radius of the end or of the junction's centre (an A's diagonals cross far from their trimmed ends): a T's stem stops on the bar's centre line and an H's bar runs from one stem's centre line to the other's. With nothing through, it meets the junction's centre. A carried piece that would leave the ink or its end's line (by more than half the stroke's width), turn back more than 60° or run past three junction radii is refused with a reason; `joinedSkeleton` takes the paths the skeleton was read from for that test. Last, every piece it added (a bridge or a carried end) must carry on the way its stroke runs into it, over the 8 units before it, to within 30°; otherwise the whole glyph is refused with a reason. Known limit, open: an end's direction read over a junction's radius can be misread near a corner or on a tight curve, so some tabs on rings (mostly a tab wider than the wall, near a corner) are still joined into the ring without a reason. Nothing draws with the joined skeleton yet; the inline treatment checks its own result against the ink. A chain that comes back to its start is closed. On the sample n the stem runs through the shoulder into the nub and the arch meets it, the same in Light and Bold. Nothing draws with it yet; the inline treatment (slice 2) does.

## Masters and compatibility

Every master draws the same strands with the same point counts, or the treatment is not drawn there. The lines take the place, in the path list, of the first path they replace, and get fresh ids as every other treatment's new paths do. Masters correspond by path order and point count, which are the same in every master by construction, so instances blend the lines like any other compatible paths.

- The skeleton graph is compared across masters: the same number of branches, with the same kind of ends (cut, round, junction) and the same loops for their walls, in the same order. A master whose graph differs gets `drawn: false` with a reason such as "the skeleton of n has 1 branch in Bold but 3 branches in the first master", and the other masters still draw. That is the rule other treatments already follow. The first master's signature is cached against its paths, so a frame in another master does not read its skeleton again.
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

**Built in slice 4: tune, cut mode and result sets.** Most of it already worked through the shared paths: `tune` validates against the treatment's schema and checks every master, cut mode lists every placed treatment, and `apply` puts a set's glyphs in one edit. Three things were missing. `tune` and the Cuts pane's Masters list now show what each master drew (count, weight, inset, contours and stem), where they showed only the stem. A tune's label reads `count 3`, not `count 3 units`: a parameter whose schema is a whole number or a list of choices is not a length. And a preview's ghost marks source points that moved or are new, compared on the stored outlines rather than the live one, and leaves out paths that keep neither their id nor any point (a baked strand): a tune that redraws the strands makes hundreds of fresh points, and a marker on each buried the strands. `tune` also reports each master's pattern. Evals `treat-fill-lines-set-one-undo`, `treat-fill-lines-tune-count-weight` and `treat-fill-lines-tune-refused` check the geometry.

Registering the treatment leaves what the model sees unchanged: `node evals/modelView.mjs` gives the same hashes as main, so slice 1 needs no keyed live run (rule X10).

## Decisions

- **2026-12-17. A join that bends is refused, not drawn (Kim, on a decision card, after seven Fable rounds on PR 502).** Kim chose one bounded round and then refusal. The bounded round left tab-on-ring joins wrong, so any piece the joiner adds that turns more than 30° off its stroke now refuses the glyph with a reason. Fable measured that no right join in its sets bends that way and almost every wrong one does. Splitting merged junctions in `skeletonOf` itself stays open.
- **2026-12-17. An inline follows the outline's skeleton with its joins, not the raw medial axis (issue #461, Fable's plan review).** The inline treatment needs centre lines that run through junctions, so the joined skeleton is its own slice, built and tested before the treatment. Through or meet is decided per junction by the stroke reader's 50° threshold (`JOIN_TURN` in `src/reference/strokes.js`; the number moves to one home in `core/` in its own small PR). The two readers still differ: the outline's skeleton also asks that paired ends lie ahead of each other and breaks near ties by distance (`skeletonOf` merges junctions whose balls overlap), and it can close a chain on itself, where the stroke reader does neither. A join it cannot read comes back as a reason, so the inline is not drawn by guess.
- **2026-12-14. Strands follow the skeleton, with a concentric mode for round shapes (Kim, on a decision card).** The skeleton is computed from the outline, so it needs no extra drawing and stays live when the outline is edited.
- **2026-12-14. `count` is fixed across masters; strands are resampled polylines in v1 (recommended, open to review).** A fixed count and fixed point counts make the strands compatible by construction. Fitting them to cubics with a fixed segment count is a later refinement.
- **2026-12-14. The strands replace the target's outline when live (recommended, open to review).** A `keepOutline` option, for a solid letter with lines cut into it, can come later.
- **2026-12-14. The concentric pattern is solved on spokes with exact distances, not on a raster.** A distance field traced by marching squares took about 12 ms a frame on o and folded lines on a coarse grid. Spokes give exact, fold-checked lines in about 1 ms, and need no import from `src/reference/`.
- **2026-12-14. A path target brings its counters, and a line-fill refuses to share paths with another treatment (review of PR 322).** Filling an o's outer path round its counter but leaving the counter as a stray contour drew a filled disc; and a line-fill drawn after an ink trap silently threw the trap away.
- **2026-12-14. Lines keep their place in the path list; ids stay fresh (review of PR 322).** The earlier promise of ids such as `lf1/s3/n12` is dropped: every treatment makes its new paths with fresh ids, and order plus point count already make the masters compatible.
- **2026-12-14. Flow on one stroke runs between its two walls; the skeleton waits for junctions (slice 2).** A single stroke has one branch, so its walls give the strands directly, exactly and fast. Strands sit at `(k + ½) / count` across, not evenly from −1 to 1 as first planned, so the outer strands stay inside the outline and both patterns space lines the same way.
- **2026-12-14. Flow's ends come from the first master, by node id; strands must fit; round ends stop short (review of PR 323).** Choosing the ends in each master let a leaning or stretched master run its strands the other way while still passing as compatible. A weight wider than the stroke allows overlapped the strands and pushed them past the outline, and round ends gathered every strand into one solid point.
- **2026-12-14. The skeleton comes from shrinking balls on the outline's samples, not a distance field (slice 3).** A ball per sample gives both the medial axis and, directly, the line across to the other wall, which is what the strands need; it reads the sample n in about 1.5 ms. A raster distance field had already cost about 12 ms a frame for concentric lines. Source: J. Ma, S. W. Bae, S. Choi, "3D medial axis point approximation using nearest neighbors and the normal field", The Visual Computer 28 (2012), checked 14 December 2026.
- **2026-12-14. Spurs are pruned by the angle at the ball, not by length (slice 3).** A pair whose contacts are under 145° apart round its ball is a corner's spur. Pruning by a branch's length against its width gave the sample n's short nub a branch in Light and none in Bold, so the masters disagreed; the angle test keeps the nub in both and still drops the spur into the 2's sharp outer corner, so its strands bend round the corner into the foot.
- **2026-12-14. A single stroke keeps the walls method of slice 2; everything else is read as a skeleton (slice 3).** Which one a part gets is decided in the first master. The walls method is exact and its results (and their evals) stay the same; the skeleton takes the shapes it refused: junctions, counters, bends that turn a corner.
- **2026-12-14. Flow strands depend on the first master's layer (review of PR 329).** The ends of a single stroke and the skeleton to match come from the first master, so `fillLines` declares that layer as a dependency (as a corner component declares its profile), and an edit there redraws every master's strands instead of serving a cached drawing that no longer matches. A strand's edges are trimmed at a tight bend as a concentric line's are, except a bend right by a cap, which stays as slice 2 drew it.
- **2026-12-14. Flow round a counter with no junction draws rings (slice 3).** An o in flow mode gets closed strands spaced by the skeleton's lines across, drawn with two edges as concentric lines are, rather than being refused; `pattern concentric` stays the default.
- **2026-12-14. Flow is the default pattern (Kim, on a decision card).** Once flow ran through junctions, terminals and counters (slice 3), it fills every sample glyph, where concentric refuses a waist such as n's. `--pattern concentric` still draws rings. The vocabulary default and the plan's fallback both say `flow`; evals and tests that meant rings now name the pattern. A placement now stores the pattern it was drawn with, since stored params held only what was passed and the default was read at draw time; a line-fill saved earlier with no pattern reopens as `concentric` (`upgradeTreatments` in `src/store/storedIds.js`), so it never silently redraws as flow (review of PR 331).
- **2026-12-14. A preview's ghost marks the source points that moved or are new, compared on the stored outlines (slice 4, revised after the reviews of PR 330 and 331).** Comparing the stored layer with the proposal's stored layer never sees live strands, whose ids are fresh on every redraw, and marks a point moved under a live treatment, which comparing with the live ghost never did. A path that keeps neither its id nor any point of the layer before (a baked strand, a drawn path) shows as the ghost's outline alone, so a bake preview is not covered in markers; a contour rebuilt under its old path id (remove overlap) is still marked. Each marker sits where the live ghost draws its point, so under an ink trap it stays on the dashed outline.
- **2026-12-14. A result set fills its glyphs whole (slice 4).** `apply fillLines $set` takes each glyph the set touches as `shape:*`, as before, rather than each path in it: a set of an o's paths holds its counter, which a path target refuses on its own. One path is still `o/p2`.
- **2026-12-14. The treatment is `fillLines`, and its first parameter is `pattern`.** The vocabulary already has `lineFill` as the specimen trait (#299), and `apply --mode` already means live or bake. The default pattern is `concentric` until flow is built.
