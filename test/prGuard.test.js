// The pull request guard's decision (scripts/pr-guard.mjs): which lane a pull
// request is in, when Kim merges it, and when Fable must approve its head first.

import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, parseLane, fableApprovals, STAND_IN, kimSeenAt, settledUnchanged, GENERATED_MARK, KIM_RECORD, QUICK_MAX_LINES, KIM_APPROVED } from '../scripts/pr-guard.mjs';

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

test('dependencies, CI, the guard, the settled decisions, agents and vendored code wait for Kim, even approved', () => {
  for (const path of ['package.json', 'package-lock.json', '.github/workflows/check.yml', 'scripts/pr-guard.mjs', 'scripts/shared-paths.mjs', 'test/prGuard.test.js', 'docs/INDEX.md', '.claude/settings.json', '.claude/agents/fable-reviewer.md', 'src/vendor/solid/solid.js']) {
    const v = pr('Lane: standard', [file(path, 1)], [owner(`Fable review: approve ${head}`)]);
    assert.deepEqual([v.kim, v.ok], [[path], false], path);
    assert.equal(pr('Lane: standard', [file(path, 1)], [owner(`Fable review: approve ${head}`)], [KIM_APPROVED]).ok, true, path);
  }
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
    'a decoy heading in a comment': doc({ intro: '<!-- ## Settled decisions -->' }),
    'a second heading': doc({ after: '## Settled decisions\n\n| SD1 | b |' }),
    'the heading gains a suffix': base.replace('## Settled decisions', '## Settled decisions (old)'),
    'the generated mark is gone': base.replace(GENERATED_MARK, ''),
    'the file is missing': null,
  };
  for (const [why, head] of Object.entries(changed)) assert.equal(settledUnchanged(base, head), false, why);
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
