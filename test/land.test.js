// scripts/land.mjs: what stops a push that GitHub's guard would hold, or that nobody checked or reviewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { EXPECTED, PARTS, REQUIRED, changedFiles, checksLine, passed, plan, refusals, verdictOf } from '../scripts/land.mjs';

const HEAD = 'a'.repeat(40), OTHER = 'b'.repeat(40);
/** @type {Record<string, { ok: boolean, passed: number | null }>} */
const parts = Object.fromEntries(EXPECTED.map((name) => [name, { ok: true, passed: name === 'validate' ? null : 3483 }]));
const record = { head: HEAD, node: '24.1.0', parts };
const answer = (/** @type {string} */ verdict, /** @type {string} */ head) => `Findings first.\n\n\`\`\`\nVerdict: ${verdict}\nHead: ${head}\nBlocking: none\nNotes: none\n\`\`\`\n`;
const file = (/** @type {string} */ path, more = {}) => ({ path, status: 'modified', changes: 10, binary: false, ...more });
const good = { branch: 'claude/x', head: HEAD, clean: true, conflicts: [], body: 'Lane: standard\n\nWhy.', files: [file('src/canvas/draw.js')], record, verdict: verdictOf(answer('approve', HEAD), 'opus') };

test('a head opens only when it is clean, checked, merges and has the approval it needs', () => {
  assert.deepEqual(refusals(good), []);
  const { validate: _v, ...less } = parts;
  for (const [change, said] of /** @type {[Partial<typeof good> & Record<string, any>, RegExp][]} */ ([
    [{ branch: 'main' }, /only a claude\/ branch is pushed/], [{ branch: '' }, /the branch is none/],
    [{ clean: false }, /not committed/], [{ conflicts: ['src/app.js'] }, /does not merge with main: src\/app\.js/],
    [{ record: null }, /was not checked/], [{ record: { ...record, head: OTHER } }, /was not checked/],
    [{ record: { ...record, parts: { ...parts, validate: { ok: false, passed: null } } } }, /failed or left out: validate$/],
    [{ record: { ...record, parts: less } }, /failed or left out: validate$/],
    [{ body: 'Why.', verdict: verdictOf(answer('approve', HEAD), 'fable') }, /declares no lane/], // read as a Deep one, as the guard does
    [{ verdict: null }, /it needs opus's/],
    [{ verdict: verdictOf(answer('approve', HEAD), 'sonnet') }, /sonnet reviewed it, and it needs opus/],
    [{ verdict: verdictOf(answer('approve', HEAD), 'kim') }, /--by is one of/],
    [{ verdict: verdictOf(answer('changes-requested', HEAD), 'opus') }, /did not approve/],
    [{ verdict: verdictOf(answer('approve', OTHER), 'opus') }, /the reviewer read b{40}/],
    [{ files: [file('gateway/upstream.mjs')] }, /needs fable/],
    [{ files: [file('docs/design/deep/new.md', { status: 'added' })] }, /needs fable/],
    [{ files: [file('docs/INDEX.md')] }, /needs fable/],
    [{ body: 'Lane: deep' }, /needs fable/],
    [{ body: 'Lane: quick', files: [file('gateway/upstream.mjs', { changes: 101 })], verdict: null }, /it needs fable's/], // too big to be Quick
  ])) {
    const no = refusals({ ...good, ...change });
    assert.equal(no.length, 1, JSON.stringify([change, no]));
    assert.match(no[0], said);
  }
  assert.deepEqual(refusals({ ...good, body: 'Lane: quick', verdict: null }), [], 'a Quick one needs no review');
  assert.deepEqual(refusals({ ...good, files: [file('docs/INDEX.md', { settledUnchanged: true })] }), [], 'the generated part of the docs index');
});

test('only a last block that approves this commit in the exact form approves', () => {
  const yes = answer('approve', HEAD);
  assert.deepEqual(verdictOf(yes, 'fable'), { by: 'fable', approve: true, head: HEAD });
  assert.deepEqual(verdictOf(answer('changes-requested', OTHER) + yes, 'fable'), { by: 'fable', approve: true, head: HEAD }, 'a later round');
  for (const [text, why] of [
    [yes + answer('Changes-requested', HEAD), 'a later no, with a capital'],
    [`Verdict: approve | changes-requested\nHead: ${HEAD}\n${answer('changes requested', HEAD)}`, 'the form quoted, then a no with a space'],
    [`${yes}**Verdict: changes-requested**\n**Head: ${HEAD}**\n`, 'a later no in bold'],
    [`${yes}> verdict - no`, 'a later no in other words'],
    [answer('approve-with-conditions', HEAD), 'conditions'], [answer('approve | changes-requested', HEAD), 'the form itself'],
    [`The head is ${HEAD}\nHead: ${HEAD}\n${answer('approve', HEAD.slice(0, 8))}`, 'a short sha, the full one named earlier'],
    [answer('approve', `${HEAD}0`), 'a longer id'], ['I would approve this.', 'no block'], ['', 'nothing'],
  ]) {
    const v = verdictOf(text, 'fable');
    assert.equal(v.approve && v.head === HEAD, false, why);
    assert.notDeepEqual(refusals({ ...good, verdict: v }), [], why);
  }
});

test('the check has every part of npm run check and every test file once, and the statuses are those of the workflows', () => {
  const read = (/** @type {string} */ p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'), { scripts } = JSON.parse(read('package.json'));
  const ours = ['npm test', ...PARTS.map((p) => (p.npm ? `npm run ${p.npm}` : `node ${p.node?.join(' ')}`))].map((c) => (c === `node ${scripts.eval.slice(5)}` ? 'npm run eval' : c));
  assert.deepEqual(ours.sort(), scripts.check.split(' && ').sort());
  assert.match(read('scripts/test.mjs'), /'test\/\*\*\/!\(budget\)\.test\.js', 'test\/\*\*\/budget\.test\.js'/, 'npm test runs every test file');
  const files = /** @type {string[]} */ (readdirSync(new URL('.', import.meta.url), { recursive: true })).filter((f) => f.endsWith('.test.js')).map((f) => `test/${f}`), runs = plan(files);
  assert.deepEqual(runs.flatMap((r) => r.files).sort(), files.sort());
  assert.deepEqual(runs.map((r) => r.files.length), [files.length - 2, 1, 1], 'the two that time something run alone');
  for (const job of REQUIRED.filter((r) => r !== 'pr-guard')) assert.match(read('.github/workflows/check.yml'), new RegExp(`^  ${job}:$`, 'm'));
  assert.match(checksLine(record), /^- The parts of `npm run check` pass on the head `aaaaaaaa` with Node 24\.1\.0: validate, 3,483 geometric evals, .*3,483 unit tests, /);
});

test('a part passes only when it ends well and says that all of it passed', () => {
  const evals = PARTS[1].say;
  assert.deepEqual(passed(0, 'Evals: 454/454 pass', evals), { ok: true, passed: 454 });
  assert.deepEqual([passed(1, 'Evals: 454/454 pass', evals).ok, passed(null, 'Evals: 454/454 pass', evals).ok, passed(0, 'Evals: 453/454 pass', evals).ok, passed(0, '', evals).ok], [false, false, false, false]);
});

test('the changed files are read as GitHub gives them: moves, binaries, and names that git would quote', () => {
  const status = ['M', 'a b.js', 'A', 'gateway/\u00e9.mjs', 'R090', 'old.js', 'new.js', 'D', 'gone.js', 'M', 'x.png', ''].join('\0');
  const counts = ['3\t2\ta b.js', '7\t0\tgateway/\u00e9.mjs', '1\t1\t', 'old.js', 'new.js', '0\t9\tgone.js', '-\t-\tx.png', ''].join('\0');
  assert.deepEqual(changedFiles(status, counts), [
    file('a b.js', { changes: 5 }), file('gateway/\u00e9.mjs', { status: 'added', changes: 7 }), { ...file('new.js', { status: 'renamed', changes: 2 }), previous: 'old.js' },
    file('gone.js', { status: 'removed', changes: 9 }), file('x.png', { changes: 0, binary: true }),
  ]);
  assert.deepEqual(changedFiles('', ''), []);
});
