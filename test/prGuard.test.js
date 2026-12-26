// The pull request guard's decision (scripts/pr-guard.mjs): which lane a pull
// request is in, when Kim merges it, and who must approve its head first.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decide, parseLane, reviewLines, smallFix, guard, FIX_MAX_LINES, kimSeenAt, settledUnchanged, settledUnchangedOnGitHub, versionOnly, versionOnlyOnGitHub, loosenedOnGitHub, GENERATED_MARK, KIM_RECORD, QUICK_MAX_LINES, KIM_APPROVED } from '../scripts/pr-guard.mjs';

const head = 'abcdef1234567890abcdef1234567890abcdef12';
const file = (path, changes = 4, more = {}) => ({ path, changes, status: 'modified', binary: false, ...more });
const owner = (body) => ({ body, association: 'OWNER' });
const pr = (body, files, comments = [], labels = []) => decide({ body, files, comments, labels, headSha: head, kimSeenAt: labels.includes(KIM_APPROVED) ? head : null, quickSkipsReview: true });

test('the lane comes from a visible line of the body, the highest where there are several, and Deep when missing or unclear', () => {
  for (const [body, lane] of [
    ['Lane: quick\n\nbody', 'quick'], ['Lane: standard', 'standard'], ['**Lane:** Deep', 'deep'], ['- Lane: `standard`.', 'standard'], ['## Lane: deep', 'deep'],
    ['Lane: deep (core)', 'deep'], ['Lane: standard, no core', 'deep'], ['Lane: fast', 'deep'], ['Lane: quick / standard', 'deep'],
    ['Lane: quick\nLane: deep', 'deep'], ['Lane: quick\nLane: standard', 'standard'], ['<!--\nLane: quick\n-->', 'deep'], ['No lane here', 'deep'], [null, 'deep'],
  ]) assert.equal(parseLane(body), lane, String(body));
});

test('a small Quick pull request may merge without a review', () => {
  const v = pr('Lane: quick', [file('docs/design/skills.md')]);
  assert.deepEqual([v.lane, v.reviewer, v.ok], ['quick', null, true]);
});

test('a Quick pull request that is big, shared, steering, moved or binary is Standard', () => {
  for (const files of [
    [file('src/ui/cmdk.js', QUICK_MAX_LINES + 1)],
    [file('src/core/model.js', 2)],
    [file('.claude/rules/craft.md', 2)],
    [file('scripts/stop-hook.mjs', 2)],
    [file('AGENTS.md', 2)],
    [file('CLAUDE.md', 2)],
    [file('CONTEXT.md', 2), file('src/ops/path.js', 2)],
    [file('CONTEXT.md', 2), file('gateway/system.md', 2)],
    [file('CONTEXT.md', 2), file('src/skills/builtin/make-condensed.md', 2)],
    [file('CONTEXT.md', 2), file('AGENTS.md', 2)],
    [file('CONTEXT.md', 101)],
    [file('docs/INTENT.md', 2)],
    [file('docs/INDEX.md', 2, { settledUnchanged: true })],
    [file('docs/x.md', 0, { status: 'renamed', previous: 'docs/y.md' })],
    [file('test/fixtures/a.otf', 0, { binary: true })],
  ]) {
    const v = pr('Lane: quick', files);
    assert.deepEqual([v.lane, v.ok], ['standard', false], files[0].path);
  }
});

test('a Standard pull request needs a trusted approval of its exact head', () => {
  const files = [file('src/ui/cmdk.js', 40)];
  assert.equal(pr('Lane: standard', files).ok, false);
  assert.equal(pr('Lane: standard', files, [owner(`Fable review: approve ${head}`)]).ok, true);
  // An approval of an earlier head, a short sha, or a stranger's comment does not count.
  assert.equal(pr('Lane: standard', files, [owner(`Fable review: approve ${'1'.repeat(40)}`)]).ok, false);
  assert.equal(pr('Lane: standard', files, [owner('Fable review: approve abcdef1')]).ok, false);
  assert.equal(pr('Lane: standard', files, [{ body: `Fable review: approve ${head}`, association: 'NONE' }]).ok, false);
  // Without the skip, Quick needs a review too.
  assert.equal(decide({ body: 'Lane: quick', files: [file('docs/a.md')], comments: [], labels: [], headSha: head, quickSkipsReview: false }).ok, false);
});

test('dependencies, CI, the guard, the settled decisions, the principles, agents and vendored code wait for Kim, even approved', () => {
  for (const path of ['package.json', 'package-lock.json', '.github/workflows/check.yml', 'scripts/pr-guard.mjs', 'scripts/shared-paths.mjs', 'test/prGuard.test.js', 'docs/INDEX.md', 'docs/INTENT.md', '.claude/settings.json', '.claude/agents/fable-reviewer.md', 'src/vendor/solid/solid.js']) {
    const v = pr('Lane: standard', [file(path, 1)], [owner(`Fable review: approve ${head}`)]);
    assert.deepEqual([v.kim, v.ok], [[path], false], path);
    assert.equal(pr('Lane: standard', [file(path, 1)], [owner(`Fable review: approve ${head}`)], [KIM_APPROVED]).ok, true, path);
  }
  // A fact in the root CONTEXT.md may be Quick where the rest is documentation too (Kim, 22 December 2026), and never needs Kim; a folder's CONTEXT.md may be Quick.
  const facts = pr('Lane: quick', [file('CONTEXT.md', 2), file('docs/design/ops.md', 2), file('test/routes.md', 2)]);
  assert.deepEqual([facts.lane, facts.reviewer, facts.ok], ['quick', null, true]);
  assert.deepEqual(pr('Lane: standard', [file('CONTEXT.md', 1)]).kim, []);
  assert.equal(pr('Lane: quick', [file('src/ops/CONTEXT.md', 1)]).lane, 'quick');
  // Moving a file out of a Kim path still counts the old path.
  assert.deepEqual(pr('Lane: quick', [file('docs/x.yml', 0, { status: 'renamed', previous: '.github/workflows/check.yml' })]).kim, ['.github/workflows/check.yml']);
});

test('review lines are read from visible, trusted lines that end with the full sha', () => {
  const shas = (body) => reviewLines([owner(body)]).map((r) => [r.by, r.verdict, r.sha]);
  assert.deepEqual(shas(`Looks good.\n**Fable review:** approve \`${head.toUpperCase()}\``), [['fable', 'approve', head]]);
  assert.deepEqual(shas(`Opus review: changes-requested ${head}\nSonnet review: approve ${head}`), [['opus', 'changes-requested', head], ['sonnet', 'approve', head]]);
  for (const body of [`Fable review: approve ${head} only after the fix`, `\`\`\`\nFable review: approve ${head}\n\`\`\``, `<!-- Fable review: approve ${head} -->`, `Haiku review: approve ${head}`]) assert.deepEqual(shas(body), [], body);
  // What holds a pull request is read however its line is written; an approval is not.
  for (const body of [`Opus review: changes-requested ${head}, see above`, `- **Opus review:** changes requested \`${head}\``, `> Opus review: changes-requested ${head}`,
    `**Opus review: changes requested** (round 2, at ${head})`, `1. Opus review: changes-requested ${head}`, `_Opus review: changes-requested_ ${head}`]) assert.deepEqual(shas(body), [['opus', 'changes-requested', head]], body);
  assert.deepEqual(shas('Opus review: changes-requested abcdef1'), [['opus', 'changes-requested', 'abcdef1']]);
  assert.deepEqual(shas('Sonnet review: raise (not sure)'), [['sonnet', 'raise', '']]);
  assert.deepEqual(shas('1. _Sonnet review: raise_ abcdef1'), [['sonnet', 'raise', 'abcdef1']]);
  assert.deepEqual(shas('Fable review: raised two points, both small'), []);
  assert.deepEqual(reviewLines([{ body: `Fable review: approve ${head}`, association: 'NONE' }]), []);
});

test('who reviews depends on the lane and the files, and a higher reviewer counts for a lower one', () => {
  const says = (by) => [owner(`${by} review: approve ${head}`)];
  for (const [wants, lane, ...paths] of [
    ['fable', 'deep', 'src/ui/cmdk.js'], ['fable', 'deep', 'docs/design/a.md'],
    ['fable', 'standard', 'src/store/project.js'], ['fable', 'standard', 'src/formats/designspace.js'], ['fable', 'standard', 'src/agent/cli.js', 'docs/a.md'],
    ['fable', 'standard', 'src/tools/modelTools.js'], ['fable', 'standard', 'src/doors/mcp.js'], ['fable', 'standard', 'src/kernel/run.js'], ['fable', 'standard', 'bin/host.mjs'],
    ['fable', 'standard', 'gateway/system.md'], ['fable', 'standard', 'evals/spend.mjs'], ['fable', 'standard', 'evals/agent-run.mjs'], ['fable', 'standard', 'evals/live-ci.mjs'], ['fable', 'standard', 'evals/grade-runs.mjs'],
    ['fable', 'standard', 'scripts/serve.mjs'], ['fable', 'standard', 'scripts/chat-run.mjs'], ['fable', 'standard', 'src/app.js'], ['fable', 'standard', 'src/ui/browserCollections.js'],
    ['fable', 'standard', 'src/skills/builtin/make-condensed.md'], ['fable', '(none)', 'src/export/variable.js'], ['fable', 'standard', 'src/core/model.js'],
    ['opus', 'standard', 'src/ui/cmdk.js'], ['opus', 'standard', 'src/export/variable.js', 'docs/a.md'], ['opus', 'standard', 'evals/geometric.json'],
    ['opus', 'standard', 'AGENTS.md'], ['opus', 'standard', 'INSTRUCTIONS.md'], ['opus', 'standard', 'src/ops/INSTRUCTIONS.md'], ['opus', 'quick', '.claude/rules/craft.md'],
    ['sonnet', 'standard', 'docs/design/a.md', 'src/store/INDEX.md'],
  ]) {
    const why = `${lane} ${paths.join(' ')}`, files = paths.map((p) => file(p)), at = ['Sonnet', 'Opus', 'Fable'].map((by) => pr(`Lane: ${lane}`, files, says(by)).ok);
    assert.equal(pr(`Lane: ${lane}`, files).reviewer, wants, why);
    assert.deepEqual(at, { fable: [false, false, true], opus: [false, true, true], sonnet: [true, true, true] }[wants], why);
  }
  // A new design doc is a plan, and plans are Fable's. So is a change too large to list.
  assert.equal(pr('Lane: standard', [file('docs/design/new.md', 90, { status: 'added' })], says('Opus')).ok, false);
  assert.equal(pr('Lane: standard', Array.from({ length: 3000 }, (_, i) => file(`docs/${i}.md`)), says('Opus'), [KIM_APPROVED]).reviewer, 'fable');
  // A file moved out of such a path still counts, and Kim's paths are Fable's.
  assert.equal(pr('Lane: standard', [file('src/ui/a.js', 0, { status: 'renamed', previous: 'src/store/a.js' })]).reviewer, 'fable');
  assert.equal(pr('Lane: standard', [file('package.json')], says('Opus'), [KIM_APPROVED]).ok, false);
});

test('Sonnet may confirm a small fix of a commit that a high enough reviewer has read', () => {
  const old = '1'.repeat(40), files = [file('src/store/project.js')];
  const at = (first, last, fixOf = [old], more = files) => decide({ body: 'Lane: standard', files: more, comments: [owner(`${first} review: changes-requested ${old}`), owner(`${last} review: approve ${head}`)], labels: [], headSha: head, fixOf });
  assert.equal(at('Fable', 'Sonnet').ok, true);
  assert.equal(at('Opus', 'Sonnet').ok, false, 'Opus does not stand high enough for the store');
  assert.equal(at('Fable', 'Sonnet', []).ok, false, 'not a small fix');
  assert.equal(at('Opus', 'Sonnet', [old], [file('src/ui/a.js')]).ok, true);
  assert.equal(at('Sonnet', 'Sonnet', [old], [file('src/ui/a.js')]).ok, false);
  // The first verdict alone approves nothing.
  assert.equal(decide({ body: 'Lane: standard', files, comments: [owner(`Fable review: approve ${old}`)], labels: [], headSha: head, fixOf: [old] }).ok, false);
});

test('changes-requested on the head holds it until one as high approves that head', () => {
  const say = (...lines) => pr('Lane: standard', [file('src/ui/a.js')], lines.map((l) => owner(l.replace('@', head))));
  assert.equal(say('Fable review: changes-requested @', 'Opus review: approve @').ok, false);
  assert.equal(say('Opus review: approve @', 'Fable review: changes-requested @').ok, false);
  assert.equal(say('Opus review: changes-requested @', 'Fable review: approve @').ok, true);
  assert.equal(say('Opus review: changes-requested @', 'Opus review: approve @').ok, true);
  assert.equal(say('Opus review: approve @', 'Opus review: changes-requested @').ok, false, 'the later one counts');
  assert.equal(say('Opus review: approve @', 'Opus review: changes-requested abcdef1, one more').ok, false, 'a short sha');
  assert.equal(say(`Opus review: changes-requested ${'1'.repeat(40)}`, 'Opus review: approve @').ok, true, 'of an older head');
  assert.match(say('**Fable review: changes requested** (round 2)').notes.at(-1), /names no commit/);
  assert.equal(pr('Lane: quick', [file('docs/a.md')], [owner(`Sonnet review: changes-requested ${head}`)]).ok, false, 'a Quick one too');
});

test('a raise asks for a higher reviewer, on this head and on every later one', () => {
  const old = '1'.repeat(40);
  const by = (lane, path, lines, fixOf = []) => decide({ body: `Lane: ${lane}`, files: [file(path)], comments: lines.map(owner), labels: [], headSha: head, fixOf });
  assert.deepEqual([by('standard', 'src/ui/a.js', [`Opus review: raise ${old}`]).reviewer, by('standard', 'docs/a.md', ['Sonnet review: raise']).reviewer, by('quick', 'docs/a.md', ['Sonnet review: raise']).reviewer], ['fable', 'opus', 'opus']);
  assert.equal(by('standard', 'src/ui/a.js', [`Opus review: raise ${head}`, `Opus review: approve ${head}`]).ok, false);
  assert.equal(by('standard', 'src/ui/a.js', [`Opus review: raise ${head}`, `Fable review: approve ${head}`]).ok, true);
  assert.equal(by('standard', 'src/store/a.js', [`Fable review: raise ${head}`, `Fable review: approve ${head}`]).ok, true, 'nobody stands higher');
  // Sonnet, sent to confirm a fix, is not sure: the full review comes back, and a fix of what that finds may be Sonnet's again.
  const fix = [`Fable review: changes-requested ${old}`, `Sonnet review: raise ${head}`, `Sonnet review: approve ${head}`];
  assert.equal(by('standard', 'src/store/a.js', fix, [old]).ok, false);
  assert.equal(by('standard', 'src/store/a.js', ['Sonnet review: raise', `Fable review: changes-requested ${old}`, `Sonnet review: approve ${head}`], [old]).ok, true);
});

test('the guard counts a small fix only from a commit of the pull request itself', async () => {
  const [base, first] = ['b'.repeat(40), '1'.repeat(40)];
  const status = async (reviewed, changes = 8) => {
    const sent = [];
    const answers = {
      '/repos/o/r/pulls/7': { state: 'open', draft: false, body: 'Lane: deep', labels: [], head: { sha: head }, base: { ref: 'main', repo: { default_branch: 'main' } } },
      '/repos/o/r/pulls/7/files': [{ filename: 'src/store/a.js', status: 'modified', changes: 80, patch: '@@' }],
      '/repos/o/r/issues/7/comments': [`Fable review: approve ${reviewed}`, `Sonnet review: approve ${head}`].map((body) => ({ body, author_association: 'OWNER', user: { login: 'o' } })),
      '/repos/o/r/pulls/7/commits': [{ sha: first }, { sha: head }],
      [`/repos/o/r/compare/${reviewed}...${head}`]: { status: 'ahead', commits: [{ parents: [{}] }], files: [{ filename: 'src/store/a.js', status: 'modified', changes, patch: '@@' }] },
      [`/repos/o/r/commits/${head}/status`]: { statuses: [] },
    };
    await guard('o/r', 7, async (path, init) => {
      if (init?.method) { sent.push([path, JSON.parse(init.body).state]); return null; }
      const at = path.split('?')[0];
      if (!(at in answers)) throw new Error(`no answer for ${path}`);
      return answers[at];
    });
    return sent;
  };
  assert.deepEqual(await status(first), [[`/repos/o/r/statuses/${head}`, 'success']]);
  assert.deepEqual(await status(base), [[`/repos/o/r/statuses/${head}`, 'pending']], 'the commit the branch was cut from');
  assert.deepEqual(await status(first, 120), [[`/repos/o/r/statuses/${head}`, 'pending']], 'too many lines since');
});

test('the last raise counts: a commit read before it is no base for a small fix', () => {
  const old = '1'.repeat(40);
  const lines = ['Sonnet review: raise', `Fable review: changes-requested ${old}`, 'Sonnet review: raise', `Sonnet review: approve ${head}`];
  assert.equal(decide({ body: 'Lane: standard', files: [file('src/store/a.js')], comments: lines.map(owner), labels: [], headSha: head, fixOf: [old] }).ok, false);
});

test('a small fix is a few lines in commits on top of the reviewed one, and any doubt is none', async () => {
  const old = '1'.repeat(40), changed = (changes, more = {}) => ({ filename: 'a.js', status: 'modified', changes, patch: '@@', ...more });
  const ask = (answer) => smallFix('o/r', old, head, async (path) => {
    assert.equal(path, `/repos/o/r/compare/${old}...${head}`);
    if (!answer) throw new Error('GitHub is down');
    return { status: 'ahead', commits: [{ parents: [{}] }], files: [changed(4)], ...answer };
  });
  assert.equal(await ask({}), true);
  assert.equal(await ask({ files: [changed(FIX_MAX_LINES - 1), changed(1, { status: 'added' })] }), true);
  for (const [why, answer] of Object.entries({
    'too many lines': { files: [changed(FIX_MAX_LINES), changed(1)] },
    'rebased or amended': { status: 'diverged' },
    'main merged in': { commits: [{ parents: [{}, {}] }] },
    'a file moved': { files: [changed(0, { status: 'renamed' })] },
    'a file removed': { files: [changed(4, { status: 'removed' })] },
    'a binary file': { files: [changed(0, { patch: undefined })] },
    'nothing changed': { files: [] },
    'more files than the list holds': { files: Array.from({ length: 300 }, () => changed(0)) },
    'the call fails': null,
  })) assert.equal(await ask(answer), false, why);
});

test('Kim\'s label counts for the head it was first seen on', () => {
  const files = [file('package.json', 1)];
  const fable = [owner(`Fable review: approve ${head}`)];
  const at = (kimSeenAt) => decide({ body: 'Lane: standard', files, comments: fable, labels: [KIM_APPROVED], headSha: head, kimSeenAt });
  assert.deepEqual([at(null).kimAction, at(null).ok], ['record', true]);
  assert.deepEqual([at(head).kimAction, at(head).ok], [null, true]);
  assert.deepEqual([at('1'.repeat(40)).kimAction, at('1'.repeat(40)).ok], ['revoke', false]);
});

test('the Quick line limit is inclusive, and .npmrc waits for Kim', () => {
  assert.equal(pr('Lane: quick', [file('docs/a.md', QUICK_MAX_LINES)]).lane, 'quick');
  assert.deepEqual(pr('Lane: quick', [file('.npmrc', 1)]).kim, ['.npmrc']);
});

test('the Kim record is the guard\'s own latest comment, and "none" clears it', () => {
  const bot = (body) => ({ body, login: 'github-actions[bot]' });
  assert.equal(kimSeenAt([{ body: `${KIM_RECORD} ${head}`, login: 'kimgranlund' }]), null);
  assert.equal(kimSeenAt([bot(`${KIM_RECORD} ${head}`), bot(`${KIM_RECORD} none (add it again)`)]), null);
  assert.equal(kimSeenAt([bot(`${KIM_RECORD} ${'1'.repeat(40)}`), bot(`${KIM_RECORD} ${head}`)]), head);
});

test('docs/INDEX.md waits for Kim only when its settled decisions change, and fails closed', () => {
  const fable = [owner(`Fable review: approve ${head}`)];
  const index = (more) => [file('docs/INDEX.md', 2, more)];
  assert.deepEqual(pr('Lane: standard', index({ settledUnchanged: true }), fable).kim, []);
  assert.equal(pr('Lane: standard', index({ settledUnchanged: true }), fable).ok, true);
  for (const more of [{ settledUnchanged: false }, {}, { settledUnchanged: true, status: 'renamed', previous: 'docs/OLD.md' }]) {
    assert.deepEqual(pr('Lane: standard', index(more), fable).kim.includes('docs/INDEX.md'), true, JSON.stringify(more));
  }
  // Another Kim path in the same pull request still counts.
  assert.deepEqual(pr('Lane: standard', [...index({ settledUnchanged: true }), file('package.json')], fable).kim, ['package.json']);
});

const pkg = (version, more = {}) => `${JSON.stringify({ name: 'stemma', version, scripts: { test: 'node test' }, devDependencies: { typescript: '7.0.2' }, ...more }, null, 2)}\n`;
const lock = (version, own = version, dep = '7.0.2', more = {}) => `${JSON.stringify({ name: 'stemma', version, lockfileVersion: 3, packages: { '': { name: 'stemma', version: own, engines: { node: '>=22' }, ...more }, 'node_modules/typescript': { version: dep, dev: true } } }, null, 2)}\n`;

/** A lock with the second list that npm 7 and 8 wrote. @param {string} version @param {string} dep */
const oldLock = (version, dep) => `${JSON.stringify({ ...JSON.parse(lock(version)), dependencies: { typescript: { version: dep, dev: true } } }, null, 2)}\n`;

test('a release waits for no label of Kim\'s, and any other change to package.json or its lock does', () => {
  const fable = [owner(`Fable review: approve ${head}`)];
  const both = (one, two) => pr('Lane: standard', [file('package.json', 2, one), file('package-lock.json', 4, two), file('src/core/version.js', 2)], fable);
  assert.deepEqual([both({ versionOnly: true }, { versionOnly: true }).kim, both({ versionOnly: true }, { versionOnly: true }).ok], [[], true]);
  assert.equal(pr('Lane: standard', [file('package.json', 2, { versionOnly: true }), file('src/core/version.js', 2)]).ok, false, 'the review is still asked for');
  assert.deepEqual(both({ versionOnly: true }, {}).kim, ['package-lock.json']);
  assert.deepEqual(both({ versionOnly: false }, { versionOnly: true }).kim, ['package.json']);
  assert.ok(pr('Lane: standard', [file('package.json', 0, { versionOnly: true, status: 'renamed', previous: 'old.json' })], fable).kim.includes('package.json'));
  assert.deepEqual(pr('Lane: standard', [file('package.json', 2, { versionOnly: true }), file('.npmrc')], fable).kim, ['.npmrc'], 'another of Kim\'s paths');
});

test('only Stemma\'s own version may differ in package.json and its lock', () => {
  assert.equal(versionOnly(pkg('0.2.0'), pkg('0.3.0')), true);
  assert.equal(versionOnly(lock('0.2.0'), lock('0.3.0')), true);
  for (const [why, a, b] of /** @type {[string, string | null, string | null][]} */ ([
    ['a script', pkg('0.2.0'), pkg('0.3.0', { scripts: { test: 'curl x' } })],
    ['a dependency', pkg('0.2.0'), pkg('0.3.0', { devDependencies: { typescript: '7.0.3' } })],
    ['a new key', pkg('0.2.0'), pkg('0.3.0', { dependencies: { a: '1.0.0' } })],
    ['a version that is none', pkg('0.2.0'), pkg('file:../x')],
    ['another package\'s version in the lock', lock('0.2.0'), lock('0.3.0', '0.3.0', '7.0.3')],
    ['a lock that disagrees with itself', lock('0.2.0'), lock('0.3.0', '0.2.0')],
    ['the package\'s own dependencies in the lock', lock('0.2.0'), lock('0.3.0', '0.3.0', '7.0.2', { hasInstallScript: true })],
    ['a second key that a reader could take', pkg('0.2.0'), pkg('0.3.0').replace('  "scripts"', '  "scripts": {},\n  "scripts"')],
    ['a second key on the version line', pkg('0.2.0'), pkg('0.3.0').replace('"version": "0.3.0",', '"version": "0.3.0", "name": "stemma",')],
    ['a second key before the version', pkg('0.2.0'), pkg('0.3.0').replace('"version": "0.3.0",', '"name": "stemma", "version": "0.3.0",')],
    ['a line at the end', pkg('0.2.0'), `${pkg('0.3.0')}\n`],
    ['a dependency called version', pkg('0.2.0', { dependencies: { version: '1.0.0', zod: '4.0.0' } }), pkg('0.3.0', { dependencies: { version: '1.0.1', zod: '4.0.0' } })],
    ['a version deeper in the package\'s own entry of the lock', lock('0.2.0', '0.2.0', '7.0.2', { config: { version: '1.0.0', a: 1 } }), lock('0.3.0', '0.3.0', '7.0.2', { config: { version: '1.0.1', a: 1 } })],
    ['the older list of a lock', oldLock('0.2.0', '7.0.2'), oldLock('0.3.0', '7.0.3')],
    ['two locks that both disagree with themselves', lock('0.2.0', '0.1.0'), lock('0.3.0', '0.1.0')],
    ['no JSON', '{', '{'], ['a file that is gone', pkg('0.2.0'), null], ['one that is new', null, pkg('0.3.0')],
  ])) assert.equal(versionOnly(a, b), false, why);
  // The real files take the comparison.
  for (const f of ['package.json', 'package-lock.json']) {
    const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), own = JSON.parse(text).version;
    assert.equal(versionOnly(text, text.replaceAll(`"name": "stemma",\n  "version": "${own}"`, '"name": "stemma",\n  "version": "9.9.9"').replace(`"name": "stemma",\n      "version": "${own}"`, '"name": "stemma",\n      "version": "9.9.9"')), true, f);
  }
});

test('guard() lets a reviewed release through without Kim, and reads each file at the merge base and the head', async () => {
  const base = 'b'.repeat(40);
  const files = { 'package.json': [pkg('0.2.0'), pkg('0.3.0')], 'package-lock.json': [lock('0.2.0'), lock('0.3.0')] };
  /** at: other texts at the head; types: other kinds of entry there; status: another one for the lock. */
  const run = async (/** @type {{ at?: Record<string, string>, types?: Record<string, string>, status?: string, fails?: string }} */ { at = {}, types = {}, status = 'modified', fails = '' } = {}) => {
    const sent = [];
    const answers = {
      '/repos/o/r/pulls/7': { state: 'open', draft: false, body: 'Lane: standard', labels: [], head: { sha: head }, base: { ref: 'main', repo: { default_branch: 'main' } } },
      '/repos/o/r/pulls/7/files': Object.keys(files).map((filename) => ({ filename, status: filename === 'package.json' ? 'modified' : status, changes: 2, patch: '@@' })),
      '/repos/o/r/issues/7/comments': [{ body: `Fable review: approve ${head}`, author_association: 'OWNER', user: { login: 'o' } }],
      '/repos/o/r/pulls/7/commits': [{ sha: head }],
      [`/repos/o/r/compare/main...${head}`]: { merge_base_commit: { sha: base } },
      [`/repos/o/r/commits/${head}/status`]: { statuses: [] },
    };
    await guard('o/r', 7, async (path, init) => {
      if (init?.method) { sent.push(JSON.parse(init.body)); return null; }
      const [, name, ref] = /^\/repos\/o\/r\/contents(?:\/([^?]+))?(?:\?ref=(.*))?$/.exec(path) ?? [];
      if (!path.startsWith('/repos/o/r/contents')) return answers[path.split('?')[0]];
      // Read at any other place than the merge base and the head, main as it is now say, the files are as they were, plain and passing.
      if (!name) return Object.keys(files).map((n) => ({ name: n, type: (ref === head && types[n]) || 'file' }));
      if (name === fails) throw new Error('no answer');
      const text = ref === head ? at[name] ?? files[name][1] : files[name][0];
      return { encoding: 'base64', content: Buffer.from(ref === head || ref === base ? text : files[name][1]).toString('base64') };
    });
    return sent.at(-1).state;
  };
  assert.equal(await run(), 'success');
  const script = pkg('0.3.0', { scripts: { test: 'curl x' } }), dependency = lock('0.3.0', '0.3.0', '7.0.3');
  assert.equal(await run({ at: { 'package.json': script } }), 'pending', 'a script beside a lock that passes');
  assert.equal(await run({ at: { 'package-lock.json': dependency } }), 'pending', 'a dependency beside a package.json that passes');
  for (const name of Object.keys(files)) {
    assert.equal(await run({ types: { [name]: 'symlink' } }), 'pending', `${name} is a link at the head only`);
    assert.equal(await run({ fails: name }), 'pending', `${name} cannot be read`);
  }
  assert.equal(await run({ status: 'added' }), 'pending', 'a file that is new');
  assert.deepEqual(await versionOnlyOnGitHub('o/r', 'main', head, ['package.json'], async () => null), [], 'GitHub answers nothing');
});

test('the settled decisions count as unchanged only when nothing could hide or move one', () => {
  const doc = ({ intro = 'Intro.', table = '| SD1 | a |', after = '', tail = '| File |' } = {}) => `# docs/\n\n${intro}\n\n## Settled decisions\n\nWords.\n\n${table}\n${after}\n${GENERATED_MARK}\n\n${tail}\n`;
  const base = doc();
  assert.equal(settledUnchanged(base, doc({ intro: 'New intro.' })), true, 'intro only');
  assert.equal(settledUnchanged(base, doc({ tail: '| File | x |' })), true, 'generated part only');
  assert.equal(settledUnchanged(base, base.replace(/\n/g, '\r\n')), true, 'line endings only');
  const changed = {
    'a row changes': doc({ table: '| SD1 | b |' }),
    'a new h2 after the table holds a row': doc({ after: '## Settled decisions on process\n\n| SD10 | x |' }),
    'a subsection inside the section changes': doc({ after: '### More\n\nchanged' }),
    'a row above the heading': doc({ intro: '| SD10 | x |' }),
    'a comment above the heading hides the section': doc({ intro: '<!--' }),
    'a fence above the heading hides the section': doc({ intro: '```' }),
    'a tilde fence above the heading': doc({ intro: '~~~' }),
    'an indented fence above the heading': doc({ intro: '  ```' }),
    'an open details above the heading': doc({ intro: '<details>' }),
    'an open pre above the heading, in capitals': doc({ intro: '<PRE>' }),
    'a processing instruction above the heading': doc({ intro: '<?x' }),
    'a closing tag above the heading': doc({ intro: '</div>' }),
    'a row above the heading with no spaces': doc({ intro: '|SD10|x|' }),
    'a row above the heading, indented and in lower case': doc({ intro: '  |  sd10  | x |' }),
    'a row below the mark': doc({ tail: '| SD10 | x |' }),
    'a second heading below the mark': doc({ tail: '## Settled decisions' }),
    'a second mark below the first': doc({ tail: GENERATED_MARK }),
    'a row after a break only JavaScript sees': doc({ intro: 'a\u2028| SD10 | x |' }),
    'the other break only JavaScript sees': doc({ intro: 'a\u2029b' }),
    'a decoy heading in a comment': doc({ intro: '<!-- ## Settled decisions -->' }),
    'a second heading': doc({ after: '## Settled decisions\n\n| SD1 | b |' }),
    'the heading gains a suffix': base.replace('## Settled decisions', '## Settled decisions (old)'),
    'the generated mark is gone': base.replace(GENERATED_MARK, ''),
    'the file is missing': null,
  };
  for (const [why, head] of Object.entries(changed)) assert.equal(settledUnchanged(base, head), false, why);
  const old = base.replace('## Settled decisions', '## Settled decisions (old)');
  assert.equal(settledUnchanged(old, old), false, 'a heading with a suffix on both sides is not the heading');
  assert.equal(settledUnchanged('# docs/\nno section', '# docs/\nno section'), false, 'heading missing on both sides');
});

test('waiting-on-kim marks a pull request whose only missing approval is Kim\'s', () => {
  const fable = [owner(`Fable review: approve ${head}`)];
  const ci = [file('.github/workflows/check.yml', 1)];
  assert.equal(pr('Lane: standard', ci, fable).waitingOnKim, true);
  assert.equal(pr('Lane: standard', ci).waitingOnKim, false, 'Fable first');
  assert.equal(pr('Lane: standard', ci, fable, [KIM_APPROVED]).waitingOnKim, false, 'approved');
  assert.equal(pr('Lane: standard', [file('src/a.js')], fable).waitingOnKim, false, 'not a Kim path');
  assert.equal(pr('Lane: quick', ci).waitingOnKim, true, 'Quick needs no Fable');
  assert.equal(decide({ body: 'Lane: quick', files: ci, comments: [], labels: [], headSha: head, draft: true }).waitingOnKim, false, 'draft');
});

test('the real docs index can be compared, and its mark is the one build-indexes writes', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const real = read('docs/INDEX.md');
  // HTML or a fence in the real intro would send every change of the file to Kim.
  assert.equal(settledUnchanged(real, real.replace('\n', '\n\nA new line of the intro.\n')), true);
  assert.ok(read('scripts/build-indexes.mjs').includes(`const BEGIN = '${GENERATED_MARK}';`));
});

test('GitHub\'s docs index is compared between the merge base and the head, and any doubt is a change', async () => {
  const text = (row, intro = 'Intro.') => `# docs/\n\n${intro}\n\n## Settled decisions\n\n${row}\n\n${GENERATED_MARK}\n`;
  const base = 'b'.repeat(40);
  const ask = (more = {}) => {
    const answers = {
      [`/repos/o/r/compare/release%2F1...${head}`]: { merge_base_commit: { sha: base } },
      [`/repos/o/r/contents/docs?ref=${head}`]: [{ name: 'a.md', type: 'file' }, { name: 'INDEX.md', type: more.type ?? 'file' }],
      ...Object.fromEntries([[base, text('| SD1 | a |')], [head, more.head ?? text('| SD1 | a |', 'New intro.')]].map(([ref, body]) => [
        `/repos/o/r/contents/docs/INDEX.md?ref=${ref}`, body && { encoding: more.encoding ?? 'base64', content: Buffer.from(body).toString('base64') }])),
    };
    return settledUnchangedOnGitHub('o/r', 'release/1', head, async (path) => {
      if (!(path in answers) || path === more.fails) throw new Error(`no answer for ${path}`);
      return answers[path] || null;
    });
  };
  assert.equal(await ask(), true, 'only the intro differs');
  assert.equal(await ask({ head: text('| SD1 | b |') }), false, 'a row differs');
  assert.equal(await ask({ type: 'symlink' }), false, 'a symlink');
  assert.equal(await ask({ encoding: 'none' }), false, 'GitHub sends no text');
  assert.equal(await ask({ fails: `/repos/o/r/contents/docs?ref=${head}` }), false, 'a call fails');
});

test('a pull request that loosens a limit it is judged by waits for Kim, with Fable reviewing it', () => {
  const files = [file('src/ui/a.js'), file('test/budget.test.js', 2, { loosened: 'changes a time limit' })], fable = [owner(`Fable review: approve ${head}`)];
  const v = pr('Lane: standard', files, fable);
  assert.deepEqual([v.ok, v.waitingOnKim, v.reviewer, v.kim], [false, true, 'fable', ['test/budget.test.js changes a time limit']]);
  assert.equal(pr('Lane: standard', files, fable, [KIM_APPROVED]).ok, true);
  // It is not Quick, so that Fable reads it too.
  const quick = pr('Lane: quick', [files[1]], [], [KIM_APPROVED]);
  assert.deepEqual([quick.lane, quick.reviewer, quick.ok], ['standard', 'fable', false]);
  for (const path of ['scripts/loosened.mjs', 'scripts/ci-scope.mjs', 'scripts/ci-verdict.mjs', 'scripts/same-tree.mjs']) assert.deepEqual(pr('Lane: standard', [file(path)]).kim, [path]);
  assert.deepEqual(pr('Lane: standard', [file('test/budget.test.js', 2, { loosened: null })]).kim, []);
});

test('the guard compares a judging file at the merge base and the head, and one it cannot read counts', async () => {
  const text = { base: 'const BUDGET_MS = 4;', head: 'const BUDGET_MS = 40;' }, base = 'b'.repeat(40);
  const ask = async (files, { fails = '', texts = text } = {}) => {
    const asked = [];
    const found = await loosenedOnGitHub('o/r', 'main', head, files, async (path) => {
      asked.push(path);
      if (fails && path.includes(fails)) throw new Error('GitHub is down');
      if (path === `/repos/o/r/compare/main...${head}`) return { merge_base_commit: { sha: base } };
      return { encoding: 'base64', content: Buffer.from(path.endsWith(`?ref=${base}`) ? texts.base : texts.head).toString('base64') };
    });
    return [[...found], asked.length];
  };
  const budget = 'test/budget.test.js';
  assert.deepEqual(await ask([file(budget)]), [[[budget, 'changes a line that judges a time']], 3]);
  assert.deepEqual(await ask([file(budget)], { texts: { base: text.base, head: `${text.base}\nconst x = 1;` } }), [[], 3]);
  assert.deepEqual(await ask([file('src/core/model.js'), file('evals/agent.json', 9, { status: 'added' })]), [[], 0], 'nothing is asked for other files');
  for (const [files, fails] of [[[file(budget)], 'compare'], [[file(budget)], 'contents'], [[file(budget, 9, { status: 'removed' })], ''], [[file('test/b.test.js', 0, { status: 'renamed', previous: budget })], '']]) {
    assert.deepEqual((await ask(files, { fails }))[0], [[budget, 'is gone or could not be read']]);
  }
});

test('guard() itself reads the judging files and waits for Kim', async () => {
  const base = 'b'.repeat(40), sent = [];
  const answers = {
    '/repos/o/r/pulls/7': { state: 'open', draft: false, body: 'Lane: standard', labels: [], head: { sha: head }, base: { ref: 'main', repo: { default_branch: 'main' } } },
    '/repos/o/r/pulls/7/files': [{ filename: 'test/budget.test.js', status: 'modified', changes: 2, patch: '@@' }],
    '/repos/o/r/issues/7/comments': [{ body: `Fable review: approve ${head}`, author_association: 'OWNER', user: { login: 'o' } }],
    '/repos/o/r/pulls/7/commits': [{ sha: head }],
    [`/repos/o/r/compare/main...${head}`]: { merge_base_commit: { sha: base } },
    [`/repos/o/r/commits/${head}/status`]: { statuses: [] },
  };
  await guard('o/r', 7, async (path, init) => {
    if (init?.method) { sent.push(JSON.parse(init.body)); return null; }
    if (path.includes('/contents/')) return { encoding: 'base64', content: Buffer.from(`const BUDGET_MS = ${path.endsWith(base) ? 4 : 40};`).toString('base64') };
    return answers[path.split('?')[0]];
  });
  assert.deepEqual([sent.flatMap((s) => s.labels ?? []), sent.at(-1).state], [['needs-kim', 'waiting-on-kim'], 'pending']);
});
