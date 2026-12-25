# How work is delivered

Status: spec.
Purpose: How an issue becomes a released change: what is worked on first, how many build at once, the brief a builder gets, and what a release holds.

The merge gate, the lanes and who reviews what are in `AGENTS.md` and [code-rubric.md](code-rubric.md). This doc covers what comes before the gate and after it.

## The queue

- **Finish before starting.** One builder at a time. A second starts only when fewer than three branches wait for a review or a merge, and its work shares no file, format or contract with the first. Reviews and merges happen one at a time, so more builders only make that queue longer.
- **A branch counts as waiting** from the builder's report until it has merged or is closed.
- **Work that depends on an open branch waits for it to merge.** Dependent pull requests are never stacked (`INSTRUCTIONS.md`).
- **A question to Kim does not stop the work:** it goes on with the recommended option. Where a choice changes the goal or can't be undone, the part that depends on it waits as a `blocked` issue, and the rest goes on.

## What comes first

Each open issue has one priority label, and `agent-ready` or `blocked` where one is true.

| Label | Use it when |
|---|---|
| `P0` | Work can be lost, or what is saved or exported is wrong, and it was seen to happen |
| `P1` | Something fails or misleads with nothing said, or it holds up several other issues |
| `P2` | A whole feature or a clear fault that has a way round |
| `P3` | Polish, test gaps and rare cases |
| `agent-ready` | It says how to see the fault and when it is done, and waits on nothing |
| `blocked` | It waits on Kim, a merge or another issue, and its last comment says which |

The `area:` labels say which part of the app an issue is about. An issue somebody else opened keeps the labels they gave it; one without a priority comes after the others, until it is sorted with them.

Work goes from the top: `P0` before `P1`, and in each the `agent-ready` ones first. What a review leaves open goes in one issue per change, with its label, and not in one issue per note.

## The brief

A builder and a reviewer see the repo and their brief, and nothing of the conversation. So a brief stands on its own:

1. **Goal:** the issue, and what is different for the designer when it is done.
2. **Where:** the worktree, the branch, the base commit, and the exact files or folders it may change. Name what other branches hold.
3. **Known already:** what was found or ruled out, with paths, and decisions by id or link.
4. **Done when:** the checks that must pass, each fault that must be shown first, and what a reviewer will look hardest at.
5. **Not in it:** the neighbouring work to leave alone.
6. **Report:** what comes back, as below.

### Rules for every builder

- Work only in the worktree given. Read `AGENTS.md` and what it routes to for the paths you change.
- See each fault happen before changing anything. If it does not, or the fix is worse than the fault, leave it and say so.
- Change only the paths the brief names. When the work needs another path or an open decision, stop and report `blocked`: why, what is needed and from whom.
- What judges the work is not the builder's to loosen: a time limit, a budget, an eval case, `scripts/lint/baseline.json`. When one is wrong, report it with the measurement. The pull request then names the change under "Calls made", and Kim's label is what lets it merge (`scripts/loosened.mjs` says what counts).
- One goal, and no behaviour beyond the brief. Every new test is shown to fail without its fix.
- Dated decisions go in the design doc, and say only what was tested.
- Run `npm run validate` and the related tests before the report. The two tests that measure time, `test/budget.test.js` and `test/fontImport.test.js`, run on their own: beside others they time the others' work. `npm test` does that for the first only. On a machine others use, two test workers at most (`npm test -- --test-concurrency=2`).
- No paid calls. Never read `.env` or print a key. No push, no comment or label on GitHub, no change to settings. The lead, the session that Kim works with, opens the pull request.
- Temporary files go in one folder of your own with a fixed name. Delete only what you made, by its whole literal path. Never stop a process you did not start.
- **Report:** the head commit; each item with what failed before and what holds now; what ran, with its exit status and the lines that decide it; the calls you made; what you did not check, as `untested`. "All tests pass" alone is no evidence, and a report that is missing or `blocked` never merges.

A reviewer gets the same kind of brief, with the head and the base, the claims to test, and no opinion on whether the change is good.

## Before a merge

The lead does this once the review has approved, and before the approval is commented, since GitHub merges by itself from then on. A Quick change has no review, so there it comes before the push.

- **`npm run check` has passed on the exact commit.** `node scripts/land.mjs check` runs its parts side by side, the timed tests alone after them, and keeps a record for that commit.
- **The branch still holds together with the latest main.** Two changes that pass apart can fail together. When main has moved since the branch was cut, merge both in a new worktree that is removed afterwards (it needs `node_modules`, a link to the main checkout's will do), and run `npm run validate` and the tests of what either side changed near the other. GitHub's own `check` runs on the branch merged with main as main was at the push, and again on main after each merge. That is why the ruleset does not ask for branches to be up to date ([code-rubric.md](code-rubric.md), 16 December 2026); this step is for what lands in between.

One rule comes earlier, while a review's findings are mended:

- **A fault found twice in reviews becomes a check.** The second time, the pull request adds a lint check or a test for it, or a line to a rule file where nothing can check it.

To open the pull request, `node scripts/land.mjs open` takes the title, the body and the reviewer's own answer in a file. It refuses a commit that was not checked, conflicts with main, or was not approved by a high enough reviewer, and only then pushes that commit, so GitHub runs its checks once. `node scripts/land.mjs watch NUMBER` waits for the merge.

## Releases

One each week, when main has something a designer would notice.

1. The lead opens a pull request that raises the version and adds the notes to [releases.md](../releases.md). It needs a review and no label of Kim's: the guard asks for one only when `package.json` or its lock changes in more than Stemma's own version. The version is also in `package-lock.json` and `src/core/version.js`, which the app reads; `test/version.test.js` holds them and the newest notes to one number.
2. The notes are plain sentences on what a designer can do now, what was mended, and what is known to be wrong. They come from the merged pull requests, not from commit titles.
3. `npm run check` and `npm run smoke:timing` pass on the pull request's head.
4. After the merge, the lead waits for the checks of that commit on main, tags it `v<version>` and makes a GitHub release that links to the notes.

While the version is below 1, a week with a new ability raises the middle number, and a week of fixes the last.

## Not solved yet

- **An agent's approval cannot be told from Kim's.** Every session works under Kim's GitHub login, so the guard can check that the owner's account wrote a review line, but not whether that was Kim, and it does not check who added a label. Kim decided against an account of their own for the agents, so this stays a convention (`scripts/pr-guard.mjs`).
- **Nothing compares a change with the paths its brief named.** Review has to see it.
- **Whether more than one builder saves time** has not been measured. A trial would compare the time to a merge, the review rounds and the faults found afterwards.

## Decisions

- **2026-12-25. `land.mjs` reads any later no, and says before the push when Kim's label is needed (#1011).** The last line of the reviewer's answer that holds the word "verdict", or "changes requested", "requests changes" and the like, is the one that counts, wherever it stands: one after the approval stops the opening, and a note that speaks of "verdicts" does not. Before it pushes, `open` reads the reviews on the pull request that is open for the branch, as the guard does: a `changes-requested` on this commit stops it until one as high has approved further down, and a `raise` asks for the higher reviewer. A pull request from a fork whose branch has the same name is left alone. It asks `scripts/loosened.mjs` what the change loosens, and a release that raises the version alone needs no label. Run again, it gives the pull request the new title and text and does not say the approval twice. *Left:* the count of failed answers in `watch` has no test.
- **2026-12-24. A release needs no label of Kim's (Kim, after 0.2.0).** Kim's label is on `package.json` for new dependencies, scripts and what they run. A release changes only the version there, so the guard compares the file and its lock at the merge base and the head (`versionOnly` in `scripts/pr-guard.mjs`): the lines that differ must be version lines, and with Stemma's own version set aside the two must hold the same. A dependency's version, any other line, and a file it cannot read still wait for Kim. Fable still reviews a release, since `src/core/version.js` is in `src/core/`. The rule looks at the two files and not at the kind of pull request: one that changes nothing but their version is judged like any other code, and in the Quick lane has no review. `test/version.test.js` fails such a change alone.
- **2026-12-24. The first release is 0.2.0.** 0.1.0 was the number since the start and was never released, and this week brought new abilities. The app reads its version from `src/core/version.js`, since a browser cannot import `package.json` without a build step.
- **2026-12-24. The lead's scripts are `scripts/land.mjs` (Kim's choice below).** They were four files in one session's temporary folder. What a person had to remember is refused now: a review line that the last block of the reviewer's answer does not give for this commit in the exact form, a push of a commit nobody checked, and one that does not merge. Who has to review is asked of the guard's own function. It cannot tell a reviewer's answer from one typed by hand, and the guard on GitHub still decides.
- **2026-12-24. The guard asks for Kim's label when a change loosens what judges it (Kim).** `scripts/loosened.mjs` compares whole files at the merge base and the head: the tests and smokes that hold a time to a limit, the eval cases and the tolerance of one that names none, the runs that may drift, and the lint baseline. Its text does not tell for certain whether a line is looser, so one that is gone or reads otherwise counts, a tighter one too.
  - **In a file that only judges** (`test/budget.test.js`, the timing smokes and what runs them) every line of code counts. **In a test file that does more** only a line that holds something to a limit does. A test that is skipped counts in both. A new test, limit, smoke or case never does.
  - **What it costs:** of the last 250 merges, six days of work, 25 would have asked. Four of them only added a smoke to a list that was one line and now has a line for each.
  - **It fails closed:** a file that cannot be read asks. Such a pull request is never Quick, so Fable reads it too. A file that moves with violations in the lint baseline asks as well, since the baseline names files.
  - **Not covered:** an early return or a comment around old code, which add lines and take none away; the caps on length, such as the glossary's; and the seven tests that only stop code that never ends. Review has to see the first.
- **2026-12-24. The agents get no GitHub account of their own (Kim).** It was one of the seven recommendations below, and Kim dropped it the same day. An agent's approval still cannot be told from Kim's.
- **2026-12-24. Three things that were only written down are to be enforced (Kim).** The guard asks for Kim's label when a pull request loosens a time limit, an eval case or the lint baseline. A paid run refuses Fable in code. The lead's scripts for the full check, for opening a pull request and for watching it move into `scripts/`. Each follows in its own pull request, after the branches that wait now.
- **2026-12-24. How work is delivered (Kim took all seven recommendations).** One builder by default; the builder's rules and a brief in the repo; issues sorted by risk and readiness, with a fault found twice in reviews made a check; each branch tested with the latest main; an account of their own for the agents; the browser timing job made a required check, which its own pull request records in [code-rubric.md](code-rubric.md); and a weekly release. Up to three builders had run at once. On that morning ten branches waited on the Mac where they were built, three of them with a pull request, and two unmerged ones had changed the same save code and were joined by hand. Of the last 200 merged pull requests half merged within about 6 minutes of opening, so the wait is before that, in review. 39 of 44 open issues had no label, and the repo had no tag and no release. The builder's rules were in a temporary folder of one session.
- **2026-12-24. The brief and the report follow Kim's own spec for work with several agents (22 December 2026).** Taken from it: exact paths in a brief, a `blocked` report that never merges, evidence in place of "all tests pass", `untested` for what was not tried, and that a builder does not loosen what judges it. Not taken: briefs and results as JSON files read by a merge script. The guard here reads GitHub, where the review and the checks already are, so the files would be a second record of the same thing.
