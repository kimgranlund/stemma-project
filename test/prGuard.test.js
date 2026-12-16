// The pull request guard's decision (scripts/pr-guard.mjs): which lane a pull
// request is in, when Kim merges it, and when Fable must approve its head first.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, parseLane, fableApprovals, QUICK_MAX_LINES } from '../scripts/pr-guard.mjs';

const head = 'abcdef1234567890abcdef1234567890abcdef12';
const pr = (body, files, comments = []) => decide({ body, files, comments, headSha: head, quickSkipsFable: true });

test('the lane comes from the body, Standard when missing or unknown', () => {
  assert.equal(parseLane('Lane: quick\n\nbody'), 'quick');
  assert.equal(parseLane('**Lane:** Deep'), 'deep');
  assert.equal(parseLane('Lane: fast'), 'standard');
  assert.equal(parseLane(null), 'standard');
});

test('a small Quick pull request auto-merges without Fable', () => {
  const v = pr('Lane: quick', [{ path: 'docs/design/skills.md', changes: 4 }]);
  assert.deepEqual([v.lane, v.fableRequired, v.autoMerge], ['quick', false, true]);
});

test('a Quick pull request that is too big or touches a shared contract is Standard', () => {
  const big = pr('Lane: quick', [{ path: 'src/ui/cmdk.js', changes: QUICK_MAX_LINES + 1 }]);
  assert.deepEqual([big.lane, big.autoMerge], ['standard', false]);
  const shared = pr('Lane: quick', [{ path: 'src/core/model.js', changes: 2 }]);
  assert.deepEqual([shared.lane, shared.autoMerge], ['standard', false]);
});

test('a Standard pull request needs Fable to approve its current head', () => {
  const files = [{ path: 'src/ui/cmdk.js', changes: 40 }];
  assert.equal(pr('Lane: standard', files).autoMerge, false);
  assert.equal(pr('Lane: standard', files, ['Fable review: approve abcdef1']).autoMerge, true);
  // An approval of an earlier head does not carry over to a new push.
  assert.equal(pr('Lane: standard', files, ['Fable review: approve 1234567']).autoMerge, false);
  // Without the skip, Quick needs Fable too.
  assert.equal(decide({ body: 'Lane: quick', files, comments: [], headSha: head, quickSkipsFable: false }).autoMerge, false);
});

test('dependencies, CI, the settled decisions and vendored code are Kim\'s to merge, even approved', () => {
  for (const path of ['package.json', 'package-lock.json', '.github/workflows/check.yml', 'docs/INDEX.md', '.claude/settings.json', 'src/vendor/solid/solid.js']) {
    const v = pr('Lane: quick', [{ path, changes: 1 }], [`Fable review: approve ${head}`]);
    assert.deepEqual([v.kim, v.autoMerge], [[path], false], path);
  }
});

test('approvals are read from any line of a comment, with or without backticks', () => {
  assert.deepEqual(fableApprovals(['Looks good.\n**Fable review:** approved `ABCDEF1`', 'Fable review: changes-requested abcdef1']), ['abcdef1']);
});
