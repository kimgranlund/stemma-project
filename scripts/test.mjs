// npm test: every test file in parallel, then the frame-budget tests on their own, so the other
// files' work does not land in their timings (docs/design/code-rubric.md, 2026-12-14). Flags after
// `npm test --`, such as --test-name-pattern or --import ./setup.js, go to both runs. Naming test
// files (*.test.js) instead, as in `npm test -- test/ids.test.js`, runs just those, with the
// flags, in one run. --watch watches the first run only, since it never ends.
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const named = args.some((a) => !a.startsWith('-') && /\.test\.[cm]?js$/.test(a));
const runs = named ? [args] : ['test/**/!(budget).test.js', 'test/**/budget.test.js'].map((files) => [...args, files]);
for (const run of runs) {
  const r = spawnSync(process.execPath, ['--test', ...run], { stdio: 'inherit' });
  if (r.error) { console.error(`npm test could not start node --test: ${r.error.message}`); process.exit(1); }
  if (r.status !== 0) process.exit(r.status ?? 1);
}
