# Adding a treatment

1. A treatment module exports `plan(layer, target, params, env)` and `apply(draft, target, plan)`, as `inkTrap.js` and `serif.js` do. `plan` decides and explains (`liveLayer` also passes it the stored layer, fifth, since with a junction treatment `layer` is the ink outline); `apply` changes geometry only through the same helpers the L0 ops use.
2. Export it as a const named like its file (`export const inkTrap = {` in `inkTrap.js`) and run `node scripts/build-registries.mjs`, which adds it to `registry.generated.js`. There is no list to edit by hand; the builder fails a file that has `plan` and `apply` but is declared any other way.
3. Add the concept to `src/vocab/schemes/treatment.json`, with the same `code`; `build-registries.mjs --check` fails a treatment without one.
4. Live treatments redraw on every frame they are visible: keep `apply` inside the frame budget (`scripts/browser-smoke.cjs` measures it).
5. Add eval cases that check the resulting geometry, and a test.
