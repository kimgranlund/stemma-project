# Screen layout

Stemma's editor window has five parts. A rail on the left opens into a selection and context pane. A header carries the file menu and the file basics. The canvas shows one scene. A right pane holds the agent's chat, decisions and changes. Kim chose this over three rounds of live mock-ups on 11 December 2026 (the "Stemma screen layout spec" Claude Doc; the rounds and their feedback are in the project folder under `stemma/explorations/ux-screens/`).

This document records the spec, what is built, and what comes next.

## Layout

The window is a 44 px header over four columns: the rail, its pane, the canvas and the right pane. Both panes resize by dragging their inner edge, or with the arrow keys when the edge has focus (Shift for 40 px steps, Home and End for the limits). Sizes are starting values from the mock-ups, not yet tested with real use.

| Region | Holds | Size |
|---|---|---|
| Header | Stemma file menu, project name, Saved dot, the Problems bell, undo and redo | 44 px high |
| Rail | Glyphs, Layers, Selection and Find. Clicking one opens its pane; clicking it again closes it | 48 px wide |
| Left pane | The open rail item. The selection's numbers are pinned at its foot, with the same point in the other masters | 240 px, 160 to 360 |
| Canvas | The glyph. The master axis (masters, All masters, Fit) floats at its bottom | The rest |
| Right pane | Tabs: Chat, Decisions, Changes, Problems | 360 px, 280 to 480 |

The widths, the open rail item and the tab are kept in `localStorage` (`stemma.layout.v1`). Measured in Chromium at a 1280 × 800 window, the canvas is 872 × 756 px with the rail closed and 632 px wide with it open, as in the mock-ups.

- **Glyphs** lists every glyph with its live outline in the current master; a click opens it.
- **Layers** lists the masters, the current glyph's paths and components, and its live treatments.
- **Selection** holds the keys for selecting and editing.
- **Find** is the command line with its examples and output.
- **Decisions** lists open proposals and exports with Accept and Reject, and shows their count on the tab.
- **The composer** holds the message, and above it a chip for the canvas selection ("16 points selected · n / Light") that follows the selection live and goes with the next message; its × leaves the selection out until it changes. Under a sent message the log notes what went with it. The model and effort pickers and Send sit along the bottom.
- **Changes** lists the session's undo steps, newest first, the chat's tool calls as a script (`chat.script()`), and the step log.

## Decision cards

A decision is anything that waits for the person: a proposal (an edit over the review threshold, an operation in `agent.alwaysPropose` such as overlap removal or export, or an edit made with `--propose`) or an export. In the chat:

1. **Arrives.** A full card shows the why, the glyphs or file, warnings, Apply (Accept and download for an export), Reject and a link to it in Decisions.
2. **The talk moves on.** As soon as the person sends anything else, the card shrinks to a one-line link ("Decision: Widen the stem · Open"), and a chip above the input ("1 open") brings the newest one back in full.
3. **Answered.** The link reads what happened: "Decided: …" with Undo, "Decided for n: … (o left out)" after a partial accept, "Not applied: … (the glyphs changed since)", "Rejected: …", "Exported …", "Undone: …", or "Closed when another project opened: …".

The cards' state (`src/ui/decisions.js`) is read from the session's own records: the open proposals and exports, the log of commits and the undo and redo stacks. A decision closed from the card, the Decisions tab, the command line or the agent therefore ends the same way. Undo is offered only while the decision's own undo step is the newest one; otherwise the link says later edits came first. Direct edits never make a card. Proposals reopened with a saved project wait in Decisions without a card, since they are not news.

While another tab shows, new chat lines put a dot on the Chat tab, because the chat log's live region is hidden then.

## Not built yet

These are in the spec and come in later pull requests:

- **Scenes.** Six header buttons (Letter, Line, Masters, Proof, Grid, Table), each remembering its zoom and selection. Today the canvas is the Letter scene.
- **Split.** Two scenes side by side at 55% and 45%, the focused half with a 2 px accent edge.
- **⌘K.** A small "Go, do or ask" button that opens one field for going to a glyph, running a command or asking the agent.
- **Canvas threads.** A decision tied to one place opens as a thread pinned beside it, with 3 or 4 variants as a strip of close-ups, its own comment field and "Use B". Tagging a thread from the main chat with `/`.
- **Agent annotations.** Numbered labels pinned to points the agent asks about.
- **Questions with choices.** The agent has no tool yet to ask a question with choices and editable values (the ink-trap corner question in the spec), so today only proposals and exports become cards.
- **Narrow windows.** At 720 px the canvas is 72 px wide with the rail open and 312 px with it closed. The right pane needs to fold away below some width; the breakpoint is not chosen.

## Accepted risks and fallbacks

| Risk Kim accepted | How we'd notice | Fallback (mocked in round 3) |
|---|---|---|
| The "1 open" chip gets forgotten, so decisions sit unanswered | Open decisions older than a session | Pin the open decision at the top of the chat until answered |
| Save, Open and Export live in a menu, so the Saved dot is missed | Unsaved work lost, or "where is Save?" | Visible Open, Save and Export buttons in the header |
| In a split scene the 2 px focus edge is too quiet | A header change lands on the other half | The right half gets its own small menu |
| A strip of close-ups suits local changes, not whole-glyph variants | The close-ups look alike | Toggle full variants on the glyph itself |

## Checks

`test/decisions.test.js` runs the card states against a real session: arrive, shrink, expand, apply, partial accept, stale, reject from the CLI and the agent, exports, another project opening, Undo binding and undo and redo, and the pane width limits and saved layout. `scripts/layout-smoke.cjs` drives the page in Chromium in the light and the dark theme: the rail, the resizers by pointer and keyboard, canvas sizes at 1440, 1280, 1024 and 720 px, the decision flow, and 4.5:1 contrast for every visible piece of text in every tab and pane.

## Decisions

- **2026-12-11.** The layout follows Kim's round 3 picks: the file menu under the Stemma name, the card that shrinks to a link, the close-up strip for threads and the focus edge for split. The first pull request builds the shell, the panes and tabs and the decision cards; scenes, split, ⌘K, canvas threads and annotations follow in their own pull requests, because one review of all of it would be too large.
- **2026-12-11.** Decision cards read the session's records instead of keeping their own, so every way of answering a decision ends the card the same way.
- **2026-12-11.** Undo on a decided card undoes only that decision's step, and only while it is the newest undo step. Undoing it from under later edits would undo the wrong thing.
- **2026-12-11.** The status line (pointer, zoom, render time, messages) moves from the header into the canvas's top-left corner, since the header now holds only the file basics.
- **2026-12-11.** The left pane opens on Glyphs by default; the glyph and master pickers left the header for the Glyphs pane and the master axis.
- **2026-12-11.** The canvas selection shows as a removable chip in the composer and is sent with the message, so "these" in a message means what was selected when it was sent (Kim, from the chat screenshot of 11 December).
- **2026-12-11.** The right pane gains a fourth tab, Problems, and the header a bell before Undo ([problems and diagnostics](problems-and-diagnostics.md)).
