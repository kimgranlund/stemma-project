# Ornamental numerals pilot 1

The 22 December 2026 pilot contains **720 reviewed digit identities**, 660 shaped occurrences and 60 rendered crops. The two paths share designs. Count each style once. Only selected parts of 2, 3 and 5 have reviewed ornament evidence. **No automatic ornament detector qualifies.** Real ball-to-stroke ratio accuracy remains open.

[Issue #793](https://github.com/kimgranlund/stemma-project/issues/793) · [Verification targets](../../docs/design/ornamental-numerals.md#verification) · [Source permissions](numeral-sources.csv) · [Visual review](numeral-review.md)

## Reproduce

Run from the root with the locked development dependencies installed.

```sh
node evals/references/numeral-benchmark.mjs
node --test test/numeralBenchmark.test.js
node evals/references/numeral-benchmark.mjs "$FONT_CACHE"
```

The first two commands work entirely offline from this checkout. The optional last command also replays #792 against locally permitted originals. Populate the directory with the exact files at the ledger's pinned links, named by source id, e.g. `F001.ttf`. No command downloads fonts. Preserve each file's licence with the local assets. The replay checks the byte digests, default glyph mappings, instance, render settings, occurrence ids, boxes and raster digests, then exercises 81 rejected marks.

Only [buildPilot()](numeral-pilot.mjs) builds the runtime package. It expands [compact captures](numeral-captures.json) in 0–9 order, applies [review decisions](numeral-reviews.json), extracts the six PNGs and validates the resulting canonical files against host pins and grants. Give the runtime only its `files`, `pin` and host context. The following artifacts belong exclusively to the evaluator.

- [Keys](numeral-keys.json) contain the held release ids, box truth, original readings, tie breaks, structured relevance judgements, briefs and tolerances. Query ids and brief ids use one-based array order. Resolve each relevant id by font source, digit and part. Require every listed positive and explicit negative on that same part. Prefix concept names with `specimen:`. Unlisted evidence stays unknown.
- [Blinded crop readings](numeral-crops.json) pin two responses to the actual detected boxes. [Font screening](numeral-screen.json) records rejections. [Calibration](numeral-calibration.mjs) defines analytic cases. [Scoring](numeral-benchmark.mjs) verifies answerability and the score tables. Ranking and design trials are separate work. Targets remain 18/20 relevant in the first five, zero hits on ten unsupported requests, and 8/10 briefs within 10% relative tolerance with both baselines beaten and no unintended edits. Brief ratios are design targets.

| SHA-256 commitment | Value |
|---|---|
| Version 1 collection manifest | `6eeb8c132cdcd54e989d427b9e85d5bb3c0b7cf7657b6717efdac8db74706b92` |
| Canonical JSON of keys, crops, calibrationKeys and screen | `a5c0d16cc2a5d3744974c5c53348da6ca1d020ae36ea45a7813bea34c64fb6d3` |

The split, adjudications, relevance and thresholds were fixed before scoring the pilot. No detector or ranker tuning was performed. A revised protocol requires a new version and commitments.

## Split and review

The ledger approves storage, processing and display for 66 files. Only specimen graphics may be redistributed here. Exclude fonts, private uploads, scans, web screenshots, stock proofs, unverified candidates and alternate forms from the runtime collection. Separate screening includes alternates solely to look for eligible measurement controls. The six public sheets use the same files and split as their parents.

Group 58 named families into 52 by joining Almendra, Bungee, Cormorant, Lobster and Ribeye variants. Hold out 10 groups with 15 files, 150 font occurrences and all 60 image occurrences. The remaining 42 groups have 510 font occurrences. Check shared groups, file digests and exact 250 ppem raster digests across the split. This cannot detect every redrawn relative. Each digit has 72 reviewed occurrences.

Two separate vision-agent sessions independently read the held font rows with no answer key or prior readings. A third read the development rows. All saw shuffled default glyphs, ordered by ascending SHA-256 of `source:digit` (for example `F001:2`). The pilot adjudicator checked the discrepancies against visible shapes. The development reader and first held reader agreed with all mappings. These are model judgements with potentially correlated errors. There was no human panel.

- F022, positions 7 and 8. The second reader reversed the oval 0 and stepped diagonal 2. The closed oval comes first.
- F122, positions 6 and 10. The second reader abstained. The upright 1 precedes the crossed 7.
- F122, 3. One reader saw a returning loop, the other an extended swash. The loop extends across the bowl before turning back, so the same part carries both readings.
- F026, 2. Withhold the disputed foot extension. Retain the narrow upper spiral. Withhold uncertain bulbs on F110, the hollow F055 head, and inset lines against outlines and shadows on F011 and F012. No claims follow from silence. Only the explicitly adjudicated subset of the two readers' notes enters the package.

Each pair counts reviewed positives / confusable negatives on held font occurrences. A detached dot or a stroke-width cap challenges a ball. A rounded cut challenges a curl. A compact spiral challenges an extension. Parallel lines challenge an inset channel.

| Digit | Ball | Inward curl | Swash terminal | Inline |
|---|---:|---:|---:|---:|
| 2 | 4 / 4 | 6 / 1 | 1 / 1 | 1 / 1 |
| 3 | 3 / 5 | 5 / 2 | 1 / 1 | 1 / 1 |
| 5 | 3 / 5 | 4 / 2 | 1 / 1 | 1 / 1 |

Abril Fatface, Elsie and Ribeye have an accepted inward curl and ball at the same upper-left part of 2. The regions bound where to inspect, with no measured terminal dimensions. Keep every trait review-only until it has 20 independent positives and 20 negatives with precision ≥95% and recall ≥85%. Seven automatic ball suggestions on image crops remain pending.

## Image isolation and label review

[Abril Fatface](numeral-F001.png) · [Bungee Inline](numeral-F010.png) · [Elsie](numeral-F022.png) · [Emilys Candy](numeral-F026.png) · [Pacifico](numeral-F047.png) · [Ribeye](numeral-F054.png)

Each Pillow-rendered sheet has ten 140 × 220 pixel cells with one centred glyph per cell, fitted to about 97 × 142 pixels. The key uses the exclusive bounding box of pixels darker than 128 within each known cell, independently of segmentation. For degradation average each 5 × 5 block, then project proposal boxes back to the clean grid. Match one-to-one by maximum cardinality at IoU ≥0.5 without considering labels.

Two further independent vision sessions read anonymous, mixed-scale crops shuffled by SHA-256 of `source-scale-glyphId`. Both reported the same 124 responses including seven abstentions. Use reader A for label accuracy and count abstentions as errors. A changed crop loses label credit. These scores describe reviewed labels. The extractor does no OCR.

| Stratum | Truth | Proposals | Matches | Isolation F1 | Correct labels | Accuracy |
|---|---:|---:|---:|---:|---:|---:|
| Clean | 60 | 60 | 60 | 100% | 60 | 100% |
| 1/5 size | 60 | 64 | 59 | 95.16% | 57 | 96.61% |

The clean set passes 95% F1 and 98% label accuracy. All degraded failures come from F001. The split 9 was missed, five fragments were extra proposals and matched fragments of 3 and 6 were unreadable. The script lists their coordinates or ids. Degraded crops are excluded. No scan or fused-page stratum was tested.

## Measurement

| Control | Eligible | Median absolute relative error | Withheld |
|---|---:|---:|---|
| Constructed 7, native size | 24 | 0.697% | Clipped and detached |
| Same 24, double size | 24 repeats | 0.348% | Clipped and detached |
| Real default fonts | 0 / 660 | Unavailable | All |
| Additional unique alternate mappings | 0 / 252 | Unavailable | All |

The analytic image test uses independently specified circle diameters and bar widths on a single constructed shape. It passes 5% median error and 5% repeat drift. The repeats add no independent examples. Neither analytic test establishes the required accuracy for real specimens.

A separate operator used fontTools to split quadratic outlines into y-monotone spans, intersect horizontal lines at half-unit heights and recover filled runs by nonzero winding. The frozen screen lists the first failed gate per glyph. Defaults use digit order. Alternate tuples give source, digit, glyph id, one feature tag and gate after collapsing 312 mappings to 252 distinct source/digit/glyph combinations. The evaluator recounts these annotations. It does not regenerate the external vector analysis.

| First failed vertical-join gate | Default | Alternate |
|---|---:|---:|
| Candidate width | 1 | 0 |
| Stable centred stem | 152 | 38 |
| Centred widening | 142 | 69 |
| Contiguous isolated maximum | 329 | 132 |
| Rounded end | 36 | 13 |

At 250 ppem #792 withheld all 81 distinct probes on the 49 last-gate glyphs because they lack a verifiable bulb, adjacent stem or sufficient resolution. A ball on a curved join may be visible and still fail this screen. No eligible ratio came from the six clean sheets either. **Keep #793 open** until at least 20 independently measured eligible real examples can be scored, including repeats at a second scale, with median absolute relative error at most 5%. Obtain suitable permitted specimens or validate a sampler for curved joins before expanding the claim.
