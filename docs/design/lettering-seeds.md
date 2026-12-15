# Drawing lettering from seed glyphs

Status: spec.
Purpose: Drawing a lettering piece as a system: seed glyphs, shared values, parts, derived letters and fitting the values to a reference.

> Exported from the live design doc: https://claude.ai/artifact/5ZpxUGmjiePysaMbRBe56z

2026-12-14 · Kim Granlund

Stemma draws a typographic piece as a system. It draws a few seed glyphs to a handful of shared values (lines, curves, weights, shapes), turns their parts into the structure, derives the remaining glyphs from that structure, and iterates on the values until the result reads right. It does not convert the reference's ink into paths.

## Goal

Kim, 14 December 2026: "the goal here is to develop a step by step workflow for drawing typographic artifacts, which tend to focus on a few symmetric and geometric concepts like lines, curves, weights, shapes as a whole system. it is about drawing a few shapes to find the seeds and define the basic structural foundations that allows us to render most of the remaining glyphs and keep iterating until the result is satisfactory."

There were two earlier attempts on five lettering pieces, and both worked from the ink rather than from a system:

- **Auto-trace** follows the ink's edge. It keeps every wobble and puts nodes wherever the edge bends, so the paths have no stems, no extremes and no letters.
- **The stroke reader** (`reference strokes`, PR 343, not merged) reads every line of ink as a pen stroke. That works for monoline and brush strokes. It fails on letters drawn as outlines: GREAT and IDEA in the idea piece came back as wireframes of their edges.

Both try to answer "what paths make this picture". This workflow answers a different question: what few values and shapes generate these letters. The reference is used to measure the values, never as the drawing.

## The workflow

The workflow has six steps. Steps 2 to 6 loop: an iteration changes the system's values, and every glyph is drawn again from them.

*Diagram: Seeds and parts come from one spec; iteration changes the spec (seed-glyph workflow · 6 steps, one loop)*

The spec sits at the centre: seeds and parts are drawn from it, and an iteration changes a value in it rather than a point in a glyph.

1. **Read the system.** Measure a few values from the reference, not its paths:
   - the vertical lines: baseline, x-height or cap height, and overshoot;
   - the stem weight, the thin weight and the contrast between them;
   - the slant and the width of a typical letter;
   - the curve shape, from round (superellipse exponent 2) to square (about 4);
   - the terminal kind (the spec takes round, butt or square; ball is not built) and the stroke model (monoline, broad nib or brush).

   The output is a system spec: about a dozen named numbers and a few named choices. It is saved with the font, and the designer can edit any of them.
2. **Choose the seeds.** Pick the few glyphs that hold every kind of part the piece uses: a straight stem, a round bowl, an arch, a diagonal and a crossbar. The usual seeds are n and o for lowercase and H and O for capitals, plus v or V when diagonals appear. For a lettering piece, the seeds come from the letters it shows. The Create piece, for example, needs e for the crossbar and terminal and y for the diagonal.
3. **Draw the seeds to the system.** Each seed is a skeleton whose points are expressions in the spec's names (`stem`, `xh`, `os`, `W`). Every width and height is a shared value, never a number measured on one letter. A seed is symmetric where the design is: the two sides of o mirror, and n's stems share one width. The seed passes `check` with nodes at extremes and handles inside their triangles. Then it is set beside the reference letter and compared by landmarks: heights, stem positions and the width of the counter.
4. **Name the parts.** Each recurring piece becomes a part: stem, bowl, arch, terminal, crossbar or diagonal. A part is a component, or a smart component when its size varies between letters (a bowl in b against one in o). It is tied to the spec values, so a change in the spec reaches every letter that uses it.
5. **Derive the rest.** Build each remaining glyph from parts. From n come h, m, u and r. From o come c, e, d, b, p and q. From H come I, L, E, F and T, and from O come C, G, Q and D. A new shape is drawn only when a letter brings a part that no seed has (s, g, a, k), and it then joins the parts.
6. **Iterate on the system.** Set a word or line beside the reference and compare. Compare word shape, colour (the ink share across a line) and rhythm (the stem spacing), not pixels. Change a spec value rather than points, draw again, and compare again. Every step is one undo step with its why, and every step has a CLI line, so a session replays as a script. The loop stops when the designer says the result reads right.

## What Stemma has for each step

As of 15 December 2026, steps 1, 3, 4 and 6 are built (step 6 with `system score` and `system fit`) and step 5 is not. The spec is saved and `draw` reads it, the seeds are scored against the piece in pens, and a skeleton can name shared parts (stem, bar, arch, bowl, the G's turn-in) so a change reaches every letter that uses them. `draw` keeps each glyph's skeleton and the values it used (#348), and `system redraw` draws them again from the spec (#351).

| Step | Built today | Missing |
| --- | --- | --- |
| 1 Read the system | `reference letter` measures one letter in pens: stems, counters, bars with their height, length, thickness and spur, diagonals with their width and travel (N, V, W, Z), and rounds. `reference calibrate`, `brief` and `score` measure the whole image. `setSystem` saves the spec: stem, thin, round stem, diagonal, overshoot, spur, counter, width factor, sidebearings, curve fullness and terminal. | Curve shape as a superellipse exponent. The stroke model. |
| 2 Choose the seeds | `anatomy` tags stems, counters and endings on drawn glyphs; it has no bowl detector. | A rule that picks seeds from the letters a piece shows and the parts each needs. |
| 3 Draw the seeds | `draw` reads the spec and compiles a skeleton of expressions in `W`, `H`, `stem`, `roundStem`, `thin`, `diag`, `os`, `xh`, `cap`, `asc`, `k`, `spur` and `counter`, as one undo step. The spec's terminal caps every free end. `draw` keeps the skeleton, the values per master and an outline hash with the glyph (`setSkeleton`, #348). `check` finds missing extremes and stray handles. | `system redraw`, which reads the kept skeletons (the live-system slice, PR B). |
| 4 Name the parts | Parts as data in skeletons (`stem`, `bar` with its spur, `arch`, `bowl`, `leg`, `diagonal`, `round`, `arc`, `turnIn`; glyph-creation.md, "Parts"), tied to spec values, and a font's own parts set with `setSystem`. `system show` lists who uses each part, and a redraw carries a change to every user. Named heights and widths (`system name barHeight=H*0.5 narrow="stem + counter*1.2"`) that letters and parts use by name, with the letters that use each. Components, smart components and anchored composites for parts that do not stretch. | Letter recipes: letters from parts at named anchors, and letters as relations of others (the lettering thread). The built-in letters rewritten in parts. |
| 5 Derive the rest | `draw` builds letters from their own skeletons, and `recipes` builds accented letters from components. | Derivation from parts, and a report of which letters still need a new part. |
| 6 Iterate | `reference {"action":"letter","glyph":…,"against":…}` scores a drawn seed against the piece facet by facet. `system score --piece` pools every copy of each letter and scores the drawing against the pool, with ink overlap beside it as a guide. `system fit --piece` proposes spec values (thin, round stem, diagonal, counter, spur) as a `system set` line, judged on letters held out of the fit. `system set` and `system redraw` change and redraw the spec. Every edit is one undo step with a CLI line. | The fit and score in the model's tool list, after a keyed run. |

## Worked example: Create something new every day

The first run was on the Create piece, a monoline poster, drawn as capitals through the CLI only. The page [How Stemma reads a glyph](https://claude.ai/artifact/YXNRwTAGTHqvqVkfqZWioi) shows each step.

1. **Read.** `reference letter` on E, A and O from CREATE and SOMETHING, and H from THING. Pooled over E, A and H, the pen is 7 px. Stems read one pen and the counters 1.43 pens. A's bar runs 0.43 pens past each leg and H's 0.57 past its left stem. The O is a circle. CREATE is 5.9 pens tall and THING 7.6, so the letterer kept the pen and stretched the height from line to line.
2. **Spec.** At a 700 cap height one pen is 118 units. The spec after the fit loop is stem 118, counter 161, spur 51, thin 115, round stem 125 and diagonal 106, with flat ends and circular rounds; the fit moved counter and spur off the measured 1.43 and 0.43 pens, within the noise between copies.
3. **Seeds.** E, A, O and H, written as skeletons passed to `draw --skeleton`; they are not built-in skeletons. Widths are written in stems and counters, such as `2*stem + counter` for H, so a change of pen keeps every letter's colour. A is an arch, not two diagonals, and G is one stroke that turns in to the centre.
4. **Score.** E, A and H are within tolerance on every facet. O misses only the side a swash crosses (with the stem-count rule of PR 350, a swash crossing a quarter of its rows leaves it unscored instead). A loop that changed only spec numbers took the pooled error from 0.49 to 0.42. That gain is about one pixel's worth, and it was scored on the letters it tuned, so it is not yet evidence.
5. **Derive.** I L F T N C G D R come from skeletons written by hand in the same terms. They will move to parts in step 4 once parts exist.

The run found two things the plan above had not expected. The unit of a lettering system is its pen, not its height. And pixel overlap is too noisy to score a 7 px pen, so the score compares measured facets instead.

## Next slice: a live system

Kim chose this on 14 December 2026, after a Fable review. Before it, `draw` compiled a skeleton and threw it away, so after a spec change nothing knew which glyphs to redraw or from what. This slice makes the spec live, in two PRs; PR A has landed.

**PR A, the shared contract (rule X9). Landed as #348.**

- A glyph-namespace op, `setSkeleton` (L0, font scope so it writes every master at once, `agent: false`), stores or clears `{ skeleton, values, drawn }`: the skeleton, the values draw used per master, and an outline hash per master. It is saved in the glyph lib under `com.stemma.skeleton`, like the other `com.stemma.*` glyph keys (`src/store/glif.js`), and read back from UFO (glyph-creation.md, "The stored skeleton").
- `draw` adds the `setSkeleton` step to its own edit, so drawing and storing are one undo step.

PR A is done when:

- a drawn glyph saves and reloads with its skeleton;
- undo clears it with the strokes;
- an editor that ignores the key still reads the outline.

**PR B, the `system` command.**

- `system show [--case upper]` prints the spec with where each value came from.
- `system set stem=118 counter=161 --case upper [--master Bold] [-- why]` compiles to the same `setSystem` step as the raw edit JSON.
- `system redraw [glyphs] [--plan]` redraws every glyph with a stored skeleton, or only those named, from the current spec, as one undo step.

PR B is done when:

- `system set` produces a step byte-identical to the raw form;
- set followed by redraw equals a fresh `draw --skeleton` with the same kept values and the new spec's values in their place, node for node;
- a glyph edited by hand after drawing is skipped and named, not redrawn, unless it is named;
- the eval passes: an H drawn with `--skeleton` whose width is `2*stem + counter` (the built-in H is a fixed 0.72 of the height and uses no counter) has, after `counter` goes from 161 to 180, an inner white of 180 in every master and an outer width 19 wider.

Both stay out of the model's view until a keyed run (X10).

**After this,** in order: parts as data in skeletons (stem, bar, arch, bowl, the G's turn-in); `score` and `system fit` in the repo, judged on letters the fit did not tune; then a corner-radius term. Before more terms land, decide whether the spec stores ratios to the pen with a height per style, so that a taller line at the same pen, such as THING, is one number.

## Letters as a system: parts and recipes

Kim saw the stroke rebuild of "Such a great idea" on 14 December 2026 and said the letters were still not expressed as any kind of system. Four layers make one, each a level of data the next uses:

1. **Values.** The spec: the pen (stem, thin, round stem), the counter, the spur, the heights (glyph-creation.md, "The system spec").
2. **Parts.** Named strokes that take positions and use the values: stem, bar, arch, bowl, turn-in, and a font's own (glyph-creation.md, "Parts").
3. **Letters.** Recipes: parts at named positions (`s1`, `s2`, `left`, `right`, `desc`), widths counted in stems and counters, and relations to other letters (`like`, `with`, `add`, `turn`, `mirror`). Strokes a letter needs and no part covers are allowed and counted as bespoke (glyph-creation.md, "Letter recipes").
4. **Report.** `system show` lists, for each part, the letters that use it, and for each letter, the parts it is built from: a font whose letters are mostly bespoke is not yet a system.

```json
{ "n": { "case": "lower", "stems": 2, "counters": 1, "use": [{ "part": "arch", "left": "s1", "right": "s2" }] },
  "m": { "like": "n", "stems": 3, "counters": 2, "add": [{ "part": "arch", "left": "s2", "right": "s3" }] },
  "h": { "like": "n", "top": "asc", "add": [{ "part": "stem", "x": "s1", "top": "asc" }] },
  "u": { "like": "n", "turn": true, "extra": "spur", "add": [{ "part": "tail", "x": "s2" }] } }
```

A change then moves many letters at once: a counter of 80 in place of 54 widens n, h and u by 26 units and m by 52; a taller arch in n reaches m, h and u. The Create capitals (E F H I L T A D R O) and the Happy lowercase (m n h u o a p) are written as recipes in `test/fixtures/lettering/create-happy.json`, which `test/letterRecipeSet.test.js` draws and changes. All seventeen are parts only: R's leg is the `leg` part and O (and o, O at the x-height) the `round` part, which drew the same outlines as the bespoke strokes they replaced. The relations carry most of the set: E is F with a third arm, m is n with a second arch, u is n turned, o is O at the x-height with one counter in place of two, p is D in the lowercase with its stem to the descender and a counter and a half wide, and a is p mirrored with its stem cut at the baseline. The next step is to show the parts sheet and the letter-by-part matrix on the lettering page.

## Open questions

Each has a recommendation, and work goes ahead on it until Kim decides otherwise.

- [x] **Where does the system spec live?** Decided 14 December 2026: the font settings, `font.settings.font.system`, set by the setSystem op and saved in the .stemma project with checkpoints. Glyph data still lives in the glyph lib.
- [x] **Does `draw` read the spec or keep measuring the font?** Decided 14 December 2026 (#344): it reads the spec when there is one and measures only to fill a value the spec leaves open, and reports which values came from where.
- [ ] **How is curve shape written?** Recommended: one superellipse exponent per font (2 is round, 4 is nearly square), with a per-part override. Skeleton curves then place their handles from it.
- [ ] **What does iteration compare against?** Recommended: the reference for heights and stem positions, and the designer's eye for everything else. A rebuild that matches the reference pixel for pixel is not the goal.
- [ ] **Is the Happy a single-storey?** Recommended until Kim answers: single-storey, as p mirrored with its stem cut at the baseline (a guess; the piece's own a was not available). A double-storey a changes the recipe in `test/fixtures/lettering/create-happy.json` and its assertions in `test/letterRecipeSet.test.js`, and nothing in `src/`.
- [ ] **When does the agent get these tools?** The new spec and derivation commands are CLI and API first. The model gets them once the API key has credit for the keyed eval run that rule X10 requires.

## Decisions

- **2026-12-14. Lettering is drawn as a system from seed glyphs, not traced.** Kim set the goal after auto-traces and stroke reads of five lettering pieces came back as copies of their ink (#339).
- **2026-12-14. The spec lives in the font settings (`setSystem`).** It is in checkpoints and travels with masters; glyph data stays in the glyph lib (glyph-creation.md).
- **2026-12-14. The pen is the unit.** A Fable review of the Create run: widths are written in stems and counters, the spec gained `spur` and `counter`, and the seeds are measured and scored in pens (`reference letter`, reference-images.md).
- **2026-12-14. Score by facets, not pixel overlap.** At a 7 px pen one pixel moves overlap more than any design decision does. A fit changes only spec numbers; a letter's structure comes from reading the piece.
- **2026-12-14. The live system comes before parts and fit.** Kim chose it on a decision card after a Fable review of next steps: without stored skeletons and a redraw, parts and fit would each be another script.
- **2026-12-15. Diagonals are scored by width and travel in pens.** `reference letter` reads N, V, W and Z from their edges, so a narrow N's diagonal no longer counts as a stem; lean is reported but not scored, since it follows the line's height. With a pooled pen, the drawing is read in the system's stem. Details and the reader's limits are in reference-images.md, item 10.
- **2026-12-15. `system score` pools copies by structure and median, and calls a facet off only beyond the copies' own spread.** A letterer's copies differ, so one copy is a noisy reading. Copies are grouped by which facets they have; the majority group is pooled with a median per facet, other copies are listed as outliers, and a tie is reported as "no agreed structure" rather than broken. Each facet is sorted into system (a spec value moves it), per letter (width, a bar's height, a diagonal's travel: the letter's own skeleton sets them) or varies (the copies disagree by more than the tolerance). The drawing misses a facet only when it is off by more than both the tolerance and half the copies' spread. Ink overlap is reported per copy and as a median, as a guide only. Score changes nothing; the fit that proposes spec values is the next PR. Named `system score` because `reference score` already exists. Reviewed with a Fable session before building.
- **2026-12-15. `system fit` proposes, judged by leaving one letter out.** The fit draws each candidate spec in a scratch copy of the font (`runStepsOnFont`, never the live font), measures the letters in the system's stem and minimises the mean miss over the pooled system facets, each in units of the larger of the tolerance and half the copies' spread. It moves thin, round stem, diagonal, counter and spur, one at a time, a quarter stem first and halving down to 0.05 stem, inside optical bounds; a value that ends on a bound says so, and `system set` goes past it. Values with a pooled facet (bar thickness for thin, diagonal width for diag, a round's sides for round stem) start there. stem is not fitted: it is the unit the piece is read in. Widths, bar heights and diagonal travel stay each letter's own. Each letter is held out in turn and the values fitted on the others are judged on it; a value only one letter answers to is reported "not judged". The verdict is better, worse or "no better than the noise" by 0.1 tolerance on the held-out mean. It answers with the `system set … --case … --master … -- why` line and `system redraw`, and changes nothing, so nothing goes on the undo stack. Ink overlap before and after is reported beside it as a guide. Leave-one-out runs for every piece for now; with nine or more letters it costs more than a split would, which can come when a piece that large is run. Reviewed with a Fable session before building.
- **2026-12-15. After review, a held-out letter never seeds what it is judged on.** A Fable review of #358 found the fit's start values were seeded from every letter's copies, held-out ones included, so holding a letter out "confirmed" a value only it answers to. Now each descent seeds only from the letters it fits, a value none of them answers to stays as the spec has it, and each descent runs from the spec too, keeping the better. A changed value no held-out letter tests comes with a caution, and no line is offered unless the fit beats the spec. A facet only one side has costs the most a miss can, so a candidate that loses a bar scores worse. The pooled pen is the mean of the middle half of the copies' whole-pixel pens, so a 6.5 px pen reads between pixels. Still open from that review: spread as max minus min (one misboxed copy widens it), the memo keyed on every value, and the answer test's single step.
- **2026-12-15. Parts first, as data in skeletons.** Kim asked to build the next steps together; parts land first as their own small PR because the skeleton format is a shared contract (rule X9). Score, fit and the diagonal facet build on it.
- **2026-12-15. Letters share named heights and widths.** After Kim's "we're still not expressing letters as any kind of system", the spec gained named values (a bar height, an arm's reach, width classes) that skeletons and parts use by name, and `system show` reports which letters use each. Letter recipes, built on parts and these names, come next from the lettering thread; then a fit can tune a shared bar height instead of per-letter numbers.
- **2026-12-15. Letters are recipes over parts.** After Kim said the letters were still not a system, a letter is written as parts at named positions and as a relation to other letters, its width counted in stems and counters (glyph-creation.md has the format and the reasons).
- **2026-12-15. The Create and Happy letters as one recipe set, kept as a fixture.** The seventeen letters are written against the spec the fit loop reached on the Create piece (stem 118, counter 161, spur 51, thin 115, round stem 125, diagonal 106) with two named heights, `barHeight` (H/2) for H, E, F and R, and `crossbar` (H\*0.38) for A. They live in a test fixture, not as built-in recipes, because a recipe set belongs to one font's system; a starter set the app offers is a separate decision. The Happy a is drawn single-storey, as p mirrored, which is a guess: the piece's own a was not available to this thread. Two parts would turn the last bespoke strokes into parts: a diagonal leg (R, K) and a closed round with thin and round-stem sides (O, o, and the bowls of b d p q). Adding them changes `src/core/parts.js`, a shared contract (rule X9), so they come as their own PR.
- **2026-12-15. `system fit` on synthetic pieces.** The lettering images are not in the repo, so the fit was run on pieces built from rectangles, slabs and circular bands with known true values, rendered like a scan (`test/systemFitPieces.test.js`). Every number below was measured in those tests, with a 100-unit stem; the pen is given unless the row says pooled.

  | Piece | True | Spec at start | Proposed | Verdict, held-out mean |
  | --- | --- | --- | --- | --- |
  | 1. Capitals H E F L T N, 14 copies at 10 px, copies a few units apart, one H with a counter 60 wider, one E with no middle arm | thin 80, counter 240, diag 90 | 100, 180, 100 | thin 81, counter 237, diag 94 | better, 0.38 → 0.05; diag not judged (only N answers to it) |
  | 2. The same capitals at the starting spec, exact and with a few units of noise | thin 100, counter 180, diag 100 | the same | no line; every value within 1 unit | no better than the noise, 0.01 → 0.01 and 0.04 → 0.04 |
  | 3. Lowercase n m h u from recipes over the `arch` part, 8 copies | counter 240 | 180 | counter 237 | better, 0.53 → 0.10 |
  | 4. A circular O and a D from the `stem` and `bowl` parts, 4 copies | roundStem 120, counter 300 | 100, 300 | roundStem 124, counter left at 300 | better, 0.86 → 0.24; counter not judged (only D) |
  | 5. Capitals H E F L T N at 6.5 px, 12 copies, pen pooled | pen 6.5 px, thin 80, counter 240, diag 90 | 100, 180, 100 | pen 6.5 px, thin 92, counter 236, diag 93 | better, 0.41 → 0.18 |

  The fit recovers counter, round stem and, at 10 px, thin and diag to within 10 units, and the negative control gets no line. What it cannot do yet:

  - **Arches are read as stems, a counter and a bar.** `reference letter` has no arch facet: the crown of n reads as a bar one pen thick. The fit gets the counter from the legs, and nothing else about an arch (its crown's weight, its height, how square it is) reaches the score.
  - **A pooled pen is biased by what the letters are.** A 6.5 px stem reads 7 px at seven of eight pixel phases tried, and a two-stem letter takes the larger of its stems, so H and N alone pool to 7 px and the counter comes back 212 for a true 240, still with the verdict "better": every letter is read in the same pen, so held-out letters cannot see a wrong unit. A one-stem letter's pen is the median of its stem and bars, so E and F with thin arms read a pen of 8 at 10 px; the clean capitals pool to 9.67 px and the counter comes back 249. Piece 5 lands on 6.5 because the two biases cancel. A given pen avoids both.
  - **Thin stops at a whole pixel.** At 6.5 px an 80-unit bar is 5.2 px and reads as 6, which is 0.92 pen, so thin comes back 92 with the pen given or pooled.
  - **A D can read as a round in the drawing and as stems and bars in the piece.** The reader calls a letter round only when its outer shape fills under 0.86 of its box. A D that is stem + counter + roundStem wide crosses that between roundStem 130 and 140 (counter 300). With true 140 and the spec at 100 no facet is shared and every candidate up to 130 costs the most a miss can. The descent used to stop where it started there, with a note that the spec already fits at an error of 4; it now walks across the plateau and proposes 144 (issue #381, decision below).
  - **Two copies cannot outvote each other.** Two H's with counters 240 and 300 pool to their mean and widen H's tolerance, so the fit proposes 268 although two N's show 240, and calls it better. Two H's of different structure (one without its bar) have no agreed structure and cost 4 whatever the values: the full fit is right (counter 237, thin 80), but the held-out mean goes 1.65 → 1.58 and the verdict is "no better than the noise".
  - **diag is never judged in these pieces.** Only N has a diagonal, so a second letter with one (V, Z) is needed before a held-out letter can test it.
- **2026-12-15. A fit walks across a plateau, and says when it is stuck (issue #381).** The descent halved its step whenever neither direction lowered the error, so on a plateau, where every nearby value costs the same (a D whose drawing reads as a round and whose piece reads as stems shares no facet until roundStem crosses the reader's round threshold), it only searched nearer and stopped where it started. Now, wherever a descent settles, each value is walked both ways whose first quarter-stem step costs within 0.1 tolerance of standing still: with a stride doubling to the bound, keeping the lowest value passed, so a ripple on the way does not end the walk. The descent runs again from every walk that found something lower, and the lowest result wins; a descent that began from a walk does not walk again. A first build took the first walk that found anything lower, and a Fable review showed that let key order decide: a D with a wide counter and the spec's round stem came back with both moved the wrong way, because roundStem is tried first. A walk that stopped at the first ripple left an N with a counter far from the spec at 186 for a true 520; both are tests now (counter 338 for 342, counter 517 for 518). Every earlier synthetic piece comes back with the same values. The D alone gets roundStem 144 for a true 140 (copies 140 and 137), error 4 → 0.04. The cost is about 1.5 times the drawings: the synthetic-piece tests take 40 s, against 26 s before. The note "the spec already fits" was chosen whenever nothing moved; it is now kept for a mean miss of 1 tolerance or less with the drawing and the piece agreeing in structure. A mean over many letters can hide one that differs (nine capitals with both H's barless average 0.55), so a structure difference is named whatever the mean, each part once ("H has bar 1 only in the drawing"), with the advice to check that skeleton against the piece; above 1 tolerance the note says the spec does not fit. A line offered while the letters still miss by more than 1 tolerance, or differ in structure, carries that as a caution, and the answer carries `structureDiffers` per letter whenever any remain. A coarse scan of every value across its bounds before the descent was set aside: it costs the drawings of a walk on every value of every piece, plateau or not. No eval in `evals/geometric.json`: the fit changes nothing in the font and needs a picture, so the synthetic pieces in `test/systemFitPieces.test.js` are its geometric check.
- **2026-12-15. A diagonal leg and a closed round are parts (issue #382).** `leg { x, y, to, bottom = 0 }` is one `diag`-wide stroke from a point on a bowl or stem down to `to`, cut level; `round { left = 0, right = W, bottom = -os, top = H + os }` is a closed round between outer edges, four smooth nodes with handles `k` of each half axis, `roundStem` at the sides and `thin` at the top and bottom. With them R, O and o in the Create and Happy set are parts only, and all seventeen letters draw the same outlines, point for point in both masters, as the bespoke strokes did. The round's weights are spec names, not arguments, as for every part (glyph-creation.md, "Parts"): a monoline round sets `thin` to `roundStem` in the spec, so the open question of the issue, whether the top and bottom default to thin, follows the existing rule. Its edges are outer edges, not centre lines, so a round meets the baseline, the overshoot and the letter's width directly, and the bowl of a b or p can be a `round` between a stem's edge and `W`. The leg takes the bowl's point and the foot as centre lines, as the stroke it replaces did. The eval `draw-parts-round-leg-redraw` draws O and R from them and checks that a heavier `roundStem` and `diag` reach both at a redraw, and that R's foot is cut level where it should be. A Fable review confirmed the outlines match point for point, the widths follow the node order, the path directions are right under `mirror` and `turn`, and that swapped widths, centre-line edges or a stem-wide leg each fail a test and the eval. Two of its points were taken as documentation, not code. A round given too little room (`right - left` up to `2*roundStem`, or `top - bottom` up to `2*thin`) folds back, as a too-narrow bowl does; parts are data with no guard of their own, so the limit is written down beside both and a check for it waits for a way for parts to state limits. The leg's `to` stays a centre line, like `stem`'s `x` and `bowl`'s `right`, rather than the foot's outer edge the review proposed: the level foot is wider than `diag` by the slope, so an edge would need the part to solve for its own centre. The round alone takes outer edges, because it is placed as a box. Its name also matches the side kind `round`, a round side being what it draws. A `diagonal` part for V, W, N, A, K's arm, Z and X, an open `arc` for C, G, c and e, and an eval for b, d, p and q (a `stem` beside a `round`) are issue #391.
