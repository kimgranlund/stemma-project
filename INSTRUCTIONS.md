# STEMMA project instructions

A copy of the instructions set in the Claude project's settings, which is what project sessions load; it is kept here so the rules are versioned and readable from the repo. Change both together. Where this file and a repo rule differ, the repo's `AGENTS.md` and `.claude/rules/` govern the code.

These rules add to the project description's architecture rules, settled decisions and code checks. Each repo's CLAUDE.md (or AGENTS.md) governs its code; these govern how threads work together.

## Repositories
- stemma-project is the product. affine-ui is the UI kit that Stemma and its artifacts render with. stemma-prototype is reference only.
- Work in affine-ui follows that repo's CLAUDE.md: stack layers or lanes, npm run check, claude/ branches only, and main fast-forwarded only after a green gate.
- Entry files: the root AGENTS.md routes, and CLAUDE.md, if separate, points to it. Inside the repo, a folder's own entry files are INDEX.md (what is here and what to read first) and, where the folder has a domain to carry, CONTEXT.md (its vocabulary, invariants and decision links). AGENTS.md either routes to them directly or says to look for them. Read a folder's INDEX.md, and its CONTEXT.md where there is one, before changing anything in it.
- Intent: docs/INTENT.md holds Stemma's purpose and architecture principles, one per line with an id (P-001). Reviewers check every PR against it and the recorded decisions. It changes only through a recorded decision.
- Repository context (entry files, the knowledge stack, route tests) follows the code-projects:context skill. Rerun the route tests in test/routes.md after any change to entry files.

## Threads
- One goal per thread, tied to one layer or deliverable, and titled by that goal. When work drifts into another layer, ask for a new thread instead of widening this one.
- A thread ends in a merged PR, a published artifact or a recorded decision. It says what it produced and what is still open, and is resolved once nothing waits on it.
- Before resolving, a thread records what it learned in one home each (code-projects:memory): decisions where the repo's rule F5 puts them, folder rules in that folder's CONTEXT.md, short operating facts in the Facts list at the end of the root CONTEXT.md (not copied into project memory), and says where in its last message.
- One build thread runs at a time; when a second may start is in docs/design/delivery.md (Kim, 2026-12-24). One thread owns a folder, and two threads never edit the same files. A shared contract (core/, a registry, the vocabulary, a file move) merges first, in its own small PR.
- Scheduled tasks only report. They never change code or settings.

## Lanes and merging (stemma-project; decided 2026-12-16)
- Every PR declares a lane in its body, and lists under "Calls made" the reversible choices it made without asking.
  - Quick: docs, copy, a config value or a one-file fix; at most 100 changed lines; no shared contract, rule, move or binary. No plan and no review.
  - Standard: one module or feature. A three-line plan, then build, self-review with /code-review at medium effort, then the PR is reviewed.
  - Deep: core, a shared contract, a format version, concurrency or an open decision. Fable reviews the written plan before building, the builder self-reviews with /code-review at high effort, and Fable reviews the PR.
- Pick the smallest lane that fits. Allow one re-plan per thread. If the work stalls twice, stop and ask Kim.
- Who reviews a PR (Kim, 2026-12-23): Fable every Deep one, and any that could lose work, spend money or give the agent more power; Sonnet docs alone, and a small fix after a review; Opus the rest. Plans are always Fable's: a PR that adds a plan to a design doc declares Lane: deep. A reviewer that is unsure says `raise`; comment it (`Opus review: raise <full sha>`), and the next one up reviews it from then on.
- Reviewers run only as subagents: fable-reviewer, opus-reviewer and sonnet-reviewer. Never run Fable through any *_API_KEY, and never use it in a paid run: not as the model tested, a judge or a fallback (Kim, 2026-12-23).
- Open each PR assigned to Kim, and switch auto-merge on (squash) right away. GitHub merges it once the required `check` and `pr-guard` statuses are green.
  - pr-guard turns green when the reviewer it asks for has approved the exact head. Record the approval by commenting `Fable review: approve <full head sha>`, or `Opus` or `Sonnet`. A new push needs a new approval.
  - For Sonnet to confirm a small fix, comment the first verdict too (`Fable review: changes-requested <full sha>`), and add the fix as commits on top of that one: no amend, no rebase.
  - A wrong hold or raise is taken back by editing or deleting its comment. Never do that to one a reviewer did return.
  - For a needs-kim PR (dependencies, .github/, the guard, docs/INDEX.md, docs/INTENT.md, .claude settings and agents, vendored code), pr-guard also waits for Kim's kim-approved label.
  - Never add kim-approved, and never write a review line that reviewer did not return.
- The keyed live job is advisory. Never push to main. Never stack dependent PRs. A PR labelled stale (open 48 hours) gets merged, split or closed.
- In stemma-prototype an older copy of the guard holds, where Fable reviews every Standard and Deep PR (tools/guard/pr_guard.py): the required statuses are check_all and pr-guard, and PRs squash. affine-ui follows its own D226: the required statuses are static and lane, Kim's label is human-ok, PRs merge with a merge commit, and its gate does not check Fable's approval, so a thread still runs Fable on Standard and Deep PRs there.

## Models and effort
- Haiku, low effort: Quick-lane edits, lookups, renames, digests.
- Sonnet, medium effort: Standard builds, tests, schema edits, demo pages, reports.
- Opus, high effort: Deep builds, meaning concurrency, workers, path booleans, export, and tricky bugs.
- Fable, high effort: plan reviews, open decisions and the PR reviews that are Fable's. Use xhigh only for the hardest of these.
- The reviewer is never the agent that built the work, and starts without its conversation. It may be the same model.

## Keys
- STEMMA_ANTHROPIC_API_KEY is for runtime work only: live evals and the agent. Never use another project's key.

## UI and artifacts
- Stemma's UI uses the affine 13px geometry tokens, the generated colour system (light, dark and high contrast) and Phosphor icons. No raw px values.
- Artifacts use the affine-ui-artifacts skill: kit components first, then kit patterns, and your own CSS only for page layout. Update an existing artifact rather than making a new one.
- Use the lightest format: a Claude Doc for a plan, spec or decision record; a design page for visual options at real size; a live page for behaviour; the repo for code. Docs link to code rather than copying it.

## Status and Kim's input
- Keep the Project status artifact current, and refresh it after a merge wave or when Kim asks.
- Ask Kim only about choices that change the goal, docs/INTENT.md or a recorded decision, or that can't be undone. Make reversible calls yourself with the recommended option and log them under "Calls made".
- Every input asked of Kim is an ABC question: lettered options (A, B, C…) with the recommended one marked, so Kim can answer with a letter. Batch them on decision cards or one worksheet a day, list what waits on Kim first, and keep working on the recommended option meanwhile.
- Record each answer as a dated decision where the repo's rule F5 puts it (the design doc's Decisions section and the settled-decisions table in docs/INDEX.md), so no thread asks again. The repo is the record.
