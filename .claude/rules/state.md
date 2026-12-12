---
paths:
  - "src/ui/**"
  - "src/canvas/**"
  - "src/app.js"
  - "src/agent/session.js"
  - "src/agent/chatPanel.js"
  - "src/vendor/solid/**"
---

# State and data model (P)

One model, changed one way, everything else derived. Ops are the only writers, Solid 2.0 signals tell the screen what to redraw, and workers get copies. Panels are Solid components written with `html` tagged templates (never JSX, which needs a compiler); Solid is vendored under `src/vendor/solid/` at pinned versions by `scripts/vendor-solid.mjs`, which rewrites its bare imports to relative paths, so the page, workers and Node tests load it with no import map. Panels read the view state from `src/ui/viewState.js` and run DOM work through `ui.effect(compute, apply)`. A rail panel mounts with `solidPanel` and builds markup with `tpl` from `src/ui/panels/solid.js`; its pure model sits beside it and is tested in Node. A handler that must see its redraw at once (to keep focus, say) calls `flush()`.

- **P1, blocker.** Geometry and font data change only through ops. Only the session writes state signals; it sets them in one batch after each commit or view change. Tools never read Solid signals, because Solid holds a write until it flushes and tools must read their own writes.
- **P2, major.** Derived state is a memo, not a copy kept in sync by hand or by a switch on event names.
- **P3, major.** Effects live only at render edges (`src/ui/`, `src/canvas/`, `src/app.js`, `src/agent/chatPanel.js`), schedule into the one frame scheduler, and never write a signal.
- **P4, major.** A committed record is never changed; a change builds new records and shares the rest. Tests run on a deep-frozen font.
- **P5, major.** State roots are few and coarse (font, glyph in view by id, master, selection as a frozen set, preview, highlight, line, panes). Detail is a memo keyed by stable id; never a signal per point.
- **P6, major.** Worker jobs carry the font revision; stale results are dropped or rebased.
- **P7, minor.** Every mount, subscription and effect root returns `dispose`; DOM listeners take an `AbortSignal`.
- **P8, major.** Every op's args survive `JSON.stringify` and `structuredClone` unchanged.
- The canvas keeps its keyed element pool (`src/canvas/keyed.js`): one effect per canvas layer decides when to draw, the pool decides what to write.
