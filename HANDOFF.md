# Handoff

## Stemma design system · 22 December 2026

Start with [the design system handoff](design-system/HANDOFF.md). Reproduce the proposed handle comparison in [#891](https://github.com/kimgranlund/stemma-project/issues/891) from the latest `origin/main`. Pass 12 is merged. Pass 13 awaits a decision.

The remaining sections are a historical account migration record. Use [AGENTS.md](AGENTS.md) and GitHub for current workflow and status.

## Archive · 17 December 2026

> Historical account setup. For current work, start at [AGENTS.md](AGENTS.md) and check the live issue and PR before acting. For the handle proposal, see [#891](https://github.com/kimgranlund/stemma-project/issues/891) and [guide handoff #892](https://github.com/kimgranlund/stemma-project/pull/892). For the separate companion study, see [#890](https://github.com/kimgranlund/stemma-project/issues/890) and [study handoff #894](https://github.com/kimgranlund/stemma-project/pull/894).

Written 17 December 2026 at the end of the first Claude project ("STEMMA", three repos), so the work can continue in a new Claude Code project under a different Claude account with the same environment. The repo is the record; only the old project's shared folder (section 1, step 4) lives outside it. The migration notes below apply only to that transition.

## 1. Set up the new project (once)

1. **GitHub.** Connect GitHub for the new account ([claude.ai/connect-github](https://claude.ai/connect-github)) with access to `kimgranlund/stemma-project`, `kimgranlund/stemma-prototype` and `kimgranlund/affine-ui`, and make sure the Claude GitHub App is installed on all three.
2. **Environment.** Same as before: Full network (or a custom list with registry.npmjs.org, cdn.playwright.dev, playwright.download.prss.microsoft.com, cdn.jsdelivr.net and apt's mirrors), Node 22.18 or later, and the setup script in the head of `affine-ui/scripts/cloud-setup.sh` (installs the three Playwright engines' libraries). Add the secret `STEMMA_ANTHROPIC_API_KEY` (runtime only: live evals and the agent; `docs/design/model-gateway.md`). CI's keyed `live` job also wants credit on that key; it is advisory.
3. **Project instructions.** Paste section 5 below into the new project's instructions, and the project goal from `README.md` and `AGENTS.md`.
4. **Project files.** The old project's shared folder (plans per issue, lettering pieces and fit runs, the status page builder) does not move with the account. Its archive, `stemma-project-files.tar.gz`, was attached to the handoff thread; upload it to the new project's files if you want the plans. Nothing in it is needed to build or check any repo.
5. **Project status page.** The old one (artifact 4Q5U1FC1pouKa8jnhn1HX6) belongs to the old account. In the new project, rebuild it from `project-status/` in the archive (its README has the four steps) and publish it as a new artifact.

## 2. Start a session

For the 6 and G review, start with the [companion drawing handoff](#companion-drawing-review-for-22-december-2026) below. Keep this shared file when retiring the historical setup notes.

Each repo's entry file governs it: read `AGENTS.md` (stemma-project, stemma-prototype) or `CLAUDE.md` (affine-ui). Check before pushing: `npm run check` here, `python3 tools/check_all.py` in stemma-prototype, `npm run build && npm run check` in affine-ui (run `bash scripts/cloud-setup.sh` there first). What is open lives on GitHub: [PRs](https://github.com/kimgranlund/stemma-project/pulls) and [issues](https://github.com/kimgranlund/stemma-project/issues).

## 3. Where work stands (17 December 2026)

**Waiting on Kim.** affine-ui: allow auto-merge in Settings, import `.github/rulesets/main.json` and add the labels `human-ok`, `needs-human`, `stale`, if not done (affine-ui `docs/STATE.md`, Tracked). Release 0.46.0 (affine-ui PR 18) merged and `v0.46.0` is tagged.

**Open PRs.** PRs 489, 490, 493, 496 and 497 merged on 17 December. Still open: [502](https://github.com/kimgranlund/stemma-project/pull/502), slice 1 of #461 (skeleton with its joins), in review; and draft [498](https://github.com/kimgranlund/stemma-project/pull/498), compiled fonts at a 4M point limit, which misses its gates (memory 2.65 GB on open and 3.11 GB on reopen against 2.5 GB, a one-glyph edit 183 ms against 50, reopen shown after 34.6 s against 10); packed glyphs, one route to fix it, need Kim's yes. #487 (65,535-glyph export) may be closed: PRs 489 and 496 cover it and #494, #495 carry the rest. The full notes are `handoff/clear-issues-prs.md` in the archive.

**Open issues, next in order.** #461 inline letters as structure (slice 1 is PR 502; plan approved, `lettering/plan-461.md` in the archive, plus Fable's two blockers: a slice for the ink outline's skeleton with joins before the treatment, and a live-ink comparison at IoU ≥ 0.9); #483 Add Extremes across masters (Kim chose it), needs a plan; #499 IDEA's hatching as a fill treatment; #488 trim folded sides on closed strokes, and file the follow-up from PR 497 for an outline that follows the envelope at folded ends; #491 a failed save in the Problems list; #494 and #495 autohint and open a CID-keyed .otf; #492 `incompatible` misses a reversed contour. #384 (a live `stemma init --ci` run) is deferred by Kim.

**Other repos.** affine-ui PR 22 (the CLAUDE.md import check) merged. stemma-prototype, small follow-up: `.claude/agents/stemma.md` and `tools/guard/pr_guard.py` say CLAUDE.md where AGENTS.md is meant, and `NOT_QUICK` in the guard misses INDEX.md and CONTEXT.md. Optional: `scripts/build-indexes.mjs` here does not check bare file names in a CONTEXT.md hand part and lacks fixtures for the date sort, a second Decisions section and the older date form, and its contextFiles walks nested checkouts; affine-ui folders whose CONTEXT.md is thin.

**Recently closed.** PRs 489, 490, 493, 496 (export past 65,278 names, a failed open in Problems, closed stroke direction, Stemma's CFF writer), #486, #478 (PR 497, outer miter on tapers), #339 (stroke reader follow-up, PRs 482 and 485), #481 (65,535-glyph open), entry files in all three repos (stemma-project 470, 472, 473; stemma-prototype 21; affine-ui 17, 19).

## 4. How Kim works (from the old project)

Lanes (Quick, Standard, Deep) and the PR guard are in `AGENTS.md`, "Working with Kim", and in section 5. Questions for Kim go as lettered (A, B, C) options with one recommended, batched, and each answer is recorded as a dated decision in the repo. Replies are plain full sentences that lead with the result.

## 5. Project instructions to paste

These are the old project's instructions as of 17 December 2026, unchanged.

```text
These rules add to the project description's architecture rules, settled decisions and code checks. Each repo's CLAUDE.md (or AGENTS.md) governs its code; these govern how threads work together.

Repositories
- stemma-project is the product. affine-ui is the UI kit that Stemma and its artifacts render with. stemma-prototype is reference only.
- Work in affine-ui follows that repo's CLAUDE.md: stack layers or lanes, npm run check, claude/ branches only, and main fast-forwarded only after a green gate.
- Entry files: the root AGENTS.md routes, and CLAUDE.md, if separate, points to it. Inside the repo, a folder's own entry files are INDEX.md (what is here and what to read first) and, where the folder has a domain to carry, CONTEXT.md (its vocabulary, invariants and decision links). AGENTS.md either routes to them directly or says to look for them. Read a folder's INDEX.md, and its CONTEXT.md where there is one, before changing anything in it.

Threads
- One goal per thread, tied to one layer or deliverable, and titled by that goal. When work drifts into another layer, ask for a new thread instead of widening this one.
- A thread ends in a merged PR, a published artifact or a recorded decision. It says what it produced and what is still open, and is resolved once nothing waits on it.
- At most 3 build threads run at once. One thread owns a folder, and two threads never edit the same files. A shared contract (core/, a registry, the vocabulary, a file move) merges first, in its own small PR.
- Scheduled tasks only report. They never change code or settings.

Lanes and merging (stemma-project; decided 2026-12-16)
- Every PR declares a lane in its body.
  - Quick: docs, copy, a config value or a one-file fix; at most 100 changed lines; no shared contract, rule, move or binary. No plan and no review.
  - Standard: one module or feature. A three-line plan, then build, then the PR is reviewed.
  - Deep: core, a shared contract, a format version, concurrency or an open decision. Fable reviews the written plan before building, and reviews the PR.
- Pick the smallest lane that fits. Allow one re-plan per thread. If the work stalls twice, stop and ask Kim.
- Who reviews a PR: Fable every Deep one, and any that could lose work, spend money or give the agent more power; Sonnet docs alone, and a small fix after a review; Opus the rest. Plans are always Fable's: a PR that adds a plan to a design doc declares Lane: deep. A reviewer that is unsure says `raise`; comment it, and the next one up reviews it.
- Reviewers run only as subagents: fable-reviewer, opus-reviewer and sonnet-reviewer. Never run Fable through any *_API_KEY, or in a paid run.
- Open each PR assigned to Kim, and switch auto-merge on (squash) right away. GitHub merges it once the required `check` and `pr-guard` statuses are green.
  - pr-guard turns green when the reviewer it asks for has approved the exact head. Record the approval by commenting `Fable review: approve <full head sha>`, or `Opus` or `Sonnet`. A new push needs a new approval.
  - For a needs-kim PR (dependencies, .github/, the guard, the settled-decisions section of docs/INDEX.md, docs/INTENT.md, .claude settings and agents, vendored code), pr-guard also waits for Kim's kim-approved label.
  - Never add kim-approved, and never write a review line that reviewer did not return.
- The keyed live job is advisory. Never push to main. Never stack dependent PRs. A PR labelled stale (open 48 hours) gets merged, split or closed.
- In stemma-prototype an older copy of the guard holds, where Fable reviews every Standard and Deep PR (tools/guard/pr_guard.py): the required statuses are check_all and pr-guard, and PRs squash. affine-ui follows its own D226: the required statuses are static and lane, Kim's label is human-ok, PRs merge with a merge commit, and its gate does not check Fable's approval, so a thread still runs Fable on Standard and Deep PRs there.

Models and effort
- Haiku, low effort: Quick-lane edits, lookups, renames, digests.
- Sonnet, medium effort: Standard builds, tests, schema edits, demo pages, reports.
- Opus, high effort: Deep builds, meaning concurrency, workers, path booleans, export, and tricky bugs.
- Fable, high effort: plan reviews, open decisions and the PR reviews that are Fable's. Use xhigh only for the hardest of these. The reviewer is never the agent that built the work; it may be the same model.

Keys
- STEMMA_ANTHROPIC_API_KEY is for runtime work only: live evals and the agent. Never use another project's key.

UI and artifacts
- Stemma's UI uses the affine 13px geometry tokens, the generated colour system (light, dark and high contrast) and Phosphor icons. No raw px values.
- Artifacts use the affine-ui-artifacts skill: kit components first, then kit patterns, and your own CSS only for page layout. Update an existing artifact rather than making a new one.
- Use the lightest format: a Claude Doc for a plan, spec or decision record; a design page for visual options at real size; a live page for behaviour; the repo for code. Docs link to code rather than copying it.

Status and Kim's input
- Keep the Project status artifact current, and refresh it after a merge wave or when Kim asks.
- Every input asked of Kim is an ABC question: lettered options (A, B, C…) with the recommended one marked, so Kim can answer with a letter. Batch them on decision cards or one worksheet, list what waits on Kim first, and keep working on the recommended option meanwhile.
- Record each answer as a dated decision in the repo, so no thread asks again. Memory is off, so the repo is the record.
```

## Companion drawing review for 22 December 2026

**First task — [#890](https://github.com/kimgranlund/stemma-project/issues/890).** Start from current `origin/main` in a fresh clone.
Get the local 6 and G review package and Kim’s completed blind export. If the export is missing, give Kim `Review.html` first.
Keep the key and `Results.html` closed until voting is complete. The study owner has the local `Sonnet construction/handoff.md`.
A clone contains the product and its tests. The study, votes, private references and credentials stay outside Git.

Use Node 24.22 for the recorded PNG checks. See [environment notes](CONTEXT.md#facts) for the macOS temporary directory.

```sh
npm ci
node --test test/companion.test.js
npm run check
```

Expect five passing companion tests at base `ed833167` and a green offline suite. No live model is required.
With the study folder in `STUDY`, run `node "$STUDY/score-packets.mjs"`, `node "$STUDY/score-audit.mjs"`
and `node "$STUDY/morphology.mjs" --controls` from the recorded product revision [#869](https://github.com/kimgranlund/stemma-project/pull/869)
at `dc8c9064`. Keep the sibling study folders together. Expect 96 reconstructed initial requests, 72 attempts
and identical replay masks. The offline audit and five companion tests passed on 22 December.
Avoid rerunning the paid collector. If the package is missing, request it from Kim.

### What to evaluate

1. Check the study ID against the local key, all 24 distinct set IDs, character, available slots and pre-reveal flags.
   Reject a wrong study or a vote for a missing drawing. Use the local report to cross-check the tally.
2. Report choices, ties and rejections for all 24 sets and the 18 complete trios separately.
   Count usability per available, rated candidate. An unanswered rating differs from an explicit choice of none.
3. Compare decisive picks with the fixed contour scores. Inspect the companion sheet, specification and outline
   for each discrepancy. Distinguish a flawed plan from a plan the drawing did not follow.
4. Record aggregate findings in #890. Keep any product change separate. If testing again, control for the extra model call.

Sonnet 5.6 Medium saw 0, 8 and 3 for 6, and C, O and H for G across 12 public families.
The three workflows were image only, current integrated and integrated with a separate construction specification.
Five submissions used excluded anchor labels, one of those also had a single handle, and one more exceeded the width.
Failures scored zero. The extra pass missed the preset improvement threshold. The previous 4 and S review agreed
with contour F1 on just two of seven decisive pairs. The metric alone cannot justify changing the default.

### Product and tracking

- [#862](https://github.com/kimgranlund/stemma-project/pull/862) delivered typed lookup. [#865](https://github.com/kimgranlund/stemma-project/pull/865)
  added English numeral interpretation across chat and CLI. See [the grammar](docs/design/numeral-grammar.md).
  All seven implementation issues closed. Review the [integrated verification on #814](https://github.com/kimgranlund/stemma-project/issues/814#issuecomment-7968433459)
  before closing the tracker. All 48 phrases matched across eight entry points, including the CLI and chat.
- [#869](https://github.com/kimgranlund/stemma-project/pull/869) added **Draw companion** in the Chat attachment row.
  Open a blank glyph, attach other characters, send the draft and inspect the proposal before applying.
  The live browser test covered Apply and Undo on both masters. See [the skill](src/skills/builtin/draw-companion.md)
  and [curve checks](src/agent/companion.js). Construction-first remains a local experiment.
- [#785](https://github.com/kimgranlund/stemma-project/issues/785) tracks the numeral workflow.
  [#793](https://github.com/kimgranlund/stemma-project/issues/793) still needs real measurement accuracy.
  [#797](https://github.com/kimgranlund/stemma-project/issues/797) requires its own frozen 2/3/5 comparison.
  [#836](https://github.com/kimgranlund/stemma-project/issues/836) extends lookup beyond the character inventory.

### Checkout record

The original session verified ownership from its creation records and GitHub heads. Re-establish exclusive responsibility
for both branch and checkout before acting. Skip shared or uncertain checkouts, branches, issues and PRs.
Leave shared main to its maintainer. Paths below are relative to the parent of the primary clone.

| Retained path | Branch | Tip | Local state | Remote record and release condition |
|---|---|---|---|---|
| `stemma-project.wt/companion-drawing` | `codex/companion-drawing` | `36463671` | Clean | #869 merged. Keep for the study audits and editor demo until relocated. |
| `stemma-project.wt/phrase-lookup` | `codex/phrase-lookup` | `d5bbe719` | Clean | #865 merged. Keep until the local English lookup walkthrough is relocated. |
| `stemma-project.wt/numeral-vocabulary` | `codex/numeral-vocabulary` | `d0dfd554` | Two ignored logs | #800 merged. Preserve both logs before reconsidering cleanup. |
| `stemma-project.wt/companion-handoff` | `codex/companion-handoff` | `git rev-parse origin/codex/companion-handoff` | This document only | Based on `ed833167`. Keep until the maintainer lands the PR and the checkout is inactive. |

The three merged topic branches remain local. Their squash commits on main are `dc8c9064`, `feffe68b` and `4c3f76ce`.
No branch was deleted. The primary and all unrelated checkouts were skipped. The local study note holds the detailed record.

Removed 22 inactive linked checkouts with `git worktree remove`. Each recorded tip merged into the actual base parent
reproduced the landed Git tree exactly. There were no local changes or unique ignored files. Each suffix below
identifies both `stemma-project.wt/<suffix>` and `codex/<suffix>`. Numbers identify merged PRs.

- `ornamental-numerals` #786, `numeral-review` #801, `numeral-observations` #806.
- `numeral-collections` #809, `numeral-fonts` #811, `numeral-images` #812.
- `numeral-grammar` #817, `numeral-registry` #825, `numeral-benchmark` #827.
- `numeral-cli` #832, `character-sets` #835, `reference-search` #838.
- `character-requests` #839, `reference-hosts` #840, `reference-benefit` #841.
- `predicate-search` #843, `phrase-suite` #844, `evidence-pages` #845.
- `english-mapper` #847, `sealed-verification` #850, `reference-lookup` #862.
- `style-transfer` at main ancestor `01ef8ba2`.
