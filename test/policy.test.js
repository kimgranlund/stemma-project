// The caller policy table (src/core/policy.js): what each kind of caller gets for each kind of act.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, stricter, noLooser, POLICY, CALLER_KINDS } from '../src/core/policy.js';
import { settingsOf } from '../src/core/model.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const settings = settingsOf(createSampleFont()).agent; // reviewThreshold.glyphs 20, alwaysPropose removeOverlap and export

/** One act for each column of the table. */
const ACTS = {
  read: { read: true },
  edit: { glyphs: 3, ops: ['moveNodes'] },
  large: { glyphs: 21, ops: ['moveNodes'] },
  listed: { glyphs: 1, ops: ['removeOverlap'] },
  export: { export: true },
  unseen: { glyphs: 1, ops: ['setWidth'], unseen: true },
};

test('every caller gets what the approved table says, in every column, with a reason exactly when held back', () => {
  const want = {
    person: ['direct', 'direct', 'direct', 'direct', 'direct', 'direct'],
    agent: ['direct', 'direct', 'propose', 'propose', 'propose', 'refuse'],
    shell: ['direct', 'direct', 'direct', 'direct', 'direct', 'direct'],
    mcp: ['direct', 'propose', 'propose', 'propose', 'propose', 'refuse'],
    web: ['direct', 'propose', 'propose', 'refuse', 'refuse', 'refuse'],
    ci: ['direct', 'refuse', 'refuse', 'refuse', 'direct', 'refuse'],
  };
  assert.deepEqual([...CALLER_KINDS], Object.keys(want));
  for (const caller of CALLER_KINDS) {
    const got = Object.entries(ACTS).map(([column, act]) => {
      const d = decide(caller, act, settings);
      assert.equal(d.column, column, `${caller} ${column}`);
      assert.equal(d.reason === null, d.verdict === 'direct', `${caller} ${column}: ${d.reason}`);
      return d.verdict;
    });
    assert.deepEqual(got, want[caller], caller);
    assert.ok(Object.isFrozen(POLICY[caller]), caller);
  }
  assert.ok(Object.isFrozen(POLICY) && Object.isFrozen(CALLER_KINDS));
});

test('the font\'s settings set where the columns split', () => {
  // Exactly the threshold is still an ordinary edit; one more is large.
  assert.equal(decide('agent', { glyphs: 20 }, settings).verdict, 'direct');
  assert.deepEqual(decide('agent', { glyphs: 21 }, settings), { verdict: 'propose', column: 'large', reason: 'touches 21 glyphs, more than 20' });
  assert.equal(decide('agent', { glyphs: 21 }, { ...settings, reviewThreshold: { glyphs: 50 } }).verdict, 'direct');
  // Kerning pairs count against the same threshold, and the reason says which.
  assert.match(decide('agent', { glyphs: 2, pairs: 30 }, settings).reason ?? '', /^changes 30 kerning pairs, more than 20$/);
  assert.match(decide('agent', { glyphs: 1, pairs: 0 }, { ...settings, reviewThreshold: { glyphs: 0 } }).reason ?? '', /^touches 1 glyph, more than 0$/);
  assert.equal(decide('agent', { glyphs: 1, ops: ['removeOverlap'] }, { ...settings, alwaysPropose: [] }).verdict, 'direct');
  // An export is reviewed while alwaysPropose lists it, as before the table; "export" in ops is the same act.
  assert.equal(decide('agent', { export: true }, { ...settings, alwaysPropose: [] }).verdict, 'direct');
  assert.deepEqual(decide('agent', { glyphs: 0, ops: ['export'] }, settings).column, 'export');
  // A refusal stands whatever the setting.
  assert.equal(decide('web', { export: true }, { ...settings, alwaysPropose: [] }).verdict, 'refuse');
});

test('the strictest column wins; on a tie the first names it, with words for a refusal', () => {
  const both = decide('web', { glyphs: 30, ops: ['moveNodes', 'removeOverlap', 'removeOverlap'] }, settings);
  assert.deepEqual([both.verdict, both.column], ['refuse', 'listed']);
  assert.equal(both.reason, 'a web page may not run removeOverlap; run it in the app');
  assert.match(decide('web', { export: true }, settings).reason ?? '', /a web page may not write a font file; export it in the app/);
  // Ties: export, then listed, then large, then edit.
  assert.equal(decide('agent', { glyphs: 30, ops: ['removeOverlap'] }, settings).column, 'listed');
  assert.equal(decide('agent', { export: true, glyphs: 30, ops: ['removeOverlap'] }, settings).column, 'export');
  assert.equal(decide('mcp', { glyphs: 30 }, settings).column, 'large');
  // An edit column that holds back gives its own reason.
  assert.deepEqual(decide('mcp', { glyphs: 3, ops: [] }, settings), { verdict: 'propose', column: 'edit', reason: 'edits by an MCP client are reviewed first' });
  // Repeated ops are named once; a designer is never held back.
  assert.equal(decide('agent', { glyphs: 1, ops: ['removeOverlap', 'removeOverlap'] }, settings).reason, 'removeOverlap always asks for review');
  assert.equal(decide('person', { glyphs: 500, ops: ['removeOverlap'], export: true }, settings).reason, null);
  assert.equal(stricter('direct', 'propose'), 'propose');
  assert.equal(stricter('refuse', 'propose'), 'refuse');
});

test('an edit to a value the caller has not been told of: the agent is refused, and only the mark makes it so', () => {
  const act = { glyphs: 1, ops: ['setWidth'] };
  assert.deepEqual(decide('agent', { ...act, unseen: true }, settings), { verdict: 'refuse', column: 'unseen', reason: 'the agent has not been told of a change to what this edit writes' });
  assert.equal(decide('agent', { ...act, unseen: false }, settings).verdict, 'direct');
  assert.equal(decide('person', { ...act, unseen: true }, settings).verdict, 'direct');
  assert.throws(() => decide('agent', { read: true, unseen: true }, settings), /a read changes nothing/);
});

test('decide fails closed: an act or a caller it cannot read is an error, never direct', () => {
  assert.throws(() => decide(/** @type {any} */ ('robot'), { glyphs: 1 }, settings), /decide: no caller kind "robot"; give one of person, agent, shell, mcp, web/);
  for (const name of ['constructor', '__proto__', 'toString']) assert.throws(() => decide(/** @type {any} */ (name), { glyphs: 1 }, settings), /no caller kind/);
  // A read takes nothing else, so a read that also exports is refused rather than let through.
  assert.throws(() => decide('web', { read: true, export: true }, settings), /a read changes nothing/);
  assert.throws(() => decide('agent', { read: true, glyphs: 500 }, settings), /a read changes nothing/);
  // An edit must say how many glyphs it changes.
  for (const glyphs of [undefined, NaN, -1, '3']) assert.throws(() => decide('agent', { glyphs: /** @type {any} */ (glyphs), ops: ['moveNodes'] }, settings), /decide: glyphs must be a number of 0 or more/);
  assert.throws(() => decide('agent', { glyphs: 1, pairs: NaN }, settings), /pairs must be a number/);
  assert.throws(() => decide('agent', { glyphs: 1 }, { ...settings, reviewThreshold: /** @type {any} */ ({}) }), /reviewThreshold.glyphs must be a number/);
  assert.throws(() => decide('agent', /** @type {any} */ (undefined), settings), /give the act/);
  assert.throws(() => decide('agent', { glyphs: 1 }, /** @type {any} */ (undefined)), /settings.agent/);
});

test('noLooser: a row is at least as strict as another only when it is in every column', () => {
  // Each caller with the callers whose "# by" mark may put its act under their row.
  const want = {
    person: ['person', 'agent', 'shell', 'mcp', 'web', 'ci'],
    agent: ['agent', 'mcp', 'web'],
    shell: ['person', 'agent', 'shell', 'mcp', 'web', 'ci'],
    mcp: ['mcp', 'web'],
    web: ['web'],
    ci: ['ci'],
  };
  for (const running of CALLER_KINDS) assert.deepEqual(CALLER_KINDS.filter((marked) => noLooser(marked, running)), want[running], running);
  // By the table, not by the list above: wherever a mark is allowed, no column of it is looser.
  const RANK = { direct: 0, propose: 1, refuse: 2 };
  for (const a of CALLER_KINDS) for (const b of CALLER_KINDS) {
    assert.equal(noLooser(a, b), Object.keys(POLICY[b]).every((c) => RANK[POLICY[a][c]] >= RANK[POLICY[b][c]]), `${a} ${b}`);
  }
  // A kind the table does not have is never at least as strict, either way round.
  assert.equal(noLooser(/** @type {any} */ ('root'), 'person'), false);
  assert.equal(noLooser('ci', /** @type {any} */ ('root')), false);
  assert.equal(noLooser(/** @type {any} */ ('constructor'), 'person'), false);
});
