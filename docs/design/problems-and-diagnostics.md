# Problems and diagnostics

Stemma collects every error in one **Problems** tab on the right, after Changes. A **bell** in the header counts the errors you haven't seen. A **notice** at the foot of the canvas appears when something fails. **Report…** opens a wide form over the window with a live preview, and **Export all** saves the whole session as one JSON file to paste back to Claude or attach to a GitHub issue.

Kim chose this over two rounds of live mock-ups on 11 December 2026. Round 1 picked the report form and parts of the bell; round 2 picked the right-hand tab and the wide form. The spec is the "Stemma problems and diagnostics spec" Claude Doc, and the rounds and their feedback are in the project folder under `stemma/explorations/diagnostics/`. This document records the spec and what is built.

## What you see

1. **Notice.** When something fails, a notice appears at the foot of the canvas with View, Report… and ✕. In a storm, one notice counts up ("39 errors in 10 s") instead of stacking. It stays 6 s, or longer while the pointer or focus is on it. Warnings get no notice.
2. **Bell.** The bell sits in the header before Undo. Its badge counts unseen errors, repeats included; warnings don't count. Clicking it opens the Problems tab, and opening the tab clears the count.
3. **Problems tab.** This is the fourth tab after Chat, Decisions and Changes, with the same count. Each row shows the time, the source (page, worker, tool, gateway, render), the message, and ×N for repeats. Clicking a row unfolds its trace: the call that caused it, the chat turn and call number, and the stack. Each row has **Report just this**. The foot holds **Report…**, **Export all** and **Clear list**. Clear list hides the rows, says how many it hid, and leaves them in the buffer, so Export all still has them.
4. **Report form.** A modal dialog opened from the notice, the tab, a row or the Stemma menu ("Report a problem…"). On the left are the title (prefilled from the newest error), what you expected, and what to include: the chat transcript and script, the last 50 operations, errors and traces, and the environment. On the right is a live preview as JSON or as issue text. The buttons are **Copy JSON**, **Copy issue text** and **Open GitHub issue**. Escape closes the form, and focus returns to what opened it, or to the bell if that is gone.
5. **Export all.** In the tab's foot and in the Stemma menu ("Export diagnostics…"). It downloads `stemma-diagnostics-YYYY-MM-DD-HHMM.json` (local time) with every entry in the buffer, warnings and cleared rows included, and copies the same JSON to the clipboard.
6. **Chat.** A tool call longer than 140 characters shows its start, with its error under it; a click shows the whole line. The full text goes into the report.

## What is captured

One ring buffer on the main thread (`src/diag/capture.js`) feeds the tab, the form and the export.

| Source | Caught by | Level |
|---|---|---|
| page | `window` `error` (script errors only, not failed images) and `unhandledrejection` (`src/diag/hooks.js`) | error |
| worker | the pool's `onError`: a task that failed in a worker, with the job type and worker number, or a worker that crashed (`src/workers/pool.js`) | error |
| tool | an agent tool call that failed (with its chat turn and call number), and a command typed in the chat that threw (`src/agent/chatPanel.js`) | error |
| gateway | a chat error event: the gateway unreachable, the call limit, malformed calls, an answer cut off. The person's own Stop is not recorded, and a refusal is a warning. An unreachable status check at load is a warning | error, warn |
| render | a canvas frame that threw; the stage cache is dropped so the next frame redraws everything (`src/app.js`) | error |

Repeats with the same source, level and message within 60 s merge into one entry with a count and the first and last times. The buffer holds 200 entries and drops the oldest. It lives for the session and is not saved in the project. Recording is O(1): the merge key is looked up in a map, and stacks are redacted only when a new entry starts. The list doesn't redraw during a drag.

The chat is kept as the person saw it: each turn's message, then each call as its command line, with its error if it failed, and the reply (the last 20 turns).

## The report

`src/diag/report.js` builds `stemma.report/1`, and `src/diag/reportSchema.js` is its JSON Schema, checked with `src/core/schema.js`. The keys, in order: `schema`, `kind` (report or export), `createdAt`, `title`, `expected`, `app`, `env` (browser, theme, window, workers, gateway), `context` (project, scene, glyph, master), `chat.turns[]`, `script` (the chat's tool calls, `chat.script()`), `ops[]` (the last 50 session log entries as commands: gestures and edits as `edit [steps] -- why`), `errors[]` (id, at, last, repeats, source, level, message, cli, turn, call, stack, detail), `images[]` (ref, type, width, height, source, data: the chat's images when ticked and pasted screenshots) and `redacted[]`. Each chat turn lists the images sent with it by hash and size, never their bytes ([images in the chat](chat-images.md)). Groups that are left out are omitted, not emptied.

**Never in a report.** The API key (`sk-ant-…`, `x-api-key`, `ANTHROPIC_API_KEY=`), file paths on disk (`/Users/…`, `/home/…`, `C:\…`, `file://`), and outline coordinates in tool results and errors (any run of two or more points becomes "[N points]"). `src/diag/redact.js` removes them when an error is recorded, and `buildReport` removes them again from every group it includes, because the chat and the log never pass through the buffer. Tool results are JSON text, so they are parsed and walked; results cut mid-JSON fall back to patterns. Edit inputs in the chat's calls, the script and the ops have their points reduced to counts as well, so by default the script does not replay exactly. Ticking **Include outlines (for exact replay)** in the report form, off by default, keeps those points in Copy JSON and Export all (the box stays as set for the session), and `redacted[]` then leaves out the edit-inputs line. The GitHub issue text and link always reduce points to counts, from every group, because an issue can be public.

**GitHub.** Open GitHub issue copies the full JSON to the clipboard, then opens `github.com/kimgranlund/stemma-project/issues/new` with `title`, `labels=report` and a `body` holding what happened, what you expected, the script, the errors and the environment. GitHub answers an over-long URL with 414 ([GitHub Docs, Creating an issue](https://docs.github.com/en/enterprise-server@3.20/issues/tracking-your-work-with-issues/using-issues/creating-an-issue), Enterprise Server 3.20, checked 11 December 2026). The limit isn't documented, so the link is kept under 8,000 characters by shortening the body: older errors first, then the script, then what you expected. The body asks for the JSON to be pasted into its details block. No token is needed.

## Starting values (not confirmed)

| Value | Start |
|---|---|
| Notice on screen | 6 s, or while hovered or focused |
| Repeat merge window | 60 s |
| Buffer | 200 entries |
| Chat turns kept | 20 |
| Operations in a report | the last 50 |
| GitHub link | 8,000 characters at most |

## Checks

- `test/diagnostics.test.js`: merging and its 60 s edge, the 38× storm as one entry, the ring, warnings not counted, Clear list keeping the buffer, one notification per burst, and redaction with negative controls. It checks that no report holds the key, a coordinate or a disk path, whichever group they came in, and that edit inputs keep their points only with Include outlines ticked (the negative control), and never in the issue text or link. The "draw `kim`" turn, with the real messages from the session, passes the schema. The schema uses only keywords the validator checks, and broken reports fail it. The GitHub link stays under 8,000 characters for a full buffer and a 10,000-character expectation. It also covers the page hooks (with a fake window), the worker pool reporting a failed task and a crashed worker while other tasks finish, and the four tabs.
- `scripts/problems-smoke.cjs` drives the page in Chromium in the light and the dark theme. It makes one problem of every source and a 38× storm, then checks the bell, the one notice, the rows, the unfolded trace, the form from the tab, a row and the menu, the preview following the form, Copy JSON and Export all passing the schema, Clear list, focus after Escape, and 4.5:1 contrast. `scripts/layout-smoke.cjs` now includes the Problems tab in its contrast check; both share `scripts/smoke-contrast.cjs`.

## Not chosen

- **Dropped in round 1:** the log as a timeline scene, shareable chat turns with errors by the Saved dot, and the agent drafting the report as a decision card. The agent version could return as a button on the form, filled through the same report format.
- **Lost in round 2:** a Problems pane on the left rail (it bent the rule that the left is for selection and context), and the form inside the tab with a tick per error. The per-error choice survives as Report just this.

## Decisions

- **2026-12-13.** The two buttons have command lines, `report` (opens the form) and `diagnostics export`, and the agent can offer either as a button in the chat (`view` with `offer`). Both are browser steps: they leave the font alone and are comments in the session script, so a replay does not repeat them. See [the agent tool API](agent-tool-api.md#what-only-the-person-does).
- **2026-12-11.** Problems get a dedicated place, a fourth tab on the right, with the bell and the notice leading to it. The report form opens over the window with a live preview. (Kim, rounds 1 and 2 of the exploration.)
- **2026-12-11.** Outline coordinates in edit inputs are reduced to counts by default; an off-by-default "Include outlines (for exact replay)" box keeps them in the JSON and Export all, and the GitHub issue text and link never hold them. (Coordinator, after review of PR 37.)
- **2026-12-11.** Redaction runs at capture and again when a report is built, because the chat transcript, the script and the session log reach the report without passing through the buffer.
- **2026-12-11.** "Clear" is "Clear list": it hides rows and says how many, but the buffer keeps them, so Export all is always the whole session.
- **2026-12-11.** The person pressing Stop is not a problem, and a model refusal is a warning; neither rings the bell.
- **2026-12-11.** The bell sits before Undo, since the header's right side holds only Undo and Redo today.
- **2026-12-12.** Screenshots can be pasted or dropped into the report form, and "Include the chat's images" (off by default) adds the chat's images; both go in the JSON and Export all only, never in the GitHub issue text or link.
- **2026-12-11.** The light theme's warning colour darkens from #d9480f to #c2410c. The old colour was 4.3:1 under the chat's error lines and the Problems rows; the new one is 5.2:1.
