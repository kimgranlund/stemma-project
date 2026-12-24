// scripts/land.mjs: what stops a push that GitHub's guard would hold, or that nobody checked or reviewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PARTS, REQUIRED, checksLine, refusals, verdictOf } from '../scripts/land.mjs';

const HEAD = 'a'.repeat(40), OTHER = 'b'.repeat(40);
const record = { head: HEAD, node: '24.1.0', parts: { validate: { ok: true, passed: null }, 'unit tests': { ok: true, passed: 3483 } } };
const answer = (/** @type {string} */ verdict, /** @type {string} */ head) => `Findings first.\n\n\`\`\`\nVerdict: ${verdict}\nHead: ${head}\nBlocking: none\nNotes: none\n\`\`\`\n`;
const good = { branch: 'claude/x', head: HEAD, clean: true, conflicts: [], body: 'Lane: standard\n\nWhy.', files: [{ path: 'src/canvas/draw.js', added: false }], record, verdict: verdictOf(answer('approve', HEAD), 'opus') };

test('a head opens only when it is clean, checked, merges and has the approval it needs', () => {
  assert.deepEqual(refusals(good), []);
  for (const [change, said] of /** @type {[Partial<typeof good> & Record<string, any>, RegExp][]} */ ([
    [{ branch: 'main' }, /only a claude\/ branch is pushed/], [{ branch: '' }, /the branch is none/],
    [{ clean: false }, /not committed/], [{ conflicts: ['src/app.js'] }, /does not merge with main: src\/app\.js/],
    [{ record: null }, /was not checked/], [{ record: { ...record, head: OTHER } }, /was not checked/],
    [{ record: { ...record, parts: { ...record.parts, validate: { ok: false, passed: null } } } }, /the check failed: validate/],
    [{ body: 'Why.', verdict: verdictOf(answer('approve', HEAD), 'fable') }, /declares no lane/], // read as a Deep one, as the guard does
    [{ verdict: null }, /it needs opus's/],
    [{ verdict: verdictOf(answer('approve', HEAD), 'sonnet') }, /sonnet reviewed it, and it needs opus/],
    [{ verdict: verdictOf(answer('approve', HEAD), 'kim') }, /--by is one of/],
    [{ verdict: verdictOf(answer('changes-requested', HEAD), 'opus') }, /did not approve/],
    [{ verdict: verdictOf(answer('approve', OTHER), 'opus') }, /the reviewer read b{40}/],
    [{ files: [{ path: 'gateway/upstream.mjs', added: false }] }, /needs fable/],
    [{ files: [{ path: 'docs/design/new.md', added: true }] }, /needs fable/],
    [{ body: 'Lane: deep' }, /needs fable/],
  ])) {
    const no = refusals({ ...good, ...change });
    assert.equal(no.length, 1, JSON.stringify([change, no]));
    assert.match(no[0], said);
  }
  assert.deepEqual(refusals({ ...good, body: 'Lane: quick', verdict: null }), [], 'a Quick one needs no review');
});

test('a reviewer\'s last block counts, and one that approves no commit approves nothing', () => {
  assert.deepEqual(verdictOf(`${answer('approve', OTHER)}\n${answer('changes-requested', HEAD)}`, 'fable'), { by: 'fable', approve: false, head: HEAD });
  assert.deepEqual(verdictOf('I would approve this.', 'fable'), { by: 'fable', approve: false, head: null });
  assert.deepEqual(verdictOf('Verdict: approve\nHead: abc1234\n', 'fable').head, null, 'a short sha is not enough');
});

test('the check has every part of npm run check, and the statuses are those of the workflows', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const ours = ['npm test', ...PARTS.map((p) => (p.npm ? `npm run ${p.npm}` : `node ${p.node?.join(' ')}`))].map((c) => (c === `node ${scripts.eval.slice(5)}` ? 'npm run eval' : c));
  assert.deepEqual(ours.sort(), scripts.check.split(' && ').sort());
  const workflow = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  for (const job of REQUIRED.filter((r) => r !== 'pr-guard')) assert.match(workflow, new RegExp(`^  ${job}:$`, 'm'));
  assert.equal(checksLine(record), '- The parts of `npm run check` pass on the head `aaaaaaaa` with Node 24.1.0: validate, 3,483 unit tests.');
});
