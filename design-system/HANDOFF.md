# Design system handoff · 22 December 2026

[Pass 12](https://github.com/kimgranlund/stemma-project/pull/888) is merged. Run `npm start` and open [One point, three curves](http://localhost:5173/design-system/#drag). It compares three ways of moving the same **node**. [Pass 11](http://localhost:5173/design-system/#continuity) shows why a stored constraint and a measured join can disagree.

## Proposed pass 13 · Where did the top go?

The next decision is whether to build a **handle** comparison beside Node drag. The research is complete. The live guide has no pass 13 yet.

In Select, start from the original sample Bold **o**. Keep node `o/Bold/p1/n8` at (300, 512). Press on its selected right handle `h7` at (460, 512), hold the modifier, then move 64 units left and 72 up. Release and undo before the next trial. In every trial the node stays tangent (G1, 0°). Only Option leaves the highest point at the node.

| Gesture | Selected length | Opposite length (h9) | Highest point after release |
| --- | ---: | ---: | --- |
| Drag | 120 | 160 | (348.37, 528.11) |
| Ctrl + Option | 120 | 120 | (348.37, 528.11) |
| Option | 96 | 160 | (300, 512) |
| Shift | 114.55 | 159.81 | (346.29, 531.14) |

Start with the ordinary and mirrored drags. The Selection inspector shows identical values for h7, yet the left curve changes. Show both handles, the fixed node, its original horizontal line and the actual peak. Offer a full glyph view, numeric input, preview, release, cancellation, Undo, Light and All masters. Keep the sample disposable.

## Reproduce and verify

Run this mirrored drag from the repository root. Omit `mirror=true` for an ordinary drag or replace it with `keepAngle=true` for Option. For Shift, use `x=391.88 y=580.12 snap=true` because [Select](../src/canvas/selectTool.js) first constrains the pointer displacement, then [moveHandle](../src/ops/handle.js) constrains the handle angle.

```sh
sample=$(node design-system/tension-sample.mjs) &&
node bin/stemma.mjs "$sample" \
  -e 'edit moveHandle id=h7 x=396 y=584 mirror=true --glyph o --master Bold' \
  -e 'measure length o/Bold/p1/h9' \
  -e 'measure isExtremum o/Bold/p1/n8' \
  -e 'undo'
```

1. Reuse the [drag comparison](drag.js) and [proof](drag-proof.js) structure. Compute the peak from both adjoining cubics with [cubicExtrema and cubicAt](../src/core/geometry.js), including endpoints. Use the editor’s [measurements](../src/measure/index.js) for handle lengths and continuity.
2. Match the four gestures and a mirrored All masters trial against Select in Chromium and WebKit. Check both outlines, the counter, preview before rounding, one committed step and full restoration on Undo. With All masters, Light h7 also lands at (396, 584) while Light n8 stays at (280, 510).
3. Follow the [editor comparison](drag-host-check.mjs) and [guide checks](drag-check.mjs). Wait for a rendered target before reading the restored proof. Check keyboard access, narrow widths, proof links and CLI and session replay. Include the new files in [the review build](serve.mjs) and run the [guide checks](README.md#reopen-a-checked-build) plus `npm run check`.

