---
paths:
  - "src/ui/**"
  - "src/agent/**"
  - "src/ops/**"
  - "src/workers/**"
  - "src/canvas/**"
  - "src/app.js"
  - "src/agent/session.js"
  - "src/agent/chatPanel.js"
  - "src/vendor/solid/**"
---

# State and data model (P)

One model, changed one way, everything else derived. Ops are the only writers, Solid 2.0 signals tell the screen what to redraw, and workers get copies. Panels are Solid components using `html` templates, never JSX; view state is `src/ui/viewState.js`, and DOM work goes through `ui.effect(compute, apply)`. A handler that must see its redraw at once (to keep focus, say) calls `flush()`. Rail panels: `src/ui/panels/INSTRUCTIONS.md`. Vendoring: `src/vendor/INDEX.md`.

- **P1, blocker.** Geometry and font data change only through ops. Only the session writes state signals; it sets them in one batch after each commit or view change. Tools never read Solid signals, because Solid holds a write until it flushes and tools must read their own writes. Code outside `src/agent/` changes session state through a session method (`record`, `settleExport`), never `session.state.x = …`. *Check:* `signal-writes` (session state written outside the session; Solid imported below the render edges; a signal seeded from session state outside `src/ui/viewState.js`).
- **P2, major.** Derived state is a memo, not a copy kept in sync by hand or by a switch on event names. *Check:* `event-switch` refuses a session subscriber that tests the event name outside `src/ui/viewState.js` (four older ones are in the baseline).
- **P3, major.** Effects live only at render edges (`src/ui/`, `src/canvas/`, `src/app.js`, `src/agent/chatPanel.js`), schedule into the one frame scheduler, and never write a signal.
- **P4, major.** A committed record is never changed; a change builds new records and shares the rest. Tests run on a deep-frozen font.
- **P5, major.** State roots are few and coarse (font, glyph in view by id, master, selection as a frozen set, preview, highlight, line, panes). Detail is a memo keyed by stable id; never a signal per point.
- **P6, major.** Worker jobs carry the font revision; see W1 and `whileCurrent` in `workers.md`. *Check:* `test/workers.test.js`, where an edit lands during every job and each pooled tool (find, measure, check, apply, interpolate) must refuse the stale answer.
- **P7, minor.** Every mount, subscription and effect root returns `dispose`; DOM listeners take an `AbortSignal`, and markup that is drawn again takes a signal of its own, aborted on the next drawing. The recipe is in `src/ui/INSTRUCTIONS.md`. *Check:* `listener-signal` (in `src/ui/`, `src/canvas/`, `chatPanel.js` and `chatSettings.js`).
- **P8, major.** Every op's args survive `JSON.stringify` and `structuredClone` unchanged.
- The canvas keeps its keyed element pool (`src/canvas/keyed.js`): one effect per canvas layer decides when to draw, the pool decides what to write.
