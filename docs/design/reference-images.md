# Drawing from a reference image

> Exported from the live design doc: https://claude.ai/artifact/MMVS11C66iUuHVytxZfLLC

14 December 2026 · Kim Granlund. Issue #270, a ticket Stemma itself wrote after a session where the agent drew a lightning-bolt M from logo images by eye, never looked at the result, and the designer reported it "looks nothing like the reference".

## The problem

The agent read the image once, wrote coordinates it estimated, and never saw its own output. Nothing gave it coordinates from the image, a scale from pixels to font units, or a way to judge the drawing against the reference. This doc closes that loop: **calibrate, trace, compare, fix, compare again**, with a number that says when to stop.

## How it works

The code is `src/reference/`, a layer L1 folder of pure functions over decoded pixels. It runs in the page, a worker or Node, and changes nothing in the font. The session turns its results into ordinary L0 steps (`addImage` or `setImage` for a calibration, `addPath` for a trace), so a chat transcript still replays as a script without the image.

1. **Read.** `decodeImage` reads PNG in plain JS anywhere. It uses the platform's `DecompressionStream`, which browsers, workers and Node 22 all have, so it needs no dependency. It reads JPEG, GIF and WebP through `createImageBitmap` and `OffscreenCanvas`, which pages and workers have and Node does not. `readReference` turns the pixels into ink darkness and splits ink from paper with Otsu's threshold. When the border is mostly dark, as with a logo reversed out of black, light marks count as ink. `invert` and `threshold` override both.
2. **Calibrate.** The calibration *is* the layer's background image placement (`src/core/backgroundImage.js`): its lower left corner and its height in font units. Choosing a placement fixes the pixel-to-unit transform, and every later step reads the placement back. So a calibration is saved with the project, undone with undo and replayed as an `addImage` step, at no extra cost. `calibrate` places the lowest ink of a region on the baseline and the highest at a height the caller names (the cap height for capitals). Rows the designer gives win over the detected ones. Every row that was detected rather than given is listed under `assumed`, because a round letter overshoots the baseline. The result also offers an x-height candidate: the row where the ink per row grows most in the upper part of a line of lowercase.
3. **Trace.** `traceReference` runs marching squares over the ink darkness. It places each crossing between pixel centres by linear interpolation, so an anti-aliased edge reads to a fraction of a pixel. Specks under `minArea` are dropped. Loops are oriented to the font's convention (outer counterclockwise, counters clockwise) by how deeply they nest. Corners are where the loop turns more than `minTurn` degrees within a reach of about three pixels. Each corner is then moved to where the straight edges on its two sides meet, because tracing pixels rounds a sharp corner off by up to a pixel. Two outputs:
   - `polygon`: corners are kept and the rest is simplified with Douglas–Peucker to within `tolerance`. `maxPoints` then removes the point with the smallest triangle (Visvalingam–Whyatt) until that many remain. This is the output for freeform shapes, such as bolts and swashes, that `draw` cannot build from stems.
   - `curves`: nodes go at the corners and at the extremes: all four for a loop with no corners, and between two corners wherever a bowl bulges past both. Straight runs become lines, and the rest is fitted with cubics by Schneider's method. The end tangents are read over the reach rather than from the next pixel, and they are the axis at an extreme, so a node on an extreme is smooth and horizontal or vertical as Glyphs expects.
   
   Each contour comes with its landmarks in font units: role, bounds, area, corners with their turn, the four extreme points and the node count.
4. **Compare.** `compareReference` fills the outline on the reference's own pixel grid by the nonzero rule and scores **intersection over union** of the two filled areas over a window. The window is the region if one is given. Otherwise it is the outline's bounds widened to every part of the reference ink the outline touches, so a stem the drawing left out still counts. It also reports:
   - the **edge gap**: the worst and mean distance from each shape's edge to the other's, in font units (the boundary Hausdorff distance);
   - the areas: shared, missing and extra;
   - up to five **differences**: connected regions of ink only the reference has (`missing`) or only the outline has (`extra`), each with its box and centre in font units;
   - a **diff image**: a palette PNG fitted to 512 px, with shared ink dark grey, missing ink blue, extra ink red and the baseline as a grey line.
5. **Brief.** `briefReference` measures style rather than shape, for requests that want the style and not an exact trace:
   - stroke width: the median, thin (10th percentile) and thick (90th percentile) of twice the ridge-to-paper distance;
   - contrast: thick over thin;
   - slant: the dominant lean of the near-vertical edges (the peak of a length-weighted histogram), so an N's diagonal does not tilt it;
   - corners: how many there are, and the share of them that are sharp (85° or more, the editor's meaning of "sharp");
   - ink share and stem-to-cap-height ratio;
   - each letter's size, and the gaps between letters, relative to the stem.

6. **The tool.** The agent reaches all of this through one model tool, `reference` (`src/agent/referenceTools.js`), with an `action`:
   - `calibrate` places the image behind the glyph (an `addImage` or `setImage` step, creating the glyph first if it is missing) in the master in view only;
   - `trace` adds the traced paths as `addPath` steps, which run in every master, so the masters start compatible. It refuses a layer that already has paths unless `replace` is set, and `apply: false` returns the points without editing;
   - `compare` answers with the numbers and the diff image as image blocks inside the tool result, which the Messages API allows;
   - `brief` returns the style brief.
   
   Its CLI spelling is `reference {json}`, so a transcript replays as a script when the project holds the same image. Decoded references are cached per image (four at most), so a fix-and-compare loop decodes once.
7. **Other masters.** `offsetPaths {distance, paths?}` is a new L0 operation in `src/ops/path.js` that runs in one master. Each node moves `distance` units outward along the bisector of its two edge normals, by `d / max(cos θ/2, 0.25)` so a sharp corner keeps its edges parallel without a runaway mitre, and its handles move with it. Ink grows whichever way a path runs, and a counter shrinks. Point count and ids stay the same, so a derived Bold stays compatible. It is the first approximation of a bolder master; the designer refines it.
8. **The skill.** `draw-from-reference` (`src/skills/builtin/`) sets out the workflow: exact trace, style, or a whole alphabet; outside-in decomposition (silhouette, then strokes, joins, terminals) and inside-out (counters and negative space, then the strokes around them), cross-checked against each other; calibrate; trace and check; compare and fix until it passes or four rounds have passed; derive the masters; and a report of what was traced, what was assumed and which master was derived.

## Checks

- `test/reference.test.js`: shapes rendered the way a logo export looks (anti-aliased by 4 × 4 supersampling, dark on light or reversed; `test/fixtures/referenceShapes.js`). A palette PNG reads back pixel for pixel, a real PNG from the evals decodes, and other formats are refused outside the page. Otsu and the distance transform are checked against known values. Calibration maps the bolt M's ink to [50, 0, 550, 700] at 1.25 units per pixel and lists its two detected rows as assumed. A polygon trace finds every one of the bolt's 16 corners within 2 units, counterclockwise, with IoU of 0.98 or more. A curve trace of an O gives an outer contour and a counter, each with four smooth nodes at its extremes, correctly oriented, with IoU of 0.97 or more. The session's blob scores below 0.90 and reports the right stem missing, and its diff image shows all three colours. A reversed image and a region around one of two letters trace as expected. The brief measures a 100-unit stem, a 12° lean, contrast of 3 or more on an H with a thin bar, and a 100-unit gap between two letters. After review: quadratic B-splines (a qcurve run, and a path of handles only) fill inside their handles; an upright N reads no slant, since the slant is the dominant lean, not the mean; an outline that meets no reference edge has no edge gap (null, never 0); a tRNS key colour is transparent; a PNG whose data inflates past its header's size stops reading there; and a D's bowl gets a smooth node on its right extreme.

- `test/referenceTool.test.js`: calibrate, trace and compare the bolt M through the model tool, then derive the Bold with `offsetPaths` and check the masters are compatible; the CLI lines replay on a fresh session; refusals say what to do instead; older diff images are dropped; the eval image is rendered from the fixture, and `matchesImage` fails an outline that does not cover it.
- `test/ops.test.js`: `offsetPaths` mitres a square's corners, shrinks a counter whichever way it runs, keeps an oval's ids and moves its handles, and refuses a path that is not there. `evals/geometric.json` case `variation-offset-derives-bold`.
- `evals/agent.json` case `image-draw-bolt-m`: from the bolt M image, the agent must draw `M.alt` at IoU 0.90 or more with a worst edge gap of 20 units or less (the new `matchesImage` assertion), with 100-unit stems in the Light and 130-unit stems in the Bold, compatible. A recorded live run is in `evals/runs/`.

## Decisions

- **2026-12-14. Compare returns a score and an image every time (Kim, on a decision card).** The recommendation was to send the image only on request. Kim chose the image every time: each compare returns IoU, edge gap, differences and a diff image the model reads. The image is fitted to 512 px on its long edge, at most 361 visual tokens (⌈512 / 28⌉²).
- **2026-12-14. Close enough means IoU of 0.90 or more, with the worst edge gap reported beside it (Kim, on a decision card).** IoU is scale-free and penalises a blob and a missing stem alike. The edge gap says where the shape is off, in font units. `PASS_IOU` in `src/reference/compare.js` holds the number.
- **2026-12-14. Trademarked references get no special handling (Kim, on a decision card).** The recommendation was to ask the designer and trace with a warning. Kim chose no special handling. The workflow still asks whether the designer wants an exact trace or the style, because that decides which tools it uses.
- **2026-12-14. The workflow ships as a built-in skill, `draw-from-reference` (Kim, on a decision card).** The tools stay small (rule X4). Kim also asked that the skill set out how to decompose a reference outside-in and inside-out. The skill came in the second pull request, with the tool.
- **2026-12-14. The calibration is the background image placement, not a new record.** A placement already maps pixels to font units, per master, saved in the glif lib and undone with undo. A second record would be a second home for the same fact (rule F5), and the two could drift apart.
- **2026-12-14. Tracing is pure code that returns points; the session applies them as `addPath`.** Decoding is asynchronous and needs the image bytes, which an L0 operation does not have. Returning points keeps every geometry change in L0 and lets a script replay without the image. This follows the decision of 12 December 2026 in `chat-images.md` that tracing is ops, not a `trace` command.
- **2026-12-14. Classification facets and a scoring matrix come in a later pull request (Kim asked for rubrics and taxonomies).** Faceted SKOS schemes in the runtime vocabulary, from the prototype's sourced classification scheme (IBM family classes, PANOSE, Vox-ATypI, Google Fonts genres) and its design qualities. Exact traces are judged on geometry; style requests on measurable facets; genre is reported as the closest class, not scored.
- **2026-12-14. PNG is read in plain JS; other formats only where the platform decodes them.** No dependency (Kim approves those), and Node tests and evals run on PNG. The chat already re-encodes what it sends.
- **2026-12-14. The tool returns the diff image inside the tool result, and only the two newest diff images stay in the conversation.** The Messages API lets a tool result hold text and image blocks, so the image arrives with the numbers it explains. The gateway now accepts images in tool results under the same size and count limits as the person's images. Older diff images are replaced by a line of text before the next request, because a compare loop would otherwise send every earlier image again; the person's own images are never dropped.
- **2026-12-14. A bolder master is derived by offsetting the outline, as one L0 operation.** `offsetPaths` keeps every point and id, so the derived master is compatible by construction; the skill uses half the stem difference as the distance. A true stroke-aware weight change (thicker stems, thinner hairlines kept) is later work.
- **2026-12-14. `matchesImage` grades a drawing against an image in the evals, synchronously.** `matchReference` measures without the image so assertions stay synchronous, and `decodePNGSync` reads the PNG with Node's `zlib.inflateSync`, keeping the same size limit. Geometry is graded, not the calls.

## Sources

- PNG, Third Edition, W3C Recommendation: chunk layout, filters, colour types (www.w3.org/TR/png-3/, checked 14 December 2026).
- Compression Streams, WHATWG Living Standard: `deflate` is the zlib format (compression.spec.whatwg.org, checked 14 December 2026).
- N. Otsu, "A threshold selection method from gray-level histograms", IEEE Transactions on Systems, Man, and Cybernetics 9 (1), 1979.
- P. Felzenszwalb and D. Huttenlocher, "Distance Transforms of Sampled Functions", Theory of Computing 8, 2012.
- M. Visvalingam and J. D. Whyatt, "Line generalisation by repeated elimination of points", The Cartographic Journal 30 (1), 1993.
- P. J. Schneider, "An Algorithm for Automatically Fitting Digitized Curves", Graphics Gems, 1990 (the method `src/pathops/js/fit.js` already uses).
- Claude Messages API, Handle tool calls: a tool result's content is a string or a list of `text`, `image`, `document` or `search_result` blocks (platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls, checked 14 December 2026).
