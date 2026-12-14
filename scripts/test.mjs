// npm test: every test file in parallel, then the frame-budget tests on their own, so the other
// files' work does not land in their timings (docs/design/code-rubric.md, 2026-12-14). Arguments
// after `npm test --`, such as --test-name-pattern, go to both runs.
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
for (const files of ['test/**/!(budget).test.js', 'test/**/budget.test.js']) {
  const run = spawnSync(process.execPath, ['--test', ...args, files], { stdio: 'inherit' });
  if (run.status !== 0) process.exit(run.status ?? 1);
}
