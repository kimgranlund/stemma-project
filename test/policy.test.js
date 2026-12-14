// The caller policy table (src/core/policy.js): what each kind of caller gets for each kind of act.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, POLICY, CALLER_KINDS } from '../src/core/policy.js';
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
};

test('every caller gets what the approved table says, in every column', () => {
  const want = {
    person: ['direct', 'direct', 'direct', 'direct', 'direct'],
    agent: ['direct', 'direct', 'propose', 'propose', 'propose'],
    shell: ['direct', 'direct', 'direct', 'direct', 'direct'],
    mcp: ['direct', 'propose', 'propose', 'propose', 'propose'],
    web: ['direct', 'propose', 'propose', 'refuse', 'refuse'],
  };
  assert.deepEqual([...CALLER_KINDS], Object.keys(want));
  for (const caller of CALLER_KINDS) {
    const got = Object.entries(ACTS).map(([column, act]) => {
      const d = decide(caller, act, settings);
      assert.equal(d.column, column, `${caller} ${column}`);
      return d.verdict;
    });
    assert.deepEqual(got, want[caller], caller);
  }
  assert.ok(Object.isFrozen(POLICY) && Object.isFrozen(POLICY.agent));
});

test('the font\'s settings set where the columns split, and the strictest column wins', () => {
  // Exactly the threshold is still an ordinary edit; one more is large.
  assert.equal(decide('agent', { glyphs: 20 }, settings).verdict, 'direct');
  assert.deepEqual(decide('agent', { glyphs: 21 }, settings), { verdict: 'propose', column: 'large', reason: 'it changes 21 glyphs; more than 20 are reviewed first (reviewThreshold)' });
  assert.equal(decide('agent', { glyphs: 21 }, { ...settings, reviewThreshold: { glyphs: 50 } }).verdict, 'direct');
  assert.equal(decide('agent', { ops: ['removeOverlap'] }, { ...settings, alwaysPropose: [] }).verdict, 'direct');
  // A large edit that also runs a listed op: for the web, the listed op's refusal wins over propose.
  const both = decide('web', { glyphs: 30, ops: ['moveNodes', 'removeOverlap'] }, settings);
  assert.deepEqual([both.verdict, both.column], ['refuse', 'listed']);
  assert.match(both.reason ?? '', /removeOverlap is always reviewed first/);
  // A direct verdict carries no reason; an unknown caller is refused with the kinds to give.
  assert.equal(decide('person', { glyphs: 500, ops: ['removeOverlap'] }, settings).reason, null);
  assert.throws(() => decide(/** @type {any} */ ('robot'), { glyphs: 1 }, settings), /give one of person, agent, shell, mcp, web/);
});
