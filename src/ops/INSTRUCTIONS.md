# Adding or changing an op

1. Pick the namespace file (`node.js`, `path.js` ...). Name the op verbNoun with a verb from the list in `scripts/lint/checks.mjs` (`VERBS`); arguments say `id` or `ids`, and the op name says what kind.
2. `registry.define({ name, namespace, summary, args, effects, masters, example, run })`. `run(draft, args, ctx)` changes the draft layer in place; fail with `ctx.fail(message)` and say what to do instead.
3. Structural edits (`effects.structural`) run in every master: `masters: 'all'`.
4. An op that adds, inserts, creates or attaches names its `inverse`.
5. Renaming an op: keep the old name in `aliases` (with an `args` map for renamed arguments) for one release.
6. Add the concept to `src/vocab/schemes/operation.json` (same name, namespace, effects and masters).
7. Add a test in `test/ops.test.js` and an eval case in `evals/geometric.json` that checks the geometry.
8. `npm run check`.
