import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, parseArgs } from '../src/agent/cli.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('edit returns a proposal and changes nothing until commit', () => {
  const s = fresh();
  const before = s.font.glyphs.n;
  const p = s.tools.edit([{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], { why: 'Add a point in the middle of the shoulder' });
  assert.equal(s.font.glyphs.n, before);
  const c = s.tools.commit(p.proposal);
  assert.deepEqual(c.accepted, ['n']);
  assert.equal(s.font.glyphs.n.layers['m-bold'].paths[0].points.length, 23);
  assert.deepEqual(s.tools.history().undo, ['Add a point in the middle of the shoulder']);
  s.tools.history('undo');
  assert.equal(s.font.glyphs.n, before);
});

test('a proposal across glyphs is one undo step; partial accept works', () => {
  const s = fresh();
  const p = s.tools.edit([
    { op: 'nudge', args: { ids: ['n/Light/p1/n2'], dx: 5, dy: 0 } },
    { op: 'nudge', args: { ids: ['v/Light/p1/n2'], dx: 5, dy: 0 } },
  ], { why: 'Nudge both' });
  assert.deepEqual(p.glyphs, ['n', 'v']);
  const c = s.tools.commit(p.proposal, { exceptGlyphs: ['v'] });
  assert.deepEqual(c.accepted, ['n']);
  assert.equal(s.font.glyphs.v.layers['m-light'].paths[0].points[0].x, 228);
});

test('a proposal rebases by stable id when the glyph changed meanwhile', () => {
  const s = fresh();
  const p = s.tools.edit([{ op: 'nudge', args: { ids: ['n2'], dx: 0, dy: 10 } }]);
  s.canvas.commitSteps([{ op: 'nudge', args: { ids: ['n3'], dx: 7, dy: 0 } }], 'Nudge');
  const c = s.tools.commit(p.proposal);
  assert.deepEqual(c.accepted, ['n']);
  const pts = s.font.glyphs.n.layers['m-light'].paths[0].points;
  assert.equal(pts.find((x) => x.id === 'n2').y, 10);
  assert.equal(pts.find((x) => x.id === 'n3').x, 127);
});

test('canvas gestures and agent edits log the same step shape', () => {
  const s = fresh();
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n4'], dx: 1, dy: 0 } }], 'Move');
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n4'], dx: 1, dy: 0 } }]);
  const [g, a] = s.state.log;
  assert.deepEqual(g.steps, a.steps);
});

test('the CLI spells every tool', async () => {
  const s = fresh();
  const f = await runCommand(s, 'find all / all >> corner[concave][turnAngle>=80]');
  assert.equal(f.count, 4);
  const i = await runCommand(s, `inspect ${f.handle}`);
  assert.equal(i.items[0].side, 'concave');
  const e = await runCommand(s, 'edit insertNode segment=s7 at.arc=0.5 -- Middle of the shoulder');
  assert.equal(e.why, 'Middle of the shoulder');
  assert.deepEqual((await runCommand(s, 'accept')).accepted, ['n']);
  assert.equal((await runCommand(s, 'undo')).undo, 'Middle of the shoulder');
  const sel = await runCommand(s, 'select corner[convex]');
  assert.equal(sel.selected, 6);
  await runCommand(s, 'edit nudge dx=1 dy=0');
  assert.ok((await runCommand(s, 'reject')).rejected);
  assert.equal((await runCommand(s, 'define light trap')).id, 'inkTrap');
  assert.equal((await runCommand(s, 'help moveHandle')).name, 'moveHandle');
  await assert.rejects(runCommand(s, 'apply inkTrap $c1'), /not implemented in this prototype yet/);
  assert.match((await runCommand(s, 'render')).svg, /^<svg/);
});

test('parseArgs builds nested and list arguments from key=value', () => {
  assert.deepEqual(parseArgs('insertNode', ['segment=s7', 'at.arc=0.5']), { segment: 's7', at: { arc: 0.5 } });
  assert.deepEqual(parseArgs('setNodeType', ['ids=n2,n3', 'type=smooth']), { ids: ['n2', 'n3'], type: 'smooth' });
});
