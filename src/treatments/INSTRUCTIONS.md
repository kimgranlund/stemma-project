# Adding a treatment

1. A treatment module exports `plan(layer, target, params, env)` and `apply(draft, target, plan)`, as `inkTrap.js` and `serif.js` do. `plan` decides and explains; `apply` changes geometry only through the same helpers the L0 ops use.
2. Register it in `index.js`, with its parameters and defaults.
3. Add the concept to `src/vocab/schemes/treatment.json`.
4. Live treatments redraw on every frame they are visible: keep `apply` inside the frame budget (`scripts/browser-smoke.cjs` measures it).
5. Add eval cases that check the resulting geometry, and a test.
