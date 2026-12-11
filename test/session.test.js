import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, parseArgs } from '../src/agent/cli.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('edit with propose returns a proposal and changes nothing until commit', () => {
  const s = fresh();
  const before = s.font.glyphs.n;
  const p = s.tools.edit([{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], { why: 'Add a point in the middle of the shoulder', propose: true });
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
  ], { why: 'Nudge both', propose: true });
  assert.deepEqual(p.glyphs, ['n', 'v']);
  const c = s.tools.commit(p.proposal, { exceptGlyphs: ['v'] });
  assert.deepEqual(c.accepted, ['n']);
  assert.equal(s.font.glyphs.v.layers['m-light'].paths[0].points[0].x, 228);
});

test('a proposal rebases by stable id when the glyph changed meanwhile', () => {
  const s = fresh();
  const p = s.tools.edit([{ op: 'nudge', args: { ids: ['n2'], dx: 0, dy: 10 } }], { propose: true });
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
  assert.equal(e.applied, true);
  assert.deepEqual(e.glyphs, ['n']);
  assert.equal((await runCommand(s, 'undo')).undo, 'Middle of the shoulder');
  const sel = await runCommand(s, 'select corner[convex]');
  assert.equal(sel.selected, 6);
  assert.ok((await runCommand(s, 'edit nudge dx=1 dy=0 --propose')).proposal);
  assert.ok((await runCommand(s, 'reject')).rejected);
  assert.ok((await runCommand(s, 'propose nudge dx=1 dy=0')).proposal);
  assert.ok((await runCommand(s, 'accept')).accepted);
  assert.equal((await runCommand(s, 'masters all')).allMasters, true);
  assert.equal((await runCommand(s, 'define light trap')).id, 'inkTrap');
  assert.equal((await runCommand(s, 'help moveHandle')).name, 'moveHandle');
  assert.equal((await runCommand(s, 'apply inkTrap $c1')).treatment, 'inkTrap');
  await assert.rejects(runCommand(s, 'apply roundCorner $c1'), /is not built yet/);
  assert.match((await runCommand(s, 'render')).svg, /^<svg/);
});

test('parseArgs builds nested and list arguments from key=value', () => {
  assert.deepEqual(parseArgs('insertNode', ['segment=s7', 'at.arc=0.5']), { segment: 's7', at: { arc: 0.5 } });
  assert.deepEqual(parseArgs('setNodeType', ['ids=n2,n3', 'type=smooth']), { ids: ['n2', 'n3'], type: 'smooth' });
});

test('an agent edit applies directly as one undo step', () => {
  const s = fresh();
  const before = s.font.glyphs.n;
  const r = s.tools.edit([{ op: 'nudge', args: { ids: ['n2'], dx: 3, dy: 0 } }], { why: 'Nudge the corner' });
  assert.equal(r.applied, true);
  assert.notEqual(s.font.glyphs.n, before);
  assert.equal(s.state.proposals.size, 0);
  assert.deepEqual(s.tools.history().undo, ['Nudge the corner']);
  s.tools.history('undo');
  assert.equal(s.font.glyphs.n, before);
});

test('an edit over more glyphs than the review threshold becomes a proposal', () => {
  const font = createSampleFont();
  font.settings.agent.reviewThreshold = { glyphs: 2 };
  const s = createSession({ font, glyph: 'n' });
  const steps = ['n', 'o', 'v'].map((g) => ({ op: 'nudge', args: { ids: [`${g}/Light/p1/n2`], dx: 1, dy: 0 } }));
  const r = s.tools.edit(steps, { why: 'Nudge three glyphs' });
  assert.ok(r.proposal);
  assert.match(r.reason, /3 glyphs, more than 2/);
  assert.equal(s.tools.history().undo.length, 0);
  assert.deepEqual(s.tools.commit(r.proposal).accepted, ['n', 'o', 'v']);
});

test('committed coordinates are rounded when rounding is on, and kept when off', () => {
  const s = fresh();
  s.tools.edit([{ op: 'nudge', args: { ids: ['n2'], dx: 0.4, dy: 2.6 } }]);
  const p = s.font.glyphs.n.layers['m-light'].paths[0].points.find((x) => x.id === 'n2');
  assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
  assert.equal(p.y, 3);
  const font = createSampleFont();
  font.settings.font.rounding.enabled = false;
  const t = createSession({ font, glyph: 'n' });
  t.tools.edit([{ op: 'nudge', args: { ids: ['n2'], dx: 0, dy: 2.6 } }]);
  assert.equal(t.font.glyphs.n.layers['m-light'].paths[0].points.find((x) => x.id === 'n2').y, 2.6);
});

test('rounding leaves layers the edit did not touch alone', () => {
  const s = fresh();
  const bold = s.font.glyphs.n.layers['m-bold'];
  s.canvas.commitSteps([{ op: 'nudge', args: { ids: ['n2'], dx: 1, dy: 0 } }], 'Nudge');
  assert.equal(s.font.glyphs.n.layers['m-bold'], bold);
});

test('the opt-in all-masters mode moves a node in every master', () => {
  const s = fresh();
  const x0 = (mid) => s.font.glyphs.n.layers[mid].paths[0].points.find((p) => p.id === 'n2').x;
  const light = x0('m-light'), bold = x0('m-bold');
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], 'Move');
  assert.equal(x0('m-light'), light + 5);
  assert.equal(x0('m-bold'), bold);
  s.canvas.setAllMasters(true);
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], 'Move');
  assert.equal(x0('m-light'), light + 10);
  assert.equal(x0('m-bold'), bold + 5);
  assert.equal(s.tools.history().undo.at(-1), 'Move (all masters)');
});

test('operations listed in alwaysPropose become proposals at any size', () => {
  const font = createSampleFont();
  font.settings.agent.alwaysPropose = ['deleteNodes'];
  const s = createSession({ font, glyph: 'o' });
  const r = s.tools.edit([{ op: 'deleteNodes', args: { ids: ['n5'] } }]);
  assert.ok(r.proposal);
  assert.match(r.reason, /deleteNodes always asks for review/);
});

test('rounding snaps to the font grid', () => {
  const font = createSampleFont();
  font.settings.font.rounding.grid = 10;
  const s = createSession({ font, glyph: 'n' });
  s.tools.edit([{ op: 'nudge', args: { ids: ['n2'], dx: 4, dy: 0 } }]);
  assert.equal(s.font.glyphs.n.layers['m-light'].paths[0].points.find((p) => p.id === 'n2').x, 80);
});
