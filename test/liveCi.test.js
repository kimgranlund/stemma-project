// The live re-run of a change's recorded runs (evals/live-ci.mjs, rule X10): which cases they claim, and the bar
// they are run against. The model call itself needs a key and runs by hand, never in CI; the test below holds that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { casesToRun, liveCases, effortOf, plain } from '../evals/live-ci.mjs';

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

test('in an edited run file only the passes the change adds or alters count; a recorded fail or an infrastructure error claims nothing', () => {
  const before = run('evals/agent.json', rec('a'), rec('b'));
  const after = run('evals/agent.json', rec('a'), rec('b', { pass: false }), rec('c'), rec('d', { infra: true, pass: false }), rec('e', { script: ['glyph n'] }));
  assert.deepEqual(casesToRun([{ status: 'M', run: after, before }]).get('evals/agent.json'), ['c', 'e']);
  // a run of infrastructure errors only claims nothing, so live-ci.mjs fails the change instead of passing it.
  assert.equal(casesToRun([{ status: 'A', run: run('evals/agent.json', rec('x', { infra: true, pass: false })), before: null }]).size, 0);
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

test('the live run uses the effort the runs were recorded at, when they agree', () => {
  const at = (effort, file = 'evals/agent.json') => ({ status: 'A', run: { ...run(file, rec('a')), effort }, before: null });
  assert.equal(effortOf([at('high'), at('high')], 'evals/agent.json'), 'high');
  assert.equal(effortOf([at('high'), at('medium')], 'evals/agent.json'), null);
  assert.equal(effortOf([at('high', 'evals/agent-hard.json')], 'evals/agent.json'), null);
});

test('text from the model cannot issue a workflow command or break the log line', () => {
  assert.equal(plain('ok\n::add-mask::x'), 'ok : :add-mask: :x');
  assert.ok(!plain('a\n::error::b').includes('::'));
});

test('no workflow is given a model key or runs a script that calls the model (Kim, 19 December 2026)', () => {
  const dir = new URL('../.github/workflows/', import.meta.url);
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(files.includes('check.yml'));
  for (const f of files) {
    // What runs, not what a comment says.
    const text = readFileSync(new URL(f, dir), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    assert.doesNotMatch(text, /ANTHROPIC|live-ci|agent-run/, f);
  }
});
