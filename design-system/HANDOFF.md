# Design system handoff · 22 December 2026

**First task** · Reproduce the two handle gestures in [proposal #891](https://github.com/kimgranlund/stemma-project/issues/891) and review the difference with Kim before implementation. Use a fresh clone of `kimgranlund/stemma-project` or a dedicated checkout based on current `origin/main`. Read [AGENTS.md](../AGENTS.md). Keep other, shared and uncertain worktrees, branches, Issues and PRs untouched.

Use Node 24, run `npm ci` and try the CLI example below. Expect h9 length 120 and n8 extremum false in Bold. An unsaved sample notice is normal. For browser checks install engines with `npx playwright install chromium webkit`.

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

## What landed

- [Live guide](https://github.com/kimgranlund/stemma-project/pull/761), [type tools](https://github.com/kimgranlund/stemma-project/pull/780), [Two peaks with closely spaced Inter SemiBold](https://github.com/kimgranlund/stemma-project/pull/833), [materials](https://github.com/kimgranlund/stemma-project/pull/837) and [component library](https://github.com/kimgranlund/stemma-project/pull/846) are on main. The [guide index](README.md#find-a-decision) maps examples to source and checks. Earlier identity and material explorations are local studies. The accepted assets and live examples are in the repository.
- The library covers focus, key routing, spacing, kerning, alternates, accents, [curve tension](https://github.com/kimgranlund/stemma-project/pull/874), [continuity](https://github.com/kimgranlund/stemma-project/pull/877) and node drags. Keep operations shared across the editor, CLI and session. See [UI decisions](../docs/design/ui-components.md#decisions).
- Pass 12 passed the project check, guide suite and packaged Chromium and WebKit replays. One separate review run hit the font import timing limit. Its eight file tests passed on rerun. The guide job on [#860](https://github.com/kimgranlund/stemma-project/pull/860) was canceled and [#868](https://github.com/kimgranlund/stemma-project/pull/868) saw the early inspector read. [#871](https://github.com/kimgranlund/stemma-project/pull/871) added the wait. [#858](https://github.com/kimgranlund/stemma-project/issues/858) remains open with its owner. All checks on #888 passed.
- Pass 13 research matched across 16 editor states and 250 CLI and session measurements. The interactive mockup and recordings are local only. Recreate the geometry from the steps above. This documentation change passed `npm run check` and the CLI example. No editor changes or live model runs were needed.

## Checkout record at handoff

Paths are relative to the parent of the primary clone. All retained trees had clean tracked files, no untracked work or operations in progress, and ignored dependencies. There were no stashes. The two preview branches have no live remote heads. Their full changes landed via squash. Keep the local branches.

| Path under `stemma-project.wt/` | Branch | Tip | Upstream or PR | Why retained and when to revisit |
| --- | --- | --- | --- | --- |
| guide-continuity | codex/guide-continuity | `4bb2d6725d8eca2173b04408d6cb42c0fdbe1d06` | [#877](https://github.com/kimgranlund/stemma-project/pull/877) | Proposal server active. Recheck after shutdown. |
| guide-drag | codex/guide-drag | `a49055b8914e5e44ef030ff39c1ee0d26aba359e` | [#888](https://github.com/kimgranlund/stemma-project/pull/888) | Guide and proposal servers active. Recheck after shutdown. |
| guide-handoff | codex/guide-handoff | [Current tip](https://github.com/kimgranlund/stemma-project/commits/codex/guide-handoff) following `cccbd03c3ec1d003eaeb7095e8b3bb23845a7b18` | origin/codex/guide-handoff | Current checkout. Await maintainer merge into main, then verify integration before cleanup. |

To read these notes before merge, run `git fetch origin codex/guide-handoff && git show FETCH_HEAD:design-system/HANDOFF.md`. Use `git rev-parse FETCH_HEAD` for the exact published documentation tip.

Removed 20 inactive worktrees after checking ownership, clean state, matching dependency files and no open files. Each branch tip matched its merged PR head, each changed file matched the squash result, and each squash was on main. Earlier branches in the wordmark checkout also landed via [#816](https://github.com/kimgranlund/stemma-project/pull/816) and [#831](https://github.com/kimgranlund/stemma-project/pull/831). All other checkouts, including the primary, were skipped.

| Removed path | Merged PR | Squash on main |
| --- | --- | --- |
| design-system | [#761](https://github.com/kimgranlund/stemma-project/pull/761) | `6457e737` |
| guide-review | [#763](https://github.com/kimgranlund/stemma-project/pull/763) | `0e9cc05f` |
| inspect-controls | [#764](https://github.com/kimgranlund/stemma-project/pull/764) | `934411d4` |
| guide-foundations | [#768](https://github.com/kimgranlund/stemma-project/pull/768) | `69ff3203` |
| guide-evidence | [#773](https://github.com/kimgranlund/stemma-project/pull/773) | `8f786845` |
| guide-ci | [#776](https://github.com/kimgranlund/stemma-project/pull/776) | `db6f7227` |
| type-tools | [#780](https://github.com/kimgranlund/stemma-project/pull/780) | `93ba3c7b` |
| two-peaks | [#803](https://github.com/kimgranlund/stemma-project/pull/803) | `353ea70f` |
| guide-wordmark | [#833](https://github.com/kimgranlund/stemma-project/pull/833) | `c155895f` |
| guide-materials | [#837](https://github.com/kimgranlund/stemma-project/pull/837) | `59c2d276` |
| guide-atlas | [#842](https://github.com/kimgranlund/stemma-project/pull/842) | `54a247b8` |
| guide-families | [#846](https://github.com/kimgranlund/stemma-project/pull/846) | `61a185e3` |
| guide-states | [#848](https://github.com/kimgranlund/stemma-project/pull/848) | `6d503d3e` |
| guide-keys | [#859](https://github.com/kimgranlund/stemma-project/pull/859) | `2d4b4989` |
| guide-spacing | [#860](https://github.com/kimgranlund/stemma-project/pull/860) | `eaa03458` |
| guide-kerning | [#861](https://github.com/kimgranlund/stemma-project/pull/861) | `a174ac4f` |
| guide-alternates | [#863](https://github.com/kimgranlund/stemma-project/pull/863) | `8d235af4` |
| guide-accents | [#864](https://github.com/kimgranlund/stemma-project/pull/864) | `48ed9086` |
| guide-shared | [#871](https://github.com/kimgranlund/stemma-project/pull/871) | `54beedd0` |
| guide-tension | [#874](https://github.com/kimgranlund/stemma-project/pull/874) | `04f6f048` |
