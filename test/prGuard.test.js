// The pull request guard's decision (scripts/pr-guard.mjs): which lane a pull
// request is in, when Kim merges it, and when Fable must approve its head first.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decide, parseLane, fableApprovals, STAND_IN, kimSeenAt, settledUnchanged, settledUnchangedOnGitHub, GENERATED_MARK, KIM_RECORD, QUICK_MAX_LINES, KIM_APPROVED } from '../scripts/pr-guard.mjs';

const head = 'abcdef1234567890abcdef1234567890abcdef12';
const file = (path, changes = 4, more = {}) => ({ path, changes, status: 'modified', binary: false, ...more });
const owner = (body) => ({ body, association: 'OWNER' });
const pr = (body, files, comments = [], labels = []) => decide({ body, files, comments, labels, headSha: head, kimSeenAt: labels.includes(KIM_APPROVED) ? head : null, quickSkipsFable: true });

test('the lane comes from a visible line of the body, Standard when missing or unclear', () => {
  assert.equal(parseLane('Lane: quick\n\nbody'), 'quick');
  assert.equal(parseLane('**Lane:** Deep'), 'deep');
  assert.equal(parseLane('Lane: fast'), 'standard');
  assert.equal(parseLane('Lane: quick / standard'), 'standard');
  assert.equal(parseLane('<!--\nLane: quick\n-->'), 'standard');
  assert.equal(parseLane(null), 'standard');
});

test('a small Quick pull request may merge without Fable', () => {
  const v = pr('Lane: quick', [file('docs/design/skills.md')]);
  assert.deepEqual([v.lane, v.fableRequired, v.ok], ['quick', false, true]);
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
  // Without the skip, Quick needs Fable too.
  assert.equal(decide({ body: 'Lane: quick', files: [file('docs/a.md')], comments: [], labels: [], headSha: head, quickSkipsFable: false }).ok, false);
});

test('dependencies, CI, the guard, the settled decisions, the principles, agents and vendored code wait for Kim, even approved', () => {
  for (const path of ['package.json', 'package-lock.json', '.github/workflows/check.yml', 'scripts/pr-guard.mjs', 'scripts/shared-paths.mjs', 'test/prGuard.test.js', 'docs/INDEX.md', 'docs/INTENT.md', '.claude/settings.json', '.claude/agents/fable-reviewer.md', 'src/vendor/solid/solid.js']) {
    const v = pr('Lane: standard', [file(path, 1)], [owner(`Fable review: approve ${head}`)]);
    assert.deepEqual([v.kim, v.ok], [[path], false], path);
    assert.equal(pr('Lane: standard', [file(path, 1)], [owner(`Fable review: approve ${head}`)], [KIM_APPROVED]).ok, true, path);
  }
  // A fact in the root CONTEXT.md may be Quick where the rest is documentation too (Kim, 22 December 2026), and never needs Kim; a folder's CONTEXT.md may be Quick.
  const facts = pr('Lane: quick', [file('CONTEXT.md', 2), file('docs/design/ops.md', 2), file('test/routes.md', 2)]);
  assert.deepEqual([facts.lane, facts.fableRequired, facts.ok], ['quick', false, true]);
  assert.deepEqual(pr('Lane: standard', [file('CONTEXT.md', 1)]).kim, []);
  assert.equal(pr('Lane: quick', [file('src/ops/CONTEXT.md', 1)]).lane, 'quick');
  // Moving a file out of a Kim path still counts the old path.
  assert.deepEqual(pr('Lane: quick', [file('docs/x.yml', 0, { status: 'renamed', previous: '.github/workflows/check.yml' })]).kim, ['.github/workflows/check.yml']);
});

test('approvals are read from visible lines that end with the full sha', () => {
  assert.deepEqual(fableApprovals([owner(`Looks good.\n**Fable review:** approve \`${head.toUpperCase()}\``)]), [head]);
  assert.deepEqual(fableApprovals([owner(`Fable review: approve ${head} only after the fix`)]), []);
  assert.deepEqual(fableApprovals([owner(`\`\`\`\nFable review: approve ${head}\n\`\`\``)]), []);
  assert.deepEqual(fableApprovals([owner(`Fable review: changes-requested ${head}`)]), []);
  // Sonnet stands in for Fable only until Fable's limit resets (Kim, 19 December 2026).
  const sonnet = [owner(`Sonnet review: approve ${head}`)];
  assert.deepEqual(fableApprovals(sonnet, STAND_IN.until - 1), [head]);
  assert.deepEqual(fableApprovals(sonnet, STAND_IN.until), []);
  assert.deepEqual(fableApprovals([owner(`Haiku review: approve ${head}`)], STAND_IN.until - 1), []);
  assert.deepEqual(fableApprovals([{ body: `Sonnet review: approve ${head}`, association: 'NONE' }], STAND_IN.until - 1), []);
  assert.equal(decide({ body: 'Lane: standard', files: [file('src/a.js')], comments: sonnet, labels: [], headSha: head, now: STAND_IN.until - 1 }).ok, true);
  assert.equal(decide({ body: 'Lane: standard', files: [file('src/a.js')], comments: sonnet, labels: [], headSha: head, now: STAND_IN.until }).ok, false);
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
