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

test('no workflow holds a secret, uses a paid runner or calls the model (Kim, 19 December 2026)', () => {
  const dir = new URL('../.github/workflows/', import.meta.url);
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  /** What a workflow's text may cost money with: every problem found, so each rule below can be shown to bite. */
  const problems = (/** @type {string} */ yaml) => {
    // What runs, not what a comment says, with each npm script it names spelled out (npm run check runs others).
    let text = yaml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    const seen = new Set();
    for (let m; (m = [...text.matchAll(/npm (?:run )?([\w:-]+)/g)].find((x) => scripts[x[1]] && !seen.has(x[1]))); seen.add(m[1])) text += `\n${scripts[m[1]].replaceAll(' && ', '\n')}`;
    const lines = text.split('\n'), out = [];
    if (/secrets\s*[.[]|secrets: *inherit|ANTHROPIC/.test(text.replace(/secrets\.GITHUB_TOKEN/g, ''))) out.push('secret');
    if (lines.some((l) => /runs-on:/.test(l) && !/runs-on: ubuntu-latest\s*(#.*)?$/.test(l))) out.push('runner');
    // agent-run.mjs calls the model unless it checks the reference answers or replays recorded runs.
    if (lines.some((l) => /live-ci/.test(l) || (/agent-run/.test(l) && !/--reference|--replay-runs/.test(l)))) out.push('model');
    return out;
  };
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(files.includes('check.yml'));
  for (const f of files) assert.deepEqual(problems(readFileSync(new URL(f, dir), 'utf8')), [], f);

  assert.deepEqual(problems('env:\n  KEY: ${{ secrets.OTHER_NAME }}'), ['secret']);
  assert.deepEqual(problems("env:\n  KEY: ${{ secrets['OTHER_NAME'] }}"), ['secret']);
  assert.deepEqual(problems('runs-on: ubuntu-latest-8-cores'), ['runner']);
  assert.deepEqual(problems('run: node evals/live-ci.mjs --base HEAD^1'), ['model']);
  assert.deepEqual(problems('run: npm run eval:agent'), ['model'], 'reached through package.json');
  assert.deepEqual(problems('runs-on: ubuntu-latest\nrun: npm run check # agent-run in a comment'), ['model'], 'a comment beside code counts, to be safe');
  assert.deepEqual(problems('runs-on: ubuntu-latest\n# live-ci\nrun: npm run check'), []);
});
