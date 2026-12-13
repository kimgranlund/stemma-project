---
paths:
  - "src/workers/**"
  - "src/store/storeWorker.js"
  - "src/select/**"
  - "src/pathops/**"
  - "test/budget.test.js"
  - "src/agent/**"
  - "src/measure/**"
  - "src/treatments/**"
---

# Workers (W)

The main thread owns the model, history and SVG and stays inside the 4 ms frame budget. Font-wide work goes to workers, which get typed-array snapshots and send back ids, numbers or L0 steps keyed by id.

- **W1, blocker.** A tool that loops over many glyphs and masters sends the work to the pool when one exists, and says where it ran (`ranIn`). Use `runOverLayers` in `src/workers/jobs.js`: it splits by glyph, runs inline with no pool, and returns the font revision. Good: `find`, `apply`'s targets and its dry run (`dryRunIn`; a corner component runs inline because it reads another glyph), `measure` over many glyphs, `check all`.
- **W2, blocker.** A worker never sends back a model: results hold ids, numbers, warnings or L0 steps, never `paths`, `layers` or `glyphs`.
- **W3, major.** A task handler is a pure function of its message, so the same code runs in a worker, in tests and inline as a fallback.
- **W4, major.** No job or task exists without a caller in `src/`. *Check:* `unused-exports`.
- **W5, minor.** Snapshot encodings come from the vocabulary, not from a list typed again.
- **W6, major.** An interactive op on the glyph in view fits the 4 ms budget, measured by a test. A new live feature adds its budget test in `test/budget.test.js`.
- A job carries the font revision (every `*InPool` job returns `rev`); wrap it in the session's `whileCurrent`, which reruns a job an edit overtook, never applying a stale answer (P6).
- **W5, minor.** Snapshot encodings come from the vocabulary, never from a list typed again: the node types a snapshot encodes are the `nodeType` scheme's notations. *Check:* `test/workers.test.js` encodes every node type in the scheme through a snapshot.
- **W6, major.** An interactive op on the glyph in view fits the 4 ms frame budget, measured by a benchmark in the tests; each live feature (ink traps, serifs, corner components, smart components) adds its case. *Check:* `test/budget.test.js` in Node; the full browser frame is `scripts/browser-smoke.cjs`, run by hand.
