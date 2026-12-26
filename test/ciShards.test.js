// The Check workflow divides `npm run check` between machines (docs/design/code-rubric.md, 26 December 2026): nothing falls
// between them, its status is green only when every part is, and main skips only files that were tested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { ALONE, SHARDS, runsFor, shards, testFiles } from '../scripts/test.mjs';
import { JOBS, refused } from '../scripts/ci-verdict.mjs';
import { doubts } from '../scripts/same-tree.mjs';

const read = (/** @type {string} */ p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const files = testFiles(), seconds = JSON.parse(read('scripts/test-seconds.json'));

test('the machines hold every test file exactly once, and npm test does too', () => {
  const there = /** @type {string[]} */ (readdirSync(new URL('.', import.meta.url), { recursive: true })).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`).sort();
  assert.deepEqual(files, there);
  const each = [1, 2, 3].map((n) => runsFor([`--shard=${n}/3`], files, seconds)), alone = runsFor(['--alone'], files, seconds);
  assert.deepEqual([...each, alone].flat(2).sort(), there);
  assert.deepEqual(alone, ALONE.map((f) => [f]));
  assert.deepEqual(runsFor([], files, seconds).flat().sort(), there);
  assert.deepEqual(runsFor(['--test-name-pattern=x', 'test/ids.test.js'], files, seconds), [['--test-name-pattern=x', 'test/ids.test.js']]);
  const cost = each.map((runs) => runs.flat().reduce((sum, f) => sum + (seconds[f] ?? 1), 0));
  assert.ok(Math.max(...cost) < 1.1 * Math.min(...cost), `the machines take about as long: ${cost}`);
  for (const f of Object.keys(seconds)) assert.ok(there.includes(f), `${f} in scripts/test-seconds.json is a test file`);
});

test('the division does not hang on the order of the files, and a machine with nothing to do is refused', () => {
  assert.deepEqual(shards([...files].reverse(), seconds), shards(files, seconds));
  for (const bad of ['--shard=0/3', '--shard=4/3', '--shard=1/2', '--shard=1', '--shard', '--shard=01/3x']) assert.throws(() => runsFor([bad], files, seconds), /is not one of/, bad);
  assert.throws(() => runsFor(['--shard=3/3'], ['test/a.test.js', 'test/b.test.js'], {}), /no test file/);
  assert.throws(() => runsFor(['--alone'], ['test/a.test.js'], {}), /no test file/);
  assert.throws(() => runsFor(['--shard=1/3', 'test/ids.test.js'], files, seconds), /give one of/);
  assert.throws(() => runsFor(['--shard=1/3', '--alone'], files, seconds), /give one of/);
});

test('the status is green only when every part succeeded', () => {
  const all = (/** @type {any} */ unit, /** @type {any} */ rest = 'success') => JSON.stringify({ unit: { result: unit, outputs: {} }, rest: { result: rest } });
  assert.deepEqual(refused(all('success')), []);
  for (const bad of ['failure', 'cancelled', 'skipped', '', null, undefined, 'Success', true]) assert.equal(refused(all(bad)).length, 1, String(bad));
  assert.deepEqual(refused(all('failure', 'skipped')), ['unit: failure', 'rest: skipped']);
  assert.deepEqual(refused('{"unit":{"result":"success"}}'), ['rest: has no result']);
  assert.equal(refused('{"unit":{"result":"success"},"rest":{"result":"success"},"more":{"result":"success"}}').length, 1, 'a job it does not know');
  for (const none of [undefined, '', '{', 'null', '[]', '3']) assert.equal(refused(none).length, 1, String(none));
});

/** The jobs of the workflow, each with its text and its steps. */
function jobsOf(/** @type {string} */ yml) {
  const parts = yml.slice(yml.indexOf('\njobs:\n') + 7).split(/^ {2}(\w+):\n/m).slice(1);
  return new Map(Array.from({ length: parts.length / 2 }, (_, i) => /** @type {const} */ ([parts[2 * i], { text: parts[2 * i + 1], steps: parts[2 * i + 1].split(/^ {6}- /m).slice(1) }])));
}
/** What is wrong with the workflow file, one line each. @param {string} yml */
function faults(yml) {
  const jobs = jobsOf(yml), no = [], code = yml.replace(/^\s*#.*$/gm, '');
  const text = (/** @type {string} */ job) => jobs.get(job)?.text ?? '';
  if (/continue-on-error/.test(code)) no.push('continue-on-error');
  if (JSON.stringify([...jobs.keys()].sort()) !== JSON.stringify(['check', 'guide', 'timing', ...JOBS].sort())) no.push(`the jobs are ${[...jobs.keys()]}`);
  if (!text('check').includes(`\n    needs: [${JOBS.join(', ')}]\n`.slice(1)) || !/^ {4}if: always\(\)$/m.test(text('check')) || /^ {4}(name|strategy):/m.test(text('check'))) no.push('check does not wait for every part, always');
  if (!/NEEDS: \$\{\{ toJSON\(needs\) \}\}\n {8}run: node scripts\/ci-verdict\.mjs$/m.test(text('check'))) no.push('check does not ask scripts/ci-verdict.mjs');
  if (!text('unit').includes(`shard: [${Array.from({ length: SHARDS }, (_, i) => i + 1).join(', ')}]\n`) || !text('unit').includes('fail-fast: false')) no.push('the matrix is not every shard');
  const runs = JOBS.flatMap((job) => (jobs.get(job)?.steps ?? []).map((s) => ({ job, s, run: /^ {8}run: (.*)$/m.exec(s)?.[1] ?? '', when: /^ {8}if: (.*)$/m.exec(s)?.[1] ?? '' })));
  for (const { job, s, run, when } of runs) {
    const ok = /^name: Check out\n/.test(s) ? when === ''
      : run.includes('same-tree.mjs') ? when === "github.event_name == 'push'"
      : /grade-runs|shared-paths/.test(run) ? when === "github.event_name == 'pull_request'"
      : when === "steps.same.outputs.tested != 'true'";
    if (!ok) no.push(`${job}: a step runs only if ${when || 'nothing'}: ${s.split('\n')[0]}`);
  }
  for (const job of JOBS) if (/^ {4}if:/m.test(text(job))) no.push(`${job} can be skipped`);
  const parts = runs.map((r) => r.run).filter((r) => /^(npm run|node (evals|scripts\/test))/.test(r) && !/grade-runs/.test(r));
  const ours = JSON.parse(read('package.json')).scripts.check.split(' && ').flatMap((/** @type {string} */ p) => (p === 'npm test' ? [`node scripts/test.mjs --shard=\${{ matrix.shard }}/${SHARDS}`, 'node scripts/test.mjs --alone'] : [p]));
  if (JSON.stringify(parts.sort()) !== JSON.stringify(ours.sort())) no.push(`its parts are not those of npm run check: ${parts}`);
  return no;
}

test('the workflow runs every part of npm run check, and nothing in it can pass by not running', () => {
  const yml = read('.github/workflows/check.yml');
  assert.deepEqual(faults(yml), []);
  for (const [from, to] of [
    ['shard: [1, 2, 3]', 'shard: [1, 2]'], ['matrix.shard }}/3', 'matrix.shard }}/2'], ['needs: [unit, rest]', 'needs: [unit]'], ['    if: always()\n', ''], ['if: always()', 'if: ${{ !cancelled() }}'],
    ['        run: npm run eval\n', '        run: npm run eval\n        continue-on-error: true\n'], ['        run: npm run eval\n', '        run: echo\n'],
    ["        if: steps.same.outputs.tested != 'true'\n        run: npm run validate", "        if: github.event_name == 'push'\n        run: npm run validate"],
    ["if: github.event_name == 'push'", "if: always()"], ['  rest:\n', "  rest:\n    if: github.event_name == 'push'\n"], ['  timing:\n', '  more:\n    steps:\n  timing:\n'], ['run: node scripts/ci-verdict.mjs', 'run: node scripts/ci-verdict.mjs || true'],
  ]) {
    assert.ok(yml.includes(from), from);
    assert.notDeepEqual(faults(yml.replace(from, to)), [], `${from} -> ${to}`);
  }
});

test('main tests again whatever is not surely the files its pull request tested', () => {
  const [C, P, H, T] = ['c', 'a', 'b', 'd'].map((x) => x.repeat(40)), repo = 'o/r';
  const run = (/** @type {any} */ more = {}) => ({ name: 'check', status: 'completed', conclusion: 'success', head_sha: H, app: { slug: 'github-actions' }, ...more });
  const good = () => /** @type {any} */ ({
    event: 'push', ref: 'refs/heads/main', repo, push: { before: P, after: C, forced: false, created: false, deleted: false },
    commit: { sha: C, tree: { sha: T }, parents: [{ sha: P }] },
    pulls: [{ number: 1, merged_at: '2026-12-26T00:00:00Z', merge_commit_sha: C, base: { ref: 'main', repo: { full_name: repo } }, head: { sha: H, repo: { full_name: repo } } }],
    events: [{ event: 'assigned' }, { event: 'merged' }], head: { sha: H, tree: { sha: T } },
    compare: { status: 'ahead', behind_by: 0, merge_base_commit: { sha: P } }, checks: { total_count: 1, check_runs: [run()] }, version: '1.0.0', versionBefore: '1.0.0',
  });
  assert.deepEqual(doubts(good()), []);
  const checks = (/** @type {any[]} */ ...runs) => ({ total_count: runs.length, check_runs: runs });
  /** @type {[string, (f: any) => void][]} */
  const cases = [
    ['a pull request', (f) => { f.event = 'pull_request'; }], ['a run by hand', (f) => { f.event = 'workflow_dispatch'; }], ['another branch', (f) => { f.ref = 'refs/heads/x'; }],
    ['a forced push', (f) => { f.push.forced = true; }], ['two commits', (f) => { f.push.before = 'e'.repeat(40); }], ['a merge commit', (f) => { f.commit.parents.push({ sha: H }); }], ['another commit read', (f) => { f.commit.sha = H; }],
    ['no pull request', (f) => { f.pulls = []; }], ['two pull requests', (f) => { f.pulls.push(f.pulls[0]); }], ['one not merged', (f) => { f.pulls[0].merged_at = null; }], ['one merged as another commit', (f) => { f.pulls[0].merge_commit_sha = P; }],
    ['another base', (f) => { f.pulls[0].base.ref = 'next'; }], ['a base changed since', (f) => { f.events.push({ event: 'base_ref_changed' }); }], ['a base GitHub changed', (f) => { f.events.push({ event: 'automatic_base_change_succeeded' }); }], ['more events than were read', (f) => { f.events = Array.from({ length: 100 }, () => ({ event: 'merged' })); }], ['no events', (f) => { f.events = []; }],
    ['a fork', (f) => { f.pulls[0].head.repo.full_name = 'x/r'; }], ['a fork that is gone', (f) => { f.pulls[0].head.repo = null; }],
    ['main moved on, and back', (f) => { f.compare = { status: 'diverged', behind_by: 2, merge_base_commit: { sha: 'e'.repeat(40) } }; }], ['a merge with other files', (f) => { f.head.tree.sha = P; }], ['no tree', (f) => { delete f.head.tree.sha; delete f.commit.tree.sha; }],
    ['a failed check', (f) => { f.checks = checks(run({ conclusion: 'failure' })); }], ['a cancelled one', (f) => { f.checks = checks(run({ conclusion: 'cancelled' })); }], ['a skipped one', (f) => { f.checks = checks(run({ conclusion: 'skipped' })); }], ['an unfinished one', (f) => { f.checks = checks(run(), run({ status: 'in_progress', conclusion: null })); }],
    ['one that failed, then passed', (f) => { f.checks = checks(run({ conclusion: 'failure' }), run()); }], ['a second pull request on the same head, which passed after this one failed', (f) => { f.checks = checks(run(), run({ conclusion: 'failure' })); }],
    ['only another app\'s check', (f) => { f.checks = checks(run({ app: { slug: 'other' } })); }], ['another app\'s failed check beside ours', (f) => { f.checks = checks(run(), run({ app: { slug: 'other' }, conclusion: 'failure' })); }], ['no check', (f) => { f.checks = checks(); }], ['more checks than were read', (f) => { f.checks.total_count = 2; }], ['a check of another head', (f) => { f.checks = checks(run({ head_sha: P })); }],
    ['a release', (f) => { f.version = '1.1.0'; }], ['no version', (f) => { f.version = null; f.versionBefore = null; }],
  ];
  for (const [why, change] of cases) { const f = good(); change(f); assert.notDeepEqual(doubts(f), [], why); }
  for (const key of Object.keys(good())) { const f = good(); delete f[key]; assert.notDeepEqual(doubts(f), [], `no ${key}`); }
  assert.notDeepEqual(doubts({}), []);
});
