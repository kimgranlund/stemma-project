# Handoff

Written 17 December 2026 at the end of the first Claude project ("STEMMA", three repos), so the work can continue in a new Claude Code project under a different Claude account with the same environment. The repo is the record; only the old project's shared folder (section 1, step 4) lives outside it. Delete this file once the new project is running.

## 1. Set up the new project (once)

1. **GitHub.** Connect GitHub for the new account ([claude.ai/connect-github](https://claude.ai/connect-github)) with access to `kimgranlund/stemma-project`, `kimgranlund/stemma-prototype` and `kimgranlund/affine-ui`, and make sure the Claude GitHub App is installed on all three.
2. **Environment.** Same as before: Full network (or a custom list with registry.npmjs.org, cdn.playwright.dev, playwright.download.prss.microsoft.com, cdn.jsdelivr.net and apt's mirrors), Node 22.18 or later, and the setup script in the head of `affine-ui/scripts/cloud-setup.sh` (installs the three Playwright engines' libraries). Add the secret `STEMMA_ANTHROPIC_API_KEY` (runtime only: live evals and the agent; `docs/design/model-gateway.md`). CI's keyed `live` job also wants credit on that key; it is advisory.
3. **Project instructions.** Paste section 5 below into the new project's instructions, and the project goal from `README.md` and `AGENTS.md`.
4. **Project files.** The old project's shared folder (plans per issue, lettering pieces and fit runs, the status page builder) does not move with the account. Its archive, `stemma-project-files.tar.gz`, was attached to the handoff thread; upload it to the new project's files if you want the plans. Nothing in it is needed to build or check any repo.
5. **Project status page.** The old one (artifact 4Q5U1FC1pouKa8jnhn1HX6) belongs to the old account. In the new project, rebuild it from `project-status/` in the archive (its README has the four steps) and publish it as a new artifact.

## 2. Start a session

Each repo's entry file governs it: read `AGENTS.md` (stemma-project, stemma-prototype) or `CLAUDE.md` (affine-ui). Check before pushing: `npm run check` here, `python3 tools/check_all.py` in stemma-prototype, `npm run build && npm run check` in affine-ui (run `bash scripts/cloud-setup.sh` there first). What is open lives on GitHub: [PRs](https://github.com/kimgranlund/stemma-project/pulls) and [issues](https://github.com/kimgranlund/stemma-project/issues).

## 3. Where work stands (17 December 2026)

**Waiting on Kim**
- affine-ui [PR 18](https://github.com/kimgranlund/affine-ui/pull/18), release 0.46.0: up to date with main, green-166 passed (11,529 passes). Add `human-ok` to merge it; then push the tag `v0.46.0` from the desktop to publish the packages.
- affine-ui: allow auto-merge in Settings, import `.github/rulesets/main.json` and add the labels `human-ok`, `needs-human`, `stale`, if not done (affine-ui `docs/STATE.md`, Tracked).

**Reviews.** Kim chose Sonnet at high effort for PR reviews while Fable's quota was out (17 December); Fable reviews run again as of 17 December. Each PR below has `check` green and a Sonnet stand-in approval, but `pr-guard` needs a `Fable review: approve <full sha>` line, which only a real Fable review may write. Next: run Fable on each head (or ask Kim how to treat the Sonnet approvals), apply the notes, post the approve line, switch auto-merge on. The full notes are `handoff/clear-issues-prs.md` in the archive.

| PR | What | Notes before merge |
|---|---|---|
| [489](https://github.com/kimgranlund/stemma-project/pull/489) | .ttf over 65,278 names gets post 3.0 (#487) | comments at `src/export/tables.js` 271 and 277 still say "custom names"; merge before 496 |
| [490](https://github.com/kimgranlund/stemma-project/pull/490) | A failed open stays in Problems (#486) | dates 16 → 17 Dec in two design docs and three comments, then `npm run indexes` |
| [493](https://github.com/kimgranlund/stemma-project/pull/493) | Closed stroke direction by construction (#488) | say 6 to 12% of newly flagged masters are good counters (pivot loops); record Kim's yes of 17 Dec; add a clockwise skeleton test |
| [496](https://github.com/kimgranlund/stemma-project/pull/496) | Stemma's own CFF writer, CID-keyed past ~64,600 names (#487) | fix `docs/design/opening-compiled-fonts.md` 26, 28; update `src/vendor/opentype/README.md` (needs-kim); after 489 merges, merge main in (README and folder-doc conflicts) |
| [497](https://github.com/kimgranlund/stemma-project/pull/497) | Outer miter with tapering widths (#478) | note the ANYBEVEL and bbox cut in the decision; file the envelope-at-folded-ends follow-up |
| [498](https://github.com/kimgranlund/stemma-project/pull/498) | Compiled fonts: 4M point limit (draft) | misses gates: memory 2.65 GB open and 3.11 GB reopen (≤ 2.5), edit 183 ms (≤ 50), reopen 34.6 s (≤ 10); packed glyphs need Kim's yes |

**Open issues, next in order.** #461 inline letters as structure (plan approved, `lettering/plan-461.md` in the archive, plus Fable's two blockers: a slice for the ink outline's skeleton with joins before the treatment, and a live-ink comparison at IoU ≥ 0.9); #483 Add Extremes across masters (Kim chose it), needs a plan; #499 IDEA's hatching as a fill treatment; #488 trim folded sides on closed strokes (after #478 and #493); #491 a failed save in the Problems list (after #490); #494 and #495 autohint and open a CID-keyed .otf (after #496); #492 `incompatible` misses a reversed contour. #384 (a live `stemma init --ci` run) is deferred by Kim.

**Other repos.** affine-ui draft [PR 22](https://github.com/kimgranlund/affine-ui/pull/22) (the root CLAUDE.md import check refuses `@AGENTS.md` inside a fence or comment, 7 fixtures, `check:static` green): run `node scripts/stack.mjs batch --no-tag` on its branch (about 25 minutes), push the record commit, get a Fable review, mark it ready with auto-merge on; Kim adds `human-ok`. stemma-prototype, small follow-up: `.claude/agents/stemma.md` and `tools/guard/pr_guard.py` say CLAUDE.md where AGENTS.md is meant, and `NOT_QUICK` in the guard misses INDEX.md and CONTEXT.md. Optional: `scripts/build-indexes.mjs` here does not check bare file names in a CONTEXT.md hand part and lacks fixtures for the date sort, a second Decisions section and the older date form, and its contextFiles walks nested checkouts; affine-ui folders whose CONTEXT.md is thin.

**Recently closed.** #339 (stroke reader follow-up, PRs 482 and 485), #481 (65,535-glyph open), entry files in all three repos (stemma-project 470, 472, 473; stemma-prototype 21; affine-ui 17, 19).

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
  - Standard: one module or feature. A three-line plan, then build, then Fable reviews the PR.
  - Deep: core, a shared contract, a format version, concurrency or an open decision. Fable reviews the written plan before building, and reviews the PR.
- Pick the smallest lane that fits. Allow one re-plan per thread. If the work stalls twice, stop and ask Kim.
- Fable runs only as a subagent: the fable-reviewer agent, or the Agent tool with model fable. Never run it through any *_API_KEY.
- Open each PR assigned to Kim, and switch auto-merge on (squash) right away. GitHub merges it once the required `check` and `pr-guard` statuses are green.
  - pr-guard turns green when Fable has approved the exact head. Record the approval by commenting `Fable review: approve <full head sha>`. A new push needs a new approval.
  - For a needs-kim PR (dependencies, .github/, the guard, docs/INDEX.md, .claude settings and agents, vendored code), pr-guard also waits for Kim's kim-approved label.
  - Never add kim-approved, and never write a Fable line that Fable did not return.
- The keyed live job is advisory. Never push to main. Never stack dependent PRs. A PR labelled stale (open 48 hours) gets merged, split or closed.
- In stemma-prototype the same guard holds (tools/guard/pr_guard.py): the required statuses are check_all and pr-guard, and PRs squash. affine-ui follows its own D226: the required statuses are static and lane, Kim's label is human-ok, PRs merge with a merge commit, and its gate does not check Fable's approval, so a thread still runs Fable on Standard and Deep PRs there.

Models and effort
- Haiku, low effort: Quick-lane edits, lookups, renames, digests.
- Sonnet, medium effort: Standard builds, tests, schema edits, demo pages, reports.
- Opus, high effort: Deep builds, meaning concurrency, workers, path booleans, export, and tricky bugs.
- Fable, high effort: plan reviews, PR reviews and open decisions. Use xhigh only for the hardest of these. The reviewer is never the model that built the work.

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
