# Stemma foundation gaps: ids, scripts, policy, surfaces

> Exported from the live design doc: https://claude.ai/artifact/PRpDWpQ4Ku8AYwpxE5B22K

2026-12-14 · Kim Granlund

## Summary

Four gaps in the [Stemma Atlas](https://claude.ai/artifact/VRptPCMJH61DjJFQ8NLg1G) block the CLI-first plan: glyph ids are random, the session script is never saved, the permission policy knows no callers, and no manifest says what each deployment can do. Each can be closed as data that every surface reads, with no new kernel. This doc is grounded in kimgranlund/stemma-project main at da0ba06, read on 14 December 2026.

Order of work, each step its own PR (shared contracts go first, rule X9):

1. **Deterministic ids** (S, touches `core/`). A replay must reproduce the ids a live run minted.
2. **Saved, versioned scripts** (M, depends on 1). The script is saved beside each history entry, stamped with the op set's version.
3. **Caller policy table** (M, independent). One table in the kernel says which caller may run which effects directly.
4. **Surface manifest** (M, independent; needed before the `stemma` binary, MCP or WebMCP). Each deployment declares what it has, and the kernel refuses cleanly.

Steps 3 and 4 can run beside 1 and 2. Step 2 is the first visible payoff: a saved project can replay and explain its own history.

## Deterministic ids

Record every id a line mints, and make replay reuse it. Ops already stay deterministic: a created glyph gets its ULID after the edit commits, in `ensureGlyphIds` (`src/agent/changes.js:119`, `src/core/ids.js:35`), from 48 bits of time and 80 random bits. Point and path ids are per-layer counters (`newId`, `src/core/model.js:61`), so they already replay the same.

**Design.**

- `ensureGlyphIds(font, mint = ulid)` takes the minting function. The session passes one that asks the script first.
- After an act that minted ids, the script writes a comment line, `# ids K=01JF…, L=01JF…`, beside the act's line. It is a comment, so older readers skip it.
- On replay, `runCommand` reads `# ids` lines into a queue, and the session's mint function takes from it by glyph name before calling `ulid()`.
- A script with no `# ids` lines replays as today, with fresh ids.

**Check.** A test records `createGlyph K`, replays the script on a fresh session and compares glyph ids and a digest of the model (a new helper beside `src/core/digest.js`). A negative control without the `# ids` line must differ.

**Rejected.** Seeding ULIDs from the session id and a counter: it would make ids guessable and clash across merged branches. Moving id minting into the op: it breaks the rule that ops are pure (C3).

## Saved, versioned scripts

Save the session script with the project, one file per session, stamped with the op set's version, so a project can replay and explain its own changes. Today the script lives only in memory (`src/agent/script.js`). The project folder already keeps `history/index.jsonl` and per-session detail in `history/sessions/*.jsonl`, dropped after 90 days (`src/store/project.js:10, 44`).

**Design.**

- **Where.** `history/scripts/<session id>.stemma-script`, one CLI line per line, rewritten whole by each save that writes history. It sits beside the session detail and follows the same commit setting. The full copy, request text included, is `vocab/scripts/<session id>.stemma-script`, which stays local.
- **Header.** The first lines are comments: `# stemma-script 2` (format 2 adds the `# by agent` mark; see the caller policy decision), `# ops <hash of the registry's names, schemas and versions> <op>=<version> …` (one pair for each op the script used), `# font <project id>` and `# from <digest of the model at the session's start>`. The writer, the reader, the drift check and `replayScript` (which returns the warning) are in `src/agent/scriptFile.js`; the session script writes the file (`file()` in `src/agent/script.js`) and the store saves it (`src/store/fileSave.js`). Each save rewrites the file whole, so the header names every op the session has used so far.
- **Version.** The registry exposes `registry.opVersions(names)`, each op's own hash of its scope, its argument schema and the old spellings it still takes (aliases with their argument maps, `formerArgs`), and `registry.version()`, a hash of every op's name with its version. A replay whose `# ops` hash differs warns and names the ops whose schema changed, so it fails on the line that no longer parses rather than silently.
- **Request text.** `# request:` lines are kept in the local copy (`vocab/scripts/`) and left out of the copy git keeps (`history/scripts/`), as Kim decided on 14 December (mini-specs, spec 1).
- **What it is not.** It does not replace UFO as the source of truth. A change with no script (a linked-folder sync, a git merge) starts a new chain from a checkpoint.

**Check.** Save, reopen, replay the saved script from the session's start checkpoint, and compare digests. A negative control edits one line and must fail.

**Size.** M: the registry version and header (one PR), saving and reading (one PR), then `log` and `blame` over the saved scripts (mini-spec 1, stage A).

## Caller policy table

Move the permission policy into one table, keyed by caller kind and by what an act does (reads, edits up to the threshold, larger edits, ops in alwaysPropose, exports), so every surface is governed the same way. Today the rules are per-font settings (`settings.agent`: `autonomy`, `reviewThreshold.glyphs: 20`, `alwaysPropose: [removeOverlap, export]`), applied in `editTools.edit` to every caller of edit, the agent and a person's typed line alike; the actor only labels the log, and autonomy is never read (`src/agent/editTools.js:243-256`, `src/agent/sessionApi.js:179`).

**Design.** Every call carries a caller kind, set by the surface, never by the caller itself. The edit tool asks `decide(caller, act, settings)` (`src/core/policy.js`) once per edit, with the act's glyph and kerning-pair counts and its ops, and gets back `direct`, `propose` or `refuse` with the column and a reason. An export asks with `{ export: true }`. The font's `settings.agent` keeps its values and becomes the agent's row, so the agent behaves as it does today. The person's row is a change: a typed line that touches more than 20 glyphs, or runs an op in alwaysPropose, now applies directly instead of becoming a proposal.

Defaults, approved by Kim on 14 December 2026:

| Caller | Read | Edit, 20 glyphs or fewer | Edit, more than 20 | Ops in alwaysPropose | Export |
| --- | --- | --- | --- | --- | --- |
| Person (canvas, pane, typed line) | direct | direct | direct | direct | direct |
| Agent (chat) | direct | direct | propose | propose | propose |
| Shell (`stemma` binary) | direct | direct | direct | direct | direct |
| MCP client | direct | propose | propose | propose | propose |
| Web page (WebMCP) | direct | propose | propose | refuse | refuse |

**Check.** One eval per row and column, by geometry (the font is unchanged, or a proposal exists). A lint check refuses any other code path that reads `alwaysPropose` or `reviewThreshold`.

**Size.** M. The table and `decide` (one PR, a shared contract), then moving `editTools` onto it. Both are built: `src/core/policy.js`, asked by `edit` (`src/agent/editTools.js`) and by export (`src/store/fileExport.js`), and the lint check `policy-readers` (rule A9).

## Surface manifest

Give each deployment one JSON file saying what it has, and let each op and tool declare what it needs, so the kernel refuses an unsupported call before it starts. Today each folder's `module.json` names `runsIn` (page, worker, node) and `dom`, and `src/ui/uiManifest.js` lists the screen's parts. But a headless caller learns that a capability is missing only when a call fails partway (`decodeImage` refuses JPEG without the page, `src/reference/index.js:39`).

**Design.**

- **Manifests.** `src/surfaces/manifests/<name>.json` for `web`, `node` (CI and headless), `claude-code` (the binary on a file adapter), `mcp` and `webmcp`. Each lists capabilities from a small vocabulary: `storage: opfs | files | memory`, `render: svg | none`, `images: all | png`, `workers`, `export`, `gateway`.
- **Needs.** An op or model tool declares `needs: [...]` beside its effects (most declare none). The lint check `surface-needs` checks that every need is a known capability with known values.
- **Refusal.** Before running, the kernel compares needs with the active surface and refuses with a teaching error (C2): what is missing, and which surfaces have it.
- **Agent view.** `describe("surface")` returns the active manifest, so the model doesn't offer what the surface can't do.

**Check.** A test runs every op's example on the `node` surface and requires that it either succeeds or is refused up front, never failing midway. The lint check refuses a need that names no capability or value in the vocabulary (`src/surfaces/capabilities.json`).

**Size.** M: the manifests and needs (one PR), the refusal and `describe` (one PR). It is needed before the binary, MCP or WebMCP ship. The manifests and needs are built: `src/surfaces/`, with the lint check `surface-needs` (rule R5).

## Decisions

Kim approved the recommended answer to each open question on 14 December 2026.

- **2026-12-14. Policy defaults as in the table.** The shell binary edits directly, like a person. A web page (WebMCP) proposes edits and is refused ops in alwaysPropose and export. A person's typed line now applies directly where today it becomes a proposal (more than 20 glyphs, or an op in alwaysPropose).
- **2026-12-14. Edit and export ask the caller policy.** `edit` asks `decide` with the caller kind from the session (`agent` inside a model call, else `person`) and export with the caller its surface passes (the agent's project tool passes `agent` and still always proposes, as its description tells the model). The held reasons keep the wording the edit tool gave before the table (`touches 21 glyphs, more than 20`, `removeOverlap always asks for review`, `export always asks for review`), so the model and the evals read what they read before. An agent call that opened a proposal without asking to propose was held by the policy; any tool can reach `edit` (tune, spacing refresh, restore, derive, reference), so the mark is a `# by agent` line before the act, not a flag each command would need. A replay runs as the person, whose line applies directly; `runCommand` runs the act after the mark under the agent's row, so the script's `accept $p1` still finds the proposal. Another comment between the mark and an act ends the mark. The saved script format is now 2; a format 1 file was saved while every caller was judged as the agent is now, so `replayScript` runs each of its acts under the agent's row. Recorded eval runs are all the agent's, and replay under its row. A bake at a junction removes overlap, so `apply` asks the policy with `removeOverlap` among its ops instead of forcing a proposal for every caller. Export defaults to the agent's row when its surface names no caller, `direct` counts only for the person's click, and a refusal stands whatever the flags. `settingsOf` reads a hand-edited threshold ("50") as a number and falls back to the default for anything that is not a count or a list, so a bad settings file never makes every edit throw. Only `src/core/policy.js` reads `alwaysPropose` and `reviewThreshold`; the lint check `policy-readers` refuses any other property read, outside comments, the defaults in `src/core/model.js` and the sample font. Known limit: the caller kind is the session's `actor`, which `asAgent` keeps as the agent until an asynchronous tool settles (apply and draw wait on workers). A line the person types in the command box during that wait is judged as the agent's and held. It fails closed live, never letting the agent through as the person, and the chat runs one tool at a time. Its replay does not: the person's held line is written unmarked, so a replay applies it directly and a later `accept` of it finds nothing. Passing the caller with each call is a follow-up (issue #300).
- **2026-12-14. Surface manifests and needs are built; no op or tool declares a need yet.** `src/surfaces/capabilities.json` is the vocabulary and `src/surfaces/manifests/` holds one manifest per surface, listed by `build-registries` (`manifests.generated.js`) so no hand-typed list can fall out of step. A need is a flag (`workers`) or a valued capability with the values that serve (`images:all`, `storage:opfs|files`); the name runs to the first colon, so `images:all:png` is refused rather than half read. A surface's file name is lowercase words joined by hyphens, since it becomes an import name. The manifests and the vocabulary are frozen all the way down, and the lint check imports them so that a broken manifest is a finding, never a crash of the whole lint run. `src/surfaces/` is in strict types (T1) and in the shared paths CI warns about (X9). Ops declare `needs` in their definition (shown by `describe` when there are any) and model tools beside their effect, kept out of the tool list the model sees so its view is unchanged. The check is the lint check `surface-needs` rather than `build-registries`, so it ships a failing fixture (X3). The manifests for `claude-code`, `mcp` and `webmcp` are intended, not observed: those surfaces are not built. No need is declared yet, because the obvious candidates hold only for some inputs: `reference` reads PNG everywhere and needs the page only for JPEG, GIF and WebP, and `view` works headless except for `offer`. The next PR's test, which runs every op's example on the `node` surface, finds the real ones, and the refusal and `describe("surface")` come with it.
- **2026-12-14. Scripts are committed to git.** `history/scripts/` is committed with `# request:` lines stripped, following the 14 December decision on request text.
- **2026-12-14. Scripts are kept as long as the history index.** They outlive the 90 days kept for session detail, so `bisect` reaches the whole history.
- **2026-12-14. Minted ids are `# ids` comment lines.** Older readers skip them; an argument on the line would make them reject it.
- **2026-12-14. Order: ids, then scripts; the policy table and surfaces in parallel.** Each step is its own PR, shared contracts first (X9).
- **2026-12-14. Deterministic ids are built.** `ensureGlyphIds(font, mint)` takes the minting function, the session's comes from the script recorder (`src/agent/script.js`), and `runCommand` queues a `# ids` line for the act after it. The `# ids` line goes before its act, so a replay has the ids before it needs them. A queued id that another glyph already holds is not reused. `runCommand` spends the queue and the minted ids when each act ends, recorded or not, so a replay, a step that is not replayed, or a tool that writes no line never hands its ids to a later act; a pipeline stage or the command `project` runs is part of its act and spends nothing. A failed act keeps its `# ids` line ahead of its `# failed` line. Known limit: the minted ids are one buffer per session. If another act ends between an agent edit's commit and its script line (one microtask apart in the model tool's dispatch, `src/tools/modelTools.js`), that act takes the edit's ids or spends them, and a replay gives the glyph a fresh id. The model digest is `modelDigest` in `src/core/digest.js`; a replay must start from the same saved font, since a fresh sample font mints its own ids.
- **2026-12-14. The `# ops` line carries each used op's version.** A hash of the whole op set alone can tell that something changed but not what, so the line adds `name=version` for each op the script ran, and `opsDrift` names the used ops that changed or are gone. An op the script never ran may change without a warning. An op version covers its old spellings too, so dropping an alias or a `formerArgs` entry, which makes old lines fail, is noticed; adding one also warns, a warning that may prove needless. The order of a schema's keys and of its `required` list does not count. Op versions are 8-digit FNV-1a hashes of canonical JSON (`textHash`, `canonicalJSON` in `src/core/digest.js`, which refuses values JSON cannot hold exactly): enough to notice a change, not a security check. A `# ops` line that names no ops warns whenever the op set differs.
- **2026-12-14. A saved script is two files, rewritten whole.** Git cannot strip lines on commit without a filter each clone must install, so the save writes two copies: `history/scripts/` without `# request:` lines (committed) and `vocab/scripts/` whole (out of git, as `vocab/` already is; a `.stemma.zip` export still carries it). Each save that changes the font (an edit, an undo) rewrites both from the session script since the session began or last opened a font, so the header always lists every op used; a save with nothing new leaves them. Steps on the project store (`save`, `checkpoint`, `restore`, `export` and the other commands whose effect is `file`) are written as comments, since a replay has no store; a `restore` therefore breaks the chain, and so does committing a proposal reopened from an earlier session. The act that opens a font (`open`, `new`, `save --as`) ends the old script, and the new one starts after it, with handles (`$p1`) counted from 1 as on a fresh session. A line break inside an act (a why the model wrote) becomes a space, so a replay never runs what followed it. Op names come from every edit and gesture, including a plan or a proposal never committed, which can only cause a needless warning. `# from` is the digest of the start font without its project record, taken when the script starts; it is left out for a font that is not plain JSON, and `# font` is missing from a new project's first save, which is when its id is made. Until a later PR adds a checkpoint at session start, a replay needs the start font from elsewhere (a checkpoint or git). A copy made with `save --as` takes no scripts and starts its own.
- **2026-12-14. `decide` judges a whole act, not one `registry.apply`.** `registry.apply` runs one step on one layer, so it cannot count the glyphs an edit changes or see the other ops beside it. `decide(caller, act, settings)` in `src/core/policy.js` takes the act (`read`, `export`, `glyphs`, `pairs`, `ops`) and the font's `settings.agent`, and returns the strictest verdict of the columns the act falls in, with the column and a reason worded for a hold or a refusal; on a tie the first of export, listed, large and edit names it. It fails closed: an unknown caller, a read that also changes something, or a missing or bad count is an error. An export is its own column only while `alwaysPropose` lists `export`, so taking `export` out still lets the agent export directly, as it did before the table; a web page's refusal stands either way. Kerning pairs count against the same threshold as glyphs. The edit tool calls it once per edit (the next PR), where it applies the threshold and `alwaysPropose` today, and combines it with `stricter` with the reasons that are about the edit, not the caller (a structural edit in one master, anatomy tags, a review warning, baking a corner component), which stay for every caller.

This doc lands in `docs/design/` through a PR, with each decision dated in the Decisions section (project rule).
