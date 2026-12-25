// scripts/land.mjs: what stops a push that GitHub's guard would hold, or that nobody checked or reviewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  // What the open pull request says already counts as the guard counts it.
  const says = (/** @type {string[]} */ ...bodies) => bodies.map((body) => ({ body, association: 'OWNER' }));
  for (const [comments, by, said] of /** @type {[any[], string, RegExp | null][]} */ ([
    [says(`Opus review: raise ${OTHER}`), 'opus', /opus reviewed it, and it needs fable/], [says(`Opus review: raise ${OTHER}`), 'fable', null],
    [says(`Fable review: changes-requested ${HEAD.slice(0, 8)}`), 'fable', /asks for changes/], [says('Opus review: changes-requested'), 'fable', /asks for changes/],
    [says(`Fable review: changes-requested ${HEAD}`, `Opus review: approve ${HEAD}`), 'opus', /asks for changes/],
    [says(`Opus review: changes-requested ${HEAD}`, `Fable review: approve ${HEAD}`), 'opus', null], [says(`Opus review: approve ${HEAD}`, `Opus review: changes-requested ${HEAD}`), 'opus', /asks for changes/],
    [says(`Opus review: changes-requested ${OTHER}`), 'opus', null], [[{ body: `Opus review: changes-requested ${HEAD}`, association: 'NONE' }], 'opus', null],
  ])) {
    const no = refusals({ ...good, comments, verdict: verdictOf(answer('approve', HEAD), by) });
    assert.equal(no.length, said ? 1 : 0, JSON.stringify([comments, by, no]));
    if (said) assert.match(no[0], said);
  }
  assert.deepEqual(refusals({ ...good, body: 'Lane: quick', verdict: null }), [], 'a Quick one needs no review');
  assert.deepEqual(refusals({ ...good, files: [file('docs/INDEX.md', { settledUnchanged: true })] }), [], 'the generated part of the docs index');
});

test('only a last block that approves this commit in the exact form approves', () => {
  const yes = answer('approve', HEAD);
  assert.deepEqual(verdictOf(yes, 'fable'), { by: 'fable', approve: true, head: HEAD });
  assert.deepEqual(verdictOf(answer('changes-requested', OTHER) + yes, 'fable'), { by: 'fable', approve: true, head: HEAD }, 'a later round');
  assert.equal(verdictOf(yes.replace('Notes: none', 'Notes:\n1. The records keep their verdicts, as the PR text says.'), 'fable').approve, true, 'a note that speaks of others\' verdicts');
  for (const [text, why] of [
    [yes + answer('Changes-requested', HEAD), 'a later no, with a capital'],
    [`Verdict: approve | changes-requested\nHead: ${HEAD}\n${answer('changes requested', HEAD)}`, 'the form quoted, then a no with a space'],
    [`${yes}**Verdict: changes-requested**\n**Head: ${HEAD}**\n`, 'a later no in bold'],
    [`${yes}> verdict - no`, 'a later no in other words'], [`${yes}1. Verdict: changes-requested`, 'a later no in a list'], [`${yes}Final verdict: no`, 'behind a word'],
    [yes.replace('Notes: none', 'Notes: this verdict is for the docs alone'), 'a condition in a note'], [`${yes}_Verdict_: changes-requested`, 'between marks'], [`${yes}On reflection: changes requested.`, 'without the word'], [`${yes}I am requesting changes after all.`, 'said as a verb'], [`${yes}Fable requests  changes`, 'with two spaces'],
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
  const status = ['M', 'a b.js', 'A', 'gateway/\u00e9.mjs', 'R090', 'old.js', 'new.js', 'D', 'gone.js', 'M', 'x.png', 'D', 'y.png', ''].join('\0');
  const counts = ['3\t2\ta b.js', '7\t0\tgateway/\u00e9.mjs', '1\t1\t', 'old.js', 'new.js', '0\t9\tgone.js', '-\t-\tx.png', '-\t-\ty.png', ''].join('\0');
  assert.deepEqual(changedFiles(status, counts), [
    file('a b.js', { changes: 5 }), file('gateway/\u00e9.mjs', { status: 'added', changes: 7 }), { ...file('new.js', { status: 'renamed', changes: 2 }), previous: 'old.js' },
    file('gone.js', { status: 'removed', changes: 9 }), file('x.png', { changes: 0, binary: true }), file('y.png', { status: 'removed', changes: 0 }),
  ]);
  assert.deepEqual(changedFiles('', ''), []);
});

test('check and open, run in a repository of their own with a stand-in for GitHub (#1011)', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'land-'))), at = join(dir, 'work'), log = join(dir, 'gh.log'), state = join(dir, 'pr.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A git hook that runs the tests sets GIT_DIR and the like, which would send every command here to the real repository.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), PATH: `${join(dir, 'bin')}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', TMPDIR: dir, NODE_TEST_CONTEXT: undefined };
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ ...args) => { const r = spawnSync(cmd, args.flat(), { cwd: at, env, encoding: 'utf8' }); return { code: r.status, text: `${r.stdout}${r.stderr}`.trim() }; };
  const git = (/** @type {string[]} */ ...args) => { const r = run('git', args); assert.equal(r.code, 0, r.text); return r.text; };
  const land = (/** @type {string[]} */ ...args) => run(process.execPath, [fileURLToPath(new URL('../scripts/land.mjs', import.meta.url)), ...args]);
  const put = (/** @type {string} */ path, /** @type {string} */ text) => { mkdirSync(dirname(join(at, path)), { recursive: true }); writeFileSync(join(at, path), text); };
  const commit = (/** @type {string} */ why) => { git('add', '-A'); git('commit', '-q', '-m', why); return git('rev-parse', 'HEAD'); };
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

  mkdirSync(join(dir, 'bin')); mkdirSync(at);
  writeFileSync(join(dir, 'gitconfig'), '[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n');
  writeFileSync(join(dir, 'bin', 'gh'), `#!/usr/bin/env node
const fs = require('node:fs'), a = process.argv.slice(2), pr = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));
const after = (k) => a[a.indexOf(k) + 1], file = a.includes('--body-file') ? fs.readFileSync(after('--body-file'), 'utf8') : null;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ verb: a[1], on: a[2], title: a.includes('--title') ? after('--title') : null, file }) + '\\n');
if (a[1] === 'list') {
  console.log(JSON.stringify([{ url: 'https://example.com/pull/9', isCrossRepository: true }, ...(pr.url ? [{ url: pr.url, isCrossRepository: false }] : [])]));
  if (pr.moves) { delete pr.moves; require('node:child_process').execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'meanwhile']); }
}
if (pr.fails === a[1]) { console.error('no answer'); process.exit(1); }
if (a[1] === 'create') { pr.url = 'https://example.com/pull/1'; console.log(pr.url); }
if (a[1] === 'comment') pr.comments.push({ body: after('--body'), authorAssociation: 'OWNER' });
if (a[1] === 'view') console.log(JSON.stringify({ comments: pr.comments }));
fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(pr));
`);
  chmodSync(join(dir, 'bin', 'gh'), 0o755);
  writeFileSync(log, ''); writeFileSync(state, JSON.stringify({ url: '', comments: [] }));
  const pack = (/** @type {string} */ version) => `{
  "name": "x",
  "version": "${version}",
  "scripts": { "validate": "node -e 0" }
}
`;
  put('package.json', pack('1.0.0'));
  put('evals/run.mjs', "console.log('Evals: 2/2 pass');");
  put('evals/agent-run.mjs', "console.log(process.argv.includes('--replay-runs') ? 'x: 3/3 recorded' : 'x: 1/1 cases');");
  put('evals/geometric.json', '{ "cases": [{ "id": "a" }] }');
  for (const name of ['a', 'budget', 'fontImport']) put(`test/${name}.test.js`, "require('node:test').test('t', () => {});");
  put('notes/old.png', '\0\0');
  git('init', '-q'); commit('start');
  run('git', ['init', '-q', '--bare', join(dir, 'origin.git')]);
  git('remote', 'add', 'origin', join(dir, 'origin.git')); git('push', '-q', 'origin', 'main');

  git('switch', '-q', '-c', 'claude/one');
  put('src/canvas/\u00e9 b.js', 'export {};\n'); put('late.txt', 'x');
  assert.match(land('check').text, /commit the changes first/);
  const head = commit('one'), body = join(dir, 'body.md'), verdict = join(dir, 'verdict.txt');
  const checked = land('check');
  assert.equal(checked.code, 0, checked.text);
  assert.match(checked.text, /passed {2}unit tests 1\n/);
  writeFileSync(body, 'Lane: standard\n\n- CHECKS\n'); writeFileSync(verdict, answer('approve', head));
  const open = (/** @type {string} */ title, by = 'opus') => land('open', '--title', title, '--body', body, '--by', by, '--verdict', verdict);
  writeFileSync(state, JSON.stringify({ url: '', comments: [], moves: true }));
  const first = open('One');
  assert.equal(first.code, 0, first.text);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/claude/one').split('\t')[0], head, 'the commit that was checked, though the branch moved on meanwhile');
  assert.notEqual(git('rev-parse', 'HEAD'), head);
  git('reset', '-q', '--hard', head);
  assert.deepEqual(calls().map((c) => c.verb), ['list', 'create', 'merge', 'comment']);
  assert.match(calls()[1].file, new RegExp(`pass on the head \`${head.slice(0, 8)}\`.*2 geometric evals`));
  // Again: the text is brought up to date, and the approval is not said twice.
  writeFileSync(body, 'Lane: standard\n\nMore.\n\n- CHECKS\n');
  assert.equal(open('One, better').code, 0);
  assert.deepEqual(calls().slice(4).map((c) => [c.verb, c.title]), [['list', null], ['view', null], ['edit', 'One, better'], ['merge', null]]);
  assert.match(calls()[6].file, /More\./);
  assert.ok(calls().every((c) => !String(c.on).endsWith('/9')), 'the pull request of a fork is left alone');
  // A no said since stands: this answer may be older than it.
  writeFileSync(state, JSON.stringify({ url: 'https://example.com/pull/1', comments: [{ body: `Opus review: approve ${head}`, authorAssociation: 'OWNER' }, { body: `Fable review: changes-requested ${head.slice(0, 8)}`, authorAssociation: 'OWNER' }] }));
  const pushed = () => git('ls-remote', 'origin', 'refs/heads/claude/one').split('\t')[0], before = pushed(), held = open('One, better');
  assert.equal(held.code, 1);
  assert.match(held.text, /not opened:\n- a review on the pull request asks for changes/);
  assert.equal(calls().at(-1).verb, 'view');
  assert.equal(pushed(), before);
  writeFileSync(state, JSON.stringify({ url: 'https://example.com/pull/1', comments: [{ body: `Opus review: changes-requested ${OTHER}`, authorAssociation: 'OWNER' }] }));
  assert.equal(open('One, better').code, 0, 'a no to an earlier commit');
  assert.equal(calls().at(-1).verb, 'comment');
  writeFileSync(state, JSON.stringify({ url: 'https://example.com/pull/1', comments: [], fails: 'merge' }));
  assert.equal(open('One, better').code, 2);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('stemma-open-')), [], 'nothing is left where GitHub does not answer');
  writeFileSync(state, JSON.stringify({ url: 'https://example.com/pull/1', comments: [] }));

  // A change to what judges a change needs Fable, and Kim's label; a Quick one that deletes a picture needs nobody.
  put('evals/geometric.json', '{ "cases": [{ "id": "b" }] }');
  writeFileSync(verdict, answer('approve', commit('looser')));
  assert.equal(land('check').code, 0);
  assert.match(open('Two').text, /not opened:\n- opus reviewed it, and it needs fable$/);
  assert.match(open('Two', 'fable').text, /it needs Kim's label: evals\/geometric\.json changes 1 eval case\n/);
  git('switch', '-q', '-c', 'claude/two', 'main'); git('rm', '-q', 'notes/old.png'); commit('no picture');
  assert.equal(land('check').code, 0);
  writeFileSync(body, 'Lane: quick\n');
  const quick = land('open', '--title', 'Three', '--body', body);
  assert.equal(quick.code, 0, quick.text);
  // A release raises the version and nothing else, so it needs no label; another change to the same file does.
  git('switch', '-q', '-c', 'claude/three', 'main'); writeFileSync(state, JSON.stringify({ url: '', comments: [] })); writeFileSync(body, 'Lane: standard\n');
  put('package.json', pack('1.1.0')); writeFileSync(verdict, answer('approve', commit('release')));
  assert.equal(land('check').code, 0);
  const release = open('Release');
  assert.equal(release.code, 0, release.text);
  assert.doesNotMatch(release.text, /Kim's label/);
  put('package.json', pack('1.1.0').replace('"x"', '"y"')); writeFileSync(verdict, answer('approve', commit('renamed')));
  assert.equal(land('check').code, 0);
  assert.match(open('Renamed', 'fable').text, /it needs Kim's label: package\.json\n/);
  // A failing part is kept, and stops the opening.
  put('evals/run.mjs', "console.log('Evals: 1/2 pass');"); commit('broken');
  assert.equal(land('check').code, 1);
  assert.match(land('open', '--title', 'Four', '--body', body).text, /the check failed or left out: geometric evals/);
});
