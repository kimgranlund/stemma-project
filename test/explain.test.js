// man and explain (src/agent/explain.js, readTools.js describe; docs/design/cli-ideas.md section 7).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('man is help is describe, with an op\'s former names and the words people use for it', async () => {
  const s = fresh();
  const m = await runCommand(s, 'man nudge');
  assert.equal(m.name, 'nudgeNodes', 'an old name opens the current page');
  assert.deepEqual(m.formerNames, ['nudge']);
  assert.deepEqual(await runCommand(s, 'man insertNode'), await runCommand(s, 'help insertNode'));
  assert.ok((await runCommand(s, 'man insertNode')).alsoCalled.includes('add point'));
  const c = await runCommand(s, 'man explain');
  assert.equal(c.command, 'explain');
  assert.ok(c.flags.includes('--on <value>'));
  const a = await runCommand(s, 'man apply');
  assert.match(a.takesSet, /last word/);
  assert.ok(a.flags.includes('--plan'));
});

test('explain shows an op on a copy, before and after, and leaves the font, history and handles alone', async () => {
  const s = fresh();
  const before = JSON.stringify(s.font);
  const r = await runCommand(s, 'explain insertNode segment=s7 at.arc=0.5 --on n');
  assert.equal(r.explain, 'insertNode');
  assert.match(r.text, /^1 glyph, 2 masters/);
  assert.ok(r.diff.glyphs[0].masters[0].added.length === 3, 'a node and its two handles');
  assert.match(r.before, /^<svg/);
  assert.notEqual(r.after, r.before);
  assert.equal(JSON.stringify(s.font), before);
  assert.equal(s.state.undoStack.length, 0);
  assert.equal(s.state.proposals.size, 0);
  const p = await runCommand(s, 'edit nudgeNodes ids=n2 dx=1 dy=0 --propose');
  assert.equal(p.proposal, '$p1', 'explain took no $p number in this session');
});

test('explain a treatment in another master, and a selector with its matches marked', async () => {
  const s = fresh();
  const t = await runCommand(s, 'explain inkTrap --depth 20 --on n --master Bold');
  assert.equal(t.master, 'Bold');
  assert.equal(s.state.master, s.font.masters[0].id, 'the master in view is unchanged');
  assert.ok(t.after.length > t.before.length, 'the trap is drawn in the after picture');
  const sel = await runCommand(s, "explain --selector 'corner[concave][sharp]' --on n");
  assert.deepEqual(sel.matches, ['n/Light/p1/n19']);
  assert.match(sel.svg, /<circle cx="120" cy="-440"/);
  assert.equal(s.state.sets.size, 0, 'the find ran in the copy, so no set is left here');
  await assert.rejects(runCommand(s, 'explain wobble --on n'), /wobble is neither an op nor a treatment/);
  await assert.rejects(runCommand(s, 'explain insertNode --on zz'), /no glyph zz/);
});
