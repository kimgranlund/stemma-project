import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { parseApply, runCommand } from '../src/agent/cli.js';
import { checkCompatibility } from '../src/core/checks.js';
import { findPoint, makeLayer } from '../src/core/model.js';
import { measureLayer } from '../src/measure/index.js';
import { registry } from '../src/ops/index.js';
import { inkTrap, resolveLength } from '../src/treatments/inkTrap.js';
import { liveLayer, bakeLayer, treatmentEnv } from '../src/treatments/index.js';
import { overlapFont } from './helpers.js';

const fresh = (glyph = 'v') => createSession({ font: createSampleFont(), glyph });
const SHARP = 'all / all >> corner[concave][sharp]';

test('lengths: units, stems, em and per master', () => {
  assert.equal(resolveLength(30), 30);
  assert.equal(resolveLength('30u'), 30);
  assert.equal(resolveLength('0.5stem', { stem: 40 }), 20);
  assert.equal(resolveLength('4%em', { unitsPerEm: 1000 }), 40);
  assert.equal(resolveLength({ Light: 10, Bold: '0.5stem' }, { stem: 100, master: { id: 'm-bold', name: 'Bold' } }), 50);
  assert.throws(() => resolveLength('deep'), /not a length/);
});

test('plan: inside corners only, with a reason for everything skipped', () => {
  const layer = createSampleFont().glyphs.v.layers['m-light'];
  const ok = inkTrap.plan(layer, 'n6', { depth: '0.5stem', aperture: '0.35stem' }, {});
  assert.equal(ok.ok, true);
  assert.ok(ok.stem > 35 && ok.stem < 45, `stem ${ok.stem}`);
  assert.match(inkTrap.plan(layer, 'n2', { depth: 10, aperture: 10 }).reason, /outside corner; ink traps go on inside corners/);
  assert.match(inkTrap.plan(layer, 'n6', { depth: 60, aperture: 10 }).reason, /would cut through the stroke \(stem \d+(\.\d)?u, depth 60u, crotch \d+(\.\d)?u\)/);
  assert.match(inkTrap.plan(layer, 'n6', { depth: 10, aperture: 10, minTurn: 170 }).reason, /less than 170°/);
  assert.match(inkTrap.plan(layer, 'n6', { depth: 10, aperture: 2000 }).reason, /wider than the sides/);
});

test('a notch: two new nodes, the corner id moves to the tip, straight into the ink', () => {
  const layer = createSampleFont().glyphs.v.layers['m-light'];
  const env = treatmentEnv(createSampleFont(), 'm-light');
  const r = liveLayer({ ...layer, treatments: [{ id: 't1', type: 'inkTrap', target: { node: 'n6' }, params: { depth: 20, aperture: 16 } }] }, env);
  assert.deepEqual(r.skipped, []);
  const before = layer.paths[0].points.filter((p) => p.kind === 'node').length;
  const after = r.layer.paths[0].points.filter((p) => p.kind === 'node').length;
  assert.equal(after, before + 2);
  const tip = findPoint(r.layer, 'n6').point;
  // The v's crotch is at (250, 50); its bisector points straight down into the ink.
  assert.ok(Math.abs(tip.x - 250) < 1e-6 && Math.abs(tip.y - 30) < 1e-6, `tip at ${tip.x}, ${tip.y}`);
  const [a, b] = r.applied[0].added.map((id) => findPoint(r.layer, id).point);
  assert.ok(Math.abs(Math.hypot(a.x - 250, a.y - 50) - 8) < 1e-6);
  assert.ok(Math.abs(Math.hypot(b.x - 250, b.y - 50) - 8) < 1e-6);
  assert.equal(r.layer.treatments, undefined);
});

test('round and slot shapes', () => {
  const layer = createSampleFont().glyphs.n.layers['m-bold'];
  for (const [shape, nodes, handles] of [['round', 2, 4], ['slot', 3, 0]]) {
    const r = liveLayer({ ...layer, treatments: [{ id: 't1', type: 'inkTrap', target: { node: 'n19' }, params: { depth: 40, aperture: 30, shape } }] }, {});
    assert.deepEqual(r.skipped, []);
    const count = (l, k) => l.paths[0].points.filter((p) => p.kind === k).length;
    assert.equal(count(r.layer, 'node') - count(layer, 'node'), nodes, shape);
    assert.equal(count(r.layer, 'handle') - count(layer, 'handle'), handles, shape);
  }
});

test('apply defaults to sharp inside corners, is live and one undo step', async () => {
  const s = fresh('v');
  const before = s.font.glyphs.v;
  const r = await s.tools.apply('ink-bleed wells', undefined, { depth: '0.5stem' });
  assert.equal(r.treatment, 'inkTrap');
  assert.equal(r.applied, true);
  assert.equal(r.traps, 1);
  assert.equal(r.why, 'Ink traps at 0.5 stem deep on 1 inside corner');
  assert.deepEqual(r.fromFontDefaults, ['aperture', 'shape']);
  // The source outline is untouched; the trap is data on every master's layer.
  for (const mid of ['m-light', 'm-bold']) {
    const layer = s.font.glyphs.v.layers[mid];
    assert.deepEqual(layer.paths, before.layers[mid].paths);
    assert.deepEqual(layer.treatments, [{ id: 't1', type: 'inkTrap', target: { node: 'n6' }, params: { depth: '0.5stem' } }]);
  }
  assert.equal(s.live().applied.length, 1);
  assert.equal(s.tools.history('undo').undo, r.why);
  assert.equal(s.font.glyphs.v, before);
});

test('live: the trap follows the corner when the outline is edited', async () => {
  const s = fresh('v');
  await s.tools.apply('inkTrap', ['n6'], { depth: 15, aperture: 12 });
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n6'], dx: 0, dy: 40 } }], { why: 'Raise the crotch' });
  const tip = findPoint(s.live().layer, 'n6').point;
  assert.ok(Math.abs(tip.x - 250) < 1e-6 && Math.abs(tip.y - 75) < 1e-6, `tip at ${tip.x}, ${tip.y}`);
});

test('defaults are per font, and a request overrides them', async () => {
  const font = createSampleFont();
  font.settings.font.treatments = { inkTrap: { depth: 12, aperture: 10 } };
  const s = createSession({ font, glyph: 'v' });
  const r = await s.tools.apply('inkTrap', ['n6']);
  assert.deepEqual(r.params, { depth: 12, aperture: 10, shape: 'notch' });
  assert.equal(s.live().applied[0].depth, 12);
  await s.tools.apply('inkTrap', ['n6'], { depth: 18 });
  assert.equal(s.live().applied[0].depth, 18);
  assert.equal(s.live().applied[0].aperture, 10);
  assert.deepEqual(s.font.glyphs.v.layers['m-light'].treatments.map((t) => t.id), ['t1']);
});

test('targets that fail in any master are skipped for every master, with the master named', async () => {
  const s = fresh('v');
  const r = await s.tools.apply('inkTrap', ['n6'], { depth: { Light: 10, Bold: 400 } });
  assert.equal(r.traps, 0);
  assert.equal(r.applied, false);
  assert.match(r.skipped[0].reason, /^Bold: trap would cut through the stroke/);
  assert.equal(s.font.glyphs.v.layers['m-light'].treatments, undefined);
});

test('an outside corner in the target set is skipped, not notched', async () => {
  const s = fresh('v');
  const r = await s.tools.apply('inkTrap', ['n2', 'n6'], { depth: 10 });
  assert.equal(r.traps, 1);
  assert.match(r.skipped[0].reason, /outside corner/);
});

test('bake turns traps into nodes in every master, compatibly', async () => {
  const s = fresh('n');
  const r = await s.tools.apply('inkTrap', SHARP, { depth: '0.4stem' }, { mode: 'bake' });
  assert.equal(r.applied, true);
  for (const g of ['n', 'v']) {
    const glyph = s.font.glyphs[g];
    assert.deepEqual(checkCompatibility(glyph.layers), [], g);
    for (const layer of Object.values(glyph.layers)) assert.equal(layer.treatments, undefined);
  }
  assert.equal(s.font.glyphs.v.layers['m-bold'].paths[0].points.length, 7 + 2);
  // Baked coordinates are on the font's rounding grid.
  for (const p of s.font.glyphs.v.layers['m-bold'].paths[0].points) assert.equal(p.x, Math.round(p.x));
});

test('junctions of overlapping strokes get traps through the ink outline', async () => {
  const s = createSession({ font: overlapFont(), glyph: 'h' });
  const r = await s.tools.apply('inkTrap', SHARP, { depth: '0.4stem' });
  assert.equal(r.traps, 1);
  assert.deepEqual(s.font.glyphs.h.layers['m-bold'].treatments[0].target, { junction: 'nx4x7' });
  const live = s.live();
  assert.equal(live.inked, true);
  assert.equal(live.layer.paths.length, 1); // drawn overlap-free
  assert.equal(s.font.glyphs.h.layers['m-bold'].paths.length, 2); // source keeps its overlap
  assert.deepEqual(s.tools.check().filter((w) => w.code === 'treatmentSkipped'), []);
});

test('baking a junction trap removes overlap, so it is proposed first', async () => {
  const s = createSession({ font: overlapFont(), glyph: 'h' });
  const before = s.font.glyphs.h;
  const r = await s.tools.apply('inkTrap', SHARP, { depth: '0.4stem' }, { mode: 'bake' });
  assert.ok(r.proposal);
  assert.match(r.reason, /removes overlap/);
  assert.equal(s.font.glyphs.h, before);
  s.tools.commit(r.proposal);
  const h = s.font.glyphs.h;
  for (const layer of Object.values(h.layers)) {
    assert.equal(layer.paths.length, 1);
    assert.equal(layer.treatments, undefined);
  }
  assert.deepEqual(checkCompatibility(h.layers), []);
});

test('removeOverlap is an operation that always asks for review', () => {
  const s = createSession({ font: overlapFont(), glyph: 'h' });
  const r = s.tools.edit([{ op: 'removeOverlap', args: {} }], { why: 'Remove overlap' });
  assert.match(r.reason, /removeOverlap always asks for review/);
  const c = s.tools.commit(r.proposal);
  assert.deepEqual(c.accepted, ['h']);
  assert.equal(s.font.glyphs.h.layers['m-light'].paths.length, 1);
  const ids = s.font.glyphs.h.layers['m-light'].paths[0].points.filter((p) => p.kind === 'node').map((p) => p.id);
  assert.ok(ids.includes('nx4x7') && ids.includes('nx11x4'));
});

test('check reports a live trap that can no longer be drawn', async () => {
  const s = fresh('v');
  await s.tools.apply('inkTrap', ['n6'], { depth: 20 });
  // Flatten the crotch until it is no longer an inside corner.
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n6'], dx: 0, dy: 450 } }], { why: 'Flatten', allMasters: true });
  const w = s.tools.check().filter((x) => x.code === 'treatmentSkipped');
  assert.equal(w.length, 2);
  assert.match(w[0].message, /t1 at n6 is not drawn/);
});

test('attach, detach and bake are registered operations with undo', () => {
  const layer = createSampleFont().glyphs.v.layers['m-light'];
  const a = registry.apply(layer, { op: 'attachTreatment', args: { type: 'inkTrap', target: { node: 'n6' }, params: { depth: 10 } } });
  assert.equal(a.info.id, 't1');
  assert.equal(layer.treatments, undefined);
  const d = registry.apply(a.layer, { op: 'detachTreatment', args: { ids: ['t1'] } });
  assert.equal(d.layer.treatments, undefined);
  const b = registry.apply(a.layer, { op: 'bakeTreatments', args: { env: { unitsPerEm: 1000, defaults: { inkTrap: { aperture: 12 } } } } });
  assert.deepEqual(b.info.baked, ['t1']);
  assert.equal(b.layer.paths[0].points.length, 9);
  assert.throws(() => registry.apply(layer, { op: 'attachTreatment', args: { type: 'roundCorner', target: { node: 'n6' } } }), /attachTreatment/);
});

test('bakeLayer leaves the treatments it did not bake attached', () => {
  const layer = { ...makeLayer('v', 'm', 500, [{ closed: true, points: [[228, 0], [272, 0], [500, 500], [456, 500], [250, 50], [44, 500], [0, 500]] }]) };
  layer.treatments = [{ id: 't1', type: 'inkTrap', target: { node: 'n6' }, params: { depth: 10, aperture: 8 } }, { id: 't2', type: 'inkTrap', target: { node: 'n2' }, params: { depth: 5, aperture: 5 } }];
  const r = bakeLayer(layer, {}, ['t1']);
  assert.deepEqual(r.layer.treatments.map((t) => t.id), ['t2']);
  assert.equal(measureLayer(r.layer).nodes.size, 9);
});

test('CLI: apply with flags, key=value params and a quoted selector', async () => {
  assert.deepEqual(parseApply("inkTrap $c1 --depth 0.5stem --shape round --bake"), ['inkTrap', '$c1', { depth: '0.5stem', shape: 'round' }, { mode: 'bake' }]);
  assert.deepEqual(parseApply("inkTrap 'all / all >> corner[concave][sharp]' depth=30 --propose"), ['inkTrap', 'all / all >> corner[concave][sharp]', { depth: 30 }, { propose: true }]);
  const s = fresh('v');
  const r = await runCommand(s, "apply 'ink traps' --depth 12 --aperture 10");
  assert.equal(r.traps, 1);
  const d = await runCommand(s, 'help inkTrap');
  assert.deepEqual(d.defaults, { depth: '0.6stem', aperture: '0.35stem', shape: 'notch' });
  await assert.rejects(() => runCommand(s, 'apply roundCorner'), /round corner \(roundCorner\) is not built yet/);
  await assert.rejects(() => s.tools.apply('inkTrap', ['n6'], { depht: 3 }), /depht/);
});

// #59: a live treatment whose junction disappears is kept, reported, and never baked or exported silently.
async function lostTrap() {
  const s = createSession({ font: overlapFont() });
  await s.tools.apply('inkTrap', SHARP, { depth: '0.4stem' });
  const path = s.font.glyphs.h.layers['m-light'].paths[1];
  const nodes = path.points.filter((q) => q.kind === 'node').map((q) => q.id);
  const healthy = s.font;
  s.tools.edit([{ op: 'moveNodes', glyph: 'h', args: { ids: nodes, dx: 600, dy: 0 }, allMasters: true }], { why: 'Move the stroke away' });
  return { s, healthy };
}

test('a skipped junction treatment stays attached when baked, and the bake is refused with no change', async () => {
  const { s } = await lostTrap();
  const layer = s.font.glyphs.h.layers['m-light'];
  const r = bakeLayer(layer, treatmentEnv(s.font, 'm-light'));
  assert.equal(r.skipped[0].id, 't1');
  assert.ok(r.layer.treatments?.some((t) => t.id === 't1'), 'bakeLayer keeps the skipped treatment');
  const before = { font: s.font, rev: s.font.rev, undo: s.tools.history().undo };
  assert.throws(() => s.tools.edit([{ op: 'bakeTreatments', glyph: 'h', args: {} }], { why: 'Bake' }), /cannot bake t1 at nx\w+ .*detachTreatment ids=t1/);
  assert.deepEqual({ font: s.font, rev: s.font.rev, undo: s.tools.history().undo }, before, 'source, revision and history unchanged');
});

test('undoing the move brings the same cut back, and a healthy bake still merges and undoes in one step', async () => {
  const { s, healthy } = await lostTrap();
  s.tools.history('undo');
  assert.equal(s.font.glyphs.h, healthy.glyphs.h);
  const live = liveLayer(s.font.glyphs.h.layers['m-light'], treatmentEnv(s.font, 'm-light'));
  assert.deepEqual(live.skipped, []);
  assert.ok(live.applied.some((a) => a.id === 't1'), 't1 renders again without being recreated');
  s.tools.edit([{ op: 'bakeTreatments', glyph: 'h', args: {} }], { why: 'Bake' });
  assert.equal(s.font.glyphs.h.layers['m-light'].treatments, undefined);
  s.tools.history('undo');
  assert.equal(s.font.glyphs.h, healthy.glyphs.h);
});

test('static and variable export refuse a skipped treatment unless the omission is explicit', async () => {
  const { compileFonts } = await import('../src/export/compile.js');
  const { compileVariable } = await import('../src/export/variable.js');
  const { s } = await lostTrap();
  const r = await compileFonts(s.font, { format: 'otf' });
  assert.equal(r.fonts.length, 0);
  assert.equal(r.failed.length, 2);
  for (const f of r.failed) assert.match(f.reason, /live treatment cannot be drawn because the target is gone: h t1 at nx\w+ in (Light|Bold).*--omit-skipped/);
  await assert.rejects(compileVariable(s.font), /export variable: 2 live treatments cannot be drawn/);
  const o = await compileFonts(s.font, { format: 'otf', omitSkipped: true });
  assert.equal(o.fonts.length, 2);
  assert.ok(o.notes.some((n) => /Omitted live treatment .*h t1 at nx\w+ in Light/.test(n)));
  const v = await compileVariable(s.font, { omitSkipped: true });
  assert.ok(v.notes.some((n) => /Omitted live treatment .*in Bold/.test(n)));
  assert.ok(s.font.glyphs.h.layers['m-light'].treatments.some((t) => t.id === 't1'), 'the project keeps it');
});
