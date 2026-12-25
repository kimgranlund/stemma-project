// Live cuts on the canvas (#83): pick a treatment target, change one param, see every master.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createView } from '../src/canvas/view.js';
import { hitTreatment } from '../src/canvas/hittest.js';
import { registry } from '../src/kernel/index.js';
import { findPoint } from '../src/core/model.js';
import { teeFont } from './helpers.js';

const tee = async () => {
  const s = createSession({ font: teeFont(), glyph: 'T' });
  const r = await s.tools.apply('inkTrap', ['nx4x8', 'nx2x8'], { shape: 'round', depth: 15, aperture: 20 });
  assert.equal(r.traps, 2);
  return s;
};
const tip = (s, mid, id) => findPoint(s.live(s.font.glyphs.T.layers[mid], mid).layer, id).point;
// How far a trap's tip went into the ink from the junction it was cut at.
const depthAt = (s, mid, id, x, y) => Math.round(Math.hypot(tip(s, mid, id).x - x, tip(s, mid, id).y - y) * 1000) / 1000;

test('cuts: the two inside joins of a T are junction targets in every master; the outer ends are not', () => {
  const s = createSession({ font: teeFont(), glyph: 'T' });
  for (const [m, xs] of [['Light', [230, 290]], ['Bold', [210, 350]]]) {
    const c = s.tools.cuts('T', { master: m });
    assert.deepEqual(c.targets.map((t) => t.target.junction).sort(), ['nx2x8', 'nx4x8']);
    assert.deepEqual(c.targets.map((t) => t.x).sort((a, b) => a - b), xs);
    assert.ok(c.targets.every((t) => t.eligible && !t.placed.length));
  }
});

test('picking the two junctions gives distinct, stable targets at any zoom and pan; a hit between them is ambiguous', async () => {
  const s = await tee();
  const layer = s.font.glyphs.T.layers['m-light'];
  const picks = [];
  for (const v of [createView(), createView({ zoom: 3, tx: -400, ty: 2500 }), createView({ zoom: 0.2, tx: 900, ty: 40 })]) {
    const r = v.units(8);
    const at = (x, y) => { const sp = v.toScreen(x, y); return v.toModel(sp.x + 2, sp.y - 2); };
    const left = hitTreatment(layer, at(230, 640), { r }), right = hitTreatment(layer, at(290, 640), { r });
    picks.push([left.hit.treatment, left.hit.target.junction, right.hit.treatment, right.hit.target.junction]);
  }
  assert.deepEqual(picks[0], ['t2', 'nx2x8', 't1', 'nx4x8']);
  assert.ok(picks.every((p) => JSON.stringify(p) === JSON.stringify(picks[0])));
  // The agent's pick at the same point names the same placement.
  assert.equal(s.tools.cuts('T', { at: { x: 291, y: 641 } }).pick.treatment, 't1');
  const amb = hitTreatment(layer, { x: 260, y: 640 }, { r: 40 });
  assert.equal(amb.ambiguous.length, 2);
  assert.equal(s.tools.cuts('T', { at: { x: 260, y: 640 }, r: 40 }).pick, undefined);
  assert.equal(hitTreatment(layer, { x: 20, y: 700 }, { r: 8 }), null); // an outer corner is not a target
});

test('a depth-only patch deepens one trap, keeps both round and every other override; clear restores inheritance', async () => {
  const s = await tee();
  const before2 = tip(s, 'm-light', 'nx2x8');
  const r = s.tools.tune(['t1'], { set: { depth: 30 } });
  assert.equal(r.applied, true);
  const ts = s.font.glyphs.T.layers['m-bold'].treatments;
  assert.deepEqual(ts.find((t) => t.id === 't1').params, { shape: 'round', depth: 30, aperture: 20 });
  assert.deepEqual(ts.find((t) => t.id === 't2').params, { shape: 'round', depth: 15, aperture: 20 });
  assert.deepEqual(r.placements[0].perMaster.Bold, { drawn: true, depth: 30, aperture: 20, stem: 110 });
  assert.deepEqual(r.affected.sort(), ['T/Bold', 'T/Light']);
  // Only t1's tip goes deeper, along the corner's bisector; both tips stay smooth (round), and t2's does not move.
  assert.equal(depthAt(s, 'm-light', 'nx4x8', 290, 640), 30);
  assert.equal(tip(s, 'm-light', 'nx4x8').nodeType, 'smooth');
  assert.deepEqual(tip(s, 'm-light', 'nx2x8'), before2);
  // Both rectangles stay editable sources with square outer ends.
  const src = s.font.glyphs.T.layers['m-light'];
  assert.equal(src.paths.length, 2);
  assert.ok(src.paths.every((p) => p.points.length === 4));
  // Clearing an override: that param follows the font default again, nothing else changes.
  const c = s.tools.tune(['t1'], { clear: ['aperture'] });
  assert.equal(c.applied, true);
  assert.deepEqual(c.placements[0].explicit, { shape: 'round', depth: 30 });
  assert.deepEqual(c.placements[0].inherited, { aperture: '0.35thinstem' });
});

test('several placements: the values they disagree on show as mixed', async () => {
  const s = await tee();
  s.tools.tune(['t1'], { set: { depth: 30 } });
  const r = s.tools.tune(['nx4x8', 'nx2x8'], { set: { bias: 0.2 }, preview: true });
  assert.equal(r.values.depth, 'mixed');
  assert.equal(r.values.shape, 'round');
  assert.equal(r.values.bias, 0.2);
  s.tools.commit(r.proposal, { reject: true });
});

test('a too-wide aperture in Bold is rejected with the master named, and Light is not changed either', async () => {
  const s = await tee();
  const before = s.font.glyphs.T;
  const undo = s.state.undoStack.length;
  const r = s.tools.tune(['t2'], { set: { aperture: { Light: 30, Bold: 400 } } });
  assert.equal(r.applied, false);
  assert.equal(r.rejected, true);
  assert.deepEqual(r.skippedMasters.map((k) => [k.id, k.master]), [['t2', 'Bold']]);
  assert.match(r.skippedMasters[0].reason, /aperture 400u is wider than the sides/);
  assert.equal(r.placements[0].perMaster.Light.drawn, true);
  assert.equal(s.font.glyphs.T, before);
  assert.equal(s.state.undoStack.length, undo);
});

test('preview is a proposal: reject leaves geometry and history; accept, undo and redo keep the overlapping sources', async () => {
  const s = await tee();
  const before = s.font.glyphs.T;
  const undo = s.state.undoStack.length;
  const p = s.tools.tune(['t1'], { set: { depth: 25 }, preview: true });
  assert.ok(p.proposal);
  assert.equal(s.font.glyphs.T, before);
  s.tools.commit(p.proposal, { reject: true });
  assert.equal(s.font.glyphs.T, before);
  assert.equal(s.state.undoStack.length, undo);
  const q = s.tools.tune(['t1'], { set: { depth: 25 }, preview: true });
  s.tools.commit(q.proposal);
  assert.equal(depthAt(s, 'm-bold', 'nx4x8', 350, 590), 25);
  s.tools.history('undo');
  assert.equal(depthAt(s, 'm-bold', 'nx4x8', 350, 590), 15);
  s.tools.history('redo');
  assert.equal(depthAt(s, 'm-bold', 'nx4x8', 350, 590), 25);
  for (const layer of Object.values(s.font.glyphs.T.layers)) assert.equal(layer.paths.length, 2);
});

test('a stale selection: a placement whose junction is gone is reported as invalidated, and nothing changes', async () => {
  const s = await tee();
  // Slide the bar off the stem's right side: the right junction disappears.
  const bar = s.font.glyphs.T.layers['m-light'].paths[1];
  s.tools.edit([{ op: 'moveNodes', args: { ids: bar.points.map((p) => p.id), dx: -300, dy: 0 } }], { why: 'Slide the bar', allMasters: true });
  const c = s.tools.cuts('T');
  assert.ok(c.targets.some((t) => t.placed.some((p) => p.id === 't1' && !p.drawn)));
  const before = s.font.glyphs.T;
  const r = s.tools.tune(['t1'], { set: { depth: 20 } });
  assert.equal(r.applied, false);
  assert.ok(r.skippedMasters.every((k) => k.id === 't1' && k.invalidated));
  assert.equal(s.font.glyphs.T, before);
});

test('setTreatmentParams merges and clears, and refuses a param both set and cleared', () => {
  const layer = teeFont().glyphs.T.layers['m-light'];
  layer.treatments = [{ id: 't1', type: 'inkTrap', target: { junction: 'nx4x8' }, params: { shape: 'round', depth: 15 } }];
  const a = registry.apply(layer, { op: 'setTreatmentParams', args: { id: 't1', set: { depth: 30 }, clear: ['shape'] } });
  assert.deepEqual(a.layer.treatments[0].params, { depth: 30 });
  assert.deepEqual(layer.treatments[0].params, { shape: 'round', depth: 15 });
  assert.throws(() => registry.apply(layer, { op: 'setTreatmentParams', args: { id: 't1', set: { depth: 3 }, clear: ['depth'] } }), /both set and cleared/);
  assert.throws(() => registry.apply(layer, { op: 'setTreatmentParams', args: { id: 't9', set: { depth: 3 } } }), /no treatment t9/);
});

test('CLI: cuts and tune', async () => {
  const s = await tee();
  const c = await runCommand(s, 'cuts T --master Bold --at 350,590');
  assert.equal(c.pick.treatment, 't1');
  const r = await runCommand(s, 'tune t1 --depth 22 --clear aperture -- Deeper right join');
  assert.equal(r.applied, true);
  assert.equal(r.undoLabel, 'Deeper right join');
  assert.deepEqual(s.font.glyphs.T.layers['m-light'].treatments[0].params, { shape: 'round', depth: 22 });
  await assert.rejects(async () => runCommand(s, 'tune t1 --dpth 3'), /no param dpth/);
});

test('the canvas mode: picking sets the pick and never the outline', async () => {
  const s = await tee();
  const before = s.font.glyphs.T;
  s.canvas.setCutMode(true);
  s.canvas.pickCut(hitTreatment(s.layer, { x: 290, y: 640 }, { r: 8 }));
  assert.equal(s.state.cutPick.hit.treatment, 't1');
  s.canvas.setCutMode(false);
  assert.equal(s.state.cutPick, null);
  assert.equal(s.font.glyphs.T, before);
});

test('find and apply read one selector alike: junctions are listed by find, and drawn corners an overlap covers are skipped by apply with a reason (#191)', async () => {
  const s = createSession({ font: teeFont(), glyph: 'T' });
  const sel = 'T / Light >> corner[concave][sharp]';
  const f = await s.tools.find(sel);
  assert.equal(f.count, 2, 'the T has no drawn inside corner; its two junctions are found');
  assert.equal(f.junctions, 2);
  assert.deepEqual(s.state.sets.get(f.handle).ids.sort(), ['T/Light/ink/nx2x8', 'T/Light/ink/nx4x8']);
  const viaSet = await s.tools.apply('inkTrap', f.handle, { depth: 15 });
  assert.equal(viaSet.traps, f.count, 'apply on the found set cuts what find found');
  s.tools.history('undo');
  const viaSelector = await s.tools.apply('inkTrap', sel, { depth: 15 });
  assert.equal(viaSelector.traps, f.count, 'apply on the same selector cuts the same corners');
  // A drawn path with no overlap: no ink pass is needed and nothing is listed as a junction.
  const plain = await s.tools.find('T / Light >> corner[convex]');
  assert.equal(plain.junctions, undefined);

  // An L whose inside corner (n5, at 50,50) a square covers: find lists the drawn corner, apply says why it skips it.
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'Lsq' } }]);
  s.tools.edit([
    { op: 'addPath', glyph: 'Lsq', args: { points: [[0, 0], [200, 0], [200, 50], [50, 50], [50, 300], [0, 300]], closed: true }, allMasters: true },
    { op: 'addPath', glyph: 'Lsq', args: { points: [[30, 30], [80, 30], [80, 80], [30, 80]], closed: true }, allMasters: true },
  ]);
  const hidden = await s.tools.find('Lsq / Light >> corner[concave][sharp]');
  const r = await s.tools.apply('inkTrap', 'Lsq / Light >> corner[concave][sharp]', { depth: 10 });
  assert.equal(r.traps + r.skippedCount, hidden.count, `found ${hidden.count}: ${r.traps} cut, ${r.skippedCount} skipped`);
  assert.ok(r.skipped.some((k) => /inside where paths overlap/.test(k.reason)), JSON.stringify(r.skipped));
});

test('select, edit, inspect and measure on a found set take drawn points only; junctions go to apply (#191 review)', async () => {
  const s = createSession({ font: teeFont(), glyph: 'T' });
  const concave = await runCommand(s, 'select corner[concave]');
  assert.equal(concave.selected, 0, 'the T has no drawn inside corner');
  assert.equal(concave.junctionsNotSelected, 2);
  assert.deepEqual([...s.state.selection], []);
  const all = await runCommand(s, 'select corner');
  assert.equal(all.selected, 8);
  assert.ok([...s.state.selection].every((id) => !id.startsWith('nx')), 'no junction id in the selection');
  const moved = s.tools.edit([{ op: 'moveNodes', args: { ids: [...s.state.selection], dx: 0, dy: 5 } }]);
  assert.equal(moved.applied, true, 'the selection select made is all movable points');
  // A found set with junctions and drawn corners: inspect and measure skip the junctions.
  const f = await s.tools.find('T / Light >> corner');
  assert.equal(f.count, 10);
  const ins = s.tools.inspect(f.handle);
  assert.equal(ins.count, 8);
  assert.ok(ins.items.every((it) => !/\/nx/.test(it.address)));
  assert.deepEqual(Object.keys(s.tools.measure('turnAngle', f.handle).perMaster.Light).length, 8);
});
