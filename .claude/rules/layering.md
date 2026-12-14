---
paths:
  - "src/**/*.js"
---

# Layering (A)

Only L0 ops change geometry. Measures (L1), treatments (L2), font jobs (L3) and intent (L4) compile down to them. Imports point down the stack.

- **A1, blocker.** Font data changes only through `registry.apply`. Outside `src/ops/`, `src/store/` (readers) and `src/treatments/` (L2 drafts), never assign to `paths`, `points`, `x`, `y`, `components` or `layers` of a live font. Good: `src/canvas/selectTool.js` turns a drag into `moveNodes` steps. *Check:* `no-direct-geometry` (agent, ui, canvas, select, measure, workers, draw; `paths`, `points`, `components`, `x`, `y`).
- **A2, blocker.** An edit is `{ op, args }`. Routing is one envelope, `{ op, args, glyph, master, scope, allMasters }`, the same from the canvas, the CLI, the agent and a worker. Never invent a second routing field beside `args`. *Check:* `checkStep` in `src/core/compose.js` refuses any other key on every run, and `normalizeSteps` before an edit; `test/rubric.test.js`.
- **A3, major.** A folder imports only from the folders its `module.json` lists in `mayImport`; it never lists a folder of a higher layer (foundation and vendor, L0, L1, L2, L3, io, L4, ui, app, bottom first; same rank is allowed), and there are no cycles. To share code upward, move it down, or compose both from a folder above them, as `src/kernel/` composes `ops/` and `treatments/`; never widen `mayImport` to make a lint error go away. The shared registry is `registry` from `src/kernel/index.js`. *Check:* `layers` (imports against `mayImport`) and `modules` (layer order and cycles).
- **A4, major.** Geometry two layers need lives in `src/core/geometry.js` or `src/core/model.js`, and a structural path edit they share in `src/core/pathEdit.js`, not in `ops/util.js`. Good: `tunni` in `core/geometry.js`; `splitSegmentAt` in `core/pathEdit.js`.
- **A5, major.** An L2 treatment has a `plan()` that only reads, and its bake is an L0 op. Live treatments are derived output, never saved geometry. *Check:* `test/rubric.test.js` plans every node and segment of a frozen layer with each treatment, and `bakeTreatments` is a registered op.
- **A6, major.** A session tool (`draw`, `apply`, `script`) produces L0 steps and runs them through `edit`. It never writes to a layer itself. *Check:* `font-writers` refuses `s.font =`, `replaceGlyph(` and `.layers` writes in `src/agent/*Tools.js`.
- **A7, minor.** A file syntax (XML, plist, designspace) lives in `src/formats/`; reading and writing files lives in `src/store/`; font binaries in `src/export/`. No adapter imports another adapter's internals.
- **A9, major.** Whether a caller acts directly, proposes or is refused is the caller policy's to say: ask `decide(caller, act, settings)` in `src/core/policy.js`. No other code reads `alwaysPropose` or `reviewThreshold`; their defaults live in `src/core/model.js`. *Check:* `policy-readers` (all of `src/`, comment lines skipped).
- **A8, major.** Another folder under `src/` imports only the files a folder lists in `public` in its `module.json`. To share a new file, add it to `public` in the PR that needs it, so the widening is visible in review; prefer importing the folder's `index.js`. Tests and scripts may import any file. *Check:* `layers` (and `modules` for entries that name no file).
