// The keyed CI job (evals/live-ci.mjs, rule X10): which cases a change's runs claim, and the bar they
// are run against live. The model call itself needs the key and runs only in the Agent live workflow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { casesToRun, liveCases } from '../evals/live-ci.mjs';

const rec = (id, extra = {}) => ({ id, pass: true, script: ['status'], ...extra });
const run = (file, ...records) => ({ casesFile: file, repeats: [{ repeat: 1, records }] });

test('an added run file claims every record, grouped by case file, each id once', () => {
  const got = casesToRun([
    { status: 'A', run: run('evals/agent.json', rec('a'), rec('b')), before: null },
    { status: 'A', run: { repeats: [{ records: [rec('a'), rec('c')] }] }, before: null }, // no casesFile: agent.json
    { status: 'A', run: run('evals/agent-hard.json', rec('h1')), before: null },
  ]);
  assert.deepEqual([...got], [['evals/agent.json', ['a', 'b', 'c']], ['evals/agent-hard.json', ['h1']]]);
});

test('in an edited run file only the records the change adds or alters count, and infrastructure errors never', () => {
  const before = run('evals/agent.json', rec('a'), rec('b'));
  const after = run('evals/agent.json', rec('a'), rec('b', { pass: false }), rec('c'), rec('d', { infra: true, pass: false }));
  assert.deepEqual(casesToRun([{ status: 'M', run: after, before }]).get('evals/agent.json'), ['b', 'c']);
  // negative control: the unchanged file claims nothing, so no case runs.
  assert.equal(casesToRun([{ status: 'M', run: before, before }]).size, 0);
});

test('a case runs live against the base definition, so the change cannot loosen its own bar', () => {
  const base = new Map([['a', { id: 'a', expect: ['strict'] }]]);
  const head = new Map([['a', { id: 'a', expect: [] }], ['n', { id: 'n', expect: ['new'] }]]);
  const { cases, missing, fresh } = liveCases(['a', 'n', 'gone'], base, head);
  assert.deepEqual(cases.map((c) => c.expect), [['strict'], ['new']]);
  assert.deepEqual(fresh, ['n']);
  assert.deepEqual(missing, ['gone']);
});
