# How work is delivered

Status: spec.
Purpose: How an issue becomes a released change: what is worked on first, how many build at once, the brief a builder gets, and what a release holds.

The merge gate, the lanes and who reviews what are in `AGENTS.md` and [code-rubric.md](code-rubric.md). This doc covers what comes before the gate and after it.

## The queue

- **Finish before starting.** One builder at a time. A second starts only when fewer than three branches wait for a review or a merge, and its work shares no file, format or contract with the first. Reviews and merges happen one at a time, so more builders only make that queue longer.
- **A branch counts as waiting** from the builder's report until it has merged or is closed.
- **A stack is at most two branches deep.** A third part waits until the first has merged.
- **What needs a decision from Kim** waits as a `blocked` issue, not as a branch.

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

Work goes from the top: `P0` before `P1`, and in each the `agent-ready` ones first. What a review leaves open goes in one issue per change, with its label, and not in one issue per note.

## The brief

A builder and a reviewer see the repo and their brief, and nothing of the conversation. So a brief stands on its own:

1. **Goal:** the issue, and what is different for the designer when it is done.
2. **Where:** the worktree, the branch, the base commit, and the files it may change. Name what other branches hold.
3. **Known already:** what was found or ruled out, with paths, and decisions by id or link.
4. **Done when:** the checks that must pass, each fault that must be shown first, and what a reviewer will look hardest at.
5. **Not in it:** the neighbouring work to leave alone.
6. **Report:** what comes back, as below.

### Rules for every builder

- Work only in the worktree given. Read `AGENTS.md` and what it routes to for the paths you change.
- See each fault happen before changing anything. If it does not, or the fix is worse than the fault, leave it and say so.
- One goal, and no behaviour beyond the brief. Every new test is shown to fail without its fix.
- Dated decisions go in the design doc, and say only what was tested.
- Run `npm run validate` and the related tests before the report. Run `test/budget.test.js` and `test/fontImport.test.js` alone, with two test workers at most on a shared machine.
- No paid calls. Never read `.env` or print a key. No push, no comment or label on GitHub, no change to settings.
- Temporary files go in one folder of your own with a fixed name. Delete only what you made, by its whole literal path. Never stop a process you did not start.
- **Report:** the head commit; each item with what failed before and what holds now; what ran, with its result; the calls you made; what you did not check.

A reviewer gets the same kind of brief, with the head and the base, the claims to test, and no opinion on whether the change is good.

## Before a merge

- **The full check runs on the branch together with the latest main,** not on the branch as it was cut. GitHub does not ask for this: two changes that pass apart can fail together. When main has moved since that run, merge it in a scratch checkout and run validate and the tests of what both sides touched.
- **A fault found twice in reviews becomes a check.** The second time, the pull request adds a lint check or a test for it, or a line to a rule file where nothing can check it.

## Releases

One each week, when main has something a designer would notice.

1. A pull request raises the version in `package.json` and adds the notes. It touches one of Kim's paths, so Kim's `kim-approved` is what releases it.
2. The notes are plain sentences on what a designer can do now, what was mended, and what is known to be wrong. They come from the merged pull requests, not from commit titles.
3. The full check and every browser smoke pass on that commit.
4. After the merge, the commit is tagged `v<version>` and a GitHub release holds the notes.

While the version is below 1, a week with a new ability raises the middle number, and a week of fixes the last.

## Not solved yet

- **An agent's approval cannot be told from Kim's.** Every session works under Kim's GitHub login, so the guard checks that a review line or a label is there, not who wrote it. An account for the agents is to be made; until then this stays a convention (`scripts/pr-guard.mjs`).
- **Whether more than one builder saves time** has not been measured.

## Decisions

- **2026-12-24. One builder by default, sorted issues, a brief in the repo and a weekly release (Kim took all the recommendations).** Up to three builders had run at once. On that morning ten branches waited, and two unmerged ones had changed the same save code and were joined by hand. Of the last 200 merged pull requests half merged within about 5 minutes of opening, so the wait is before that, in review. 39 of 44 open issues had no label, and the repo had no tag and no release. The builder's rules were in a temporary folder of one session.
