# Screen layout

Stemma's editor window has five parts. A rail on the left opens into a selection and context pane. A header carries the file menu and the file basics. The canvas shows one scene. A right pane holds the agent's chat, decisions and changes. Kim chose this over three rounds of live mock-ups on 11 December 2026 (the "Stemma screen layout spec" Claude Doc; the rounds and their feedback are in the project folder under `stemma/explorations/ux-screens/`).

This document records the spec, what is built, and what comes next.

## Layout

The window is a 44 px header over four columns: the rail, its pane, the canvas and the right pane. Both panes resize by dragging their inner edge, or with the arrow keys when the edge has focus (Shift for 40 px steps, Home and End for the limits). Sizes are starting values from the mock-ups, not yet tested with real use.

| Region | Holds | Size |
|---|---|---|
| Header | Stemma file menu, project name, the six scene buttons, Saved dot, the Problems bell, undo and redo | 44 px high |
| Rail | Glyphs, Layers, Masters, Selection and Find. Clicking one opens its pane; clicking it again closes it | 48 px wide |
| Left pane | The open rail item. The selection's numbers are pinned at its foot, with the same point in the other masters | 240 px, 160 to 360 |
| Canvas | The scene. In Letter, Line and Masters the master axis (masters, All masters, Fit) floats at its bottom | The rest |
| Right pane | Tabs: Chat, Decisions, Changes, Problems | 360 px, 280 to 480 |

**Panels.** A rail panel other than Glyphs, Selection and Find lives in its own file under `src/ui/panels/` and is listed once in `src/ui/panels/index.js`; the rail button and the pane come from that list, after Glyphs, and the panel is mounted while its pane is open and stopped when it closes. Layers is the first; Components (where the glyph in view is used, and its own placements) is the second. A panel whose label is too wide for the 48 px rail gives a shorter `railLabel` for the rail button only. A panel that navigates gets `viewport` in its context to put the canvas view back. The recipe is `src/ui/panels/INSTRUCTIONS.md`.

The widths, the open rail item and the tab are kept in `localStorage` (`stemma.layout.v1`). Measured in Chromium at a 1280 × 800 window, the canvas is 872 × 756 px with the rail closed and 632 px wide with it open, as in the mock-ups.

- **Glyphs** lists every glyph with its live outline in the current master; a click opens it.
- **Layers** lists the masters, the current glyph's paths and components, and its live treatments.
- **Masters** lists the masters, axes and named instances, edits them, and shows the glyphs each master holds out of step with the default master (`docs/design/masters-and-axes.md`).
- **Selection** holds the keys for selecting and editing.
- **Find** is the command line with its examples and output.
- **Decisions** lists open proposals and exports with Accept and Reject, and shows their count on the tab.
- **The composer** holds the message, and above it a chip for the canvas selection ("16 points selected · n / Light") that follows the selection live and goes with the next message; its × leaves the selection out until it changes. Under a sent message the log notes what went with it. The model and effort pickers and Send sit along the bottom.
- **Changes** lists the session's undo steps, newest first, the chat's tool calls as a script (`chat.script()`), and the step log.

## Scenes

The header's scene buttons choose what the canvas shows. The scene is session state (`session.state.scene`), set through `session.canvas.setScene`, the call the command `scene NAME [text]` makes, so a transcript that changes scenes replays. The scene, the proof text and the line text are kept in `localStorage` (`stemma.scenes.v1`).

| Scene | Shows | Click | Fits |
|---|---|---|---|
| Letter | One glyph, its neighbours in the line (or in font order) as ghosts at 18% | Edits points | The glyph between descender and ascender |
| Line | A line typed in a field at the top of the canvas; every other glyph in full ink, the edited one as an outline | On another glyph: edits it, the view held still | The whole line |
| Masters | The glyph in every master, in master order, 160 units apart, named under the baseline; the selected points' twins ringed in the other masters; with the inspector on (#65), first nodes, direction, path order and the actual midpoint after the masters (docs/design/masters-and-axes.md) | On another master: edits that master, the view held still | Every master |
| Proof | What you type, in every master at three sizes (the largest scaled to the height, then 45% of it, then 14 px), kerned, wrapped at spaces; a dashed box for a character the font lacks, named in the bar; a **Kerning** button draws it unkerned | Selects the glyph (and its master); double-click opens it in Letter; a click between two letters (at the two larger sizes) picks that gap for the **Kerning** panel | — |
| Grid | Every glyph as a 96 px cell with its live outline, name and unicode | Selects; double-click or Enter opens in Letter | — |
| Table | A row per glyph: unicode, width and nodes per master, compatible across masters (with the first problem as a tooltip), components, live treatments | Selects; double-click or Enter opens in Letter | — |

Text maps to glyphs by code point first, then by the name for that character (`src/core/text.js`). `/name` spells a glyph by name, ended by a space or the next slash, and `//` is a literal slash. Glyphs spells glyphs the same way: "writing / (a forward slash) followed by the glyph name and a space character", where the space may be left out between two names, and a slashed list of names "can be pasted into Edit View" ([Glyphs Handbook](https://handbook.glyphsapp.com/en/single-page/), Settings > Sample Strings and Font View > Copy Glyph Names, read 13 December 2026). The `//` spelling is Stemma's own; the Handbook gives none. In Line, characters the font lacks are dropped from the line and the field is marked with them; in Proof they are boxes.

Letter, Line and Masters each keep their own zoom and pan while the glyph and master stay the same; otherwise a scene fits on arrival. Proof, Grid and Table redraw only when the font, master or text changes; changing glyph only moves the highlight.

## Split

**Split** in the header (after the scene buttons) opens a second half beside the canvas: the main half takes 55% of the width and the split half 45%, with a 1 px line between them. The split half opens on Proof. Pressing in a half, or tabbing into it, focuses it; while split, the focused half has a 2 px accent edge and the scene buttons change that half (round 3's "s3-focus"). A label at the split half's foot names its scene.

The split half shows Proof, Grid or Table. Letter, Line and Masters edit on the one stage, so they stay in the main half: with the split half focused, their buttons are off and say so. A double-click (or Enter) on a glyph in the split half opens it in the main half, keeping the main half's editing scene if it has one, and focuses the main half. Opening or closing the split fits the main half's scene to its new width.

The split is session state too (`session.state.split`, `session.state.focus`), set with `scene split proof|grid|table`, `scene split off` and `scene focus main|split`; with the split half focused, `scene NAME` changes that half. The split and the focused half are kept in `stemma.scenes.v1`.

Measured in Chromium at 1280 × 800 with both panes at their start widths: halves of 347 and 285 px with the rail open. Round 3 flagged a letter half under 400 px; close the rail or narrow a pane to give it room.

## ⌘K: go, do or ask

A small **⌘K Go, do or ask** button sits at the header's right, before the bell; ⌘K (Ctrl-K off the Mac) opens it too. It is one field in a dialog (`src/ui/cmdk.js`), with a list of choices below it:

- **A command** (the first word is one of the CLI's commands, with or without a leading `/`) runs first, and its result shows in the dialog, which stays open for the next one.
- **A glyph** whose name, character or name start matches goes next (`o`, `n`), then a **scene** whose name starts with what is typed (`pro`). Enter on a glyph or scene goes there and closes the dialog.
- **Ask the agent** is always offered. It goes first when the field holds more than one word, and last for a single word. It sends the text through the chat's own composer, so the message counts as sent (a decision card shrinks) and the Chat tab shows.

Arrow keys choose, Enter runs, Escape or a click outside closes. Nothing here edits the font: going is `session.canvas`, doing is `runCommand`, asking is the chat.

## Narrow windows

Below 1048 px of window width (48 rail + 240 + 360 start widths + 400 px of canvas), the layout goes narrow:

- The left pane floats over the canvas instead of taking its width.
- The right pane folds away behind an **Agent** button in the header. Agent opens it over the canvas, and Escape inside it or Agent again closes it. A new chat line while it is folded puts a dot on Agent, and anything that asks for a tab (a decision's link, the Problems bell) opens it.
- The header drops the font's name and the ⌘K label, and below 860 px the scene buttons tighten, so nothing is cut off at 720 px.

Measured in Chromium at 800 px high: the canvas is 672 px wide at 720 and 976 px at 1024, whether the rail is open or not.

## Decision cards

A decision is anything that waits for the person: a proposal (an edit over the review threshold, an operation in `agent.alwaysPropose` such as overlap removal or export, or an edit made with `--propose`) or an export. In the chat:

1. **Arrives.** A full card shows the why, the glyphs or file, warnings, Apply (Accept and download for an export), Reject and a link to it in Decisions.
2. **The talk moves on.** As soon as the person sends anything else, the card shrinks to a one-line link ("Decision: Widen the stem · Open"), and a chip above the input ("1 open") brings the newest one back in full.
3. **Answered.** The link reads what happened: "Decided: …" with Undo, "Decided for n: … (o left out)" after a partial accept, "Not applied: … (the glyphs changed since)", "Rejected: …", "Exported …", "Undone: …", or "Closed when another project opened: …".

The cards' state (`src/ui/decisions.js`) is read from the session's own records: the open proposals and exports, the log of commits and the undo and redo stacks. A decision closed from the card, the Decisions tab, the command line or the agent therefore ends the same way. Undo is offered only while the decision's own undo step is the newest one; otherwise the link says later edits came first. Direct edits never make a card. Proposals reopened with a saved project wait in Decisions without a card, since they are not news.

While another tab shows, new chat lines put a dot on the Chat tab, because the chat log's live region is hidden then.

## Questions and canvas threads

The agent asks with its `ask` tool (CLI `ask {json}`): a question, 2 to 6 choices, optional editable fields (`{"Depth": "0.6stem"}`), the points it is about (`at`, as addresses) and optional variants (2 to 4 open proposals, `$p2 …`). It then ends its turn.

- **Question card.** The question arrives in the chat as a card: the choices as radio buttons, the fields as inputs, a comment and Answer. Answering calls `answer` (CLI `answer $q1 2 Depth=0.5stem -- comment`) and sends the answer into the chat as the person's next message, so the agent reads it like anything typed.
- **Agent annotations.** Each point in `at` gets a numbered mark on the canvas while the question is open, in the glyph and master it names. With one point per choice, mark 2 is choice 2.
- **Canvas thread.** A question with variants is also pinned on the canvas, level with its first point and clear of the glyph where there is room. It shows the variants as a strip of close-ups around that point (A to D), its own comment field and "Use B". Clicking a variant shows it as the ghost. Using one accepts that proposal and rejects the others. The chat card and the pinned thread share one draft, so a pick or a comment in one shows in the other.
- **Tagging.** A message that starts `/$q1` (or `/q1`) is about that question: the question, its state and choices go with it as context, as the selection does. "Tag in chat" on a card starts such a message.

## Accepted risks and fallbacks

| Risk Kim accepted | How we'd notice | Fallback (mocked in round 3) |
|---|---|---|
| The "1 open" chip gets forgotten, so decisions sit unanswered | Open decisions older than a session | Pin the open decision at the top of the chat until answered |
| Save, Open and Export live in a menu, so the Saved dot is missed | Unsaved work lost, or "where is Save?" | Visible Open, Save and Export buttons in the header |
| In a split scene the 2 px focus edge is too quiet | A header change lands on the other half | The right half gets its own small menu |
| A strip of close-ups suits local changes, not whole-glyph variants | The close-ups look alike | Toggle full variants on the glyph itself |

## Checks

`test/scenes.test.js` runs the scene helpers and the `scene` command against a real session: text to glyphs with `/name`, the Line and Masters layouts and hit boxes, the table rows, the saved scene, and proof wrapping. `scripts/scenes-smoke.cjs` checks the scenes in Chromium in both themes (see the README).

`test/questions.test.js` runs `ask` and `answer` against a real session: refusals, answering by number or label with fields and a comment, variants accepted and rejected, the canvas marks and the tag context. `scripts/questions-smoke.cjs` checks the cards, the pinned thread, the marks, the ghost, tagging and answering in Chromium in both themes.

`test/decisions.test.js` runs the card states against a real session: arrive, shrink, expand, apply, partial accept, stale, reject from the CLI and the agent, exports, another project opening, Undo binding and undo and redo, and the pane width limits and saved layout. `scripts/layout-smoke.cjs` drives the page in Chromium in the light and the dark theme: the rail, the resizers by pointer and keyboard, canvas sizes at 1440, 1280, 1024 and 720 px, the decision flow, and 4.5:1 contrast for every visible piece of text in every tab and pane.

## Decisions

- **2026-12-11.** The layout follows Kim's round 3 picks: the file menu under the Stemma name, the card that shrinks to a link, the close-up strip for threads and the focus edge for split. The first pull request builds the shell, the panes and tabs and the decision cards; scenes, split, ⌘K, canvas threads and annotations follow in their own pull requests, because one review of all of it would be too large.
- **2026-12-11.** Decision cards read the session's records instead of keeping their own, so every way of answering a decision ends the card the same way.
- **2026-12-11.** Undo on a decided card undoes only that decision's step, and only while it is the newest undo step. Undoing it from under later edits would undo the wrong thing.
- **2026-12-11.** The status line (pointer, zoom, render time, messages) moves from the header into the canvas's top-left corner, since the header now holds only the file basics.
- **2026-12-11.** The left pane opens on Glyphs by default; the glyph and master pickers left the header for the Glyphs pane and the master axis.
- **2026-12-11.** The canvas selection shows as a removable chip in the composer and is sent with the message, so "these" in a message means what was selected when it was sent (Kim, from the chat screenshot of 11 December).
- **2026-12-11.** The right pane gains a fourth tab, Problems, and the header a bell before Undo ([problems and diagnostics](problems-and-diagnostics.md)).
- **2026-12-11.** Scenes (Letter, Line, Masters, Proof, Grid, Table) are built as header buttons over one canvas. The scene lives in the session and has a command (`scene`), so the CLI and a replayed transcript can switch it. The agent's context does not report the scene yet; that is agent-facing and needs its own eval case.
- **2026-12-11.** Each scene keeps its own zoom, but the selection stays one selection across scenes. The spec said each scene remembers its selection; one shared selection keeps "these" in a message meaning what is selected now, whichever scene shows it. Revisit with split view, where two scenes are visible at once.
- **2026-12-11.** In Line and Masters the glyph being edited is an outline and the rest are drawn in full ink, so the editable one stands out; Letter keeps its neighbours as ghosts.
- **2026-12-12.** Split is built as round 3's focus rule: the scene buttons change the half you last pressed in, marked with a 2 px accent edge. The split half shows only Proof, Grid or Table, because Letter, Line and Masters share the one editing stage; two editing stages at once (say Letter beside Masters) would need a second stage, view and select tool, and is left for when it is asked for.
- **2026-12-12.** The selection stays one selection with a split, as decided for scenes: both halves show the same glyph and its selection.
- **2026-12-12.** ⌘K reuses what exists instead of growing its own engine: glyphs and scenes through `session.canvas`, commands through `runCommand`, questions through the chat's composer. A command name as the first word always runs, so `scene table` runs the command rather than asking about it.
- **2026-12-12.** The narrow breakpoint is 1048 px: the narrowest window that keeps 400 px of canvas between both panes at their start widths (round 3's 400 px floor for a letter). Below it the panes float rather than fold the rail, because the rail is the left side's way in and costs only 48 px.
- **2026-12-12.** Questions are a tool (`ask`), not free text, so the card, the canvas marks and the answer are data the CLI and a replayed transcript share. `ask` is always allowed, like `context`, since it changes nothing. The answer goes back as the person's message rather than a tool result, because the agent's turn has ended by then.
- **2026-12-12.** A canvas thread is a question with variants, and the variants are ordinary proposals: the thread adds no second way to accept an edit, and Decisions still lists each variant. Answering accepts one and rejects the rest, recorded as the person's choice.
- **2026-12-12.** One canvas thread is pinned at a time (the newest open one for the glyph in view); older ones stay as chat cards. Round 3 showed one thread; several pinned at once would cover the letter.
- **2026-12-12.** The variant close-ups are cropped around the question's first point (180 by 120 font units), since a whole-glyph thumbnail hides the difference between two ink-trap depths.
- **2026-12-12. Each rail panel is its own file on one panel host.** So the UI work that waited for Solid 2.0 (drawing tools aside, about ten panels across eight threads) can land without every thread editing `app.js`, `layout.js` and `index.html`: a panel is a module with `id`, `label`, `icon`, `title` and `mount(el, { session, ui, openPane, selectTab })`, and adding one is one file and one line. Layers moved onto it first. Right-pane tabs stay as they are until a thread needs a new one.
- **2026-12-12. Contextual alternates get a rail pane, and the Proof simulates calt.** The Alternates pane (`src/ui/panels/alternates.js`) authors the font's one calt rule and shows its trace; the Proof draws the alternates the rule picks, tinted and titled "simulated", so a proof is never mistaken for the shaped binary (export writes the same rule as GSUB, which the tests hold to HarfBuzz). The calt switch is view state (`proofFeatures`), shared by the pane, the Proof and `scene features`, and never changes the font. Working choice, open to review.
- **2026-12-12. The Alternates pane fills its lists from a find and warns about a hand-written calt.** "Add found glyphs" takes the glyphs of the last find (the canvas highlight), once each in the order found, and "Add" the glyph in view; a suffix replaces the alternates with the defaults' names plus it (`.ss01` by default). This reuses find rather than adding a glyph multi-select, which the editor does not have yet. Opening a project reads every master's `features.fea`; when the default master's (the one export reads) defines `calt` (comments ignored, `feaDefinesCalt`), the pane names the file beside Set, because export refuses a font with both. Set stays enabled: the CLI and the agent can set the rule anyway, and deleting the rule is one of the two ways out. Changing the default master updates the warning at once; an edit to a file outside Stemma shows after the next open. Working choice, open to review.
- **2026-12-12. "Where is this glyph used" is its own Components pane, with go and return.** Issue #62 asks for it "from Layers", but `layers.js` has its own owner while it moves to Solid, and two panels never share a file, so the view is a Components pane beside Layers. Clicking a host or a source changes only the view (no op, no undo step, no new revision) and leaves a stop on a return trail that outlives the pane: the glyph by id (so a rename keeps it), the master, the selected point ids and the viewport. "Back" restores all four; a stop whose glyph or master is gone is dropped. The result is a memo on the font, glyph and master, so an edit, undo, redo, reload or master switch refreshes it.
- **2026-12-12. The Components pane edits too (#79).** It extracts the closed contours the selection touches (a path, node, handle or segment id counts its path; open contours are left and said so) with `convertPathsToComponent`, named `<glyph>.partN` unless one is typed. The agent's edits show a glyph they create, but here the designer stays on the host, with the selection emptied (the contours it held are gone, and the canvas does not select components yet); the part is one click away in the list. Each placement takes typed x and y offsets, applied as `moveComponent` by the difference from the master in view, through the same edit path as the agent so live-bound marks follow in the same undo step. Placement ids are given per layer, so the pane finds a placement in each master by its base and its place among that base's placements; with "All masters" on every master moves by the same amount rather than copying one offset. Decompose (`decomposeComponents`) names one id for every master, so a placement whose ids differ between masters is refused in words until the op gives one id everywhere (a follow-up). A refusal or a proposal shows on the pane's status line.
- **2026-12-12. Proof is kerned, and a gap between two letters can be picked (#72).** Proof positions use the export's resolver (`runKerning` over `flattenKerning`), added once to a glyph's advance and only when the next glyph follows on the same line, so the gap target, the caret and wrapping share one position. The **Kerning** toggle is a view switch; the data does not change. The picked gap is session state, `{ index, ids }`: an index into the proof text's runs (characters, spaces and `/name`s, from 0) and the pair's glyph ids, so a rename keeps it. It is dropped on any change that moves the text under it (a new text, a different glyph in view when the text is the default, a deleted glyph) rather than left pointing at another pair. Gap targets are drawn at the two larger sizes only (8 to 14 px wide; the 14 px size is too small to aim between letters), and only the largest takes Tab, so a long text is not hundreds of tab stops. Clicking the picked gap in the same master clears it; in another master it moves the pick there. The explanation is a rail panel, **Kerning**, on the panel host; the agent reads the same gap in `context` and the CLI spells it `gap N`. It changes no geometry, so it has unit tests rather than an eval case.
- **2026-12-12. Which occurrence is edited is session state (#63, first half).** The Line scene used to keep the index of the occurrence being edited in `app.js`, where the agent could not see it. It is now `state.occurrence`, set by `canvas.setOccurrence(i)` (a click in the line) and spelled `scene line "AVAV" --at 3` on the CLI, counted from 0. A master switch keeps it, choosing a glyph or a new line resets it to the glyph's first occurrence, and it is a view change, never an undo step. It is held as an index with the glyph's id, and dropped when that index no longer holds that glyph. Another occurrence of the same glyph keeps the selection, because its points are the same points. A glyph in view that the line does not spell (shown after it) has no neighbours. The line keeps the text that spelled it (`state.lineText`), so `context` reports the occurrence's neighbours from the text's runs: a space, a line break or a character the font lacks is a boundary (null), never a pair, and `/name` keeps its whole input span. The Line scene still draws only the glyphs; showing the boundaries there comes with the spacing pane.
- **2026-12-12. Spacing at one occurrence is a pane (#63, second half).** The Spacing pane shows the occurrence the line edits ("o, 2 of 2 in the line"), steps to the glyph's other occurrences, names both neighbours with the kerning of each adjacent pair and the record it comes from (the export's resolver, `explainPair`), and edits the left and right sidebearings and the width with nudges of 1 and 10. In a field, ArrowUp and ArrowDown nudge by 1 (Shift: 10) and Enter sets the typed value; focus stays in the field. Each change is one `setSidebearings` or `setWidth` step through `canvas.commitSteps`, so it is one undo step, follows "All masters", and every occurrence of the glyph moves with it. A glyph that draws nothing has no sidebearings, but its width can change. Anchors move with the ink on a left change (`shiftLayer`), so there is nothing to block. Choosing a pair boundary to kern stays in Proof (#72).
- **2026-12-12. The Cuts pane shows live treatments on the panel host, in Solid 2.0.** It reads `cuts` and `tune` (with nothing to set, `tune` only reports), so the pane, the CLI and the agent see one answer. Every param change from the pane is a preview proposal with Accept and Reject, because a param edit can leave a placement undrawn in another master and the person should see the per-master check before it lands; while it is open the Masters list shows the preview, and further changes join the same proposal so a run of edits is one undo step. Add ink trap, Bake and Remove act at once, as one undo step each, like the same commands in the CLI. A click in the list picks on the canvas, so the canvas marks it; a shift-click builds a selection of the pane's own that holds until the next canvas pick or another glyph. Switching glyph clears the canvas pick, since treatment ids repeat across glyphs. `cutMode` and `cutPick` joined the view-state roots so the pane follows the canvas without reading the session directly.
- **2026-12-12. The proof's calt switch is kept across a reload, and the agent can trace (#69).** `proofFeatures` is saved with the scene, split and proof text (`stemma.scenes.v1` in local storage, `readScenes`/`writeScenes` in `src/core/scenes.js`) and restored when the page loads; opening a project still turns it back on, as it clears the proof text. The chat model had no way to read the trace, so the `sample` tool gained a `trace` action rather than a new tool (the prompt stays one tool shorter, and samples are the proof's view state already). It needs no project store, reads the Proof's own text when given none, and its CLI line is `scene trace`, so a transcript replays to the same rows.
- **2026-12-13. Agent replies render Markdown, with a renderer of our own.** Kim's screenshot showed a table as pipes and dashes, since the chat read only bold, italic and code. `src/agent/markdown.js` now reads the subset of GitHub-flavoured Markdown a reply uses: paragraphs, headings, fenced code, quotes, nested lists, tables with column alignment, rules, strikethrough, links and bare addresses (GFM spec 0.29, `github/cmark-gfm` `test/spec.txt`, read 13 December 2026). It parses to a plain tree and builds nodes with `createElement` and text nodes from a fixed list of tags, so raw HTML in a reply shows as text; a link becomes an anchor only for http, https and mailto, and opens in a new tab with `rel="noopener noreferrer"`. A vendored Markdown library plus a sanitizer was the other choice; it would need Kim's approval as a dependency and still need a sanitizer, for more than the chat needs. A single line break inside a paragraph stays a line break, as the chat showed it before. The reply is parsed again on each streamed piece, as before, so an unclosed `**` stays text until its partner arrives.
- **2026-12-13. `/name` matches Glyphs, checked in the Handbook.** The Glyphs Handbook (Sample Strings, Copy Glyph Names) spells a glyph by a slash, its name and a space, as Stemma does; the forum summary it replaces was never read in full. `//` for a literal slash stays Stemma's own.
