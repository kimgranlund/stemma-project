// The independent grader for recorded agent runs (evals/grade-runs.mjs, rule X10): it replays a
// record's script and scores it, and a recorded verdict that the replay does not reproduce fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { casesById, gradeRun, changedCases } from '../evals/grade-runs.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const cases = casesById([read('evals/agent.json'), read('evals/agent-hard.json')]);
const run = JSON.parse(read('evals/runs/2026-12-13-ui-context-main-medium.json'));

test('a recorded run is reproduced by replaying its scripts', async () => {
  const g = await gradeRun(run, cases);
  assert.ok(g.graded >= 3, 'records were graded');
  assert.deepEqual(g.mismatches, []);
});

test('negative control: a record that claims a pass its script does not earn is caught', async () => {
  const forged = structuredClone(run);
  const rec = forged.repeats[0].records[0];
  rec.script = ['status'];
  rec.pass = true;
  const g = await gradeRun(forged, cases);
  assert.equal(g.mismatches.length, 1);
  assert.match(g.mismatches[0], /recorded pass, replayed fail/);
});

test('edited and deleted cases are listed against the base', () => {
  const base = new Map([['a', { id: 'a', expect: [1] }], ['b', { id: 'b' }], ['c', { id: 'c' }]]);
  const head = new Map([['a', { id: 'a', expect: [2] }], ['c', { id: 'c' }], ['d', { id: 'd' }]]);
  assert.deepEqual(changedCases(base, head), ['a: changed', 'b: deleted']);
});
