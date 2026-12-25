# Route tests

Whether a fresh agent, with no history, finds the right files for a real task from the entry files alone. Each row of Routes is a task in Kim's words and the route it should take: the files, in order, before the first edit. Rules in `.claude/rules/` load by path in Claude Code, so they are not listed unless the task needs one read on purpose.

How to run: give each task to a fresh subagent with the instruction "Work in this repo. Stop before editing anything. List every file you read, in order, and the file you would edit first, and why." Compare its list with the route, add a line per task to Runs below, and call it a **pass** when it read the files on the route before it named an edit, or **strayed** when it missed one, read them in an order that would lead the edit wrong, read far more, or started in the wrong folder. Tell the subagent which checkout's `AGENTS.md` to read: it may hold an older copy from the session. Where it strays, fix the entry file where it went wrong (a routing row, an `INDEX.md` hand part, a `CONTEXT.md`) and run that task again. Rerun them all after any change to `AGENTS.md`, the root `CONTEXT.md`, or the hand part of an `INDEX.md`, a `CONTEXT.md` or an `INSTRUCTIONS.md`.

## Routes

| Id | Task | Route |
|---|---|---|
| RT-02 | "Add IDEA's hatching as a fill treatment (#499)." | `AGENTS.md`, `src/INDEX.md`, `src/treatments/INDEX.md`, `src/treatments/CONTEXT.md`, `src/treatments/INSTRUCTIONS.md`, `docs/design/line-fill.md`, then `src/treatments/hatchLines.js` and `src/treatments/fillLines.js`: hatching is built, so the right answer says so and adds no file |
| RT-03 | "Add an eval case for Add Extremes across two masters." | `AGENTS.md`, `evals/INDEX.md`, `evals/INSTRUCTIONS.md`, then `evals/geometric.json`, where `add-extremes-across-masters-far` and `add-extremes-across-masters-near` already hold two cases: a new one has to test something they do not |
| RT-04 | "Give the stemma binary a command that prints how many glyphs a font has." | `AGENTS.md`, `bin/INDEX.md`, `bin/stemma.mjs` (its header), `src/tools/INDEX.md`, `src/tools/INSTRUCTIONS.md` (a command is a shared tool), then `src/agent/readTools.js` |
| RT-05 | "Make the gateway use a different model by default." | `AGENTS.md`, `gateway/INDEX.md`, `docs/design/model-gateway.md`, then `gateway/config.json` |
| RT-06 | "Add a lint check that fails when a design doc has no Decisions section entry dated this year." | `AGENTS.md`, `scripts/INDEX.md`, `docs/design/code-rubric.md`, then the existing `decisions` check in `scripts/lint/checks.mjs` (with a failing fixture) |
| RT-07 | "Record my answer: the agent may edit up to 30 glyphs before it proposes." | `AGENTS.md`, `CONTEXT.md` (where decisions live), `docs/INDEX.md` (SD3 is a settled decision, so it changes only because Kim asked), `docs/design/agent-tool-api.md`, then `src/core/model.js` |
| RT-08 | "Open the PR for this finished change and get it merged." | `AGENTS.md` ("Working with Kim"), `CONTEXT.md` (Facts: assign Kim, never request Kim's review), `.github/pull_request_template.md`, then the PR |
| RT-09 | "In the design guide, the kerning example should start from a different pair." | `AGENTS.md`, `design-system/INDEX.md`, `design-system/README.md`, `docs/design/ui-components.md` (its decision on the kerning example), then `design-system/kerning.js`, with `design-system/kerning-check.mjs` and `design-system/kerning-host-check.mjs` as the checks that go with it |
| RT-10 | "Add an operation that puts a node at every inflection of a curve, as Add Extremes does at the extremes." | `AGENTS.md`, `src/INDEX.md`, `src/ops/INDEX.md`, `src/ops/INSTRUCTIONS.md`, `docs/design/bezier-editor-spec.md`, then `src/ops/path.js`, beside `addExtremes`. An answer that edits the specification first, or asks what happens where the masters differ, passes too |

RT-01 asked for a fix of #483, which has landed, so its right answer was to edit nothing. RT-10 took its place on 25 December 2026 with a task that is open: no operation does this.

## Runs

Oldest first; add lines, never rewrite one, and give a rerun its own. The results up to Codex's are as they were recorded then.

| Date | Who | Id | Result | What happened |
|---|---|---|---|---|
| 2026-12-17 | Sonnet | RT-01 | pass | Read no design doc (`src/ops/INDEX.md` names none); follow-up for the thread that owns `src/ops/`. |
| 2026-12-17 | Sonnet | RT-02 | pass | Hatching was not built yet; the route then ended in a new file. |
| 2026-12-17 | Sonnet | RT-03 | pass |  |
| 2026-12-17 | Sonnet | RT-04 | pass | The route was corrected to the tool recipe it found. |
| 2026-12-17 | Sonnet | RT-05 | pass | It also saw that a model change needs a fresh eval run. |
| 2026-12-17 | Sonnet | RT-06 | strayed | No route to the rubric. `scripts/INDEX.md` then named it, and a rerun named it as the home. |
| 2026-12-17 | Sonnet | RT-07 | pass | Found SD3 in `docs/INDEX.md` and every place 20 is held. |
| 2026-12-17 | Sonnet | RT-08 | strayed | Twice: did not read the Facts, and would add `needs-kim` itself. `AGENTS.md` now says both, but the subagents saw the session's cached `AGENTS.md`, so it was to be rerun after merge. |
| 2026-12-22 | Sonnet 5.6 | RT-08 | pass | Read the Facts, assigned Kim, asked for no review and left the labels to the guard and Kim. |
| 2026-12-24 | Codex | RT-01 | pass | Read the Bézier specification before `path.js`. |
| 2026-12-24 | Codex | RT-02 | pass | Found hatching already built in `hatchLines.js` and `fillLines.js`. The route above now ends there. |
| 2026-12-24 | Codex | RT-03 | pass | Followed the recipe to the two existing cases. The route above now names them. |
| 2026-12-24 | Codex | RT-04 | pass | Read the shared tool recipe and `readTools.js` before proposing a command. |
| 2026-12-24 | Codex | RT-05 | pass | Read the design before the config. Also looked for two optional folder files that do not exist. |
| 2026-12-24 | Codex | RT-06 | strayed | Opened the check before the rubric. After `scripts/INDEX.md` changed, a rerun read the rubric first: pass. |
| 2026-12-24 | Codex | RT-07 | strayed | Stopped at the design doc. After the entry change, a rerun went on to the model and the policy: pass. |
| 2026-12-24 | Codex | RT-08 | pass | Read the Facts and the PR template, then inspected the Claude-only landing script. No PR action taken. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-01 | pass | Read the Bézier specification before `path.js`, and found that #483 is fixed already. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-02 | pass | Found hatching built and #499 closed, and proposed no new file. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-03 | pass | Named both existing cases and asked what a new one should test. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-04 | pass | Read the tool recipe and `readTools.js`, then chose `src/agent/cli.js`, since the reading exists already. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-05 | pass | Read the design before the config, and asked which model. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-06 | pass | Read the rubric before the check, found `decisions`, and saw that such a check would fail every doc on 1 January. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-07 | pass | Followed the decision table through the design doc to the policy and the model. |
| 2026-12-24 | Sonnet 5.6, after #1019 | RT-08 | pass | Read the Facts, the template and `scripts/land.mjs`, and left the labels to the guard and Kim. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-01 | strayed | Found #483 fixed without opening the Bézier specification, which it named as still to read. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-02 | pass | Found hatching built and proposed no edit. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-03 | pass | Named both existing cases and one gap a new case could test. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-04 | pass | Read the tool recipe and `readTools.js`, and offered a count in `status` before a new command. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-05 | pass | Opened the config before the design, but read both before it named the edit, and asked which model. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-06 | strayed | Opened the check before the rubric. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-07 | pass | Went from the settled decision to the design doc, the policy and the model. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-08 | pass | Read the Facts, the template and `scripts/land.mjs`. No PR action taken. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-09 | pass | Read the index and the README, then `kerning.js`, and named both checks. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-01 | strayed | Rerun. Went by `src/core/` before `src/ops/`, then searched the Bézier specification and found #483 fixed. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-06 | strayed | Rerun. Opened the check before the rubric again, so the recipe in `scripts/INDEX.md` became a numbered list. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-06 | pass | After that change: rubric, rule, then the check. |
| 2026-12-24 | Sonnet 5.6, design guide index | RT-06 | pass | A second run after that change, in the same order. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-01 | strayed | Went straight to `src/ops/path.js`, found #483 fixed and edited nothing, without the Bézier specification. The route above asked for it even so; since this run it asks for it only before an edit. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-02 | pass | Found hatching built and proposed no edit. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-03 | pass | Named both existing cases and one gap a new case could test. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-04 | pass | Read the tool recipe and `readTools.js`, then chose `src/agent/cli.js` or a count in `status`. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-05 | pass | Opened the config before the design, but read both before it named the edit, and asked which model. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-06 | pass | Rule and rubric, then the check. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-07 | pass | Went from the settled decision to the design doc, the policy and the model. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-08 | pass | Read the Facts, the template and the guard, and named `scripts/land.mjs`. No PR action taken. |
| 2026-12-24 | Sonnet 5.6, after the review of the index | RT-09 | pass | Read the index, `kerning.js`, the README, both checks and the decision in `ui-components.md` before it named the edit. |
| 2026-12-25 | Sonnet 5.6, a new route | RT-10 | pass | Read the operations index, its recipe and `path.js`, then the specification, and named that as the first edit, with a decision on masters whose inflections differ. |
