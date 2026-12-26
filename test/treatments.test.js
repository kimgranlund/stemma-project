import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { parseApply, runCommand } from '../src/agent/cli.js';
import { checkCompatibility } from '../src/core/checks.js';
import { findPoint, makeLayer, layerBounds, flattenPath } from '../src/core/model.js';
import { polygonArea, lineNearest, pointInPolygon as pointInPolygonOf, segmentsCross } from '../src/core/geometry.js';
import { strandOutline, trimmed } from '../src/treatments/flowLines.js';
import { wallsBeside } from '../src/treatments/inlineThrough.js';
import { fillLines, distanceToEdges, selfCrosses } from '../src/treatments/fillLines.js';
import { inline, nearestEdge, wallCheck, betweenMasters, withoutStrays } from '../src/treatments/inline.js';
import { skeletonOf, joinedSkeleton, tooLarge } from '../src/treatments/skeleton.js';
import { measureLayer } from '../src/measure/index.js';
import { registry } from '../src/kernel/index.js';
import { inkTrap, resolveLength } from '../src/treatments/inkTrap.js';
import { liveLayer, bakeLayer, treatmentEnv, targetId, treatments } from '../src/treatments/index.js';
import { overlapFont } from './helpers.js';
import { treatmentTargets, pickTarget } from '../src/treatments/targets.js';
import { inkOutline } from '../src/pathops/index.js';

const inkOutlineOf = (layer) => inkOutline(layer).layer;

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

test('baking a junction trap removes overlap, so the agent\'s bake is proposed first and the person\'s applies', async () => {
  const p = createSession({ font: overlapFont(), glyph: 'h' });
  const direct = await p.tools.apply('inkTrap', SHARP, { depth: '0.4stem' }, { mode: 'bake' });
  assert.equal(direct.applied, true, 'the caller policy lets the person remove overlap');
  for (const layer of Object.values(p.font.glyphs.h.layers)) assert.equal(layer.paths.length, 1);
  const s = createSession({ font: overlapFont(), glyph: 'h' });
  const before = s.font.glyphs.h;
  const r = await s.asAgent(() => s.tools.apply('inkTrap', SHARP, { depth: '0.4stem' }, { mode: 'bake' }));
  assert.ok(r.proposal);
  assert.match(r.reason, /removeOverlap always asks for review/);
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
  const r = s.asAgent(() => s.tools.edit([{ op: 'removeOverlap', args: {} }], { why: 'Remove overlap' }));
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
  assert.throws(() => registry.apply(layer, { op: 'attachTreatment', args: { type: 'offset', target: { node: 'n6' } } }), /attachTreatment/);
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
  assert.deepEqual(d.defaults, { depth: '0.6thinstem', aperture: '0.35thinstem', shape: 'notch' });
  await assert.rejects(() => runCommand(s, 'apply offset'), /offset \(offset\) is not built yet/);
  await assert.rejects(() => s.tools.apply('inkTrap', ['n6'], { depht: 3 }), /depht/);
});

test('check names a trap whose drawn outlines do not pair between the masters, just where a variable font refuses the glyph', async () => {
  const { compileVariable } = await import('../src/export/variable.js');
  // A bar and a stem across it. The stem's left side is a line down to turn, then a curve: it crosses the bar's foot (y 0) on the
  // line where turn is below 0, and on the curve where it is above. The trap sits where it crosses the bar's top (y 300).
  const node = (/** @type {string} */ id, /** @type {number} */ x, /** @type {number} */ y) => ({ id, kind: 'node', nodeType: 'corner', x, y }), handle = (/** @type {string} */ id, /** @type {number} */ x, /** @type {number} */ y) => ({ id, kind: 'handle', x, y });
  const layer = (/** @type {string} */ mid, /** @type {number} */ turn) => ({ glyph: 'n', masterId: mid, width: 600, seq: 11, paths: [
    { id: 'p1', closed: true, points: [node('n1', 0, 0), node('n2', 260, 0), node('n3', 260, 300), node('n4', 0, 300)] },
    { id: 'p2', closed: true, points: [node('n5', 200, 500), node('n6', 200, turn), handle('h7', 200, turn - 50), handle('h8', 210, -150), node('n9', 230, -200), node('n10', 400, -200), node('n11', 400, 500)] },
  ] });
  const read = async (/** @type {number} */ boldTurn, /** @type {(bold: any) => void} */ change = () => {}) => {
    const font = /** @type {any} */ (createSampleFont());
    font.glyphs.n.layers = { 'm-light': layer('m-light', -20), 'm-bold': layer('m-bold', boldTurn) };
    change(font.glyphs.n.layers['m-bold']);
    const s = createSession({ font, glyph: 'n' });
    s.tools.edit([{ op: 'attachTreatment', args: { type: 'inkTrap', target: { junction: 'nx4x6' }, params: { depth: 20, aperture: 16 } } }, { op: 'attachTreatment', args: { type: 'chamfer', target: { node: 'n11' }, params: { length: 20 } } }], { why: 'Trap the join, and cut a far corner' });
    const warned = (/** @type {any[]} */ w) => w.filter((x) => x.code === 'incompatible' || x.code === 'treatmentSkipped');
    const out = { one: warned(s.tools.check()), many: warned((await s.tools.check('all')).warnings), refused: await compileVariable(s.font, {}).then(() => null, (e) => e.message) };
    s.tools.edit([{ op: 'detachTreatment', args: { ids: ['t1'] } }], { why: 'Detach' });
    return { ...out, bare: warned(s.tools.check()) };
  };
  const apart = await read(40);
  assert.match(apart.refused, /n \(path 1 has a line in one master where another has a curve, or more segments\)/);
  assert.deepEqual(apart.one, [{ glyph: 'n', master: '', code: 'incompatible', message: 'with t1 drawn in, path 1 has a line in one master where another has a curve, or more segments: a variable font that holds n is refused. Detach it, or redraw the glyph so that its strokes cross on the same segments in every master' }]);
  assert.deepEqual([apart.many, apart.bare], [apart.one, []]);
  assert.deepEqual(await read(-30), { one: [], many: [], refused: null, bare: [] });
  // Masters that do not pair as stored are said once, as they were.
  const stored = await read(40, (bold) => bold.paths.push({ id: 'p3', closed: true, points: [node('n12', 500, 0), node('n13', 550, 0), node('n14', 550, 50)] }));
  assert.deepEqual([stored.one.map((w) => w.message), stored.bare.length], [['Master m-bold has 3 paths, m-light has 2'], 1]);
});

test('check does not call a hatch, a treatment that is not drawn or a glyph the font leaves out incompatible, and says when one master alone has the trap', async () => {
  const said = (/** @type {any} */ s) => s.tools.check('n').then((/** @type {any} */ r) => r.warnings.filter((/** @type {any} */ w) => w.code === 'incompatible').map((/** @type {any} */ w) => w.message));
  // A hatch draws each master's own lines, here in other numbers.
  const hatch = fresh('n');
  hatch.tools.edit([{ op: 'attachTreatment', args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'hatch' } } }], { why: 'Hatch' });
  const lines = Object.entries(hatch.font.glyphs.n.layers).map(([mid, l]) => liveLayer(l, treatmentEnv(hatch.font, mid)).layer.paths.length);
  assert.notEqual(lines[0], lines[1]);
  assert.deepEqual(await said(hatch), []);
  // A trap in Light alone.
  const alone = async (/** @type {(font: any) => void} */ change = () => {}, depth = 20) => {
    const font = /** @type {any} */ (createSampleFont());
    font.glyphs.n.layers['m-light'].treatments = [{ id: 't1', type: 'chamfer', target: { node: font.glyphs.n.layers['m-light'].paths[0].points[0].id }, params: { length: depth } }];
    change(font);
    return createSession({ font, glyph: 'n' });
  };
  assert.match((await said(await alone()))[0], /^with t1 drawn in, .*: a variable font that holds n is refused\. Attach it in every master, or detach it$/);
  // The same, not drawn: treatmentSkipped says why.
  const skipped = await alone(() => {}, -5);
  assert.deepEqual([await said(skipped), (await skipped.tools.check('n')).warnings.filter((/** @type {any} */ w) => w.code === 'treatmentSkipped').length], [[], 1]);
  // The default master has no n, so a variable font leaves it out.
  const left = await alone((font) => { font.masters.push({ ...structuredClone(font.masters[1]), id: 'm-black', name: 'Black', location: { wght: 900 } }); const l = font.glyphs.n.layers; l['m-black'] = { ...structuredClone(l['m-light']), masterId: 'm-black' }; delete l['m-light']; });
  assert.deepEqual(await said(left), []);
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

// The .glyphs writer draws live treatments in, so it follows the same rule: a skipped one is refused,
// or named when the omission is explicit, never dropped without a word.
test('.glyphs export refuses a skipped treatment unless the omission is explicit', async () => {
  const { writeGlyphs } = await import('../src/store/glyphsApp/writeGlyphs.js');
  const { s, healthy } = await lostTrap();
  assert.throws(() => writeGlyphs(s.font, new Map(), 'src'), /export glyphs: 2 live treatments cannot be drawn because the target is gone: h t1 at nx\w+ in Light, h t1 at nx\w+ in Bold.*--omit-skipped/);
  const o = writeGlyphs(s.font, new Map(), 'src', { omitSkipped: true });
  assert.ok(o.notes.some((n) => /Omitted live treatment .*h t1 at nx\w+ in Light/.test(n)), JSON.stringify(o.notes));
  assert.ok(o.notes.some((n) => /Omitted live treatment .*in Bold/.test(n)));
  assert.ok(s.font.glyphs.h.layers['m-light'].treatments.some((t) => t.id === 't1'), 'the project keeps it');
  // The healthy control: nothing skipped, no omission note.
  assert.ok(!writeGlyphs(healthy, new Map(), 'src').notes.some((n) => /Omitted/.test(n)));
});

// #98: repeat crossings of one segment pair are told apart only by their order along the first
// segment, so a change in how many there are makes a junction treatment ambiguous, never moved.
function bowlFont() {
  const rect = { closed: true, points: [[0, 0], [100, 0], [100, 500], [0, 500]] };
  // A bowl whose curved left side crosses the stem's right edge (s4) once; its start node n7 sits inside the stem.
  const bowl = { closed: true, points: [[60, 150], [400, 150], [400, 350], [150, 350], [40, 350, 'o'], [40, 150, 'o']] };
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const g = { name: 'b', unicodes: [0x62], category: 'Letter', case: 'lower', layers: { m1: makeLayer('b', 'm1', 500, [rect, bowl]) } };
  return { familyName: 'Stemma Bowl', unitsPerEm: 1000, masters: [{ id: 'm1', name: 'Regular', location: {}, metrics }], glyphs: { b: g }, rev: 0 };
}

function trappedBowl() {
  const s = createSession({ font: bowlFont(), glyph: 'b' });
  s.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: { type: 'inkTrap', target: { junction: 'nx4x7' }, params: { depth: 20, aperture: 16 } } }], { why: 'Trap the crotch' });
  return s;
}

const liveOf = (s) => liveLayer(s.font.glyphs.b.layers.m1, treatmentEnv(s.font, 'm1'));

test('#98: a junction treatment records how many times its segments cross', () => {
  const s = trappedBowl();
  const t = s.font.glyphs.b.layers.m1.treatments[0];
  assert.deepEqual({ target: t.target, crossings: t.crossings }, { target: { junction: 'nx4x7' }, crossings: 1 });
  const live = liveOf(s);
  assert.deepEqual(live.skipped, []);
  assert.equal(live.applied[0].id, 't1');
});

test('#98: a move that adds a crossing before the trapped one makes it ambiguous, and nothing is cut at the new crossing', () => {
  const s = trappedBowl();
  const untreated = s.font.glyphs.b.layers.m1;
  s.tools.edit([{ op: 'moveNodes', glyph: 'b', args: { ids: ['n7'], dx: 90, dy: 0 } }], { why: 'Pull the bowl out of the stem' });
  const layer = s.font.glyphs.b.layers.m1;
  // The id now names the new, lower crossing; the old one is nx4x7_1.
  const ink = treatmentTargets({ ...layer, treatments: undefined });
  assert.deepEqual(ink.map((t) => t.target.junction).sort(), ['nx4x7', 'nx4x7_1']);
  const lower = ink.find((t) => t.target.junction === 'nx4x7').y;
  assert.ok(lower < 300, `the id moved to the new, lower crossing at y ${lower} (the trapped one is near y 332)`);
  const live = liveOf(s);
  assert.equal(live.applied.length, 0);
  assert.equal(live.skipped.length, 1);
  assert.equal(live.skipped[0].ambiguous, true);
  assert.match(live.skipped[0].reason, /^ambiguous: its two segments crossed 1 time when it was attached and now cross 2 times, so nx4x7 may name another crossing/);
  // Negative control: without the recorded count the trap would be cut at the new crossing.
  const legacy = liveLayer({ ...layer, treatments: layer.treatments.map(({ crossings, ...t }) => t) }, treatmentEnv(s.font, 'm1'));
  assert.equal(legacy.applied.length, 1, 'an old treatment with no count is still drawn (at the new crossing)');
  const cutY = legacy.layer.paths.flatMap((p) => p.points).filter((q) => legacy.applied[0].added.includes(q.id)).map((q) => q.y);
  assert.ok(cutY.every((y) => Math.abs(y - lower) < 40), `the legacy cut lands at the new crossing near y ${lower} (${cutY})`);
  // Drawn: the ink outline with no notch anywhere.
  const nodes = (l) => l.paths.flatMap((p) => p.points.map((q) => [Math.round(q.x), Math.round(q.y)]));
  assert.deepEqual(nodes(live.layer), nodes(inkOutlineOf(layer)));
  // Targets list it apart, with no position, and the cuts tool says why.
  const entry = treatmentTargets(layer).find((t) => t.placed.some((p) => p.id === 't1'));
  assert.deepEqual({ ambiguous: entry.ambiguous, x: entry.x, eligible: entry.eligible }, { ambiguous: true, x: null, eligible: false });
  const cuts = s.tools.cuts('b');
  const row = cuts.targets.find((t) => t.placed.some((p) => p.id === 't1'));
  assert.equal(row.ambiguous, true);
  assert.equal(row.placed[0].drawn, false);
  // Baking refuses with no change.
  const before = s.font;
  assert.throws(() => s.tools.edit([{ op: 'bakeTreatments', glyph: 'b', args: {} }], { why: 'Bake' }), /cannot bake t1 at nx4x7 \(ambiguous/);
  assert.equal(s.font, before);
  // Undo brings the drawn trap back; attaching again at the crossing meant resolves it.
  s.tools.history('undo');
  assert.equal(s.font.glyphs.b.layers.m1, untreated);
  assert.equal(liveOf(s).applied.length, 1);
  s.tools.history('redo');
  s.tools.edit([{ op: 'attachTreatment', glyph: 'b', args: { type: 'inkTrap', target: { junction: 'nx4x7_1' }, params: { depth: 20, aperture: 16 } } }, { op: 'detachTreatment', glyph: 'b', args: { ids: ['t1'] } }], { why: 'Trap the upper crossing again' });
  const again = liveOf(s);
  assert.deepEqual(again.skipped, []);
  assert.equal(again.applied[0].target, 'nx4x7_1');
});

test('#98: a move that keeps the crossing count keeps the attachment', () => {
  const s = trappedBowl();
  s.tools.edit([{ op: 'moveNodes', glyph: 'b', args: { ids: ['n7'], dx: 10, dy: 0 } }], { why: 'Nudge the bowl' });
  const live = liveOf(s);
  assert.deepEqual(live.skipped, []);
  assert.equal(live.applied[0].target, 'nx4x7');
});

test('#98: export names an ambiguous treatment as ambiguous, and a saved project keeps the count', async () => {
  const { compileFonts } = await import('../src/export/compile.js');
  const s = trappedBowl();
  s.tools.edit([{ op: 'moveNodes', glyph: 'b', args: { ids: ['n7'], dx: 90, dy: 0 } }], { why: 'Pull the bowl out' });
  const r = await compileFonts(s.font, { format: 'otf' });
  assert.match(r.failed[0].reason, /cannot be drawn because the crossing is ambiguous: b t1 at nx4x7 in Regular \(its crossing is ambiguous\)/);
  const { writeGlif, readGlif } = await import('../src/store/glif.js');
  const back = readGlif(writeGlif(s.font.glyphs.b, s.font.glyphs.b.layers.m1), 'm1');
  assert.equal(back.layer.treatments[0].crossings, 1);
});

test('attachTreatment refuses a target the layer does not have; bakeTreatments refuses an unknown id', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const edit = (op, args) => s.tools.edit([{ op, args }], { why: 'probe' });
  const before = s.font;
  assert.throws(() => edit('attachTreatment', { type: 'inkTrap', target: { node: 'n999' } }), /no node n999 on this layer/);
  // A handle is a point, but not a node a corner treatment can sit on.
  assert.throws(() => edit('attachTreatment', { type: 'inkTrap', target: { node: 'h5' } }), /no node h5 on this layer/);
  assert.throws(() => edit('attachTreatment', { type: 'serif', target: { ending: 's999' } }), /no segment s999 on this layer/);
  assert.throws(() => edit('attachTreatment', { type: 'inkTrap', target: { junction: 'nx98x99' } }), /no junction nx98x99/);
  assert.throws(() => edit('bakeTreatments', { ids: ['t999'] }), /no treatment t999 on this layer\. Treatments: none/);
  assert.equal(s.font, before);
  assert.equal(s.tools.history().undo.length, 0);
  // A real one attaches; baking it with an unknown id beside it bakes nothing.
  const a = edit('attachTreatment', { type: 'inkTrap', target: { node: 'n19' }, params: { depth: 20 } });
  assert.equal(a.applied, true);
  const attached = s.font;
  assert.throws(() => edit('bakeTreatments', { ids: ['t1', 't999'] }), /no treatment t999 on this layer\. Treatments: t1/);
  assert.equal(s.font, attached);
  assert.equal(edit('bakeTreatments', { ids: ['t1'] }).applied, true);
});

test('a junction id that removeOverlap turned into a node still takes a trap, by id', async () => {
  const s = createSession({ font: overlapFont(), glyph: 'h' });
  assert.equal(s.tools.edit([{ op: 'removeOverlap', args: {} }], { why: 'Remove overlap' }).applied, true, 'the person removes overlap directly');
  const id = s.font.glyphs.h.layers['m-light'].paths.flatMap((q) => q.points).find((q) => q.kind === 'node' && /^nx/.test(q.id)).id;
  const r = await s.tools.apply('inkTrap', [id], { depth: 20 });
  assert.equal(r.applied, true);
  for (const m of ['m-light', 'm-bold']) assert.equal(s.font.glyphs.h.layers[m].treatments.length, 1, m);
});

test('bakeTreatments by id bakes the masters of a glyph that has smart layers, which hold no treatments', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addGlyphAxis', args: { glyph: 'n', name: 'Tall', min: 0, max: 100 } }, { op: 'addSmartLayer', args: { glyph: 'n', location: { Tall: 0 } } }], { why: 'smart' });
  s.tools.edit([{ op: 'attachTreatment', args: { type: 'inkTrap', target: { node: 'n19' }, params: { depth: 20 } } }], { why: 'trap' });
  const count = (m) => s.font.glyphs.n.layers[m].paths[0].points.length;
  const was = count('m-light');
  const r = s.tools.edit([{ op: 'bakeTreatments', args: { ids: ['t1'] } }], { why: 'bake' });
  assert.equal(r.applied, true);
  for (const m of ['m-light', 'm-bold']) {
    assert.equal(s.font.glyphs.n.layers[m].treatments, undefined, m);
    assert.ok(count(m) > was, m);
  }
  // An id no master has is still refused.
  assert.throws(() => s.tools.edit([{ op: 'bakeTreatments', args: { ids: ['t999'] } }], { why: 'bake' }), /no treatment t999/);
});

test('#295 slice 0: a shape target names the whole glyph or one path, and only a shape treatment takes it', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const edit = (op, args) => s.tools.edit([{ op, args }], { why: 'probe' });
  const before = s.font;
  // A corner or ending treatment refuses a shape, whole or by path.
  assert.throws(() => edit('attachTreatment', { type: 'inkTrap', target: { shape: '*' } }), /inkTrap goes on a corner, not a shape/);
  assert.throws(() => edit('attachTreatment', { type: 'serif', target: { shape: 'p1' } }), /serif goes on a stroke ending, not a shape/);
  // The schema refuses a shape with anything beside it.
  assert.throws(() => edit('attachTreatment', { type: 'inkTrap', target: { shape: '*', node: 'n1' } }), /attachTreatment/);
  assert.equal(s.font, before);
  assert.equal(s.tools.history().undo.length, 0);
  // A shape target's id is marked, so its address never reads as the path itself.
  assert.equal(targetId({ shape: 'p2' }), 'shape:p2');
  assert.equal(targetId({ shape: '*' }), 'shape:*');

  const layer = s.font.glyphs.o.layers['m-light'];
  assert.equal(layer.paths.length, 2);
  // Eligible shapes are listed only when asked: the corner picking mode is unchanged.
  assert.equal(treatmentTargets(layer).some((t) => t.target.shape != null), false);
  const shapes = treatmentTargets(layer, { shapes: true }).filter((t) => t.target.shape != null);
  assert.deepEqual(shapes.map((t) => t.target.shape), ['*', ...layer.paths.map((p) => p.id)]);
  assert.ok(shapes.every((t) => t.eligible && t.placed.length === 0));
  // '*' sits at the centre of the outline's bounds (extrema, not handles); each path at its top node,
  // so the three markers are apart and a pick at each is not ambiguous.
  const b = layerBounds(layer);
  assert.deepEqual([shapes[0].x, shapes[0].y], [(b.xMin + b.xMax) / 2, (b.yMin + b.yMax) / 2]);
  for (const [i, path] of layer.paths.entries()) {
    const topY = Math.max(...path.points.filter((p) => p.kind === 'node').map((p) => p.y));
    assert.equal(shapes[i + 1].y, topY);
  }
  for (const t of shapes) assert.ok(pickTarget(shapes, t, 5)?.hit, `pick at ${targetId(t.target)}`);
  // A lone closed path is the whole glyph, listed once.
  const lone = { ...layer, paths: [layer.paths[0]] };
  assert.deepEqual(treatmentTargets(lone, { shapes: true }).filter((t) => t.target.shape != null).map((t) => t.target.shape), ['*']);
  // A layer with no closed path of its own lists no shape.
  assert.equal(treatmentTargets({ ...layer, paths: [] }, { shapes: true }).some((t) => t.target.shape != null), false);
  // A placed shape treatment is listed at its shape, and one on a path that is gone is stale.
  const placed = treatmentTargets({ ...layer, treatments: [{ id: 't1', type: 'lineFill', target: { shape: layer.paths[0].id } }, { id: 't2', type: 'lineFill', target: { shape: 'p999' } }] });
  const on = placed.find((t) => t.target.shape === layer.paths[0].id);
  assert.deepEqual(on.placed, [{ id: 't1', type: 'lineFill' }]);
  assert.equal(on.eligible, false);
  assert.equal(placed.find((t) => t.target.shape === 'p999').stale, true);
});

// #295 slice 1: fillLines, concentric pattern.
test('#295: apply fillLines * --pattern concentric --count 5 on o draws 10 compatible contours in Light and Bold', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  const r = await runCommand(s, 'apply fillLines * --pattern concentric --count 5');
  assert.equal(r.applied, true);
  assert.equal(r.shapes, 1);
  const lines = {};
  for (const m of s.font.masters) {
    const layer = s.font.glyphs.o.layers[m.id];
    const live = liveLayer(layer, treatmentEnv(s.font, m.id));
    assert.deepEqual(live.skipped, [], m.name);
    assert.equal(live.applied[0].contours, 10);
    // The lines replace the outline: ten closed contours of the same point count, nothing else.
    assert.equal(live.layer.paths.length, 10, m.name);
    assert.ok(live.layer.paths.every((p) => p.closed && p.points.length === live.layer.paths[0].points.length && p.points.every((q) => q.kind === 'node')));
    lines[m.name] = { live, layer };
  }
  // Same ids and point counts in both masters, so they interpolate by id.
  const drawn = Object.fromEntries(s.font.masters.map((m) => [m.id, lines[m.name].live.layer]));
  assert.deepEqual(checkCompatibility(drawn), []);
  // The instance half way draws the same ten contours.
  const mid = await s.tools.interpolate('o', { at: ['wght=500'] });
  assert.equal(mid.places[0].paths.length, 10);
  assert.ok(!mid.places[0].problem);
});

test('#295: each line sits where its share of the way across the stroke says, and is weight wide', () => {
  const font = createSampleFont();
  for (const m of font.masters) {
    const layer = font.glyphs.o.layers[m.id];
    const count = 4;
    const r = fillLines.plan(layer, 'shape:*', { pattern: 'concentric', count, weight: 6 }, { unitsPerEm: 1000 });
    assert.equal(r.ok, true, r.reason);
    const [outer, counter] = layer.paths.map((p) => flattenPath(p, 64)).sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)));
    const dist = (p, poly) => Math.min(...poly.map((a, i) => { const b = poly[(i + 1) % poly.length]; const dx = b.x - a.x, dy = b.y - a.y; const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))); return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y); }));
    for (const [j, [o, i]] of r.lines.entries()) {
      // Pair each point of one edge with its partner on the other (the inner edge runs backwards).
      const inner = [...i].reverse();
      for (let k = 0; k < o.length; k += 8) {
        const mid = { x: (o[k].x + inner[k].x) / 2, y: (o[k].y + inner[k].y) / 2 };
        assert.ok(Math.abs(Math.hypot(o[k].x - inner[k].x, o[k].y - inner[k].y) - 6) < 0.05, `${m.name} line ${j + 1}: weight`);
        const a = dist(mid, outer), b = dist(mid, counter);
        assert.ok(Math.abs(a / (a + b) - (j + 0.5) / count) < 0.01, `${m.name} line ${j + 1} point ${k}: share ${(a / (a + b)).toFixed(3)}`);
      }
      // The outer edge runs the way the glyph's outer contour does; the inner one the other way.
      assert.equal(Math.sign(polygonArea(o)), Math.sign(polygonArea(outer)));
      assert.equal(Math.sign(polygonArea(i)), -Math.sign(polygonArea(outer)));
    }
  }
});

test('#295: bake and OTF export keep the lines; a glyph the pattern cannot fill is skipped with its reason', async () => {
  const { compileFonts } = await import('../src/export/compile.js');
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  await runCommand(s, 'apply fillLines o n --pattern concentric --count 5');
  const n = s.font.glyphs.n.layers['m-light'];
  assert.equal(n.treatments, undefined, 'n was skipped in every master, so it carries nothing');
  const otf = await compileFonts(s.font, { format: 'otf' });
  assert.equal(otf.failed.length, 0);
  assert.equal(otf.fonts.length, 2);
  s.tools.edit([{ op: 'bakeTreatments', glyph: 'o', args: {} }], { why: 'Bake' });
  for (const m of s.font.masters) {
    const layer = s.font.glyphs.o.layers[m.id];
    assert.equal(layer.treatments, undefined);
    assert.equal(layer.paths.length, 10);
  }
  // The refusals say why.
  const plan = (layer, target = 'shape:*', params = { pattern: 'concentric', count: 5 }) => fillLines.plan(layer, target, params, {});
  assert.match(plan(createSampleFont().glyphs.n.layers['m-light']).reason, /waist or a hollow/);
  const two = makeLayer('B', 'm', 600, [
    { points: [[0, 0], [600, 0], [600, 600], [0, 600]] },
    { points: [[100, 100], [100, 250], [500, 250], [500, 100]] },
    { points: [[100, 350], [100, 500], [500, 500], [500, 350]] },
  ]);
  assert.match(plan(two).reason, /has 2 counters/);
  // Flow reads the B as a skeleton instead: three bars between two junctions, five strands each.
  assert.equal(plan(two, 'shape:*', { count: 5, pattern: 'flow' }).contours, 15);
  assert.match(plan(two, 'shape:p99').reason, /no closed path p99/);
  // A glyph with only components has no shape of its own: the op refuses '*' there.
  const c = createSession({ font: createSampleFont(), glyph: 'o' });
  const empty = { ...c.font.glyphs.o.layers['m-light'], paths: [] };
  assert.throws(() => registry.apply(empty, { op: 'attachTreatment', args: { type: 'fillLines', target: { shape: '*' } } }), /no closed path of its own/);
  assert.throws(() => registry.apply(c.font.glyphs.o.layers['m-light'], { op: 'attachTreatment', args: { type: 'fillLines', target: { node: 'n1' } } }), /fillLines goes on a shape/);
});

test('#295 review: a path target takes its counters, a counter alone is refused, and treatments on the same paths refuse each other', async () => {
  const font = createSampleFont();
  const o = font.glyphs.o.layers['m-light'];
  const [outer, counter] = [...o.paths].sort((a, b) => Math.abs(polygonArea(flattenPath(b, 16))) - Math.abs(polygonArea(flattenPath(a, 16))));
  // The outer path brings its counter: the lines go round it and the counter is replaced, not left as a stray contour.
  const r = fillLines.plan(o, `shape:${outer.id}`, { pattern: 'concentric', count: 3 }, {});
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([...r.replace].sort(), [outer.id, counter.id].sort());
  assert.equal(r.contours, 6);
  assert.match(fillLines.plan(o, `shape:${counter.id}`, { pattern: 'concentric', count: 3 }, {}).reason, /is a counter/);
  // An inset of half the stroke or more leaves no room.
  assert.match(fillLines.plan(o, 'shape:*', { pattern: 'concentric', count: 3, inset: 200 }, {}).reason, /leaves no room/);
  // A weight past the bend of the line makes its edges cross: refused, not drawn tangled.
  assert.match(fillLines.plan(o, 'shape:*', { pattern: 'concentric', count: 1, weight: 900 }, {}).reason, /too tight|edges would cross/);
  // The lines take the place of the first path they replace.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const sq = makeLayer('sq', 'm-light', 600, [{ points: [[0, 0], [400, 0], [400, 400], [0, 400]] }, { points: [[500, 0], [600, 0], [600, 100], [500, 100]] }]);
  const plan2 = fillLines.plan(sq, `shape:${sq.paths[0].id}`, { pattern: 'concentric', count: 2 }, {});
  assert.equal(plan2.ok, true, plan2.reason);
  const draft = structuredClone(sq);
  fillLines.apply(draft, `shape:${sq.paths[0].id}`, plan2);
  assert.equal(draft.paths.at(-1).id, sq.paths[1].id, 'the kept path stays after the lines');
  // An ink trap and a line-fill on the same path refuse each other, in either order.
  const edit = (args) => s.tools.edit([{ op: 'attachTreatment', args }], { why: 'probe' });
  edit({ type: 'inkTrap', target: { node: 'n19' }, params: { depth: 20 } });
  assert.throws(() => edit({ type: 'fillLines', target: { shape: '*' } }), /t1 \(inkTrap\) already sits on p\d+, which this fillLines replaces; detach or bake t1 first/);
  const t = createSession({ font: createSampleFont(), glyph: 'o' });
  t.tools.edit([{ op: 'attachTreatment', args: { type: 'fillLines', target: { shape: '*' }, params: { pattern: 'concentric', count: 3 } } }], { why: 'lines' });
  assert.throws(() => t.tools.edit([{ op: 'attachTreatment', args: { type: 'fillLines', target: { shape: outer.id } } }], { why: 'again' }), /already sits on/);
  // A glyph/master/path address names the glyph and the path.
  const u = createSession({ font: createSampleFont(), glyph: 'n' });
  const res = await runCommand(u, `apply fillLines o/Light/${outer.id} --pattern concentric --count 3`);
  assert.equal(res.applied, true);
  assert.deepEqual(res.glyphs, ['o']);
});

test('#295 slice 2: flow strands run end to end along one stroke, fan with it and match across masters', () => {
  // A stem that flares at the foot, wider in Bold; and an arch with flat cut ends.
  const light = makeLayer('I', 'm-light', 300, [{ points: [[50, 0], [250, 0], [190, 700], [110, 700]] }]);
  const bold = makeLayer('I', 'm-bold', 400, [{ points: [[40, 0], [360, 0], [260, 700], [140, 700]] }]);
  const plans = [light, bold].map((l) => fillLines.plan(l, 'shape:*', { pattern: 'flow', count: 6, weight: 8 }, {}));
  for (const r of plans) {
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.contours, 6);
    assert.deepEqual([...r.replace], ['p1']);
  }
  // The same contours with the same point counts in both masters, so they interpolate.
  assert.deepEqual(plans[0].lines.map(([e]) => e.length), plans[1].lines.map(([e]) => e.length));
  // Each strand reaches both caps, and the strands spread where the stem is wide.
  /** @param {any[]} e @param {number} y */
  const xsAt = (e, y) => {
    const xs = [];
    for (let i = 0; i < e.length; i++) { const a = e[i], b = e[(i + 1) % e.length]; if ((a.y - y) * (b.y - y) < 0) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)); }
    return xs.sort((p, q) => p - q);
  };
  for (const [e] of plans[0].lines) {
    const ys = e.map((p) => p.y);
    assert.ok(Math.min(...ys) <= 0.01 && Math.max(...ys) >= 699.99, 'a strand runs from the foot to the top');
    assert.ok(Math.abs(polygonArea(e)) > 0 && polygonArea(e) * polygonArea(flattenPath(light.paths[0], 4)) > 0, 'a strand turns the outline\'s way');
  }
  const centres = (/** @type {number} */ y) => plans[0].lines.map(([e]) => { const xs = xsAt(e, y); return (xs[0] + xs[xs.length - 1]) / 2; }).sort((p, q) => p - q);
  const gap = (/** @type {number[]} */ c) => (c[c.length - 1] - c[0]) / (c.length - 1);
  assert.ok(Math.abs(gap(centres(20)) - (200 - 2 * 20 * 60 / 700) / 6) < 0.5, 'at the foot the strands sit a sixth of the width apart');
  assert.ok(gap(centres(20)) > 2 * gap(centres(680)), 'the strands fan out where the stem widens');
  // An arch: the strands follow the curve, each ending on both cut ends.
  const pts = [];
  for (let i = 0; i <= 16; i++) { const t = (Math.PI * i) / 16; pts.push([300 + 300 * Math.cos(t), 300 * Math.sin(t)]); }
  for (let i = 16; i >= 0; i--) { const t = (Math.PI * i) / 16; pts.push([300 + 220 * Math.cos(t), 220 * Math.sin(t)]); }
  const arch = fillLines.plan(makeLayer('c', 'm', 600, [{ points: pts.reverse() }]), 'shape:*', { pattern: 'flow', count: 4, weight: 6 }, {});
  assert.equal(arch.ok, true, arch.reason);
  for (const [e] of arch.lines) {
    const low = e.filter((p) => p.y < 1);
    assert.ok(low.some((p) => p.x < 80) && low.some((p) => p.x > 520), 'a strand ends on both cut ends of the arch');
  }
  // What flow cannot draw says why.
  assert.match(fillLines.plan(light, 'shape:*', { pattern: 'flow', inset: 90 }, {}).reason, /leaves no room/);
});

test('#295 slice 2 review: flow finds rounded corners, runs the same way in every master, fits its weight and stops short of a round end', () => {
  const plan = (/** @type {any} */ l, /** @type {any} */ p, env = {}) => fillLines.plan(l, 'shape:*', { pattern: 'flow', ...p }, env);
  // A corner rounded with a radius of 4, and a repeated node, still give four corners and two cut ends.
  const r = 4, k = 0.552 * r;
  const rounded = makeLayer('R', 'm', 300, [{ points: [[r, 0], [100 - r, 0], [100 - r + k, 0, 'o'], [100, r - k, 'o'], [100, r], [100, 500 - r], [100, 500 - r + k, 'o'], [100 - r + k, 500, 'o'], [100 - r, 500], [r, 500], [r - k, 500, 'o'], [0, 500 - r + k, 'o'], [0, 500 - r], [0, r], [0, r - k, 'o'], [r - k, 0, 'o']] }]);
  const rp = plan(rounded, { count: 4, weight: 6 });
  assert.equal(rp.ok, true, rp.reason);
  for (const [e] of rp.lines) assert.ok(Math.max(...e.map((/** @type {any} */ p) => p.y)) - Math.min(...e.map((/** @type {any} */ p) => p.y)) > 490, 'strands run the length of the stem, not across it');
  assert.equal(plan(makeLayer('D', 'm', 300, [{ points: [[0, 0], [100, 0], [100, 0], [100, 500], [0, 500]] }]), { count: 4, weight: 6 }).ok, true);
  assert.match(plan(makeLayer('H', 'm', 300, [{ points: [[0, 0], [200, 0], [200, 110, 'o'], [110, 200, 'o'], [0, 200]] }]), { count: 3, weight: 4 }).reason, /has 3 corners/);
  // The ends come from the first master, so masters that lean or stretch differently still run alike.
  const both = (/** @type {any[][]} */ light, /** @type {any[][]} */ bold) => {
    const L = makeLayer('bar', 'm-light', 600, [{ points: light }]), B = makeLayer('bar', 'm-bold', 600, [{ points: bold }]);
    const env = { glyphs: { bar: { layers: { 'm-light': L, 'm-bold': B } } } };
    return [plan(L, { count: 3, weight: 6 }, env), plan(B, { count: 3, weight: 6 }, env)];
  };
  const [sl, sb] = both([[0, 0], [400, 1], [400, 101], [0, 100]], [[0, 1], [400, 0], [400, 100], [0, 101]]);
  assert.ok(sl.lines[0][0][0].x < 1 && sb.lines[0][0][0].x < 1, 'a bar sloped either way runs from the same end in both masters');
  const [tl, tb] = both([[0, 0], [100, 0], [100, 300], [0, 300]], [[0, 0], [400, 0], [400, 100], [0, 100]]);
  assert.ok(tl.ok && tb.ok, tb.reason);
  const ys = (/** @type {any} */ e) => Math.max(...e.map((/** @type {any} */ p) => p.y)) - Math.min(...e.map((/** @type {any} */ p) => p.y));
  assert.ok(ys(tl.lines[0][0]) > 290 && ys(tb.lines[0][0]) > 90, 'a stroke taller in one master and wider in the other runs bottom to top in both');
  // Strands that would not fit across the thinnest part are refused, and slanted ends stay on the cap.
  const I = makeLayer('I', 'm', 300, [{ points: [[50, 0], [250, 0], [190, 700], [110, 700]] }]);
  assert.match(plan(I, { count: 8, weight: 16 }).reason, /need 128, but the stroke is 80 wide at an end/);
  const sp = plan(makeLayer('S', 'm', 300, [{ points: [[0, 0], [100, 60], [100, 560], [0, 500]] }]), { count: 4, weight: 10 });
  for (const [e] of sp.lines) for (const p of e) assert.ok(p.y >= 0.6 * p.x - 0.01 && p.y <= 0.6 * p.x + 500.01, `${p.x},${p.y} pokes past a slanted cap`);
  // A round end narrows to a point: the strands stop where the stroke still holds all of them.
  const st = [];
  for (let i = 0; i <= 8; i++) { const t = -Math.PI / 2 + (Math.PI * i) / 8; st.push([300 + 50 * Math.cos(t), 50 + 50 * Math.sin(t)]); }
  for (let i = 0; i <= 8; i++) { const t = Math.PI / 2 + (Math.PI * i) / 8; st.push([50 * Math.cos(t), 50 + 50 * Math.sin(t)]); }
  const rd = plan(makeLayer('st', 'm', 400, [{ points: st }]), { count: 4, weight: 8 });
  assert.equal(rd.ok, true, rd.reason);
  const tips = rd.lines.map(([e]) => Math.min(...e.map((/** @type {any} */ p) => p.x)));
  assert.ok(tips.every((x) => Math.abs(x - tips[0]) < 0.5 && x > -50 + 2), 'the strands stop together, short of the tip');
});

/** A 2 in sans style: a bowl and a spine that turn a sharp corner into a flat foot; w is its stroke. */
const twoLayer = (/** @type {string} */ master, /** @type {number} */ w) => makeLayer('two', master, 600, [{ points: [[60, 0], [520, 0], [520, w], [60 + 2.2 * w, w], [60 + 2.2 * w, w + 5, 'o'], [420, 260, 'o'], [440, 380], [460, 520, 'o'], [360, 640, 'o'], [260, 640], [150, 640, 'o'], [80, 560, 'o'], [70, 470], [70 + w, 470], [80 + w, 560 - w * 0.6, 'o'], [150, 640 - w, 'o'], [260, 640 - w], [340, 640 - w, 'o'], [440 - w, 520, 'o'], [440 - w, 400], [420 - w, 280, 'o'], [60, 40 + w * 0.3, 'o']] }]);

test('#295 slice 3: flow strands run through junctions and terminals on n and 2, round an o, and a master whose skeleton differs is not drawn', () => {
  const font = createSampleFont();
  const env = (/** @type {string} */ name) => ({ glyphs: font.glyphs, master: { id: name, name } });
  const flow = (/** @type {any} */ layer, /** @type {any} */ e = {}, count = 5) => fillLines.plan(layer, 'shape:*', { pattern: 'flow', count, weight: 6 }, e);
  // The n: a stem, a nub above the shoulder and the arch, five strands each, alike in both masters.
  const [nl, nb] = [flow(font.glyphs.n.layers['m-light'], env('Light')), flow(font.glyphs.n.layers['m-bold'], env('Bold'))];
  for (const r of [nl, nb]) {
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.contours, 15);
  }
  assert.deepEqual(nl.lines.map((/** @type {any} */ l) => l.map((/** @type {any} */ e) => e.length)), nb.lines.map((/** @type {any} */ l) => l.map((/** @type {any} */ e) => e.length)));
  const pts = (/** @type {any} */ r) => r.lines.flat(2);
  // The strands reach the outline at all three terminals: both feet and the top of the nub.
  const light = pts(nl);
  assert.ok(light.some((/** @type {any} */ p) => p.y < 0.01 && p.x < 120) && light.some((/** @type {any} */ p) => p.y < 0.01 && p.x > 440), 'strands reach both feet');
  assert.ok(light.some((/** @type {any} */ p) => p.y > 499.99 && p.x < 120), 'strands reach the top of the stem');
  // They stop at the junction: nothing is drawn in the middle of its widest inscribed circle.
  const sk = skeletonOf(font.glyphs.n.layers['m-light'].paths, { spacing: 8, reach: 10 });
  assert.ok(!('reason' in sk));
  assert.equal(sk.junctions.length, 1);
  const [J] = sk.junctions;
  assert.ok(J.at.x > 80 && J.at.x < 125 && J.at.y > 390 && J.at.y < 450, `the junction is at the shoulder, not ${J.at.x},${J.at.y}`);
  assert.ok(light.every((/** @type {any} */ p) => Math.hypot(p.x - J.at.x, p.y - J.at.y) > J.r / 2), 'no strand runs through the junction');
  // The 2: one stroke that turns a sharp corner into its foot, its strands bending round it from
  // the cut end at the top left to the foot's end, in a light and a heavy master alike.
  const two = { glyphs: { two: { layers: { 'm-light': twoLayer('m-light', 40), 'm-bold': twoLayer('m-bold', 90) } } } };
  const [tl, tb] = ['m-light', 'm-bold'].map((m) => flow(two.glyphs.two.layers[m], { ...two, master: { id: m, name: m } }));
  for (const r of [tl, tb]) {
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.contours, 5);
    for (const [e] of r.lines) {
      assert.ok(e.some((/** @type {any} */ p) => p.x > 519.99 && p.y < 91), 'a strand ends on the foot\'s cut end');
      assert.ok(e.some((/** @type {any} */ p) => p.y > 469.99 && p.y < 470.01 && p.x < 161), 'a strand ends on the cut end at the top');
    }
  }
  assert.deepEqual(tl.lines.map((/** @type {any} */ l) => l[0].length), tb.lines.map((/** @type {any} */ l) => l[0].length));
  // The o: flow round a counter is closed strands, two edges each, as concentric lines are.
  const ring = flow(font.glyphs.o.layers['m-bold'], env('Bold'), 4);
  assert.equal(ring.ok, true, ring.reason);
  assert.equal(ring.contours, 8);
  assert.ok(ring.lines.every((/** @type {any} */ l) => l.length === 2 && l[0].length === 64));
  // A Bold n with no nub has a different skeleton from Light's: not drawn there, with the reason.
  const stub = structuredClone(font.glyphs.n.layers['m-bold']);
  for (const p of stub.paths[0].points) if (p.y === 500) p.y = 452;
  const mixed = { glyphs: { n: { layers: { 'm-light': font.glyphs.n.layers['m-light'], 'm-bold': stub } } }, master: { id: 'm-bold', name: 'Bold' } };
  assert.match(flow(stub, mixed).reason, /the skeleton of the glyph has 1 branch in Bold but 3 branches in the first master/);
  assert.equal(flow(stub, {}).ok, true, 'on its own the stub n draws');
});

test('#295 slice 3 review: an edit to the first master redraws the other masters\' strands, and a kink by a cap still draws', async () => {
  // Flow reads its skeleton from the first master, so a cached Bold must not outlive a Light edit.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'apply fillLines n --pattern flow --count 5 --weight 6');
  const live = (/** @type {string} */ m) => liveLayer(s.font.glyphs.n.layers[m], treatmentEnv(s.font, m));
  assert.equal(live('m-bold').layer.paths.length, 15);
  s.tools.edit([{ op: 'moveNodes', glyph: 'n', master: 'm-light', args: { ids: ['n20', 'n21'], dx: 0, dy: -48 } }], { why: 'Lower the stem top to the shoulder' });
  const light = live('m-light'), bold = live('m-bold');
  assert.notEqual(light.layer.paths.length, 15, 'Light lost its nub');
  assert.equal(bold.applied.length, 0, 'Bold no longer matches Light, so it is not drawn');
  assert.match(bold.skipped[0].reason, /in the first master/);
  // A strand bending tightly right by its cap (a kink just above the foot) is drawn as before, not refused.
  const kink = makeLayer('k', 'm', 300, [{ points: [[0, 0], [30.26, 0], [30.26, 5.96], [23.42, 14.04], [23.42, 300], [-3.98, 300], [-4.89, 12.79]] }]);
  const r = fillLines.plan(kink, 'shape:*', { pattern: 'flow', count: 1, weight: 6.94 }, {});
  assert.equal(r.ok, true, r.reason);
});

test('#723: flow strands on an intermediate layer of the first master match the first master', () => {
  const bar = (/** @type {string} */ m, /** @type {number[][]} */ points) => ({ ...makeLayer('g', m, 600, [{ closed: true, points }]), treatments: [{ id: 't1', type: 'fillLines', target: { shape: '*' }, params: { pattern: 'flow', count: 2, weight: 6 } }] });
  const box = (/** @type {number} */ w, /** @type {number} */ h) => [[0, 0], [w, 0], [w, h], [0, h]];
  const font = (/** @type {number[][]} */ light, /** @type {number[][]} */ mid) => ({
    familyName: 'F', unitsPerEm: 1000, defaultMaster: 'Light', settings: { font: {} }, masters: [['Light', 300], ['Bold', 700]].map(([id, wght]) => ({ id, name: id, location: { wght } })),
    designspace: { axes: [{ id: 'a1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], intermediates: [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }] },
    glyphs: { g: { name: 'g', layers: { Light: bar('Light', light), Bold: bar('Bold', light) }, intermediates: { i1: bar('Light', mid) } } },
  });
  /** How far the first strand runs across and up, in the intermediate layer. */
  const run = (/** @type {any} */ f, env = treatmentEnv(f, 'Light~i1')) => {
    const [p] = liveLayer(f.glyphs.g.intermediates.i1, env).layer.paths;
    return ['x', 'y'].map((k) => { const at = p.points.map((/** @type {any} */ q) => q[k]); return Math.round(Math.max(...at) - Math.min(...at)); });
  };
  // Taller than it is wide, the layer alone would run its strands up; the first master's run across.
  const f = font(box(400, 100), box(100, 400));
  assert.deepEqual(run(f), [100, 6]);
  // The kept strands follow an edit to the first master.
  const edited = { ...f, glyphs: { g: { ...f.glyphs.g, layers: { ...f.glyphs.g.layers, Light: bar('Light', box(100, 400)) } } } };
  assert.deepEqual(run(edited), [6, 400]);
  // An L that is a T in the first master is refused, and the reason names the layer.
  const ell = [[0, 0], [400, 0], [400, 100], [100, 100], [100, 500], [0, 500]], tee = [[0, 0], [400, 0], [400, 100], [250, 100], [250, 500], [150, 500], [150, 100], [0, 100]];
  const apart = font(tee, ell);
  assert.match(liveLayer(apart.glyphs.g.intermediates.i1, treatmentEnv(apart, 'Light~i1')).skipped[0].reason, /^the skeleton of the glyph has \d branch(es)? in Light~i1 \(\{500\}\) but 3 branches in the first master/);
});

test('#295 slice 3: live flow strands through the n interpolate, bake and export', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'apply fillLines n --pattern flow --count 5 --weight 6');
  const lives = s.font.masters.map((m) => liveLayer(s.font.glyphs.n.layers[m.id], treatmentEnv(s.font, m.id)));
  for (const l of lives) assert.equal(l.layer.paths.length, 15);
  assert.deepEqual(checkCompatibility(Object.fromEntries(s.font.masters.map((m, i) => [m.id, lives[i].layer]))), []);
  const { compileFonts } = await import('../src/export/compile.js');
  const otf = await compileFonts(s.font, { format: 'otf' });
  assert.equal(otf.failed.length, 0);
  s.tools.edit([{ op: 'bakeTreatments', glyph: 'n', args: {} }], { why: 'Bake' });
  for (const m of s.font.masters) assert.equal(s.font.glyphs.n.layers[m.id].paths.length, 15);
});

// #295 slice 4: tune, cut mode and result sets.
test('#295 slice 4: a result set takes one undo step; tune changes count and weight live; the Cuts pane and cut mode show the strands', async () => {
  const { movedPoints } = await import('../src/canvas/render.js');
  const { treatmentsModel } = await import('../src/ui/panels/treatments.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const found = await runCommand(s, 'find all / all >> path');
  const r = await runCommand(s, `apply fillLines ${found.handle} --pattern flow --count 3 --weight 4`);
  assert.equal(r.applied, true);
  assert.deepEqual(r.glyphs, ['n', 'o', 'v']);
  assert.equal(s.tools.history().undo.length, 1, 'every glyph of the set in one undo step');
  const strands = (/** @type {string} */ g) => s.font.masters.map((m) => liveLayer(s.font.glyphs[g].layers[m.id], treatmentEnv(s.font, m.id)).layer.paths.length);
  assert.deepEqual(strands('n'), [9, 9]);

  // tune: count and weight change live, every master reports what it drew, and the label reads as a count.
  const t = s.font.glyphs.n.layers['m-light'].treatments[0].id;
  const tuned = await runCommand(s, `tune ${t} --count 2`);
  assert.equal(tuned.applied, true);
  assert.equal(tuned.undoLabel, `Tune n ${t}: count 2`);
  assert.deepEqual(strands('n'), [6, 6]);
  const { stem, ...bold } = tuned.placements[0].perMaster.Bold;
  assert.deepEqual(bold, { drawn: true, pattern: 'flow', count: 2, weight: 4, inset: 0, contours: 6 });
  assert.ok(stem > 100 && stem < 140, `Bold stem ${stem}`);
  const heavy = await runCommand(s, `tune ${t} --weight 30`);
  assert.equal(heavy.rejected, true, 'two strands 30 wide do not fit the Light stem');
  assert.match(heavy.skippedMasters[0].reason, /need 60, but a stroke is 40 wide/);
  assert.deepEqual(strands('n'), [6, 6], 'a refused tune changes nothing');

  // The Cuts pane lists the placement and shows each master's strands.
  const cuts = s.tools.cuts('n', { master: 'Light' });
  const model = treatmentsModel(cuts, s.tools.tune([t], { glyph: 'n' }), { fillLines: fillLines.params.properties });
  assert.deepEqual(model.rows.find((x) => x.id === t)?.where, '*');
  assert.deepEqual(model.params.map((p) => p.name), ['pattern', 'count', 'weight', 'inset']);
  assert.deepEqual(model.params[0].choices, ['concentric', 'flow', 'hatch']);
  assert.match(model.masters[0].facts, /^pattern flow, count 2, weight 4, inset 0, contours 6/);
  // Cut mode: a click on the glyph's marker picks the line-fill.
  const at = cuts.targets.find((x) => x.target.shape === '*');
  assert.equal(pickTarget(treatmentTargets(s.font.glyphs.n.layers['m-light']), { x: at.x + 2, y: at.y }, 8)?.hit?.treatment, t);

  // A preview's ghost marks the source points that moved or are new, where the live ghost draws them.
  const ghostOf = (/** @type {any} */ sess, /** @type {string} */ id, /** @type {string} */ g) => {
    const after = sess.state.proposals.get(id).after[g].layers['m-light'];
    return { after, live: liveLayer(after, treatmentEnv(sess.font, 'm-light')).layer };
  };
  const base = s.font.glyphs.n.layers['m-light'];
  // A tune preview redraws every strand with fresh ids, and marks nothing.
  const prev = await runCommand(s, `tune ${t} --count 3 --preview`);
  let gh = ghostOf(s, prev.proposal, 'n');
  assert.deepEqual(movedPoints(base, gh.after, gh.live), []);
  s.tools.commit(prev.proposal, { reject: true });
  // A bake preview writes the strands as real paths with new ids: the outline shows them, not markers.
  const bake = s.tools.edit([{ op: 'bakeTreatments', glyph: 'n', args: {} }], { why: 'Bake', propose: true });
  gh = ghostOf(s, bake.proposal, 'n');
  assert.ok(gh.after.paths.length > 5);
  assert.deepEqual(movedPoints(base, gh.after, gh.live), []);
  s.tools.commit(bake.proposal, { reject: true });
  // A node moved under the live strands is marked, at its stored place (the live ghost has no such point).
  const p0 = base.paths[0].points.find((/** @type {any} */ p) => p.kind === 'node');
  const nudge = s.tools.edit([{ op: 'moveNodes', glyph: 'n', args: { ids: [p0.id], dx: 0, dy: 20 } }], { why: 'Nudge', propose: true });
  gh = ghostOf(s, nudge.proposal, 'n');
  assert.ok(movedPoints(base, gh.after, gh.live).some((m) => m.x === p0.x && m.y === p0.y + 20));
  s.tools.commit(nudge.proposal, { reject: true });
  // Under an ink trap the marker sits where the live ghost draws the node, on the dashed outline.
  const trapped = createSession({ font: createSampleFont(), glyph: 'n' });
  const trap = await trapped.tools.apply('inkTrap', ['n4'], { depth: 20 });
  assert.equal(trap.traps, 1);
  const tb = trapped.font.glyphs.n.layers['m-light'];
  const moved = trapped.tools.edit([{ op: 'moveNodes', glyph: 'n', args: { ids: ['n4'], dx: 0, dy: 10 } }], { why: 'Nudge', propose: true });
  gh = ghostOf(trapped, moved.proposal, 'n');
  const drawnAt = findPoint(gh.live, 'n4').point;
  assert.notEqual(drawnAt.x, findPoint(gh.after, 'n4').point.x, 'the trap moves n4 off its stored place');
  assert.ok(movedPoints(tb, gh.after, gh.live).some((m) => m.x === drawnAt.x && m.y === drawnAt.y));
  // Remove overlap rebuilds the contours: they keep markers.
  const ov = createSession({ font: overlapFont(), glyph: 'h' });
  const ro = ov.tools.edit([{ op: 'removeOverlap', glyph: 'h', args: {} }], { why: 'Remove overlap', propose: true });
  gh = ghostOf(ov, ro.proposal, 'h');
  assert.ok(movedPoints(ov.font.glyphs.h.layers['m-light'], gh.after, gh.live).length > 0, 'a remove-overlap preview is marked');
});

test('#295: flow is the default pattern, from the vocabulary and in the plan', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await runCommand(s, 'apply fillLines n --count 5 --weight 6');
  assert.equal(r.params.pattern, 'flow');
  assert.ok(r.fromFontDefaults.includes('pattern'));
  assert.equal(fillLines.plan(s.font.glyphs.n.layers['m-light'], 'shape:*', { count: 5, weight: 6 }, {}).pattern, 'flow');
  // The pattern used is stored with the placement, so a later change of the default never redraws it.
  const placed = s.font.glyphs.n.layers['m-light'].treatments[0];
  assert.equal(placed.params.pattern, 'flow');
  // A line-fill saved before flow was the default holds no pattern: it reopens as the concentric lines it was.
  const { readGlif, writeGlif } = await import('../src/store/glif.js');
  const old = { ...s.font.glyphs.n.layers['m-light'], treatments: [{ ...placed, params: { count: 5 } }] };
  const back = readGlif(writeGlif(s.font.glyphs.n, old), 'm-light');
  assert.deepEqual(back.layer.treatments[0].params, { count: 5, pattern: 'concentric' });
  const again = readGlif(writeGlif(s.font.glyphs.n, s.font.glyphs.n.layers['m-light']), 'm-light');
  assert.equal(again.layer.treatments[0].params.pattern, 'flow');
});

// ------------------------------------------------------------ roundCorner and chamfer

const square = () => makeLayer('sq', 'm', 300, [{ closed: true, points: [[0, 0], [200, 0], [200, 200], [0, 200]] }]);
const nodesOf = (layer) => layer.paths[0].points.filter((p) => p.kind === 'node');
const handlesOf = (layer) => layer.paths[0].points.filter((p) => p.kind === 'handle');
/** The direction a path travels into and out of each node, for G1 checks. */
function joinsOf(layer) {
  const pts = layer.paths[0].points, n = pts.length;
  return pts.map((p, i) => ({ p, before: pts[(i - 1 + n) % n], after: pts[(i + 1) % n] })).filter((j) => j.p.kind === 'node');
}
const unit = (a, b) => { const l = Math.hypot(b.x - a.x, b.y - a.y); return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };

test('roundCorner: a square corner becomes a circle arc of the radius, tangent to both sides', () => {
  const layer = square();
  const corner = nodesOf(layer)[0].id;
  layer.treatments = [{ id: 't1', type: 'roundCorner', target: { node: corner }, params: { radius: 30 } }];
  const r = liveLayer(layer, {});
  assert.equal(r.skipped.length, 0, JSON.stringify(r.skipped));
  const out = r.layer;
  assert.equal(nodesOf(out).length, 5);
  assert.equal(handlesOf(out).length, 2);
  // The corner node keeps its id at the incoming cut; the arc runs from (0, 30) to (30, 0) around (30, 30).
  const C = findPoint(out, corner).point;
  assert.deepEqual([C.x, C.y], [0, 30]);
  const path = out.paths[0];
  const i = path.points.findIndex((p) => p.id === corner);
  const [p0, p1, p2, p3] = [0, 1, 2, 3].map((k) => path.points[(i + k) % path.points.length]);
  assert.deepEqual([p3.x, p3.y], [30, 0]);
  for (let k = 0; k <= 8; k++) {
    const t = k / 8, m = 1 - t;
    const x = m * m * m * p0.x + 3 * m * m * t * p1.x + 3 * m * t * t * p2.x + t * t * t * p3.x;
    const y = m * m * m * p0.y + 3 * m * m * t * p1.y + 3 * m * t * t * p2.y + t * t * t * p3.y;
    assert.ok(Math.abs(Math.hypot(x - 30, y - 30) - 30) < 0.05, `t=${t}: ${Math.hypot(x - 30, y - 30)} from the centre`);
  }
  assert.equal(r.applied[0].radius, 30);
  assert.ok(Math.abs(r.applied[0].drawnRadius - 30) < 1e-9);
});

test('roundCorner: joins stay smooth on curved sides and at an inside corner', () => {
  const font = createSampleFont();
  for (const [glyph, node, radius] of [['n', 'n19', 15], ['n', 'n4', 15], ['v', 'n6', 10]]) {
    for (const m of font.masters) {
      const layer = { ...font.glyphs[glyph].layers[m.id], treatments: [{ id: 't1', type: 'roundCorner', target: { node }, params: { radius } }] };
      const r = liveLayer(layer, treatmentEnv(font, m.id));
      assert.equal(r.applied.length, 1, `${glyph} ${node} ${m.name}: ${JSON.stringify(r.skipped)}`);
      const added = r.applied[0].added[0];
      for (const j of joinsOf(r.layer).filter((j) => j.p.id === node || j.p.id === added)) {
        const a = unit(j.before, j.p), b = unit(j.p, j.after);
        assert.ok(Math.abs(a.x * b.y - a.y * b.x) < 1e-6 && a.x * b.x + a.y * b.y > 0, `${glyph} ${m.name} ${j.p.id} turns at the join`);
      }
    }
  }
});

test('roundCorner and chamfer refuse what they cannot cut, with the reason', () => {
  const font = createSampleFont();
  const env = treatmentEnv(font, 'm-light');
  const plan = (type, node, params, glyph = 'n') => /** @type {any} */ (treatments)[type].plan(font.glyphs[glyph].layers['m-light'], node, params, env);
  assert.match(plan('roundCorner', 'n2', { radius: 60 }).reason, /needs 60u of each side, and the sides are 500u and 40u/);
  assert.match(plan('roundCorner', 'n7', { radius: 10 }).reason, /smooth point, not a corner/);
  assert.match(plan('chamfer', 'n2', { length: 0 }).reason, /length must be more than 0/);
  assert.match(plan('chamfer', 'n2', { length: 0.4 }).reason, /under 1u, so rounding on commit/);
  assert.match(plan('chamfer', 'n2', { length: 5, minTurn: 95 }).reason, /turns 90°, less than 95°/);
  // An open path's end is not a corner.
  const open = makeLayer('x', 'm', 100, [{ closed: false, points: [[0, 0], [100, 0], [100, 100]] }]);
  assert.match(/** @type {any} */ (treatments).chamfer.plan(open, nodesOf(open)[0].id, { length: 5 }, {}).reason, /end of an open path/);
  // Two cuts that would meet on a shared side: the second is refused when drawn, so the dry run drops it everywhere.
  const pill = { ...font.glyphs.n.layers['m-light'], treatments: [
    { id: 't1', type: 'roundCorner', target: { node: 'n2' }, params: { radius: 20 } },
    { id: 't2', type: 'roundCorner', target: { node: 'n3' }, params: { radius: 20 } },
  ] };
  const r = liveLayer(pill, env);
  assert.deepEqual(r.applied.map((a) => a.id), ['t1']);
  assert.match(r.skipped[0].reason, /meets the cut at the next corner/);
  // A second corner treatment on a corner already cut is refused, not drawn on the moved node.
  const twice = { ...font.glyphs.n.layers['m-light'], treatments: [
    { id: 't1', type: 'roundCorner', target: { node: 'n2' }, params: { radius: 10 } },
    { id: 't2', type: 'chamfer', target: { node: 'n2' }, params: { length: 5 } },
  ] };
  assert.match(liveLayer(twice, env).skipped[0].reason, /already cut by t1 \(roundCorner\)/);
});

test('chamfer: a straight cut the length back along each side, one corner node more', () => {
  const layer = square();
  const corner = nodesOf(layer)[0].id;
  layer.treatments = [{ id: 't1', type: 'chamfer', target: { node: corner }, params: { length: 12 } }];
  const out = liveLayer(layer, {}).layer;
  assert.deepEqual(nodesOf(out).map((p) => [p.x, p.y, p.nodeType]).slice(0, 2), [[0, 12, 'corner'], [12, 0, 'corner']]);
  assert.equal(handlesOf(out).length, 0);
});

test('roundCorner and chamfer: applied in every master and baked, the masters stay compatible', async () => {
  const s = fresh('n');
  const r = await runCommand(s, "apply roundCorner 'n / all >> corner[convex]' --radius 10 --bake");
  assert.equal(r.corners, 6);
  const c = await runCommand(s, "apply chamfer 'n / all >> corner[concave]' --length 0.25stem --bake");
  assert.equal(c.corners, 2);
  const g = s.font.glyphs.n;
  assert.deepEqual(checkCompatibility(g.layers), []);
  // 12 nodes, one more per rounded or chamfered corner.
  assert.equal(nodesOf(g.layers['m-light']).length, 12 + 6 + 2);
  assert.ok(g.layers['m-light'].paths[0].points.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y)), 'rounding on commit');
});

test('roundCorner and chamfer: one cut per corner, whichever treatment comes first', () => {
  const font = createSampleFont();
  const env = treatmentEnv(font, 'm-light');
  const base = font.glyphs.v.layers['m-light'];
  const round = { id: 't1', type: 'roundCorner', target: { node: 'n6' }, params: { radius: 10 } };
  const trap = { id: 't2', type: 'inkTrap', target: { node: 'n6' }, params: { depth: 10, aperture: 10 } };
  for (const [first, second] of [[round, trap], [trap, round]]) {
    const r = liveLayer({ ...base, treatments: [first, second] }, env);
    assert.deepEqual(r.applied.map((a) => a.id), [first.id]);
    assert.match(r.skipped[0].reason, new RegExp(`already cut by ${first.id} \\(${first.type}\\)`));
  }
});

test('roundCorner and chamfer: the stem is measured whichever way the path runs', () => {
  const ccw = makeLayer('l', 'm', 100, [{ closed: true, points: [[0, 0], [40, 0], [40, 200], [0, 200]] }]);
  const cw = makeLayer('l', 'm', 100, [{ closed: true, points: [[0, 0], [0, 200], [40, 200], [40, 0]] }]);
  for (const layer of [ccw, cw]) {
    const r = /** @type {any} */ (treatments).chamfer.plan(layer, nodesOf(layer)[0].id, { length: '0.25stem' }, {});
    assert.equal(r.stem, 40);
    assert.equal(r.length, 10);
  }
  // On the sample n: a quarter stem is 10 units in Light and 27.5 in Bold.
  const font = createSampleFont();
  for (const [m, want] of [['m-light', 10], ['m-bold', 27.5]]) {
    const layer = { ...font.glyphs.n.layers[m], treatments: [{ id: 't1', type: 'roundCorner', target: { node: 'n2' }, params: { radius: '0.25stem' } }] };
    assert.equal(liveLayer(layer, treatmentEnv(font, m)).applied[0].radius, want);
  }
});

test('roundCorner and chamfer refuse spikes, zero-length sides and quadratic sides', () => {
  const spike = makeLayer('s', 'm', 100, [{ closed: true, points: [[0, 0], [200, 0], [0, 2], [-50, 50]] }]);
  assert.match(/** @type {any} */ (treatments).roundCorner.plan(spike, nodesOf(spike)[1].id, { radius: 1 }, {}).reason, /a spike/);
  const zero = makeLayer('z', 'm', 100, [{ closed: true, points: [[0, 0], [0, 0], [100, 0], [100, 100]] }]);
  assert.match(/** @type {any} */ (treatments).chamfer.plan(zero, nodesOf(zero)[1].id, { length: 5 }, {}).reason, /zero-length segment/);
  const quad = makeLayer('q', 'm', 100, [{ closed: true, points: [[0, 0], [100, 0], [100, 100], [50, 150, 'o'], [0, 100]] }]);
  assert.match(/** @type {any} */ (treatments).chamfer.plan(quad, nodesOf(quad)[3].id, { length: 5 }, {}).reason, /quadratic side/);
});

test('roundCorner on a curved side: cut by arc length, and the radius drawn is reported', async () => {
  const { cubicTAtArc, cubicLength, cubicAt } = await import('../src/core/geometry.js');
  const { segmentsAtNode, segmentCubic } = await import('../src/core/model.js');
  const font = createSampleFont();
  const base = font.glyphs.n.layers['m-light'];
  const hit = findPoint(base, 'n19');
  const cin = segmentCubic(hit.path, segmentsAtNode(hit.path, hit.index).incoming);
  const layer = { ...base, treatments: [{ id: 't1', type: 'roundCorner', target: { node: 'n19' }, params: { radius: 15 } }] };
  const r = liveLayer(layer, treatmentEnv(font, 'm-light'));
  const a = r.applied[0];
  const turn = a.turn;
  const d = 15 * Math.tan((turn * Math.PI) / 360);
  const want = cubicAt(cin, cubicTAtArc(cin, 1 - d / cubicLength(cin)));
  const got = findPoint(r.layer, 'n19').point;
  assert.ok(Math.hypot(got.x - want.x, got.y - want.y) < 1e-6, `cut at (${got.x}, ${got.y}), expected (${want.x}, ${want.y})`);
  assert.ok(Math.abs(a.drawnRadius - 15) > 0.5, `drawnRadius ${a.drawnRadius} is the radius asked for; on a curved side it should be the circle actually drawn`);
});

test('#514: P and b keep their whole bowl, and an X is two strokes that cross, from any start node', () => {
  const read = (/** @type {number[][][]} */ loops) => {
    const paths = makeLayer('g', 'm', 500, loops.map((points) => ({ closed: true, points }))).paths;
    const sk = skeletonOf(paths, { spacing: 8, reach: 10 });
    assert.ok(!('reason' in sk), 'reason' in sk ? sk.reason : '');
    const j = joinedSkeleton(/** @type {any} */ (sk), paths);
    assert.ok(!('reason' in j), 'reason' in j ? j.reason : '');
    return { sk: /** @type {any} */ (sk), j: /** @type {any} */ (j) };
  };
  const length = (/** @type {{ x: number, y: number }[]} */ p) => p.reduce((s, q, i) => (i ? s + Math.hypot(q.x - p[i - 1].x, q.y - p[i - 1].y) : 0), 0);
  const turned = (/** @type {number[][]} */ l, /** @type {number} */ k) => [...l.slice(k % l.length), ...l.slice(0, k % l.length)];
  // Square letters of stem 80: the stem's line is 700 long, and the bowl's the rectangle down the middle of its ink.
  const P = [[[0, 0], [80, 0], [80, 300], [400, 300], [400, 700], [0, 700]], [[80, 380], [80, 620], [320, 620], [320, 380]]];
  const b = [[[0, 0], [400, 0], [400, 420], [80, 420], [80, 700], [0, 700]], [[80, 80], [80, 340], [320, 340], [320, 80]]];
  for (const [name, [outer, counter], long] of /** @type {[string, number[][][], number][]} */ ([['P', P, 700 - 40 + 320 + 320 + 320], ['b', b, 700 - 40 + 320 + 340 + 320]])) {
    for (let i = 0; i < outer.length; i++) for (let k = 0; k < counter.length; k++) {
      const { j } = read([turned(outer, i), turned(counter, k)]);
      const all = j.strokes.reduce((/** @type {number} */ s, /** @type {any} */ x) => s + length(x.points), 0);
      assert.ok(Math.abs(all - long) < 45, `${name} from nodes ${i} and ${k}: ${Math.round(all)} of centre line, drawn ${long}`);
    }
  }
  const X = [[0, 0], [100, 0], [200, 280], [300, 0], [400, 0], [250, 350], [400, 700], [300, 700], [200, 420], [100, 700], [0, 700], [150, 350]];
  for (let i = 0; i < X.length; i++) {
    const { sk, j } = read([turned(X, i)]);
    assert.equal(sk.branches.length, 4, `X from node ${i}: four arms, and no piece between them`);
    assert.ok(sk.junctions.every((/** @type {any} */ J) => J.ends.every((/** @type {any} */ e) => sk.branches[e.branch])), 'every end at a junction names a branch that is there');
    assert.equal(j.strokes.length, 2, `X from node ${i}: two strokes`);
    for (const s of j.strokes) assert.ok(Math.abs(length(s.points) - Math.hypot(300, 700)) < 12, `an X stroke ${Math.round(length(s.points))} long`);
    const r = /** @type {any} */ (inline.plan(makeLayer('g', 'm', 500, [{ closed: true, points: turned(X, i) }]), 'shape:*', { width: 15 }, { unitsPerEm: 1000 }));
    assert.ok(r.ok, `an inline on the X from node ${i}: ${r.reason}`);
  }
});

test('#675: a blunter shoulder pairs with a clear corner at the other wall, from any start node, and a tip does not', () => {
  const starts = (/** @type {any[][]} */ p) => p.flatMap((c, i) => (c[2] === 'o' ? [] : [makeLayer('g', 'm', 600, [{ closed: true, points: [...p.slice(i), ...p.slice(0, i)] }])]));
  const branch = (/** @type {any} */ layer) => /** @type {any} */ (skeletonOf(layer.paths, { spacing: 8, reach: 10, blunt: true })).branches[0];
  const plan = (/** @type {any} */ layer) => /** @type {any} */ (inline.plan(layer, 'shape:*', { end: 'through', width: '0.15stem' }, { unitsPerEm: 1000 }));
  /** A bar five widths long with a cap of two cubics: its depth, left and right handles and how far its tip is off the axis, in widths. */
  const bar = (/** @type {number} */ s, /** @type {number} */ depth, /** @type {number} */ hl, /** @type {number} */ hr, off = 0) => {
    const r = s / 2, H = 5 * s, y = depth * s, x = off * s;
    return [[-r, 0], [r, 0], [r, H], [r, H + y * hr, 'o'], [x + (r - x) * hr, H + y, 'o'], [x, H + y, 'smooth'], [x - (r + x) * hl, H + y, 'o'], [-r, H + y * hl, 'o'], [-r, H]];
  };
  const steep = [[0, 0], [100, 0], [100, 600 + 50 * Math.tan((50 * Math.PI) / 180)], [0, 600 - 50 * Math.tan((50 * Math.PI) / 180)]];
  for (const [name, p] of /** @type {[string, any[][]][]} */ ([['a lopsided cap', bar(100, 0.25, 0.3, 0.8)], ['a cut of 50°', steep]])) for (const [i, layer] of starts(p).entries()) {
    assert.deepEqual(branch(layer).ends, ['cut', 'cut'], `${name} from start ${i}`);
    assert.ok(plan(layer).ok, `${name} from start ${i}: ${plan(layer).reason}`);
  }
  // The tip of this cap turns 30° or more beside one clear shoulder. Read as a corner, it put the channel 47 units off.
  for (const [i, layer] of starts(bar(160, 0.4, 0.3, 0.1, 0.1)).entries()) {
    assert.deepEqual([...branch(layer).ends].sort(), ['cut', 'round'], `an off-centre tip from start ${i}`);
    for (const c of plan(layer).opened[0].contours) for (const s of c) if (!s.keep && s.kind === 'node' && s.y > 400) assert.ok(Math.abs(Math.abs(s.x) - 12) < 3, `start ${i}: the channel's edge at ${s.x}`);
  }
  // Two soft shoulders alike, one of which turns just over 40° at some starts: both lie well inside the walls, so this is a round
  // end. Without the limit of 0.85 the pair was read as a cut, 41 units off.
  // The second cap's tip is far off the axis, 0.6 of the way to a wall: with that limit the channel went 23 units off.
  for (const p of [bar(160, 0.5, 0.1, 0.1), bar(180, 0.25, 0.5, 0.1, 0.3)]) for (const [i, layer] of starts(p).entries()) {
    const through = /** @type {any} */ (inline.plan(layer, 'shape:*', { end: 'through', width: 12 }, { unitsPerEm: 1000 }));
    assert.ok(through.ok, through.reason);
    for (const c of through.opened[0].contours) for (const s of c) if (!s.keep && s.kind === 'node' && s.y > 400) assert.ok(Math.abs(Math.abs(s.x) - 6) < 3, `a deep soft cap from start ${i}: the channel's edge at ${s.x}`);
  }
  // A bent stroke cut at 50° at both ends: each end's corners are judged across the stroke at that end, not at the other.
  const k50 = 50 * Math.tan((50 * Math.PI) / 180);
  for (const [i, layer] of starts([[0, 0], [600 - k50, 0], [600 + k50, 100], [100, 100], [100, 600 + k50], [0, 600 - k50]]).entries()) assert.deepEqual(branch(layer).ends, ['cut', 'cut'], `an elbow from start ${i}`);
  // Flow lines read an end as they did: their strands run into a cut's corners, and a steep one leaves no room for them. A bar cut at
  // 51° and a tapered one cut at 49° keep eight strands at the default weight.
  const k51 = 40 * Math.tan((51 * Math.PI) / 180);
  for (const p of [[[0, 0], [80, 0], [80, 400 + k51], [0, 400 - k51]], [[-50, 0], [50, 0], [30, 434.5], [-30, 365.5]]]) for (const layer of starts(p)) {
    const flow = /** @type {any} */ (fillLines.plan(layer, 'shape:*', { pattern: 'flow' }, { unitsPerEm: 1000 }));
    assert.ok(flow.ok, flow.reason);
  }
  // A side that turns twice, by 34° and then 48°, has both corners at one wall: no cut. Read as one, the channel went 59 units off.
  for (const [i, layer] of starts([[-80, 0], [80, 0], [80, 800], [68.8, 816.6], [37.1, 821, 'o'], [24, 856, 'o'], [0, 856, 'smooth'], [-64, 856, 'o'], [-80, 844.8, 'o'], [-80, 800]]).entries()) {
    assert.deepEqual([...branch(layer).ends].sort(), ['cut', 'round'], `a side that turns twice from start ${i}`);
    for (const c of plan(layer).opened[0].contours) for (const s of c) if (!s.keep && s.kind === 'node' && s.y > 400) assert.ok(Math.abs(Math.abs(s.x) - 12) < 6, `start ${i}: the channel's edge at ${s.x}`);
  }
  // The walls run to the sample before a corner placed between samples, so a straight side stays straight up to its cap.
  for (const layer of starts(bar(80, 0.2, 0.75, 0.75))) for (const w of [branch(layer).a, branch(layer).b]) for (const v of w) if (v.y > 10 && v.y < 400) assert.ok(40 - Math.abs(v.x) < 0.1, `the side at ${v.x}, ${v.y}`);
});

// Issue #461, slice 1: the skeleton with its joins, for an inline that follows the ink's centre line.
test('#461 slice 1: joinedSkeleton carries centre lines through junctions: T, H, a crossing and a ring', () => {
  const read = (/** @type {number[][][]} */ loops) => {
    const paths = makeLayer('g', 'm', 500, loops.map((points) => ({ closed: true, points }))).paths;
    const sk = skeletonOf(paths, { spacing: 8, reach: 10 });
    assert.ok(!('reason' in sk), 'reason' in sk ? sk.reason : '');
    const j = joinedSkeleton(/** @type {any} */ (sk), paths);
    assert.ok(!('reason' in j), 'reason' in j ? j.reason : '');
    return /** @type {any} */ (j);
  };
  const near = (/** @type {any} */ p, /** @type {number} */ x, /** @type {number} */ y, tol = 2) => Math.hypot(p.x - x, p.y - y) <= tol;
  const ends = (/** @type {any} */ s) => [s.points[0], s.points[s.points.length - 1]];
  const straight = (/** @type {any} */ s, /** @type {'x' | 'y'} */ axis, /** @type {number} */ v) => s.points.every((/** @type {any} */ p) => Math.abs(p[axis] - v) <= 1);

  // T: the bar runs through, unbroken; the stem meets the bar's centre line.
  const T = read([[[150, 0], [250, 0], [250, 600], [400, 600], [400, 700], [0, 700], [0, 600], [150, 600]]]);
  assert.equal(T.strokes.length, 2);
  const bar = T.strokes.find((s) => s.ends.join() === 'cut,cut'), stem = T.strokes.find((s) => s.ends.includes('meet'));
  assert.ok(bar && stem, 'one stroke through, one that meets it');
  assert.ok(straight(bar, 'y', 650) && ends(bar).some((p) => near(p, 0, 650)) && ends(bar).some((p) => near(p, 400, 650)), 'the bar runs from edge to edge on y 650');
  assert.ok(straight(stem, 'x', 200) && ends(stem).some((p) => near(p, 200, 0)) && ends(stem).some((p) => near(p, 200, 650)), 'the stem runs from its foot to the bar\'s centre line');
  assert.ok(bar.widths.every((w) => Math.abs(w - 100) <= 2) && stem.widths.every((w) => Math.abs(w - 100) <= 2), 'widths are the strokes\' 100 units');
  assert.deepEqual(T.joins.map((j) => ({ through: j.through.length, meet: j.meet.length })), [{ through: 1, meet: 1 }]);

  // H: two stems through; the bar meets both, centre line to centre line.
  const H = read([[[0, 0], [100, 0], [100, 300], [300, 300], [300, 0], [400, 0], [400, 700], [300, 700], [300, 400], [100, 400], [100, 700], [0, 700]]]);
  assert.equal(H.strokes.length, 3);
  const hbar = H.strokes.find((s) => s.ends.join() === 'meet,meet');
  assert.ok(hbar && straight(hbar, 'y', 350) && ends(hbar).some((p) => near(p, 50, 350)) && ends(hbar).some((p) => near(p, 350, 350)), 'the bar spans 50 to 350 on y 350');
  assert.equal(H.strokes.filter((s) => s.ends.join() === 'cut,cut' && (straight(s, 'x', 50) || straight(s, 'x', 350))).length, 2, 'both stems run foot to top');

  // A plus: two strokes cross, each through the junction; nothing meets.
  const plus = read([[[150, 0], [250, 0], [250, 300], [400, 300], [400, 400], [250, 400], [250, 700], [150, 700], [150, 400], [0, 400], [0, 300], [150, 300]]]);
  assert.equal(plus.strokes.length, 2);
  assert.deepEqual(plus.joins.map((j) => ({ through: j.through.length, meet: j.meet.length })), [{ through: 2, meet: 0 }]);

  // A ring has no junction: one closed stroke round the middle of the wall.
  const ring = read([[[0, 0], [400, 0], [400, 700], [0, 700]], [[100, 100], [100, 600], [300, 600], [300, 100]]]);
  assert.equal(ring.strokes.length, 1);
  assert.ok(ring.strokes[0].closed && ring.joins.length === 0);
  assert.ok(ring.strokes[0].points.every((p) => Math.min(Math.abs(p.x - 50), Math.abs(p.x - 350), Math.abs(p.y - 50), Math.abs(p.y - 650)) <= 10), 'the ring runs round the wall\'s middle');
});

test('#461 slice 1: the sample n joins the same way in both masters: the stem runs through the shoulder to the nub, the arch meets it', () => {
  const font = createSampleFont();
  for (const m of ['m-light', 'm-bold']) {
    const sk = skeletonOf(font.glyphs.n.layers[m].paths, { spacing: 8, reach: 10 });
    assert.ok(!('reason' in sk));
    const j = /** @type {any} */ (joinedSkeleton(/** @type {any} */ (sk), font.glyphs.n.layers[m].paths));
    assert.deepEqual(j.strokes.map((/** @type {any} */ s) => s.ends.join('-')), ['cut-cut', 'meet-cut'], m);
    const [stem, arch] = j.strokes;
    assert.ok(stem.points.every((p) => Math.abs(p.x - stem.points[0].x) <= 2), `${m}: the stem is one plumb line from foot to nub`);
    assert.ok(Math.abs(arch.points[0].x - stem.points[0].x) <= 2, `${m}: the arch starts on the stem's centre line`);
    assert.deepEqual(j.joins.map((x) => ({ through: x.through, meet: x.meet })), [{ through: [0], meet: [1] }]);
  }
});

test('#461 slice 1 review: closing segments, own strokes, the 50° ceiling, narrow H, an A\'s apex and collinear pieces', () => {
  const read = (/** @type {number[][][]} */ loops) => {
    const paths = makeLayer('g', 'm', 500, loops.map((points) => ({ closed: true, points }))).paths;
    const sk = skeletonOf(paths, { spacing: 8, reach: 10 });
    assert.ok(!('reason' in sk), 'reason' in sk ? sk.reason : '');
    const j = joinedSkeleton(/** @type {any} */ (sk), paths);
    assert.ok(!('reason' in j), 'reason' in j ? j.reason : '');
    return { sk: /** @type {any} */ (sk), j: /** @type {any} */ (j) };
  };
  const near = (/** @type {any} */ p, /** @type {number} */ x, /** @type {number} */ y) => Math.hypot(p.x - x, p.y - y) <= 2;
  // A square 8: the ring closes at one of the bar's junctions; the bar meets the ring's centre line at both.
  const eight = read([[[0, 0], [400, 0], [400, 700], [0, 700]], [[100, 100], [100, 300], [300, 300], [300, 100]], [[100, 400], [100, 600], [300, 600], [300, 400]]]).j;
  const bar = eight.strokes.find((s) => s.ends.join() === 'meet,meet');
  assert.ok(bar, 'the bar meets the ring at both ends');
  const barEnds = [bar.points[0], bar.points[bar.points.length - 1]];
  assert.ok(barEnds.some((p) => near(p, 50, 350)) && barEnds.some((p) => near(p, 350, 350)), `the bar runs 50 to 350 on y 350, not ${JSON.stringify(barEnds)}`);
  // A ring with a tab: the tab meets the ring's right wall at its centre line, on the segment that closes the ring.
  const tab = read([[[0, 0], [400, 0], [400, 300], [650, 300], [650, 400], [400, 400], [400, 700], [0, 700]], [[100, 100], [100, 600], [300, 600], [300, 100]]]).j;
  const t = tab.strokes.find((s) => !s.closed);
  assert.ok(t && [t.points[0], t.points[t.points.length - 1]].some((p) => near(p, 350, 350)), 'the tab meets the wall at 350, 350');
  // A round 6: the bowl's end meets its own stroke's stem, not its own point (no zero-length segment).
  const C = { x: 250, y: 200 }, top = 180 - (Math.acos(-0.5) * 180) / Math.PI;
  const six = [[150, 700], [50, 700]];
  for (let a = 180; a <= 360 + top; a += 4) six.push([C.x + 200 * Math.cos((a * Math.PI) / 180), C.y + 200 * Math.sin((a * Math.PI) / 180)]);
  const counter = [];
  for (let a = 360; a > 0; a -= 8) counter.push([C.x + 100 * Math.cos((a * Math.PI) / 180), C.y + 100 * Math.sin((a * Math.PI) / 180)]);
  let meets = 0;
  for (const s of read([six, counter]).j.strokes) {
    for (const end of s.ends.flatMap((e, i) => (e === 'meet' ? [i] : []))) {
      const pts = end ? [...s.points].reverse() : s.points;
      assert.ok(Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) > 1, 'a meeting end is carried somewhere, not copied');
      const rest = pts.slice(2);
      const onOwn = rest.some((p, i) => i + 1 < rest.length && lineNearest(p, rest[i + 1], pts[0]).distance < 1);
      assert.ok(onOwn, 'the bowl\'s end lands on its own stroke\'s centre line further along');
      meets++;
    }
  }
  assert.ok(meets > 0, 'the 6 has an end that meets');
  // A Y of three arms at 120°: every pair turns 60°, over the 50° ceiling, so none runs through and all three meet the centre.
  const { sk, j: y } = read([[[391.5, 181.7], [441.5, 268.3], [250, 378.9], [250, 600], [150, 600], [150, 378.9], [-41.5, 268.3], [8.5, 181.7], [200, 292.3]]]);
  assert.equal(y.strokes.length, 3);
  assert.deepEqual(y.joins.map((x) => ({ through: x.through.length, meet: x.meet.length })), [{ through: 0, meet: 3 }]);
  const centres = y.strokes.map((s) => (s.ends[0] === 'meet' ? s.points[0] : s.points[s.points.length - 1]));
  assert.ok(centres.every((p) => near(p, 200, 350)), 'all three arms meet at the centre');
  assert.ok(centres.every((p) => p !== sk.junctions[0].at && p !== y.joins[0].at) && centres[0] !== centres[1], 'each stroke holds its own copy of the centre');
  assert.notEqual(y.joins[0].at, sk.junctions[0].at, 'the join holds its own copy too');
  // An H with a narrow counter: skeletonOf merges its two junctions into one, and the stems still run
  // up their own sides (not a left foot into a right top), and the bar still meets both stems.
  for (const c of [40, 80, 120]) {
    const R = 100 + c;
    const narrow = read([[[0, 0], [100, 0], [100, 300], [R, 300], [R, 0], [R + 100, 0], [R + 100, 700], [R, 700], [R, 400], [100, 400], [100, 700], [0, 700]]]).j;
    assert.deepEqual(narrow.strokes.map((/** @type {any} */ s) => s.closed ? 'closed' : s.ends.join('-')).sort(), ['cut-cut', 'cut-cut', 'meet-meet'], `counter ${c}`);
    for (const x of [50, R + 50]) assert.ok(narrow.strokes.some((/** @type {any} */ s) => s.ends.join() === 'cut,cut' && s.points.every((/** @type {any} */ p) => Math.abs(p.x - x) <= 2)), `counter ${c}: a stem runs plumb at x ${x}`);
    const hb = narrow.strokes.find((/** @type {any} */ s) => s.ends.join() === 'meet,meet');
    const hbEnds = [hb.points[0], hb.points[hb.points.length - 1]];
    assert.ok(hbEnds.some((p) => near(p, 50, 350)) && hbEnds.some((p) => near(p, R + 50, 350)), `counter ${c}: the bar runs 50 to ${R + 50} on y 350, not ${JSON.stringify(hbEnds)}`);
  }
  // Thin strokes: the same T, H and plus at weight 20 still run through (their trimmed ends sit well
  // past two and a half junction radii apart), and every point carries its width.
  for (const [name, loops, through] of /** @type {[string, number[][][], number][]} */ ([
    ['T', [[[190, 0], [210, 0], [210, 640], [400, 640], [400, 660], [0, 660], [0, 640], [190, 640]]], 1],
    ['H', [[[0, 0], [20, 0], [20, 340], [380, 340], [380, 0], [400, 0], [400, 700], [380, 700], [380, 360], [20, 360], [20, 700], [0, 700]]], 1],
    ['plus', [[[190, 0], [210, 0], [210, 340], [400, 340], [400, 360], [210, 360], [210, 700], [190, 700], [190, 360], [0, 360], [0, 340], [190, 340]]], 2],
  ])) {
    const thin = read(loops).j;
    assert.ok(thin.joins.every((/** @type {any} */ x) => x.through.length === through), `${name} at weight 20: ${through} stroke(s) through each join`);
    assert.ok(thin.strokes.every((/** @type {any} */ s) => s.points.length === s.widths.length && s.widths.every((/** @type {number} */ w) => Math.abs(w - 20) <= 1)), `${name}: a width of 20 for every point`);
  }
  // A narrow A of two butt legs: its centre lines cross far above the junction, so the join is refused with a reason, not drawn as a hook.
  const aPaths = makeLayer('g', 'm', 500, [{ closed: true, points: [[0, 0], [80, 0], [130, 500], [180, 0], [260, 0], [160, 700], [100, 700]] }]).paths;
  const narrowA = skeletonOf(aPaths, { spacing: 8, reach: 10 });
  assert.ok(!('reason' in narrowA), 'skeletonOf reads the narrow A');
  assert.match(/** @type {any} */ (joinedSkeleton(/** @type {any} */ (narrowA), aPaths)).reason ?? 'drawn', /no clear stroke to meet/);
  // Rings with tabs round a small counter (one merged junction): no line runs over the counter, and
  // no long piece the joiner adds (a bridge or a carried end) cuts across another stroke's centre line;
  // a shape it cannot read says why. Each shape's outcome is pinned.
  const crossesAnother = (/** @type {any} */ j) => {
    const segs = j.strokes.flatMap((/** @type {any} */ st, /** @type {number} */ k) => st.points.slice(0, -1).map((/** @type {any} */ p, /** @type {number} */ i) => ({ k, a: p, b: st.points[i + 1] })));
    const x = (/** @type {any} */ p, /** @type {any} */ q, /** @type {any} */ r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    for (const s1 of segs) {
      if (Math.hypot(s1.b.x - s1.a.x, s1.b.y - s1.a.y) <= 20) continue;
      for (const s2 of segs) {
        if (s2 === s1 || (s2.k === s1.k && (s2.a === s1.b || s2.b === s1.a))) continue;
        if ([s2.a, s2.b].some((p) => Math.min(Math.hypot(p.x - s1.a.x, p.y - s1.a.y), Math.hypot(p.x - s1.b.x, p.y - s1.b.y)) < 1)) continue;
        if (x(s1.a, s1.b, s2.a) * x(s1.a, s1.b, s2.b) < 0 && x(s2.a, s2.b, s1.a) * x(s2.a, s2.b, s1.b) < 0) return `${Math.round(s1.a.x)},${Math.round(s1.a.y)} to ${Math.round(s1.b.x)},${Math.round(s1.b.y)}`;
      }
    }
    return null;
  };
  const tabbed = (/** @type {number[][][]} */ loops) => {
    const paths = makeLayer('g', 'm', 500, loops.map((points) => ({ closed: true, points }))).paths;
    const sk = skeletonOf(paths, { spacing: 8, reach: 10 });
    assert.ok(!('reason' in sk), 'skeletonOf reads the ring');
    return /** @type {any} */ (joinedSkeleton(/** @type {any} */ (sk), paths));
  };
  for (const [name, loops, drawn] of /** @type {[string, number[][][], boolean][]} */ ([
    ['one tab mid-wall', [[[0, 0], [400, 0], [400, 300], [650, 300], [650, 400], [400, 400], [400, 700], [0, 700]], [[100, 100], [100, 600], [300, 600], [300, 100]]], true],
    ['thin ring, thin tab near a corner', [[[0, 0], [440, 0], [440, 25], [600, 25], [600, 45], [440, 45], [440, 340], [0, 340]], [[20, 20], [20, 320], [420, 320], [420, 20]]], true],
    ['small ring, tab drawn as an arrowhead', [[[0, 0], [120, 0], [120, 30], [280, 30], [280, 90], [120, 90], [120, 120], [0, 120]], [[40, 40], [40, 80], [80, 80], [80, 40]]], false],
    ['four tabs, counter 120', [[[40, 190], [150, 190], [150, 30], [250, 30], [250, 190], [360, 190], [360, 300], [520, 300], [520, 400], [360, 400], [360, 510], [250, 510], [250, 670], [150, 670], [150, 510], [40, 510], [40, 400], [-120, 400], [-120, 300], [40, 300]], [[140, 290], [140, 410], [260, 410], [260, 290]]], false],
    ['two tabs, counter 40', [[[80, 190], [320, 190], [320, 300], [480, 300], [480, 400], [320, 400], [320, 510], [80, 510], [80, 400], [-80, 400], [-80, 300], [80, 300]], [[180, 290], [180, 410], [220, 410], [220, 290]]], false],
    ['four tabs, counter 80 by 120', [[[50, 180], [150, 180], [150, 20], [250, 20], [250, 180], [350, 180], [350, 300], [510, 300], [510, 400], [350, 400], [350, 520], [250, 520], [250, 680], [150, 680], [150, 520], [50, 520], [50, 400], [-110, 400], [-110, 300], [50, 300]], [[160, 290], [160, 410], [240, 410], [240, 290]]], false],
    ['small ring, counter 40', [[[120, 270], [170, 270], [170, 110], [230, 110], [230, 270], [280, 270], [280, 320], [440, 320], [440, 380], [280, 380], [280, 430], [230, 430], [230, 590], [170, 590], [170, 430], [120, 430], [120, 380], [-40, 380], [-40, 320], [120, 320]], [[180, 330], [180, 370], [220, 370], [220, 330]]], false],
  ])) {
    const j = tabbed(loops);
    assert.equal(!('reason' in j), drawn, `${name}: ${drawn ? 'drawn' : 'refused'}, not ${'reason' in j ? j.reason : 'drawn'}`);
    if ('reason' in j) { assert.match(j.reason, /no clear stroke to meet|cannot be read/); continue; }
    const counter = loops[1];
    const overCounter = (/** @type {any} */ p) => p.x > counter[0][0] && p.x < counter[2][0] && p.y > counter[0][1] && p.y < counter[1][1];
    for (const st of j.strokes) for (let i = 0; i + 1 < st.points.length; i++) {
      const a = st.points[i], b = st.points[i + 1];
      for (let t = 0.1; t < 1; t += 0.1) assert.ok(!overCounter({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }), `${name}: no line runs over the counter (${Math.round(a.x)},${Math.round(a.y)} to ${Math.round(b.x)},${Math.round(b.y)})`);
      assert.ok(Math.hypot(b.x - a.x, b.y - a.y) > 1e-6, `${name}: no zero-length piece`);
    }
    assert.equal(crossesAnother(j), null, `${name}: no added piece cuts across another stroke`);
  }
  // A block with a tab beside a small counter: nothing pairs (the ring's ends would bridge round the
  // counter's corner), so the tab and both ends of the ring meet at the junction's centre, inside the ink.
  const block = tabbed([[[0, 0], [320, 0], [320, 130], [520, 130], [520, 190], [320, 190], [320, 320], [0, 320]], [[120, 120], [120, 200], [200, 200], [200, 120]]]);
  assert.ok(!('reason' in block), 'reason' in block ? block.reason : '');
  assert.deepEqual(block.joins.map((/** @type {any} */ x) => ({ through: x.through.length, meet: x.meet.length })), [{ through: 0, meet: 3 }]);
  assert.equal(crossesAnother(block), null);
  // An A: the diagonals meet at the apex, though the crossing is far from the trimmed end (an acute meeting).
  const A = read([[[79.3, -6.3], [101.6, 97.5], [298.4, 97.5], [320.7, -6.3], [379.3, 6.3], [229.3, 706.3], [200, 700], [170.7, 706.3], [20.7, 6.3]], [[200, 556.8], [288.8, 142.5], [111.2, 142.5]]]).j;
  const leg = A.strokes.find((/** @type {any} */ s) => s.ends.join() === 'cut,meet');
  assert.ok(leg && Math.hypot(leg.points[leg.points.length - 1].x - 200, leg.points[leg.points.length - 1].y - 703) <= 8, 'the left diagonal runs to the apex');
  // A bar over two stems, turned 25° and 77°: the bar's three collinear pieces are one stroke, whatever the sampling.
  for (const deg of [0, 25, 77]) {
    const r = (deg * Math.PI) / 180, turn = (/** @type {number[]} */ [x, y]) => [200 + (x - 200) * Math.cos(r) - (y - 350) * Math.sin(r), 350 + (x - 200) * Math.sin(r) + (y - 350) * Math.cos(r)];
    const pi = read([[[0, 600], [130, 600], [130, 0], [210, 0], [210, 600], [290, 600], [290, 0], [370, 0], [370, 600], [500, 600], [500, 700], [0, 700]].map(turn)]).j;
    assert.deepEqual(pi.strokes.map((/** @type {any} */ s) => s.branches.length).sort(), [1, 1, 3], `turned ${deg}°: the bar is one stroke of three pieces`);
  }
});

// Issue #461, slice 2b: the inline, one channel along each stroke's centre line.
/** How many pairs of a closed loop's sides cross. @param {{ x: number, y: number }[]} l */
const selfCrossings = (l) => {
  const side = (/** @type {any} */ a, /** @type {any} */ b, /** @type {any} */ p) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
  let n = 0;
  for (let i = 0; i < l.length; i++) for (let j = i + 2; j < l.length; j++) {
    const a = l[i], b = l[i + 1], c = l[j], d = l[(j + 1) % l.length];
    if ((i || j < l.length - 1) && side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) n++;
  }
  return n;
};
/** A one-glyph, two-master stand-in: each master's layer read from its own loops, the first master first. */
const inlineGlyph = (/** @type {number[][][]} */ light, /** @type {number[][][]} */ bold = light) => {
  const layers = { 'm-light': makeLayer('g', 'm-light', 500, light.map((points) => ({ closed: true, points }))), 'm-bold': makeLayer('g', 'm-bold', 500, bold.map((points) => ({ closed: true, points }))) };
  const glyphs = { g: { layers } };
  const plan = (/** @type {'m-light' | 'm-bold'} */ m, params = {}) => /** @type {any} */ (inline.plan(layers[m], 'shape:*', params, { unitsPerEm: 1000, glyphs, master: { id: m, name: m === 'm-light' ? 'Light' : 'Bold' } }));
  return { layers, plan };
};
test('#514: each limit of a junction\'s joins holds on both sides of it, on junctions drawn by hand', () => {
  const at = (/** @type {number} */ x, /** @type {number} */ y) => ({ x, y });
  /** A branch 40 wide along a centre line, both ends at the junction or the first one cut. */
  const branch = (/** @type {{ x: number, y: number }[]} */ c, ends = ['cut', 'junction']) => {
    const across = c.map((p, i) => {
      const a = c[Math.max(0, i - 1)], b = c[Math.min(c.length - 1, i + 1)], l = Math.hypot(b.x - a.x, b.y - a.y);
      return { x: (-(b.y - a.y) / l) * 20, y: ((b.x - a.x) / l) * 20 };
    });
    return { a: c.map((p, i) => at(p.x + across[i].x, p.y + across[i].y)), b: c.map((p, i) => at(p.x - across[i].x, p.y - across[i].y)), closed: false, ends, walls: [0, 0] };
  };
  const box = (/** @type {number[]} */ ...[x0, y0, x1, y1]) => makeLayer('g', 'm', 600, [{ closed: true, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] }]).paths[0];
  const block = box(0, 0, 1000, 1000);
  const join = (/** @type {any[]} */ branches, /** @type {any} */ J, paths = [block]) => /** @type {any} */ (joinedSkeleton(/** @type {any} */ ({ branches, junctions: [J] }), paths));
  /** One stroke running right to (500, 500), carried to a junction's centre dx, dy from there. */
  const run = Array.from({ length: 51 }, (_, i) => at(300 + 4 * i, 500));
  const carried = (/** @type {number} */ dx, /** @type {number} */ dy, line = run) => {
    const end = line[line.length - 1];
    return join([branch(line)], { at: at(end.x + dx, end.y + dy), r: 50, ends: [{ branch: 0, side: 1 }] }).reason ?? 'joined';
  };
  const turned = (/** @type {number} */ length, /** @type {number} */ deg) => carried(length * Math.cos((deg * Math.PI) / 180), length * Math.sin((deg * Math.PI) / 180));
  // Half the stroke's width to the side, three radii ahead, and 60 degrees off its way.
  assert.equal(carried(100, 19.5), 'joined');
  assert.match(carried(100, 20.5), /no clear stroke to meet/);
  assert.equal(carried(149, 0), 'joined');
  assert.match(carried(151, 0), /no clear stroke to meet/);
  assert.equal(turned(18, 58), 'joined');
  assert.match(turned(18, 62), /no clear stroke to meet/);
  // ADDED: a piece bending 40 degrees is judged from 20 units on.
  assert.equal(turned(19.5, 40), 'joined');
  assert.match(turned(20.5, 40), /bends more than 30/);
  // LEAD: the way a stroke runs is read over its last 8 units, so a bend of 40 degrees counts once it fills most of them.
  const bent = (/** @type {number} */ units) => {
    const line = [...run, ...Array.from({ length: 10 }, (_, i) => at(501 + i, 500))];
    for (let i = 0; i < units; i++) { const p = line[line.length - 1]; line.push(at(p.x + Math.cos((40 * Math.PI) / 180), p.y + Math.sin((40 * Math.PI) / 180))); }
    return line;
  };
  assert.equal(carried(60, 0, bent(6)), 'joined');
  assert.match(carried(60, 0, bent(7)), /bends more than 30/);
  // Two ends that face each other over a hole are not one stroke: each goes round it, to the junction's centre.
  const facing = [branch(run.slice(0, 26)), branch(run.slice(0, 26).map((p) => at(1000 - p.x, p.y)))];
  const J = { at: at(500, 512), r: 50, ends: [{ branch: 0, side: 1 }, { branch: 1, side: 1 }] };
  assert.equal(join(facing, J).strokes.length, 1, 'with ink between them they are one stroke');
  const holed = join(facing, J, [block, box(490, 495, 510, 505)]);
  assert.deepEqual([holed.strokes?.length, holed.joins?.[0].meet], [2, [0, 1]]);
  // One end has nowhere to go round: a piece that would cross the hole is refused.
  const alone = (/** @type {any[]} */ paths) => join([facing[0]], { ...J, at: at(500, 500), ends: [{ branch: 0, side: 1 }] }, paths).reason ?? 'joined';
  assert.equal(alone([block, box(490, 505, 510, 515)]), 'joined');
  assert.match(alone([block, box(480, 495, 490, 505)]), /no clear stroke to meet/);
  // An end that comes back to a junction its own stroke runs through is not joined to the piece of itself just behind it.
  const loop = [[550, 500], [700, 500], [700, 750], [500, 750], ...Array.from({ length: 41 }, (_, i) => [500, 746 - 4 * i])].map(([x, y]) => at(x, y));
  const six = join([branch(run.slice(0, 39)), branch(loop, ['junction', 'junction'])], { at: at(500, 545), r: 20, ends: [{ branch: 0, side: 1 }, { branch: 1, side: 0 }, { branch: 1, side: 1 }] });
  assert.equal(six.reason, undefined);
  assert.deepEqual([six.strokes.length, six.strokes[0].points.at(-1)], [1, { x: 500, y: 545 }]);
});

test('#514: the angles and lengths the joined skeleton reads corners and bends by, each with a shape that another value reads differently', () => {
  const read = (/** @type {number[][][]} */ loops) => {
    const { paths } = makeLayer('g', 'm', 600, loops.map((points) => ({ closed: true, points })));
    const sk = skeletonOf(paths, { spacing: 8, reach: 10 });
    if ('reason' in sk) return sk.reason;
    const j = joinedSkeleton(sk, paths);
    return 'reason' in j ? j.reason : j.strokes.map((x) => x.ends.join('-')).join(', ');
  };
  // SHARP, 30 degrees: an H whose slanted bar leaves the stem at a shallow angle keeps its join (20 loses it) ...
  assert.equal(read([[[0, 0], [129, 0], [129, 239], [167, 317], [167, 0], [296, 0], [296, 449], [167, 449], [167, 388], [129, 310], [129, 449], [0, 449]]]), 'cut-cut, meet-cut');
  // ... and an L with cut corners is one stroke (45 splits it in two).
  assert.equal(read([[[27, 0], [268, 0], [268, 85], [146, 85], [106, 114], [106, 774], [0, 774], [0, 27]]]), 'cut-cut');
  // BEND, 30 degrees: a leaning stem bends too far into its bar (45 draws it).
  assert.match(read([[[0, 755], [0, 688], [221, 688], [322, 0], [381, 0], [345, 688], [382, 688], [382, 755]]]), /bends more than 30° off its stroke/);
  // ADDED, 20 units: a tab low on a ring is carried on by a piece long enough to judge (40 draws it).
  assert.match(read([[[0, 0], [424, 0], [424, 13], [541, 13], [541, 78], [424, 78], [424, 393], [0, 393]], [[43, 43], [43, 350], [381, 350], [381, 43]]]), /near 395, 22 bends more than 30°/);
  // CORNER, 40 degrees: blunt arms on a Y end round (30 reads them as cut), slightly sharper ones end cut (55 reads them as round).
  assert.equal(read([[[231, 0], [360, 0], [360, 218], [592, 418], [463, 437], [296, 347], [129, 437], [0, 418], [231, 218]]]), 'cut-meet, meet-round, meet-round');
  assert.equal(read([[[262, 0], [335, 0], [335, 285], [597, 557], [524, 571], [298, 358], [73, 571], [0, 557], [262, 285]]]), 'cut-cut, meet-cut');
});

/** A ring of width W and height H with walls t and a tab s thick and L long on its right side, from y0 (Fable's generator). */
const tabRing = (/** @type {number} */ W, /** @type {number} */ H, /** @type {number} */ t, /** @type {number} */ s, /** @type {number} */ L, /** @type {number} */ y0) => [
  [[0, 0], [W, 0], [W, y0], [W + L, y0], [W + L, y0 + s], [W, y0 + s], [W, H], [0, H]].filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]),
  [[t, t], [t, H - t], [W - t, H - t], [W - t, t]],
];
const INLINE_SHAPES = /** @type {Record<string, [number[][][], number[][][]]>} */ ({
  T: [[[[0, 600], [150, 600], [150, 0], [250, 0], [250, 600], [400, 600], [400, 700], [0, 700]]], [[[0, 560], [130, 560], [130, 0], [270, 0], [270, 560], [400, 560], [400, 700], [0, 700]]]],
  H: [[[[0, 0], [100, 0], [100, 300], [300, 300], [300, 0], [400, 0], [400, 700], [300, 700], [300, 400], [100, 400], [100, 700], [0, 700]]], [[[0, 0], [140, 0], [140, 300], [360, 300], [360, 0], [500, 0], [500, 700], [360, 700], [360, 420], [140, 420], [140, 700], [0, 700]]]],
  L: [[[[0, 0], [400, 0], [400, 100], [100, 100], [100, 700], [0, 700]]], [[[0, 0], [400, 0], [400, 160], [160, 160], [160, 700], [0, 700]]]],
  plus: [[[[150, 0], [250, 0], [250, 300], [400, 300], [400, 400], [250, 400], [250, 700], [150, 700], [150, 400], [0, 400], [0, 300], [150, 300]]], [[[130, 0], [270, 0], [270, 280], [400, 280], [400, 420], [270, 420], [270, 700], [130, 700], [130, 420], [0, 420], [0, 280], [130, 280]]]],
});

test('#461 slice 2b: the inline draws T, H, L and a plus in both masters with the same contours, as holes in the ink', () => {
  for (const [name, [light, bold]] of Object.entries(INLINE_SHAPES)) {
    const g = inlineGlyph(light, bold);
    const [a, b] = [g.plan('m-light'), g.plan('m-bold')];
    assert.ok(a.ok && b.ok, `${name}: ${a.reason ?? b.reason}`);
    assert.equal(a.contours, 1, `${name}: one channel contour`);
    assert.deepEqual(a.loops.map((/** @type {any[]} */ l) => l.length), b.loops.map((/** @type {any[]} */ l) => l.length), `${name}: the same point counts`);
    for (const [m, r] of /** @type {[string, any][]} */ ([['m-light', a], ['m-bold', b]])) {
      const outline = g.layers[m].paths.map((/** @type {any} */ p) => flattenPath(p, 1));
      // Wound against the outline, so the channel is paper; every point of it lies in the ink.
      assert.ok(r.loops.every((/** @type {any[]} */ l) => Math.sign(polygonArea(l)) === -Math.sign(polygonArea(outline[0]))), `${name} ${m}: the channel is a hole`);
      for (const l of r.loops) for (const p of l) assert.ok(outline.some((o) => pointInPolygonOf(p, o)), `${name} ${m}: ${p.x}, ${p.y} lies in the ink`);
    }
  }
  // The H's channel runs up the middle of each stem and across the bar, centre line to centre line.
  const H = inlineGlyph(INLINE_SHAPES.H[0]).plan('m-light');
  const xs = H.loops[0].map((/** @type {any} */ p) => p.x);
  for (const x of [42.5, 57.5, 342.5, 357.5]) assert.ok(xs.some((v) => Math.abs(v - x) < 0.01), `the H's channel has an edge at x ${x}`);
  // A stopped end leaves an end wall as thick as the side walls there ((100 - 15) / 2), or endWall.
  const T = inlineGlyph(INLINE_SHAPES.T[0]);
  const lowest = (/** @type {any} */ r) => Math.min(...r.loops[0].map((/** @type {any} */ p) => p.y));
  assert.ok(Math.abs(lowest(T.plan('m-light')) - 42.5) < 0.01, `the stem's channel stops 42.5 above the foot, not ${lowest(T.plan('m-light'))}`);
  assert.ok(Math.abs(lowest(T.plan('m-light', { endWall: 10 })) - 10) < 0.01, 'endWall 10 stops it 10 above');
  for (const ew of [-1, 0, 0.001]) assert.match(T.plan('m-light', { endWall: ew }).reason, ew > 0 ? /endWall must be a length more than 0.*, which rounds to 0\)$/ : /endWall must be a length more than 0.*\(it is -?\d\)$/);
  assert.match(T.plan('m-light', { end: 'open' }).reason, /^end is stop or through, not open$/);
});

test('an inline refused for want of length says what helps, and that does (#531)', () => {
  const bar = inlineGlyph([[[0, 0], [100, 0], [100, 120], [0, 120]]]), L = inlineGlyph(INLINE_SHAPES.L[0]);
  const advice = /give a smaller width together with a smaller endWall/;
  assert.match(bar.plan('m-light', { width: 30 }).reason, advice);
  assert.match(L.plan('m-light', { width: 60 }).reason, advice);
  // One without the other can be refused again: the short bar's end walls grow, and the L's corner has no room to turn.
  assert.match(bar.plan('m-light', { width: 24 }).reason, advice);
  assert.match(L.plan('m-light', { width: 60, endWall: 1 }).reason, advice);
  for (const g of [bar, L]) assert.equal(g.plan('m-light', { width: 20, endWall: 10 }).reason, undefined);
});

test('#461 slice 2b: corners are found on each master\'s own centre line, so mitres sit on their own corners', () => {
  // An L in two proportions: the channel's corner sits on each one's own corner, at stem / 2 either side of width / 2.
  const L = inlineGlyph(...INLINE_SHAPES.L);
  for (const [m, s] of /** @type {const} */ ([['m-light', 100], ['m-bold', 160]])) {
    const r = L.plan(m);
    const w = r.width;
    for (const c of [s / 2 - w / 2, s / 2 + w / 2]) assert.ok(r.loops[0].some((/** @type {any} */ p) => Math.abs(p.x - c) < 0.5 && Math.abs(p.y - c) < 0.5), `${m}: a mitre at ${c}, ${c}`);
  }
  // A short foot with the channel offset 30: the foot's piece is barely longer than the inner mitre's
  // reach beside the corner, so its inner samples go evenly past that reach rather than running backwards.
  for (const off of [30, -30]) {
    const r = inlineGlyph([[[0, 0], [142, 0], [142, 100], [100, 100], [100, 700], [0, 700]]]).plan('m-light', { offset: off });
    assert.ok(r.ok, `offset ${off}: ${r.reason}`);
  }
  // The sample v in Bold has a flat bottom between two corners: its channel's bottom edge is flat and
  // lies half the channel's width below the centre line there (y 80).
  const font = createSampleFont();
  const env = (/** @type {string} */ m) => ({ unitsPerEm: 1000, glyphs: font.glyphs, master: { id: m, name: m } });
  const v = /** @type {any} */ (inline.plan(font.glyphs.v.layers['m-bold'], 'shape:*', {}, env('m-bold')));
  assert.ok(v.ok, v.reason);
  const ys = v.loops[0].map((/** @type {any} */ p) => p.y).sort((a, b) => a - b);
  assert.ok(Math.abs(ys[0] - ys[1]) < 0.5 && Math.abs(ys[0] - (80 - v.width / 2)) < 1.5, `the v's channel bottom is flat at ${80 - v.width / 2}, not ${ys.slice(0, 3)}`);
});

test('#461 slice 2b: the sample n, o and v draw live in both masters, interpolate, bake and keep the channel', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const [g, paths] of /** @type {const} */ ([['n', 2], ['o', 4], ['v', 2]])) {
    const r = await runCommand(s, `apply inline ${g}`);
    assert.equal(r.applied, true, `${g}: ${JSON.stringify(r.skipped)}`);
    assert.equal(r.why, 'Inline 0.15 stem wide on 1 shape', 'the undo label names the inline, not fill with lines');
    const lives = s.font.masters.map((m) => liveLayer(s.font.glyphs[g].layers[m.id], treatmentEnv(s.font, m.id)));
    for (const l of lives) {
      assert.deepEqual(l.skipped, []);
      assert.equal(l.layer.paths.length, paths, `${g}: the outline and the channel`);
    }
    assert.deepEqual(checkCompatibility(Object.fromEntries(s.font.masters.map((m, i) => [m.id, lives[i].layer]))), [], `${g}: compatible`);
    const mid = await s.tools.interpolate(g, { at: ['wght=500'] });
    assert.equal(mid.places[0].paths.length, paths, `${g}: the instance half way draws`);
    assert.ok(!mid.places[0].problem);
  }
  const facts = liveLayer(s.font.glyphs.n.layers['m-bold'], treatmentEnv(s.font, 'm-bold')).applied[0];
  assert.deepEqual({ end: facts.end, offset: facts.offset, contours: facts.contours, skippedParts: facts.skippedParts }, { end: 'stop', offset: 0, contours: 1, skippedParts: [] });
  assert.ok(Math.abs(facts.width - 0.15 * facts.stem) < 0.01, 'the width is 0.15 stem');
  // tune reports what each master drew: its end, width and offset.
  const tuned = await runCommand(s, `tune ${s.font.glyphs.n.layers['m-light'].treatments[0].id} --width 8 --offset 2`);
  assert.deepEqual(tuned.placements[0].perMaster.Light, { drawn: true, end: 'stop', width: 8, offset: 2, contours: 1, stem: 40 });
  assert.equal(tuned.placements[0].perMaster.Bold.width, 8);
  s.tools.edit([{ op: 'bakeTreatments', glyph: 'n', args: {} }], { why: 'Bake' });
  for (const m of s.font.masters) assert.equal(s.font.glyphs.n.layers[m.id].paths.length, 2, 'bake keeps the channel');
  assert.deepEqual(checkCompatibility(s.font.glyphs.n.layers), [], 'and the masters still interpolate (#666)');
  // An inline and another shape treatment on the same paths refuse each other, and the inline is not said to replace them.
  assert.throws(() => s.tools.edit([{ op: 'attachTreatment', args: { type: 'inline', target: { shape: '*' } } }, { op: 'attachTreatment', args: { type: 'fillLines', target: { shape: '*' } } }], { glyph: 'o', why: 'both' }), /already sits on|which this fillLines replaces/);
  const t = createSession({ font: createSampleFont(), glyph: 'o' });
  t.tools.edit([{ op: 'attachTreatment', args: { type: 'fillLines', target: { shape: '*' } } }], { why: 'lines' });
  assert.throws(() => t.tools.edit([{ op: 'attachTreatment', args: { type: 'inline', target: { shape: '*' } } }], { why: 'inline' }), /which this inline cuts into; detach or bake/);
});

test('a bake matches each master to the first one as it was before the bake, also after an edit in the same batch (#666)', async () => {
  for (const g of ['n', 'v', 'o']) {
    const open = async () => { const s = createSession({ font: createSampleFont(), glyph: g }); await runCommand(s, `apply inline ${g}`); return s; };
    const live = (/** @type {any} */ s) => s.font.masters.map((/** @type {any} */ m) => liveLayer(s.font.glyphs[g].layers[m.id], treatmentEnv(s.font, m.id)).layer.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.x, q.y])));
    const stored = (/** @type {any} */ s) => s.font.masters.map((/** @type {any} */ m) => s.font.glyphs[g].layers[m.id].paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.x, q.y])));
    // A commit rounds to whole units, so the baked points are the live ones within half a unit.
    const same = (/** @type {number[][][][]} */ a, /** @type {number[][][][]} */ b, /** @type {string} */ why) => {
      assert.deepEqual(a.map((l) => l.map((p) => p.length)), b.map((l) => l.map((p) => p.length)), why);
      const flat = [a, b].map((x) => x.flat(3));
      assert.ok(flat[0].every((v, i) => Math.abs(v - flat[1][i]) <= 0.51), why);
    };
    const whole = await open(), drawn = live(whole);
    whole.tools.edit([{ op: 'bakeTreatments', glyph: g, args: {} }], { why: 'Bake' });
    same(stored(whole), drawn, `${g}: the bake is what was drawn live`);
    // The first master's straight legs made longer in the same batch: the others count from it as edited.
    if (g !== 'o') {
      const batch = await open(), ids = batch.font.glyphs[g].layers['m-light'].paths.flatMap((p) => p.points.filter((q) => q.y === 0).map((q) => q.id));
      batch.tools.edit([{ op: 'moveNodes', glyph: g, args: { ids, dx: 0, dy: -60 } }, { op: 'bakeTreatments', glyph: g, args: {} }], { why: 'Longer, then bake' });
      assert.deepEqual(checkCompatibility(batch.font.glyphs[g].layers), [], `${g}: after an edit in the batch`);
      assert.notEqual(stored(batch)[0].at(-1)?.length, drawn[0].at(-1)?.length, 'the edit changed the count');
    }
  }
});

test('an arm too short to have a stroke is refused, named; a thin stub, a shallow one and an arm a stroke runs into draw (#683)', () => {
  // A stem 160 wide with a bar to its left, as a heavy 4 has, and a stub on its right: deep out of the stem, thick along it.
  const four = (/** @type {number} */ deep, /** @type {number} */ thick, flip = false) => {
    const pts = [[300, 0], [460, 0], [460, 200], ...(deep ? [[460 + deep, 200], [460 + deep, 200 + thick], [460, 200 + thick]] : []), [460, 700], [300, 700], [300, 200 + 135], [0, 200 + 135], [0, 200], [300, 200]];
    return /** @type {any} */ (inline.plan(makeLayer('g', 'm', 500, [{ closed: true, points: flip ? pts.reverse() : pts }]), 'shape:*', { width: 16 }, { unitsPerEm: 1000 }));
  };
  for (const flip of [false, true]) {
    assert.match(four(56, 135, flip).reason ?? 'drew', /^the arm of g near 516, 26[78](\.5)? is too short to have a stroke of its own, so the inline would miss it; make the arm at least 0\.6 times as long as it is thick$/);
    for (const [what, deep, thick] of /** @type {[string, number, number][]} */ ([['no arm', 0, 0], ['a thin stub, as a serif is', 56, 40], ['a stub just under half a stem thick', 36, 76], ['a bump', 24, 135], ['an arm with its own stroke', 300, 135]])) {
      assert.equal(four(deep, thick, flip).reason, undefined, what);
    }
  }
  const read = (/** @type {number[][][]} */ loops) => /** @type {any} */ (inline.plan(makeLayer('g', 'm', 500, loops.map((points) => ({ closed: true, points }))), 'shape:*', { width: 16 }, { unitsPerEm: 1000 })).reason ?? 'drew';
  // A node doubled at the arm's corner hides nothing.
  assert.match(read([[[300, 0], [460, 0], [460, 200], [516, 200], [516, 200], [516, 335], [460, 335], [460, 700], [300, 700], [300, 335], [0, 335], [0, 200], [300, 200]]]), /^the arm of g near 516, 268/);
  // A tab on a square ring's inner side, 80 thick and 28 into the counter.
  const ring = [[0, 0], [500, 0], [500, 500], [0, 500]];
  assert.match(read([ring, [[100, 100], [100, 210], [128, 210], [128, 290], [100, 290], [100, 400], [400, 400], [400, 100]]]), /^the arm of g near 128, 250/);
  // A heavy t as Impact's: its left stub is half a stem thick and leaves 0.6 of its depth bare. Without that stub it draws: the
  // right one, which a stroke leans toward, leaves 0.2 bare, as the nearest arms in the Mac's fonts do (Kim's choice, #683).
  const t = (/** @type {number} */ left, right = 50) => [[45, 60], [105, 0], [305, 0], [305, 104], [243, 104], [243, 532], [243 + right, 532], [243 + right, 632], [243, 632], [243, 734], [45, 734], ...(left ? [[45, 632], [45 - left, 632], [45 - left, 532], [45, 532]] : [])];
  assert.match(read([t(42)]), /^the arm of g near 3, 582 is too short to have a stroke of its own/);
  assert.equal(read([t(0)]), 'drew', 'the t without its left stub');
  // The arm across the stem is short too, and named with it (#727): with only the left one made longer the t is still refused, in
  // other words, and with both as long as it says it draws, its channel out to both.
  assert.match(read([t(42)]), /; the arm across from it, near 293, 582, is short too: make both at least 0\.7 times as long as they are thick$/);
  assert.match(read([t(70)]), /^the strokes? /);
  assert.match(read([t(70, 65)]), /^the strokes? /);
  const both = /** @type {any} */ (inline.plan(makeLayer('g', 'm', 500, [{ closed: true, points: t(70, 70) }]), 'shape:*', { width: 16 }, { unitsPerEm: 1000 }));
  assert.ok(both.ok && Math.min(...both.loops[0].map((/** @type {any} */ p) => p.x)) < 45 && Math.max(...both.loops[0].map((/** @type {any} */ p) => p.x)) > 260, both.reason);
  // On a plain t, named too where the first arm is long enough by itself, and where the other is only a bump; not where the
  // other has 0.6. As long as each says, it draws, and with the first alone it does not.
  const plain = (/** @type {number} */ s, /** @type {number} */ top, /** @type {number} */ h) => (/** @type {number} */ l, /** @type {number} */ r) => read([[[0, 0], [s, 0], [s, 300], [s + r, 300], [s + r, 300 + h], [s, 300 + h], [s, 300 + h + top], [0, 300 + h + top], [0, 300 + h], [-l, 300 + h], [-l, 300], [0, 300]]]);
  const past = plain(180, 100, 90), bump = plain(130, 150, 70), enough = plain(210, 130, 110);
  assert.match(past(63, 18), /^the arm of g near -63, 345 has no stroke of its own, so the inline would miss it; the arm across from it, near 198, 345, is too short: make both at least 0\.7 times as long as they are thick$/);
  assert.deepEqual([past(63, 63), past(180, 18) === 'drew'], ['drew', false]);
  assert.match(bump(35, 7), /^the arm of g near -35, 335 is too short .* near 137, 335, is short too: make both at least 0\.7 times/);
  assert.deepEqual([bump(49, 49), bump(49, 7) === 'drew'], ['drew', false]);
  assert.match(enough(55, 66), /^the arm of g near -55, 355 is too short .* miss it; make the arm at least 0\.6 times as long as it is thick$/);
  assert.equal(enough(66, 66), 'drew');
  // One long enough and alone, just under the end of its stem: no length helps it, and 10 lower it draws.
  const lone = (/** @type {number} */ y) => [[0, 0], [103, 0], [103, 275], [0, 275], [0, y + 54], [-47, y + 54], [-47, y], [0, y]];
  assert.match(read([lone(171)]), /^the arm of g near -47, 198 has no stroke of its own, .*; a longer arm may not help, but one farther from the end of its stem may$/);
  assert.equal(read([lone(161)]), 'drew');
  // Nor one that points the same way, from the next stem.
  assert.match(read([[[0, 0], [298, 0], [298, 323], [343, 323], [343, 415], [298, 415], [298, 564], [146, 564], [146, 86], [125, 86], [125, 321], [136, 321], [136, 452], [125, 452], [125, 564], [0, 564]]]), /^the arm of g near 343, 369 .*; make the arm at least 0\.6 times/);
  // Not named: an arm at another height, one of another stem, and one that faces it across a gap; an arm that is long enough is not, above.
  const low = [[0, 0], [160, 0], [160, 100], [200, 100], [200, 200], [160, 200], [160, 600], [0, 600], [0, 290], [-36, 290], [-36, 210], [0, 210], [0, 200], [-200, 200], [-200, 100], [0, 100]];
  const h = [[0, 0], [160, 0], [160, 300], [500, 300], [500, 0], [660, 0], [660, 300], [716, 300], [716, 435], [660, 435], [660, 900], [500, 900], [500, 435], [160, 435], [160, 900], [0, 900], [0, 435], [-56, 435], [-56, 300], [0, 300]];
  const tabs = [[[0, 0], [360, 0], [360, 500], [0, 500]], [[100, 100], [100, 210], [128, 210], [128, 290], [100, 290], [100, 400], [260, 400], [260, 290], [232, 290], [232, 210], [260, 210], [260, 100]]];
  for (const [what, loops] of /** @type {[string, number[][][]][]} */ ([['another height', [low]], ['another stem', [h]], ['across a gap', tabs]])) assert.match(read(loops), /it; make the arm at least 0\.6 times as long as it is thick$/, what);
  // The mouth of a U has an outside corner on either side, so it is no arm's end, level or not.
  const half = (/** @type {number} */ r) => Array.from({ length: 17 }, (_, i) => [200 - r * Math.cos((i * Math.PI) / 16), 200 - r * Math.sin((i * Math.PI) / 16)]);
  for (const [left, right] of [[0, 0], [20, 0], [0, 20]]) {
    assert.equal(read([[...half(200), [400, 600 + right], [300, 600 + right], ...half(100).reverse(), [100, 600 + left], [0, 600 + left]]]), 'drew', `a U, its tops ${left} and ${right} higher`);
  }
});

test('a channel runs straight past the step where a b\'s foot meets its bowl, in every master; other corners stay (#683)', () => {
  // A b with its stem 90 wide and its bowl's bottom level with the foot; a notch `deep` units high parts the two.
  const b = (/** @type {number} */ deep, foot = 90 - deep / 4) => [[[0, 0], [foot, 0], [90, deep], [200, -10], [340, -10], [340, 440], [90, 440], [90, 700], [0, 700]], [[90, 90], [90, 350], [250, 350], [250, 80], [200, 80]]];
  const layer = (/** @type {number[][][]} */ loops, id = 'm') => makeLayer('g', id, 500, loops.map((points) => ({ closed: true, points })));
  const plan = (/** @type {number[][][]} */ loops, /** @type {any} */ width = 12) => /** @type {any} */ (inline.plan(layer(loops), 'shape:*', { width }, { unitsPerEm: 1000 }));
  /** The steepest piece of the channel between the stem and the bowl, in degrees from level. @param {any} r */
  const steepest = (r) => {
    const turns = r.loops.flatMap((/** @type {any[]} */ l) => l.flatMap((p, i) => {
      const q = l[(i + 1) % l.length], inside = (/** @type {any} */ v) => v.x > 55 && v.x < 215 && v.y < 80;
      return inside(p) && inside(q) ? [(Math.atan2(Math.abs(q.y - p.y), Math.abs(q.x - p.x)) * 180) / Math.PI] : [];
    }));
    assert.ok(turns.length, 'the channel has pieces there');
    return Math.max(...turns);
  };
  for (const deep of [0, 7, 10, 14, 18, 22, 26, 30, 34]) for (const back of [false, true]) {
    const r = plan(b(deep).map((l) => (back ? [...l].reverse() : l)));
    assert.equal(r.reason, undefined, `a notch ${deep} high${back ? ', wound the other way' : ''}`);
    assert.ok(steepest(r) < 17, `a notch ${deep} high: ${steepest(r).toFixed(0)}° from level`);
  }
  // Two masters have the same contours and counts, also where one alone would be straightened and the other would not: the first decides.
  const pair = (/** @type {number[][][]} */ first, /** @type {number[][][]} */ second, /** @type {any} */ width) => {
    const layers = { Light: layer(first, 'Light'), Bold: layer(second, 'Bold') };
    return ['Light', 'Bold'].map((m) => /** @type {any} */ (inline.plan(/** @type {any} */ (layers)[m], 'shape:*', { width }, { unitsPerEm: 1000, glyphs: { g: { name: 'b', layers } }, master: { id: m, name: m } })));
  };
  for (const [first, second, width] of /** @type {[number[][][], number[][][], any][]} */ ([[b(7), b(30), 12], [b(34), b(36), 8], [b(36), b(34), 8], [b(24), b(24, 60), '0.15stem'], [b(24, 60), b(24), '0.15stem']])) {
    const [light, bold] = pair(first, second, width);
    assert.equal(bold.reason, undefined);
    assert.deepEqual(bold.loops.map((/** @type {any[]} */ l) => l.length), light.loops.map((/** @type {any[]} */ l) => l.length));
  }
  // Two steps on one stroke, each master with another one it would keep: matched by their order alone, the channel between them would leave the ink.
  const teeth = (/** @type {number} */ one, /** @type {number} */ two) => [[[0, 0], [200 - one / 4, 0], [200, one], [230, 0], [500 - two / 4, 0], [500, two], [530, 0], [800, 0], [800, 90], [0, 90]]];
  assert.match(pair(teeth(44, 10), teeth(10, 52), 8)[1].reason, /^the strokes of b join differently in Bold than in the first master/);
  assert.equal(pair(teeth(44, 10), teeth(38, 14), 8)[1].reason, undefined, 'the same one kept');
  // On a ring the corners can be numbered from another place too: a lower edge that rises to both ends, with two steps.
  const ring = (/** @type {number} */ one, /** @type {number} */ two, /** @type {number} */ rise) => [[[600, 500], [0, 500], [0, rise], [240, 0], [300, one], [300 + one / 4, 0], [340, 0], [400, two], [400 + two / 4, 0], [600, rise]], [[90, 90], [90, 410], [510, 410], [510, 90]]];
  for (const [first, second, width] of /** @type {[number[][][], number[][][], number][]} */ ([[ring(6, 6, 50), ring(36, 12, 50), 12], [ring(12, 44, 30), ring(36, 28, 30), 8]])) assert.match(pair(first, second, width)[1].reason, /^the strokes of b join differently in Bold than in the first master/);
  // Or each keeps another of two close steps that moved along, within the allowance for a corner's place.
  assert.match(pair([[[0, 0], [187, 0], [200, 52], [260, 0], [295, 0], [300, 20], [360, 0], [600, 0], [600, 500], [0, 500]], ring(6, 6, 50)[1]], [[[0, 0], [135, 0], [140, 20], [200, 0], [231, 0], [240, 36], [300, 0], [600, 0], [600, 500], [0, 500]], ring(6, 6, 50)[1]], 8)[1].reason, /^the strokes of b join differently/);
  // A ring with one step that only deepens is the same in both, however its corners lie between the outline and the counter.
  const counter = [[90, 90], [90, 410], [310, 410], [310, 80], [290, 80]];
  assert.equal(pair([[[0, 0], [177, 0], [180, 12], [290, -10], [400, -10], [400, 500], [0, 500]], counter], [[[0, 0], [172.5, 0], [180, 30], [290, -10], [400, -10], [400, 500], [0, 500]], counter], 8)[1].reason, undefined);
  // With one step, straight in both, a much wider bowl or taller stem moves the other corners along, and they are still the same ones.
  const grown = (/** @type {number} */ wide, /** @type {number} */ tall) => b(14).map((l) => l.map(([x, y]) => [x > 90 ? 90 + (x - 90) * wide : x, y > 440 ? 440 + (y - 440) * tall : y]));
  for (const [wide, tall] of [[1.7, 1], [0.7, 1], [1, 2.5]]) for (const [first, second] of [[b(14), grown(wide, tall)], [grown(wide, tall), b(14)]]) assert.equal(pair(first, second, 8)[1].reason, undefined, `${wide} times as wide, ${tall} as tall`);
  // A master made to run straight past a notch it has no room beside says that.
  assert.match(pair(b(30), b(36, 70), '0.15stem')[1].reason, /^the stroke near 94, 48 in b is too thin for an inline 13\.5 wide/);
  // Corners that are no step stay: each shape is drawn, and its channel still turns where the ink does.
  const drawn = (/** @type {number[][][]} */ loops, /** @type {string} */ what) => { const r = plan(loops); assert.equal(r.reason, undefined, what); return r.loops.flat(); };
  drawn(b(40, 65), 'a wide notch too deep to run straight past');
  assert.equal(plan([b(30, 76)[0].map(([x, y]) => [x === 340 ? 430 : x, y]), [[90, 70], [90, 350], [340, 350], [340, 70], [200, 70]]], 8).reason, undefined, 'one whose straight piece would have no room for the channel');
  drawn([[[0, 0], [150, 0], [170, 40], [190, 0], [400, -20], [400, 80], [0, 100]]], 'a nick, whose third corner comes back down');
  drawn([[[0, 0], [135, 0], [160, 50], [180, 0], [400, 30], [400, 130], [0, 100]]], 'two corners close together that leave the line turned');
  drawn([[[0, 0], [115, 0], [120, 60], [155, 0], [400, 280], [400, 380], [0, 100]]], 'a step with the next corner near, which keeps a straight run');
  drawn([[[0, 0], [80, 0], [95, 45], [115, 0], [400, 0], [400, 100], [0, 100]]], 'two corners further apart');
  const dips = drawn([[[0, 0], [115, 0], [130, 60], [150, 0], [400, 30], [400, 130], [0, 100]]], 'two corners that leave the line turned');
  assert.ok(dips.some((/** @type {any} */ p) => p.x > 145 && p.x < 180 && p.y < 53), 'the channel dips past the nick');
  const rises = drawn([[[0, 0], [135, 0], [135, 35], [330, -45], [330, 20], [135, 100], [0, 100]]], 'a step a third of the bar high');
  assert.ok(rises.some((/** @type {any} */ p) => p.y > 70), 'the channel rises to the step');
});

test('#461 slice 2b: forms the inline cannot draw, and shapes its checks refuse, each say why', () => {
  const plan = (/** @type {number[][][]} */ loops, params = {}) => /** @type {any} */ (inline.plan(makeLayer('g', 'm', 500, loops.map((points) => ({ closed: true, points }))), 'shape:*', params, { unitsPerEm: 1000 }));
  // An asterisk: three bars through one point.
  const star = [];
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3, u = [Math.cos(a), Math.sin(a)], v = [-u[1], u[0]], c = (k * Math.PI) / 3 - Math.PI / 6;
    star.push([300 + 100 * Math.cos(c), 300 + 100 * Math.sin(c)], [300 + 280 * u[0] - 50 * v[0], 300 + 280 * u[1] - 50 * v[1]], [300 + 280 * u[0] + 50 * v[0], 300 + 280 * u[1] + 50 * v[1]]);
  }
  const cases = /** @type {[string, number[][][], RegExp, any?][]} */ ([
    ['asterisk', [star], /more than two strokes run through one join|cannot draw yet/],
    ['Y at 120°', [[[391.5, 181.7], [441.5, 268.3], [250, 378.9], [250, 600], [150, 600], [150, 378.9], [-41.5, 268.3], [8.5, 181.7], [200, 292.3]]], /cannot draw yet \(nothing runs through the join\) near 200, 350/],
    ['a T with a stem too thin', [[[0, 640], [190, 640], [190, 0], [210, 0], [210, 640], [400, 640], [400, 700], [0, 700]]], /too thin for an inline 15 wide: it needs 30, but is/, { width: 15 }],
    // A stem pinched to 28 at its waist: the ends are wide enough, the middle is not.
    ['a stem with a pinched waist', [[[0, 0], [100, 0], [100, 300], [64, 350], [100, 400], [100, 700], [0, 700], [0, 400], [36, 350], [0, 300]]], /near 50, 350 in g is too thin for an inline 15 wide: it needs 30, but is 28/],
    // A heavy H whose counter is barely wider than its stems: the skeleton reads its two joins as one
    // join that both stems run through and the bar meets, so it is refused, named (#514).
    ['a heavy H with a narrow counter', [[[0, 0], [140, 0], [140, 300], [290, 300], [290, 0], [430, 0], [430, 700], [290, 700], [290, 420], [140, 420], [140, 700], [0, 700]]], /cannot draw yet \(a stroke meets one join twice\)/],
    ['a stem with a 50-unit arm', [[[0, 0], [150, 0], [150, 300], [200, 300], [200, 400], [150, 400], [150, 700], [0, 700]]], /lands in an end wall/],
    ['overlapping paths', [[[0, 0], [100, 0], [100, 700], [0, 700]], [[50, 300], [300, 300], [300, 400], [50, 400]]], /the paths of g overlap; run removeOverlap first/],
    // Three of Fable's four wrong classes, one held by each check (the fourth, a stroke meeting itself, is drawn: #514).
    ['B: a ring broken at its tab', tabRing(240, 500, 80, 60, 80, 80), /cannot draw yet \(nothing runs through the join\)/],
    ['C: a swallowed tab', tabRing(240, 500, 20, 100, 80, 0), /part of g near \d+, \d+ has no stroke; the inline would miss it/],
    ['D: a thin ring whose channel crosses its counter', tabRing(240, 500, 12, 20, 80, 40), /comes closer to the outline than one wall/],
    // The same at a light weight (walls 20, a tab 80 thick): the margin is 0.35 stem, so light shapes have deep ink too.
    ['C at a light weight', tabRing(240, 500, 20, 80, 60, 0), /has no stroke; the inline would miss it/],
  ]);
  for (const [name, loops, reason, params] of cases) {
    const r = plan(loops, params);
    assert.equal(r.ok, false, `${name}: refused`);
    assert.match(r.reason, reason, `${name}: ${r.reason}`);
  }
  // A tab on a ring is drawn: the ring's channel and the tab's are one contour, with the island inside.
  const tab = plan(tabRing(400, 700, 100, 100, 250, 300));
  assert.ok(tab.ok, tab.reason);
  assert.deepEqual(tab.loops.map((/** @type {any[]} */ l) => Math.sign(polygonArea(l))), [-1, 1], 'the channel is a hole, the island inside it ink');
});

test('a channel turns smoothly where a serif leaves its arm, sharp outside and round inside, and leans past a small stub (#683)', () => {
  const { read, zigzag } = channels();
  // A stem with an arm along its top, whose end drops as a bracketed serif: `drop` deep, its bracket `round` across.
  const arm = (/** @type {number} */ drop, /** @type {number} */ round) => [[0, 0], [90, 0], [90, 660], [400 - round, 660], [400 - round / 2, 660, 1], [400, 700 - drop + round / 2, 1], [410, 700 - drop], [440, 700 - drop], [440, 700], [0, 700]];
  // At 150 by 60 the channel once turned by 94° and back on its way round the corner; at 180 by 90 it was refused as folding.
  for (const [drop, round] of [[120, 60], [150, 60], [150, 90], [150, 120], [180, 90], [180, 120]]) for (const back of [false, true]) {
    const r = read(arm(drop, round), back), what = `a serif ${drop} deep, its bracket ${round} across${back ? ', wound the other way' : ''}`;
    assert.equal(r.reason, undefined, what);
    assert.ok(zigzag(r) < 10, `${what}: turns by ${zigzag(r).toFixed(0)}° and back`);
  }
  // The channel leans toward a stub a fifth of the stem deep and back, by less than the stub's own depth.
  for (const back of [false, true]) {
    const r = read([[150, 0], [250, 0], [250, 450], [270, 450], [270, 520], [250, 520], [250, 700], [150, 700]], back);
    assert.equal(r.reason, undefined);
    assert.ok(zigzag(r) < 20, `turns by ${zigzag(r).toFixed(0)}° and back`);
    const xs = r.loops.flat().map((/** @type {any} */ p) => p.x);
    assert.ok(Math.min(...xs) > 190 && Math.max(...xs) < 220, `the channel lies from ${Math.min(...xs)} to ${Math.max(...xs)}`);
  }
});

test('strays go only from a stroke that has a dart, round a ring too (#683)', () => {
  // A line along y = 0, sampled every 5, whose fourth sample lies `off` to the side.
  const read = (/** @type {number[]} */ widths, off = 20, closed = false) => ({ points: widths.map((_, i) => ({ x: i * 5, y: i === 3 ? off : 0 })), widths, branches: [0], closed });
  const gone = withoutStrays(read([80, 80, 80, 50, 80, 80]), 8);
  assert.deepEqual(gone.points.map((p) => p.x), [0, 5, 10, 20, 25]);
  assert.deepEqual(gone.widths, [80, 80, 80, 80, 80], 'its width goes with it');
  for (const [what, r] of /** @type {[string, any][]} */ ([
    ['a corner, wider than both sides', read([80, 80, 80, 120, 80, 80])], ['narrower than one side alone', read([80, 80, 80, 50, 40, 40])],
    ['narrower than the other side alone', read([40, 40, 40, 50, 80, 80])], ['a gentle turn', read([80, 80, 80, 50, 80, 80], 1)],
    ['a wobble of less than half a step', read([80, 80, 80, 50, 80, 80], 3.9)],
  ])) assert.equal(withoutStrays(r, 8), r, what);
  // Beside a dart a wobble goes too.
  const both = read([80, 80, 80, 50, 80, 80, 50, 80, 80]);
  both.points[6].y = 3.9;
  assert.deepEqual(withoutStrays(both, 8).points.map((p) => p.x), [0, 5, 10, 20, 25, 35, 40]);
  // A square ring read from the sample that darts aside: its neighbours are the ring's second sample and its last.
  const ring = { points: [[50, 30], [60, 0], [100, 0], [100, 100], [0, 100], [0, 0], [40, 0]].map(([x, y]) => ({ x, y })), widths: [50, 80, 90, 90, 90, 90, 80], branches: [0], closed: true };
  assert.deepEqual(withoutStrays(ring, 8).points.map((p) => p.x), [60, 100, 100, 0, 0, 40]);
  assert.equal(withoutStrays({ ...ring, closed: false }, 8).points.length, 7, 'an open line keeps its ends');
});

test('a hook with a round end keeps its channel even at a join, and in two masters (#683)', () => {
  const { read, zigzag } = channels();
  // A stem `s` wide that turns over to a round end, as an f does, with or without a bar.
  const hook = (/** @type {number} */ s, /** @type {number} */ x1, /** @type {number} */ ty, /** @type {number} */ tx, /** @type {number} */ r, bar = false) => [
    [s, 0], [s, bar ? 440 : 500], ...(bar ? [[s + 110, 440], [s + 110, 500], [s, 500]] : []), [s, 540], [s, 610, 1], [s + r, 640, 1], [tx, ty], [x1, ty], [x1, 660, 1], [x1 - 60, 700, 1],
    [s + 60, 700], [s - 60, 700, 1], [0, 610, 1], [0, 530], ...(bar ? [[0, 500], [-90, 500], [-90, 440], [0, 440]] : []), [0, 0]];
  // One turn too sharp for a mitre once gave the whole stroke no width where it is crossed, so the channel shrank to a point there.
  for (const [what, outline] of /** @type {[string, number[][]][]} */ ([['pinched', hook(125, 285, 600, 155, 25, true)], ['a turn back', hook(110, 260, 615, 140, 40, true)]])) {
    const r = read(outline);
    assert.equal(r.reason, undefined, what);
    assert.ok(zigzag(r) < 25, `${what}: turns by ${zigzag(r).toFixed(0)}° and back`);
  }
  // Its samples only wobble in the round end; taken out of one master alone, they moved a weak corner past the limit there.
  const one = hook(90, 265, 575, 135, 60), layerOf = (/** @type {string} */ id, wide = 1, tall = 1) => ({ ...makeLayer('g', id, 500, []), paths: [{ id: 'p1', closed: true, points: one.map(([x, y, handle], i) => ({ id: `n${i}`, x: x * wide, y: y * tall, kind: handle ? 'handle' : 'node', ...(handle ? {} : { nodeType: 'corner' }) })) }] });
  const layers = { Light: layerOf('Light'), Bold: layerOf('Bold', 1.3, 1.05) };
  const [light, bold] = ['Light', 'Bold'].map((m) => /** @type {any} */ (inline.plan(/** @type {any} */ (layers)[m], 'shape:*', { width: 12 }, { unitsPerEm: 1000, glyphs: { g: { name: 'f', layers } }, master: { id: m, name: m } })));
  assert.equal(bold.reason, undefined);
  assert.deepEqual(bold.loops.map((/** @type {any[]} */ l) => l.length), light.loops.map((/** @type {any[]} */ l) => l.length));
});

/** A made-up outline as a path, from its nth node on and either way round. @param {number[][]} outline [x, y, 1 for a handle] @param {number} [first] @param {boolean} [back] @param {string} [id] */
const outlinePath = (outline, first = 0, back = false, id = 'p1') => {
  const way = back ? [...outline].reverse() : outline;
  return { id, closed: true, points: [...way.slice(first), ...way.slice(0, first)].map(([x, y, handle], i) => ({ id: `n${i}`, x: Math.round(x), y: Math.round(y), kind: handle ? 'handle' : 'node', ...(handle ? {} : { nodeType: 'corner' }) })) };
};
/** The skeleton of made-up outlines, and the longest way between two samples of its one branch. @param {any[]} paths */
const oneBranch = (paths) => {
  const sk = /** @type {any} */ (skeletonOf(paths, { spacing: 8, reach: 10, blunt: true })), b = sk.branches?.[0];
  if (sk.branches?.length !== 1) return { closed: null, gap: Infinity };
  const mid = b.a.map((/** @type {any} */ p, /** @type {number} */ i) => ({ x: (p.x + b.b[i].x) / 2, y: (p.y + b.b[i].y) / 2 })), next = b.closed ? [...mid.slice(1), mid[0]] : mid.slice(1);
  return { closed: b.closed, gap: Math.max(...next.map((/** @type {any} */ p, /** @type {number} */ i) => Math.hypot(p.x - mid[i].x, p.y - mid[i].y))) };
};
/** A heavy U: stems s wide, w across, its foot b thick, r round inside and R outside. */
const heavyU = (/** @type {number} */ s, /** @type {number} */ w, /** @type {number} */ b, /** @type {number} */ r, /** @type {number} */ R) => [[0, 700], [0, R], [0, R * 0.45, 1], [R * 0.45, 0, 1], [R, 0], [w - R, 0], [w - R * 0.45, 0, 1], [w, R * 0.45, 1], [w, R], [w, 700], [w - s, 700], [w - s, b + r], [w - s, b + r * 0.45, 1], [w - s - r * 0.45, b, 1], [w - s - r, b], [s + r, b], [s + r * 0.45, b, 1], [s, b + r * 0.45, 1], [s, b + r], [s, 700]];

test('a bend whose inner wall is read in two parts keeps both its stems, from any first node and either way round (#683)', () => {
  // Tight inside and round outside. The outer wall paired with one part of the inner wall alone, so one stem had no samples and the lines cut across it.
  for (const [s, w, b, r, R] of [[160, 440, 120, 30, 150], [160, 440, 160, 30, 220], [200, 600, 160, 60, 150], [160, 520, 120, 100, 150]]) for (const back of [false, true]) {
    const outline = heavyU(s, w, b, r, R);
    for (let first = 0; first < outline.length; first++) {
      if ((back ? [...outline].reverse() : outline)[first][2]) continue;
      const { gap } = oneBranch([outlinePath(outline, first, back)]);
      assert.ok(gap < 24, `U ${s} ${w} ${b} ${r} ${R} from node ${first}${back ? ', the other way' : ''}: ${gap.toFixed(0)} units without a sample`);
    }
  }
  // The joined wall keeps its place from master to master: else the channel of the narrower U runs the other way, and crosses itself between them.
  const wide = outlinePath(heavyU(160, 440, 120, 30, 150), 11), layers = { A: { ...makeLayer('g', 'A', 500, []), paths: [wide] }, B: { ...makeLayer('g', 'B', 500, []), paths: [{ ...wide, points: wide.points.map((p) => ({ ...p, x: Math.round(p.x * 0.85) })) }] } };
  const masters = { A: { id: 'A', name: 'A' }, B: { id: 'B', name: 'B' } };
  assert.equal(/** @type {any} */ (inline.plan(/** @type {any} */ (layers.B), 'shape:*', { width: 14 }, { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers } }, masters, master: masters.B, layer: 'B' })).reason, undefined);
});

test('a stroke of two bends with both walls split, and a ring split anywhere, are each read whole (#683)', () => {
  // Three stems, joined at the foot and at the head: each wall is the inner one of one bend, and one wall joins only once the other has.
  const snake = (/** @type {number} */ s, /** @type {number} */ g, /** @type {number} */ b, /** @type {number} */ r, /** @type {number} */ R) => {
    const [a, B, C, D, E] = [s, s + g, 2 * s + g, 2 * s + 2 * g, 3 * s + 2 * g];
    return [[0, 700], [0, R], [0, R * 0.45, 1], [R * 0.45, 0, 1], [R, 0], [C - R, 0], [C - R * 0.45, 0, 1], [C, R * 0.45, 1], [C, R], [C, 700 - b - r], [C, 700 - b - r * 0.45, 1], [C + r * 0.45, 700 - b, 1], [C + r, 700 - b], [D - r, 700 - b], [D - r * 0.45, 700 - b, 1], [D, 700 - b - r * 0.45, 1], [D, 700 - b - r], [D, 0],
      [E, 0], [E, 700 - R], [E, 700 - R * 0.45, 1], [E - R * 0.45, 700, 1], [E - R, 700], [B + R, 700], [B + R * 0.45, 700, 1], [B, 700 - R * 0.45, 1], [B, 700 - R], [B, b + r], [B, b + r * 0.45, 1], [B - r * 0.45, b, 1], [B - r, b], [a + r, b], [a + r * 0.45, b, 1], [a, b + r * 0.45, 1], [a, b + r], [a, 700]];
  };
  for (const [s, g, b, r, R] of [[160, 60, 160, 30, 180], [160, 140, 160, 30, 180], [180, 60, 110, 30, 150]]) for (const back of [false, true]) {
    const { gap } = oneBranch([outlinePath(snake(s, g, b, r, R), 0, back)]);
    assert.ok(gap < 24, `two bends ${s} ${g} ${b} ${r} ${R}: ${gap.toFixed(0)} units without a sample`);
  }
  const box = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ r) => { const k = r * 0.45; return [[x0, y0 + r], [x0, y0 + k, 1], [x0 + k, y0, 1], [x0 + r, y0], [x1 - r, y0], [x1 - k, y0, 1], [x1, y0 + k, 1], [x1, y0 + r], [x1, y1 - r], [x1, y1 - k, 1], [x1 - k, y1, 1], [x1 - r, y1], [x0 + r, y1], [x0 + k, y1, 1], [x0, y1 - k, 1], [x0, y1 - r]]; };
  for (const [s, w, b, r, R] of [[150, 60, 110, 20, 150], [150, 160, 110, 20, 200], [120, 60, 80, 20, 150]]) for (const back of [false, true]) {
    const { closed, gap } = oneBranch([outlinePath(box(0, 0, 2 * s + w, 700, R), 0, back, 'p1'), outlinePath(box(s, b, s + w, 700 - b, r), 0, !back, 'p2')]);
    assert.ok(closed && gap < 24, `ring ${s} ${w} ${b} ${r} ${R}: ${closed ? `${gap.toFixed(0)} units without a sample` : 'not one ring'}`);
  }
});

/** Reads one outline's channel, and says how far it turns one way and at once back, in degrees: a jag. */
function channels() {
  const turn = (/** @type {any} */ a, /** @type {any} */ b, /** @type {any} */ c) => {
    const [ux, uy, vx, vy] = [b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y];
    return (Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * 180) / Math.PI;
  };
  return {
    read(/** @type {number[][]} */ outline, back = false) {
      const at = back ? [...outline].reverse() : outline;
      const points = at.map(([x, y, handle], i) => ({ id: `n${i}`, x, y, kind: handle ? 'handle' : 'node', ...(handle ? {} : { nodeType: 'corner' }) }));
      return /** @type {any} */ (inline.plan(/** @type {any} */ ({ ...makeLayer('g', 'm', 500, []), paths: [{ id: 'p1', closed: true, points }] }), 'shape:*', { width: 10 }, { unitsPerEm: 1000 }));
    },
    zigzag: (/** @type {any} */ r) => Math.max(...r.loops.flatMap((/** @type {any[]} */ l) => {
      const n = l.length, t = l.map((p, i) => turn(l[(i - 1 + n) % n], p, l[(i + 1) % n]));
      return t.map((v, i) => (v * t[(i + 1) % n] < 0 ? Math.min(Math.abs(v), Math.abs(t[(i + 1) % n])) : 0));
    })),
  };
}

test('#514: an inline draws a stroke that meets itself (P, b, e, 6, a ring with a tab in line with its foot), in masters that blend', () => {
  const bowl = (/** @type {number} */ s, /** @type {number} */ y0, /** @type {number} */ y1) => [[s, y0 + s], [s, y1 - s], [400 - s, y1 - s], [400 - s, y0 + s]];
  const letters = /** @type {Record<string, (s: number) => number[][][]>} */ ({
    P: (s) => [[[0, 0], [s, 0], [s, 300], [400, 300], [400, 700], [0, 700]], bowl(s, 300, 700)],
    b: (s) => [[[0, 0], [400, 0], [400, 420], [s, 420], [s, 700], [0, 700]], bowl(s, 0, 420)],
    e: (s) => [[[0, 0], [400, 0], [400, s], [s, s], [s, 250 - s / 2], [400, 250 - s / 2], [400, 500], [0, 500]], bowl(s, 250 - s / 2, 500)],
    6: (s) => [[[0, 0], [400, 0], [400, 420], [s, 420], [s, 700 - s], [400, 700 - s], [400, 700], [0, 700]], bowl(s, 0, 420)],
  });
  for (const [name, f] of Object.entries(letters)) for (const offset of [0, '0.1stem', '-0.1stem']) {
    const g = inlineGlyph(f(60), f(100)), light = g.plan('m-light', { offset }), bold = g.plan('m-bold', { offset });
    assert.ok(light.ok && bold.ok, `${name} at ${offset}: ${light.reason ?? bold.reason}`);
    // One channel round the bowl with the ink inside it left as an island, not a slit that stops at the join.
    assert.deepEqual(light.loops.map((/** @type {any[]} */ l) => Math.sign(polygonArea(l))).sort(), [-1, 1], `${name}: a channel and its island`);
    assert.deepEqual(light.loops.map((/** @type {any[]} */ l) => l.length), bold.loops.map((/** @type {any[]} */ l) => l.length), `${name}: the same points in both masters`);
    for (const t of [0, 0.5, 1]) for (const [i, l] of light.loops.entries()) {
      const mid = l.map((/** @type {any} */ p, /** @type {number} */ k) => ({ x: p.x + t * (bold.loops[i][k].x - p.x), y: p.y + t * (bold.loops[i][k].y - p.y) }));
      assert.equal(selfCrossings(mid), 0, `${name} at ${offset}, ${t} of the way: loop ${i} crosses itself`);
    }
  }
  const tab = /** @type {any} */ (inline.plan(makeLayer('g', 'm', 500, tabRing(400, 500, 100, 100, 200, 40).map((points) => ({ closed: true, points }))), 'shape:*', {}, { unitsPerEm: 1000 }));
  assert.ok(tab.ok, tab.reason);
});

test('#514: an inline draws a stroke that crosses itself (a 4, and an hourglass that is one ring), in masters that blend', () => {
  const letters = /** @type {Record<string, (s: number) => number[][][]>} */ ({
    4: (s) => { const h = s / 2; return [[[300 - h, 0], [300 + h, 0], [300 + h, 200 - h], [450, 200 - h], [450, 200 + h], [300 + h, 200 + h], [300 + h, 700], [0, 700], [0, 200 - h], [300 - h, 200 - h]], [[s, 200 + h], [s, 700 - s], [300 - h, 700 - s], [300 - h, 200 + h]]]; },
    // Centre lines: level at 0 and 600, and two diagonals 400 across that cross at 200, 300.
    hourglass: (s) => { const h = s / 2, d = 1.869 * h, x = 1.2019 * h, y = 1.8028 * h; return [[[-d, -h], [400 + d, -h], [200 + x, 300], [400 + d, 600 + h], [-d, 600 + h], [200 - x, 300]], [[d, h], [200, 300 - y], [400 - d, h]], [[d, 600 - h], [400 - d, 600 - h], [200, 300 + y]]]; },
  });
  const cross = /** @type {Record<string, number[]>} */ ({ 4: [300, 200], hourglass: [200, 300] }), islands = /** @type {Record<string, number>} */ ({ 4: 1, hourglass: 2 });
  for (const [name, f] of Object.entries(letters)) for (const offset of [0, '0.1stem', '-0.1stem']) {
    const g = inlineGlyph(f(60), f(90)), light = g.plan('m-light', { offset }), bold = g.plan('m-bold', { offset });
    assert.ok(light.ok && bold.ok, `${name} at ${offset}: ${light.reason ?? bold.reason}`);
    assert.deepEqual(light.loops.map((/** @type {any[]} */ l) => Math.sign(polygonArea(l))).sort(), [-1, ...Array(islands[name]).fill(1)], `${name}: one channel and its islands`);
    assert.deepEqual(light.loops.map((/** @type {any[]} */ l) => l.length), bold.loops.map((/** @type {any[]} */ l) => l.length), `${name}: the same points in both masters`);
    // The crossing is open paper: its middle is in the channel and in no island.
    if (!offset) for (const r of [light, bold]) assert.deepEqual(r.loops.filter((/** @type {any[]} */ l) => pointInPolygonOf({ x: cross[name][0], y: cross[name][1] }, l)).map((/** @type {any[]} */ l) => Math.sign(polygonArea(l))), [-1], `${name}: the crossing is open`);
    for (const t of [0, 0.5, 1]) for (const [i, l] of light.loops.entries()) {
      const mid = l.map((/** @type {any} */ p, /** @type {number} */ k) => ({ x: p.x + t * (bold.loops[i][k].x - p.x), y: p.y + t * (bold.loops[i][k].y - p.y) }));
      assert.equal(selfCrossings(mid), 0, `${name} at ${offset}, ${t} of the way: loop ${i} crosses itself`);
    }
  }
  // A ring that crosses itself has no inside: wherever its outline starts, it runs the same way and is offset to the same side.
  for (const offset of [0, '0.1stem']) {
    const [outer, ...rest] = letters.hourglass(60), first = inlineGlyph([outer, ...rest]).plan('m-light', { offset });
    // It runs up the diagonal from 400, 0 to 0, 600, which the other crosses from its right; 6 to the right of it is 7.2 across: in the channel there, and in an island as far to its left.
    if (offset) assert.deepEqual([307.2, 292.8].map((x) => first.loops.filter((/** @type {any[]} */ l) => pointInPolygonOf({ x, y: 150 }, l)).length), [1, 2], 'the offset is to the right of the way it runs');
    for (let n = 1; n < 6; n++) {
      const r = inlineGlyph([[...outer.slice(n), ...outer.slice(0, n)], ...rest]).plan('m-light', { offset });
      assert.ok(r.ok, r.reason);
      assert.equal(r.loops.length, first.loops.length);
      for (const [k, l] of r.loops.entries()) {
        assert.equal(l.length, first.loops[k].length, `the outline started at node ${n}: loop ${k} has the same points`);
        for (const [m, q] of l.entries()) assert.ok(Math.hypot(q.x - first.loops[k][m].x, q.y - first.loops[k][m].y) < 1, `the outline started at node ${n}, offset ${offset}: loop ${k} point ${m} is where it was`);
      }
    }
  }
});

test('#514: an inline draws a K, whose leg ends on its arm close to where the arm ends on the stem, in masters that blend', () => {
  // The arm's centre line runs up at 45° from 0, 250; the leg's falls 1.4 for 1 across from 200, 450, on the arm.
  const K = (/** @type {number} */ s) => {
    const a = (s / 2) * Math.SQRT2, b = (s / 2) * 1.2289, leg = (/** @type {number} */ y, /** @type {number} */ d) => 200 + (450 - y) / 1.4 + d;
    // Where the leg's side at d meets the arm's lower side, y = x + 250 - a.
    const fork = (/** @type {number} */ d) => { const x = (200 + d + (200 + a) / 1.4) / (1 + 1 / 1.4); return [x, x + 250 - a]; };
    return [[[0, 0], [s, 0], [s, s + 250 - a], fork(-b), [leg(0, -b), 0], [leg(0, b), 0], fork(b), [450 + a, 700], [450 - a, 700], [s, s + 250 + a], [s, 700], [0, 700]]];
  };
  for (const offset of [0, '0.1stem', '-0.1stem']) {
    const g = inlineGlyph(K(90), K(110)), light = g.plan('m-light', { offset }), bold = g.plan('m-bold', { offset });
    assert.ok(light.ok && bold.ok, `at ${offset}: ${light.reason ?? bold.reason}`);
    assert.equal(light.loops.length, 1, 'stem, arm and leg are one channel');
    assert.equal(light.loops[0].length, bold.loops[0].length, 'the same points in both masters');
    for (const t of [0, 0.5, 1]) assert.equal(selfCrossings(light.loops[0].map((/** @type {any} */ p, /** @type {number} */ k) => ({ x: p.x + t * (bold.loops[0][k].x - p.x), y: p.y + t * (bold.loops[0][k].y - p.y) }))), 0, `at ${offset}, ${t} of the way: the channel crosses itself`);
    // Each stroke's middle is paper: stem, arm past the fork, arm before it, and leg.
    if (!offset) for (const [s, r] of /** @type {[number, any][]} */ ([[90, light], [110, bold]])) for (const p of [{ x: s / 2, y: 120 }, { x: 320, y: 570 }, { x: 120, y: 370 }, { x: 300, y: 310 }]) assert.ok(pointInPolygonOf(p, r.loops[0]), `${s} wide: ${p.x}, ${p.y} is in the channel`);
  }
  // The same leg on an arm that runs on through the stem: the arm truly crosses it, at 300, 350.
  const through = [
    [[330, 0], [330, 337], [360, 367], [599, 36], [648, 71], [403, 410], [590, 597], [547, 640], [330, 423], [330, 700], [270, 700], [270, 363], [137, 230], [180, 187], [270, 277], [270, 0]],
    [[340, 0], [340, 333], [359, 352], [591, 30], [656, 77], [416, 409], [597, 590], [540, 647], [340, 447], [340, 700], [260, 700], [260, 367], [130, 237], [187, 180], [260, 253], [260, 0]],
  ];
  const x = inlineGlyph([through[0]], [through[1]]), both = [x.plan('m-light'), x.plan('m-bold')];
  for (const r of both) {
    assert.ok(r.ok, r.reason);
    assert.equal(r.loops.length, 1, 'one channel');
    for (const q of [{ x: 300, y: 350 }, { x: 300, y: 100 }, { x: 300, y: 600 }, { x: 210, y: 260 }, { x: 490, y: 540 }, { x: 494, y: 234 }]) assert.ok(pointInPolygonOf(q, r.loops[0]), `${q.x}, ${q.y} is in the channel`);
  }
  assert.equal(both[0].loops[0].length, both[1].loops[0].length, 'the same points in both masters');
});

/** The square 4 of #695 that turns three times, any turn rounded (A = four(130, 130, 0), B = four(0, 130, 130)): A and B tangle between them. */
const four695 = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c) => {
  const soft = (/** @type {number[][]} */ pts, /** @type {Record<number, number>} */ radii) => pts.flatMap((p, i) => {
    const r = radii[i], u = pts[(i + pts.length - 1) % pts.length], v = pts[(i + 1) % pts.length];
    if (!r) return [p];
    return Array.from({ length: 7 }, (_, k) => [0, 1].map((q) => p[q] + r * (1 - Math.sin((k * Math.PI) / 12)) * Math.sign(u[q] - p[q]) + r * (1 - Math.cos((k * Math.PI) / 12)) * Math.sign(v[q] - p[q])));
  });
  return [
    soft([[330, 0], [330, 170], [450, 170], [450, 230], [330, 230], [330, 700], [0, 700], [0, 170], [270, 170], [270, 0]], { 5: a && a + 30, 6: b && b + 30, 7: c && c + 30 }),
    soft([[60, 230], [60, 640], [270, 640], [270, 230]], { 0: c && c - 30, 1: b && b - 30, 2: a && a - 30 }),
  ];
};

/**
 * A font of one glyph g with a live inline, its sources given as [target, location, loops], masters first; an
 * intermediate layer's target is 'Master~id'. Returns why the inline is refused at each target, or '' where it draws.
 * @param {[string, Record<string, number>, number[][][]][]} sources @param {string[]} axes
 */
const inlineFont = (sources, axes = ['wght']) => {
  const layer = (/** @type {string} */ m, /** @type {number[][][]} */ loops) => ({ ...makeLayer('g', m, 500, loops.map((points) => ({ closed: true, points }))), treatments: [{ id: 't1', type: 'inline', target: { shape: '*' }, params: {} }] });
  const masters = sources.filter(([t]) => !t.includes('~')), subs = sources.filter(([t]) => t.includes('~'));
  const font = {
    familyName: 'F', unitsPerEm: 1000, rev: 0, defaultMaster: masters[0][0], settings: { font: {} },
    masters: masters.map(([id, location]) => ({ id, name: id, location, metrics: { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 } })),
    designspace: {
      axes: axes.map((tag, i) => ({ id: `axis${i + 1}`, tag, name: tag, minimum: Math.min(...sources.map(([, l]) => l[tag])), default: masters[0][1][tag], maximum: Math.max(...sources.map(([, l]) => l[tag])), inner: '' })),
      instances: [], extra: [], extraSources: [],
      intermediates: subs.map(([t, location]) => ({ id: t.split('~')[1], name: `{${Object.values(location).join(',')}}`, master: t.split('~')[0], location })),
    },
    glyphs: { g: {
      name: 'g', unicodes: [0x67],
      layers: Object.fromEntries(masters.map(([id, , loops]) => [id, layer(id, loops)])),
      ...(subs.length ? { intermediates: Object.fromEntries(subs.map(([t, , loops]) => [t.split('~')[1], layer(t.split('~')[0], loops)])) } : {}),
    } },
  };
  const at = (/** @type {string} */ g, /** @type {string} */ t) => (t.includes('~') ? font.glyphs[g].intermediates[t.split('~')[1]] : font.glyphs[g].layers[t]);
  const why = (/** @type {string} */ t, g = 'g') => liveLayer(at(g, t), treatmentEnv(font, t)).skipped[0]?.reason ?? '';
  return { font, layer, why };
};
/** @param {[string, Record<string, number>, number[][][]][]} sources @param {string[]} [axes] */
const inlineSources = (sources, axes) => { const { why } = inlineFont(sources, axes); return Object.fromEntries(sources.map(([t]) => [t, why(t)])); };

test('#700: an inline is checked between each layer and the source it blends from, toward the first master', () => {
  const A = four695(130, 130, 0), B = four695(0, 130, 130);
  const tangle = (/** @type {string} */ from, /** @type {string} */ to) => new RegExp(`^the inline in g would cross itself between ${from.replace(/[{}()~]/g, '\\$&')} and ${to.replace(/[{}()~]/g, '\\$&')}, 0\\.[3-7] of the way from `);
  // Three masters on one axis: Bold blends with Regular, not Light, so it is refused though it matches Light.
  let r = inlineSources([['Light', { wght: 300 }, A], ['Regular', { wght: 500 }, B], ['Bold', { wght: 700 }, A]]);
  assert.equal(r.Light, '');
  assert.match(r.Regular, tangle('Light', 'Regular'));
  assert.match(r.Bold, tangle('Regular', 'Bold'));
  // A source past this layer, away from the first master, is not one it blends from.
  r = inlineSources([['Light', { wght: 300 }, A], ['Bold', { wght: 700 }, A], ['Black', { wght: 800 }, B]]);
  assert.equal(r.Bold, '');
  assert.match(r.Black, tangle('Bold', 'Black'));
  // Blending well along the axis, all three draw, though Bold and Light would tangle.
  r = inlineSources([['Light', { wght: 300 }, A], ['Regular', { wght: 500 }, B], ['Bold', { wght: 700 }, B]]);
  assert.deepEqual([r.Light, r.Bold], ['', ''], 'Bold blends with Regular');
  // An intermediate layer of the first master is compared with it, and Bold, which blends through it, with it.
  r = inlineSources([['Light', { wght: 300 }, A], ['Bold', { wght: 700 }, A], ['Light~i1', { wght: 400 }, B]]);
  assert.match(r['Light~i1'], tangle('Light', 'Light~i1 ({400})'));
  assert.match(r.Bold, tangle('Light~i1 ({400})', 'Bold'));
  // An intermediate layer of Bold blends with Regular, the source between it and Light, and draws.
  r = inlineSources([['Light', { wght: 300 }, A], ['Regular', { wght: 400 }, B], ['Bold', { wght: 700 }, B], ['Bold~i1', { wght: 600 }, B]]);
  assert.equal(r['Bold~i1'], '');
  // A 2×2 grid: the far corner blends with Bold and with Light Condensed, and draws where both match it.
  const grid = (/** @type {number[][][][]} */ [l, b, lc, bc]) => inlineSources([['Light', { wght: 300, wdth: 100 }, l], ['Bold', { wght: 700, wdth: 100 }, b], ['LightCond', { wght: 300, wdth: 50 }, lc], ['BoldCond', { wght: 700, wdth: 50 }, bc]], ['wght', 'wdth']);
  assert.equal(grid([A, B, B, B]).BoldCond, '', 'it never blends with Light alone');
  assert.match(grid([A, A, B, A]).BoldCond, tangle('LightCond', 'BoldCond'), 'along the first axis');
  assert.match(grid([A, B, A, A]).BoldCond, tangle('Bold', 'BoldCond'), 'along the second');
  // Off the grid, a master with no source between it and the first along any axis is compared with the first.
  r = inlineSources([['Light', { wght: 300, wdth: 100 }, A], ['Bold', { wght: 700, wdth: 100 }, A], ['Odd', { wght: 500, wdth: 50 }, B]], ['wght', 'wdth']);
  assert.match(r.Odd, tangle('Light', 'Odd'));
});

test('#700: apply and bake judge each layer with the source it blends from, an intermediate layer among them', async () => {
  // A blends with M and M with B, but between A and B the channel comes near the outline: with M between them, B draws.
  // (Until #722 this used three of #695's 4s, whose rounded corners lie on other nodes, so that between them the outline itself is lost.)
  const A = steps722(6, 52), B = steps722(12, 6), M = blend722(A, B, 0.5);
  for (const sources of /** @type {[string, Record<string, number>, number[][][]][][]} */ ([
    [['Light', { wght: 300 }, A], ['Regular', { wght: 500 }, M], ['Bold', { wght: 700 }, B]],
    [['Light', { wght: 300 }, A], ['Bold', { wght: 700 }, B], ['Bold~i1', { wght: 500 }, M]],
  ])) {
    const { font } = inlineFont(sources);
    for (const l of [...Object.values(font.glyphs.g.layers), ...Object.values(font.glyphs.g.intermediates ?? {})]) delete l.treatments;
    const s = createSession({ font, glyph: 'g' });
    const r = /** @type {any} */ (await runCommand(s, 'apply inline g'));
    assert.equal(r.applied, true, `${sources.map(([t]) => t).join(', ')}: ${JSON.stringify(r.skipped)}`);
    s.tools.edit([{ op: 'bakeTreatments', glyph: 'g', args: {}, allMasters: true }], { why: 'Test' });
    assert.ok(Object.values(s.font.glyphs.g.layers).every((l) => l.paths.length > 2 && !l.treatments?.length), 'baked in every master');
  }
});

/**
 * A ring whose lower edge has two steps, one `one` high at x 260 and one `two` high at x 360 (#722). Masters with the
 * steps at other heights match, and between some of them the channel comes nearer the outline than half a wall.
 * @param {number} one @param {number} two
 */
const steps722 = (one, two) => [[[600, 500], [0, 500], [0, 30], [200, 0], [260, one], [260 + one / 4, 0], [300, 0], [360, two], [360 + two / 4, 0], [600, 30]], [[90, 90], [90, 410], [510, 410], [510, 90]]];
/** Point lists t of the way from a to b. @param {number[][][]} a @param {number[][][]} b @param {number} t */
const blend722 = (a, b, t) => a.map((l, i) => l.map((p, k) => [p[0] + t * (b[i][k][0] - p[0]), p[1] + t * (b[i][k][1] - p[1])]));

test('#722: an inline keeps half a wall from the outline between two masters, or says between which and where', () => {
  const A = steps722(6, 52), B = steps722(12, 6), M = blend722(A, B, 0.5);
  const stem = (/** @type {number} */ tall) => [[700, 0], [790, 0], [790, tall], [700, tall]];
  const layer = (/** @type {number[][][]} */ loops, /** @type {string} */ id) => makeLayer('g', id, 800, loops.map((points) => ({ closed: true, points })));
  /** @param {number[][][]} first @param {number[][][]} second @param {any} params */
  const pair = (first, second, params) => {
    const layers = { Light: layer(first, 'Light'), Bold: layer(second, 'Bold') };
    const env = (/** @type {string} */ m, alone = false) => ({ unitsPerEm: 1000, glyphs: { g: { name: 'g', layers } }, masters: { Light: { id: 'Light', name: 'Light' }, Bold: { id: 'Bold', name: 'Bold' } }, master: { id: m, name: m }, alone });
    const [light, bold] = ['Light', 'Bold'].map((m) => /** @type {any} */ (inline.plan(/** @type {any} */ (layers)[m], 'shape:*', params, env(m))));
    /**
     * The geometry, read apart from the check: the least distance between the channel's closed contours and the
     * outline, t of the way from Light to Bold, each master's channel drawn without its neighbour; negative where a
     * point of one lies on the wrong side of the other.
     * @param {number} t
     */
    const room = (t) => {
      const [a, b] = ['Light', 'Bold'].map((m) => /** @type {any} */ (inline.plan(/** @type {any} */ (layers)[m], 'shape:*', params, env(m, true))));
      const mix = (/** @type {any[][]} */ x, /** @type {any[][]} */ y) => x.map((l, i) => l.map((p, k) => ({ x: p.x + t * (y[i][k].x - p.x), y: p.y + t * (y[i][k].y - p.y) })));
      const outline = mix(layers.Light.paths.map((q) => flattenPath(q, 12)), layers.Bold.paths.map((q) => flattenPath(q, 12))), channel = mix(a.loops, b.loops);
      const inside = (/** @type {any} */ p, /** @type {any[][]} */ loops) => loops.filter((l) => pointInPolygonOf(p, l)).length % 2 === 1;
      const [toOutline, toChannel] = [outline, channel].map((loops) => distanceToEdges(loops, 10));
      const least = Math.min(...channel.flat().map((p) => (inside(p, outline) ? 1 : -1) * toOutline(p)), ...outline.flat().map((p) => (inside(p, channel) ? -1 : 1) * toChannel(p)));
      return { least, wall: (t * b.width + (1 - t) * a.width) / 2 };
    };
    return { light, bold, room };
  };
  for (const end of ['stop', 'through']) {
    // Between A and B the channel comes within half a wall of the step that rises in A, and is refused there, by name.
    const far = pair([...A, stem(500)], [...B, stem(560)], { end });
    assert.equal(far.light.reason, undefined);
    const said = far.bold.reason.match(/^the inline in g would come closer to the outline than half a wall between Light and Bold, (0\.[3-7]) of the way from Light to Bold, near (\d+), (\d+): /);
    assert.ok(said, far.bold.reason);
    const { least, wall } = far.room(Number(said[1]));
    assert.ok(least < wall / 2, `${end}: ${least.toFixed(1)} from the outline at ${said[1]}, with half a wall ${(wall / 2).toFixed(1)}`);
    assert.ok(Math.abs(Number(said[2]) - 360) < 20 && Number(said[3]) < 60, `${end}: named near the step, at ${said[2]}, ${said[3]}`);
    // With M between, each keeps its wall everywhere checked, and draws; the stem's open ends, which change height, are no wall to lose.
    for (const [first, second] of [[A, M], [M, B]]) {
      const near = pair([...first, stem(500)], [...second, stem(530)], { end });
      assert.equal(near.bold.reason, undefined, end);
      if (end === 'through') assert.equal(near.bold.opened.length, 1, 'the stem opens at both ends');
      for (const t of [0.3, 0.4, 0.5, 0.6, 0.7]) { const r = near.room(t); assert.ok(r.least >= r.wall / 2, `${end} at ${t}: ${r.least.toFixed(1)}`); }
    }
  }
  // A width that differs by master is blended too: Light's 13.5 is wide enough to be refused, though Bold's 4 alone is not.
  const wide = pair([...A, stem(500)], [...B, stem(560)], { width: { Light: 13.5, Bold: 4 } });
  const at = wide.bold.reason.match(/than half a wall between Light and Bold, (0\.[3-7]) of the way/);
  assert.ok(at, wide.bold.reason);
  const { least: some, wall: blended } = wide.room(Number(at[1]));
  // Bold's own half wall, 1 unit, it keeps: so the refusal comes from the width blended.
  assert.ok(some < blended / 2 && some > 1, `${some.toFixed(1)} from the outline, with half a wall ${(blended / 2).toFixed(1)}`);
  // A stopped end keeps the end wall asked for, a part of it between masters as of the side walls: 3 units here, under half a side wall.
  assert.equal(pair([...A, stem(500)], [...M, stem(530)], { endWall: 3 }).bold.reason, undefined);
  // Each layer is judged with the source it blends from: a third master with its neighbour, and an intermediate layer.
  const wall = (/** @type {string} */ from, /** @type {string} */ to) => new RegExp(`^the inline in g would come closer to the outline than half a wall between ${from.replace(/[{}()~]/g, '\\$&')} and ${to.replace(/[{}()~]/g, '\\$&')}, 0\\.[3-7] of the way from `);
  let r = inlineSources([['Light', { wght: 300 }, A], ['Regular', { wght: 500 }, M], ['Bold', { wght: 700 }, B]]);
  assert.deepEqual(Object.values(r), ['', '', ''], 'M lies between A and B');
  r = inlineSources([['Light', { wght: 300 }, A], ['Regular', { wght: 500 }, A], ['Bold', { wght: 700 }, B]]);
  assert.equal(r.Regular, '');
  assert.match(r.Bold, wall('Regular', 'Bold'));
  r = inlineSources([['Light', { wght: 300 }, A], ['Bold', { wght: 700 }, A], ['Light~i1', { wght: 400 }, B]]);
  assert.match(r['Light~i1'], wall('Light', 'Light~i1 ({400})'));
});

/**
 * Two masters of a ring, judged as #722's test does: each master's answer, with the masters named.
 * @param {number[][][]} first @param {number[][][]} second @param {any} params
 */
const pair734 = (first, second, params) => {
  const layer = (/** @type {number[][][]} */ loops, /** @type {string} */ id) => makeLayer('g', id, 800, loops.map((points) => ({ closed: true, points })));
  const layers = { Light: layer(first, 'Light'), Bold: layer(second, 'Bold') };
  const env = (/** @type {string} */ m) => ({ unitsPerEm: 1000, glyphs: { g: { name: 'g', layers } }, masters: { Light: { id: 'Light', name: 'Light' }, Bold: { id: 'Bold', name: 'Bold' } }, master: { id: m, name: m } });
  return ['Light', 'Bold'].map((m) => /** @type {any} */ (inline.plan(/** @type {any} */ (layers)[m], 'shape:*', params, env(m))).reason);
};
/** A ring whose lower edge has steps `one` and `two` high, ending at x `at1` and `at2`, its sides `rise` high. @param {number} one @param {number} two @param {number} rise @param {number} at1 @param {number} at2 */
const ring734 = (one, two, rise, at1, at2) => [[[600, 500], [0, 500], [0, rise], [at1 - 60, 0], [at1, one], [at1 + one / 4, 0], [at2 - 60, 0], [at2, two], [at2 + two / 4, 0], [600, rise]], [[90, 90], [90, 410], [510, 410], [510, 90]]];

test('#734: the wall between masters is checked at nine places, 0.1 to 0.9, and keeps half a wall', () => {
  // Out of the ink only from about 0.07 to 0.25 of the way, by 5.5 units at 0.15 (Fable's review of #722): five
  // places from 0.3 to 0.7 let it draw.
  const A = [[[600, 500], [0, 500], [0, 30], [140, 0], [200, 6], [201.5, 0], [300, 0], [360, 52], [373, 0], [600, 30]], [[90, 90], [90, 410], [510, 410], [510, 90]]];
  const B = [[[600, 500], [0, 500], [0, 30], [140, 0], [200, 24], [206, 0], [340, 0], [400, 6], [401.5, 0], [600, 30]], [[90, 90], [90, 410], [510, 410], [510, 90]]];
  const [light, bold] = pair734(A, B, { width: 12 });
  assert.equal(light, undefined);
  assert.match(bold, /closer to the outline than half a wall between Light and Bold, 0\.[12] of the way from Light to Bold, near 3\d\d, \d\d: /);
  // This pair keeps more than half a wall at every place, but less than three quarters of one near 0.1: half is the line.
  assert.deepEqual(pair734(ring734(6, 44, 50, 200, 360), ring734(24, 6, 50, 300, 460), { width: 8 }), [undefined, undefined]);
  // Each master's width is blended: a narrow first master and a wide second are refused, though the first's 4 alone is not.
  const steps = (/** @type {number} */ one, /** @type {number} */ two) => [[[600, 500], [0, 500], [0, 30], [200, 0], [260, one], [260 + one / 4, 0], [300, 0], [360, two], [360 + two / 4, 0], [600, 30]], [[90, 90], [90, 410], [510, 410], [510, 90]]];
  assert.match(pair734(steps(6, 52), steps(12, 6), { width: { Light: 4, Bold: 13.5 } })[1] ?? '', /than half a wall between Light and Bold/);
  // Every part is judged, not only the first: here the ring comes after a stem.
  const stem = (/** @type {number} */ tall) => [[700, 0], [790, 0], [790, tall], [700, tall]];
  assert.match(pair734([stem(500), ...steps(6, 52)], [stem(560), ...steps(12, 6)], {})[1] ?? '', /than half a wall between Light and Bold/);
});

test('#734: nearestEdge measures as distanceToEdges does, a two-point loop as one edge', () => {
  let seed = 3;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 40; k++) {
    const loops = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => Array.from({ length: rnd() < 0.3 ? 2 : 3 + Math.floor(rnd() * 6) }, () => ({ x: rnd() * 400, y: rnd() * 400 })));
    const near = nearestEdge(loops), grid = distanceToEdges(loops, 20);
    for (let j = 0; j < 20; j++) { const p = { x: rnd() * 500 - 50, y: rnd() * 500 - 50 }; assert.ok(Math.abs(near(p) - grid(p)) < 1e-9, `${near(p)} against ${grid(p)}`); }
  }
});

test('#734: the wall check reads a stopped end at its last point, a part of the end wall between masters, and steps no further than the room to spare', () => {
  const box = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }];
  const line = (/** @type {any[]} */ C, ends = [Infinity, Infinity]) => [{ C, closed: false, ends }];
  // One step from the middle, room to spare, lands past the end's last sample: only the last point is 5 from the wall.
  const toEnd = [{ x: 100, y: 100 }, { x: 100, y: 195 }];
  assert.deepEqual(wallCheck(line(toEnd), [box], [box], { w: 10, cell: 40 }), { x: 100, y: 195 });
  // Between masters an end keeps half its end wall: 8 left past the cap asks 4 there, and the cap is 5 from the wall;
  // 16 asks 8, more than it has.
  assert.equal(wallCheck(line(toEnd, [Infinity, 8]), [box], [box], { w: 10, cell: 40, keep: 0.5 }), null);
  assert.deepEqual(wallCheck(line(toEnd, [Infinity, 16]), [box], [box], { w: 10, cell: 40, keep: 0.5 }), { x: 100, y: 195 });
  // A small island 8 above the line, which a step of twice the room to spare would pass over.
  const island = [{ x: 120, y: 108 }, { x: 124, y: 108 }, { x: 124, y: 112 }, { x: 120, y: 112 }];
  const past = wallCheck(line([{ x: 10, y: 100 }, { x: 190, y: 100 }]), [box, island], [box, island], { w: 10, cell: 4 });
  assert.ok(past && past.x > 110 && past.x < 125, JSON.stringify(past));
});

test('#734: between two masters the fold check looks at nine places, and each end keeps the ink both masters leave', () => {
  const P = (/** @type {number[][]} */ l) => l.map(([x, y]) => ({ x, y }));
  const none = { outlines: [], inks: [] };
  // A triangle that passes over a square only between about 0.05 and 0.25 of the way, and a second that stays put
  // beyond it, which the moving one passes: an order of segments kept from the middle place, and not sorted again,
  // would stop the sweep at the second before it reached the first.
  const still = P([[0, 0], [10, 0], [10, 10], [0, 10]]), beyond = P([[30, 20], [40, 20], [35, 28]]);
  const passing = betweenMasters({ outlines: [still, beyond, P([[-30, 2], [-12, 2], [-21, 8]])], inks: [] }, /** @type {any} */ ({ outlines: [still, beyond, P([[150, 2], [168, 2], [159, 8]])], inks: [] }));
  assert.deepEqual(passing, { at: { x: 6, y: 2 }, t: 0.2 }, 'the moving triangle\'s edge, where it first meets the square');
  // One loop that twists into a bow tie only past 0.86 of the way.
  const twisting = betweenMasters({ outlines: [P([[0, 0], [100, 0], [100, 100], [0, 100]])], inks: [] }, /** @type {any} */ ({ outlines: [P([[0, 0], [100, 0], [42, 100], [58, 100]])], inks: [] }));
  assert.deepEqual(twisting, { at: { x: 52.2, y: 100 }, t: 0.9 });
  // A stopped end 5 from the wall: the ink past its cap is blended from both masters, and half of it is kept.
  const box = P([[0, 0], [200, 0], [200, 200], [0, 200]]);
  const ink = (/** @type {number} */ end) => ({ paths: 'p1', outline: [box], centres: [{ C: P([[100, 100], [100, 195]]), closed: false, ends: [Infinity, end] }], w: 10, cell: 40, opens: null });
  const judged = (/** @type {number} */ source, /** @type {number} */ mine) => betweenMasters(/** @type {any} */ ({ ...none, inks: [ink(source)] }), /** @type {any} */ ({ ...none, inks: [ink(mine)] }));
  assert.deepEqual(judged(0, 40), { at: { x: 100, y: 195 }, t: 0.5, wall: true });
  assert.deepEqual(judged(40, 0), { at: { x: 100, y: 195 }, t: 0.5, wall: true });
  assert.equal(judged(0, 0), null);
});

/**
 * A stroke's ink in a box 200 square, its centre line from the middle to 5 below the top wall, w wide (#737): it keeps
 * half a wall while 0.75·w less the tolerance stays under 5, so as w is blended it is refused first where w passes 7.33.
 * @param {number} w @param {{ x: number, y: number }[]} [box] @param {any} [opens]
 */
const ink737 = (w, box = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }], opens = null) => ({ paths: 'p1', outline: [box], centres: [{ C: [{ x: 100, y: 100 }, { x: 100, y: 195 }], closed: false, ends: [Infinity, Infinity] }], w, cell: 40, opens });
const none737 = { outlines: [] };
/** @param {any} a @param {any} b */
const between737 = (a, b) => betweenMasters(/** @type {any} */ ({ ...none737, inks: [a] }), /** @type {any} */ ({ ...none737, inks: [b] }));

test('#737: the wall between masters is read at 0.1, 0.8 and 0.9 too, on a long outline as on a short one', () => {
  const at = (/** @type {number} */ wa, /** @type {number} */ wb, /** @type {any} */ box) => between737(ink737(wa, box), ink737(wb, box))?.t ?? null;
  // A box of 4 edges is searched edge by edge, and one of 400 through a grid (GRID_EDGES is 128): both answer alike.
  const square = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }];
  const long = square.flatMap((p, i) => { const q = square[(i + 1) % 4]; return Array.from({ length: 100 }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / 100, y: p.y + ((q.y - p.y) * k) / 100 })); });
  for (const box of [square, long]) {
    assert.equal(at(2, 8.2, box), 0.9, 'too wide only past 0.8 of the way');
    assert.equal(at(2, 9, box), 0.8, 'too wide past 0.7');
    assert.equal(at(8.2, 2, box), 0.1, 'too wide only before 0.2');
    assert.equal(at(2, 2, box), null);
  }
});

test('#737: between masters an opening is blended straight from the first master\'s place to the second\'s', () => {
  // The same box and line; the top wall opens round the line's end, under the first master's opening, and the second's
  // lies 80 units along. Blended straight, the wall comes back over the line's end past 0.75 of the way, so the first
  // place it is read too close is 0.8: kept where the first master has it, it would never come back, and blended the
  // other way it would come back before 0.25.
  const box = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }];
  const opens = (/** @type {number} */ arrive) => ({ outlines: [{ flat: box }], openings: [{ k: 0, arrive: { path: 0, flat: arrive }, leave: { flat: arrive + 0.1 } }], medians: [100] });
  assert.deepEqual(between737(ink737(8, box, opens(2.45)), ink737(8, box, opens(2.05))), { at: { x: 100, y: 195 }, t: 0.8, wall: true });
  assert.equal(between737(ink737(8, box, opens(2.45)), ink737(8, box, opens(2.45))), null, 'an opening that stays over the end leaves no wall there');
});

test('#737: one master\'s inline that folds is refused, and the sweep reads on past a pair whose heights are apart', () => {
  // A K whose arms meet the stem at one point: every earlier check passes it, and only the drawn channel's own
  // crossing near the join refuses it.
  const K = makeLayer('g', 'A', 600, [{ closed: true, points: [[0, 0], [60, 0], [60, 210], [310, 0], [388, 0], [120, 270], [388, 700], [310, 700], [60, 330], [60, 700], [0, 700]] }]);
  const why = /** @type {any} */ (inline.plan(K, 'shape:*', { width: '0.15stem' }, { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers: { A: K } } }, master: { id: 'A', name: 'A' } })).reason;
  assert.match(why ?? '', /^the inline in g folds near 6\d, 2[56]\d; try a smaller width or offset$/);
  // In one loop, the segment that sorts first spans all of x low down; the next in x order lies above it, and only
  // the one after crosses it. A sweep that stopped at the pair apart in height would not reach the crossing.
  const P = (/** @type {number[][]} */ l) => l.map(([x, y]) => ({ x, y }));
  const low = P([[0, 0], [100, 0], [100, 4], [0, 4]]), high = P([[10, 50], [20, 50], [20, 60]]), down = P([[30, -5], [40, -5], [35, 10]]);
  const drawn = { outlines: [low, high, down], inks: [] };
  assert.deepEqual(betweenMasters(/** @type {any} */ (drawn), /** @type {any} */ (drawn)), { at: { x: 0, y: 0 }, t: 0.5 });
  assert.equal(betweenMasters(/** @type {any} */ ({ outlines: [low, high], inks: [] }), /** @type {any} */ ({ outlines: [low, high], inks: [] })), null);
});

test('#737: a strand\'s edge is checked for small loops where segmentsCross reads a crossing and the boxes meet, and its outline is mitred at each bend', () => {
  // Every edge against its next twelve, the pair that would close the loop left out: a crossing where the two edges'
  // boxes meet and segmentsCross reads one. Edges whose boxes are apart cannot cross, though segmentsCross can read
  // rounding as a crossing of two lying on one line.
  /** @param {{ x: number, y: number }} a @param {{ x: number, y: number }} b @param {{ x: number, y: number }} c @param {{ x: number, y: number }} d */
  const apart = (a, b, c, d) => Math.max(c.x, d.x) < Math.min(a.x, b.x) || Math.min(c.x, d.x) > Math.max(a.x, b.x) || Math.max(c.y, d.y) < Math.min(a.y, b.y) || Math.min(c.y, d.y) > Math.max(a.y, b.y);
  const reach = (/** @type {{ x: number, y: number }[]} */ poly) => {
    const n = poly.length;
    for (let i = 0; i < n; i++) for (let k = 2; k <= 12 && k < n - 1; k++) {
      const j = (i + k) % n, a = poly[i], b = poly[(i + 1) % n], c = poly[j], d = poly[(j + 1) % n];
      if (!apart(a, b, c, d) && segmentsCross(a, b, c, d)) return true;
    }
    return false;
  };
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // Wandering lines of 4 to 30 points, some of which turn back over themselves: on whole units, and unrounded.
  for (const whole of [true, false]) {
    let crossed = 0;
    for (let k = 0; k < 400; k++) {
      let x = 0, y = 0, a = 0;
      const poly = Array.from({ length: 4 + Math.floor(rnd() * 27) }, () => { a += (rnd() - 0.5) * 2.4; x += 10 * Math.cos(a); y += 10 * Math.sin(a); return whole ? { x: Math.round(x), y: Math.round(y) } : { x, y }; });
      const want = reach(poly);
      if (want) crossed++;
      assert.equal(selfCrosses(poly), want, JSON.stringify(poly));
    }
    assert.ok(crossed > 40 && crossed < 360, `${crossed} of 400 loop back`);
  }
  // A long slanted bar whose strands' edges include two on one line, 286 apart, whose sides segmentsCross reads as
  // ±9e-13: main refused it as too tight; they cannot cross, and it draws.
  const bar = makeLayer('g', 'A', 600, [{ closed: true, points: [[0, 40], [1224, 856], [1160, 952], [-64, 136]] }]);
  const drawn = /** @type {any} */ (fillLines.plan(bar, 'shape:*', { pattern: 'flow', count: 5, weight: 10 }, { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers: { A: bar } } }, master: { id: 'A', name: 'A' } }));
  assert.equal(drawn.reason, undefined);
  // A strand that runs right, up, then up and right, 10 to each side: each corner is mitred from the pieces either side.
  const c = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 160, y: 160 }];
  assert.deepEqual(strandOutline(c, 10, 1, [{ x: 0, y: 1 }, { x: 0.6, y: -0.8 }]), [{ x: 0, y: -10 }, { x: 110, y: -10 }, { x: 110, y: 95.86 }, { x: 166.06, y: 151.92 }, { x: 153.94, y: 168.08 }, { x: 90, y: 104.14 }, { x: 90, y: 10 }, { x: 0, y: 10 }]);
});

test('#737: the skeleton\'s ball at each sample shrinks to the same partner, ties broken as before', () => {
  // A bar 40 by 200: the ball at its first corner sample touches two samples at the same distance, and the later one
  // in the search's order, 59, is its partner.
  const paths = makeLayer('g', 'A', 600, [{ closed: true, points: [[0, 0], [40, 0], [40, 200], [0, 200]] }]).paths;
  const sk = /** @type {any} */ (skeletonOf(paths, { spacing: 8, reach: 30 }));
  assert.deepEqual(Array.from(sk.balls.partner), [59, 59, 58, 7, 6, 4, 4, 3, 57, 56, 55, 54, 53, 52, 51, 50, 49, 48, 47, 46, 45, 44, 43, 42, 41, 40, 39, 38, 32, 31, 29, 29, 28, 37, 36, 36, 34, 33, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 2, 1]);
  // A bar 40 by 300: the ball at sample 43, at the far cap, shrinks to 42, which a cell passed over 0.02 of a cell too
  // soon would miss.
  const long = /** @type {any} */ (skeletonOf(makeLayer('g', 'A', 600, [{ closed: true, points: [[0, 0], [40, 0], [40, 300], [0, 300]] }]).paths, { spacing: 8, reach: 30 }));
  assert.deepEqual(Array.from(long.balls.partner).slice(40, 46), [51, 45, 44, 42, 42, 41]);
});

test('#737: the skeleton keeps every sample of a long outline', () => {
  // A bar 40 by 3000 read every 4 units has 1520 samples, more than the arrays first hold: each ball along its middle
  // is 20 across, centred on the bar's axis.
  const bar = /** @type {any} */ (skeletonOf(makeLayer('g', 'A', 600, [{ closed: true, points: [[0, 0], [40, 0], [40, 3000], [0, 3000]] }]).paths, { spacing: 4, reach: 20 }));
  assert.equal(bar.balls.r.length, 1520);
  const middle = Array.from(bar.balls.r).map((r, i) => ({ r, x: bar.balls.cx[i], y: bar.balls.cy[i] })).filter((b) => b.y > 100 && b.y < 2900);
  assert.ok(middle.length > 1300 && middle.every((b) => Math.abs(b.r - 20) < 1e-9 && Math.abs(b.x - 20) < 1e-9));
});

test('#737: the nearest-sample search stops a ring, or passes over a cell, only where nothing in it can be nearer', () => {
  // The b of the #683 frames, read every 4 units. A search that stopped a ring 0.004 of a cell too soon would give
  // sample 381 the partner 360; one that passed over a cell's box 0.0002 of a cell too soon would give 482 the partner 596.
  const loops = [[[0, 0], [86.5, 0], [90, 14], [200, -10], [340, -10], [340, 440], [250, 440], [230, 440], [225, 440], [90, 440], [90, 700], [0, 700]], [[90, 90], [90, 350], [250, 350], [250, 80], [200, 80]]];
  const sk = /** @type {any} */ (skeletonOf(makeLayer('g', 'A', 600, loops.map((points) => ({ closed: true, points }))).paths, { spacing: 4, reach: 20 }));
  const partner = Array.from(sk.balls.partner);
  assert.equal(partner.length, 795);
  assert.deepEqual(partner.slice(377, 384), [365, 364, 363, 362, 361, 360, 336]);
  assert.deepEqual([482, 589, 597, 604].map((i) => partner[i]), [597, 489, 482, 475]);
  // A ring 200 by 3000 read every 4 units: its outer loop alone has more samples than the arrays first hold, so the
  // counter's are all written after they grow, and the one branch still runs between loop 0 and loop 1.
  const tall = /** @type {any} */ (skeletonOf(makeLayer('g', 'A', 600, [[[0, 0], [200, 0], [200, 3000], [0, 3000]], [[40, 40], [40, 2960], [160, 2960], [160, 40]]].map((points) => ({ closed: true, points }))).paths, { spacing: 4, reach: 20 }));
  assert.deepEqual([tall.balls.r.length, tall.branches.map((/** @type {any} */ b) => [b.closed, b.walls, b.a.length])], [3156, [[true, [0, 1], 1587]]]);
});

test('#737: a later master read again for the first master\'s jogs draws what a fresh reading draws, after any edit', async () => {
  // The #683 b's: Bold, with a notch in the top of its bowl, is read again to follow Light, with one in its foot; and a
  // pair where Bold is refused after three readings. Each plan is checked against one from a copy of the module that
  // has read nothing, after each edit that changes what a reading keeps: a point of either master moved, an outline
  // read before come back, the width and the end changed.
  const b = (/** @type {number} */ deep, top = 0) => [[[0, 0], [90 - deep / 4, 0], [90, deep], [200, -10], [340, -10], [340, 440], [250, 440], [230, 440 - top], [225, 440], [90, 440], [90, 700], [0, 700]], [[90, 90], [90, 350], [250, 350], [250, 80], [200, 80]]];
  const layer = (/** @type {number[][][]} */ loops, /** @type {string} */ id) => makeLayer('g', id, 500, loops.map((points) => ({ closed: true, points })));
  const full = (/** @type {any} */ p) => JSON.stringify(p) + JSON.stringify(p.inks ?? null);
  let fresh = 0;
  for (const [first, second, drawn] of /** @type {[number[][][], number[][][], boolean][]} */ ([[b(14), b(0, 14), true], [b(0, 30), b(14), false]])) {
    let layers = { Light: layer(first, 'Light'), Bold: layer(second, 'Bold') };
    const moved = (/** @type {any} */ l, /** @type {number} */ dx) => { const c = structuredClone(l); c.paths[0].points[0].x += dx; return c; };
    const start = layers.Bold;
    /** @type {[string, () => void, any][]} */
    const edits = [
      ['as drawn', () => {}, { width: 12 }],
      ['a Bold point moved', () => { layers = { ...layers, Bold: moved(layers.Bold, -0.5) }; }, { width: 12 }],
      ['a Light point moved', () => { layers = { ...layers, Light: moved(layers.Light, 0.5) }; }, { width: 12 }],
      ['Bold back as it was', () => { layers = { ...layers, Bold: start }; }, { width: 12 }],
      ['a new width', () => {}, { width: 20 }],
      ['through its ends', () => {}, { width: 12, end: 'through' }],
    ];
    for (const [what, edit, params] of edits) {
      edit();
      const env = { unitsPerEm: 1000, glyphs: { g: { name: 'b', layers } }, master: { id: 'Bold', name: 'Bold' } };
      const warm = inline.plan(layers.Bold, 'shape:*', params, env);
      const { inline: cold } = await import(new URL(`../src/treatments/inline.js?fresh=${fresh++}`, import.meta.url).href);
      assert.equal(full(warm), full(cold.plan(layers.Bold, 'shape:*', params, env)), what);
      if (what === 'as drawn') assert.equal(!warm.reason, drawn, what);
      // The point before #737: a jog written into the kept points would move the bowl's right side, warm and fresh alike.
      // A jog written into the kept widths is not seen here: it changed none of 540 plans of such b's.
      if (what === 'as drawn' && drawn) assert.deepEqual(warm.loops[0][50], { x: 289, y: 223.69 }, what);
    }
  }
});

test('#737: a stroke with no jog to run past draws from the sharp corners kept for it, as before', () => {
  // The points and a weighted sum of each line, from before a reading was kept. A ring whose kept corners were not
  // given back to its stroke draws 93 points a side, with its corners cut.
  const ring = [[[0, 0], [400, 0], [400, 500], [0, 500]], [[80, 80], [80, 420], [320, 420], [320, 80]]];
  const layer = makeLayer('g', 'A', 500, ring.map((points) => ({ closed: true, points })));
  const env = { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers: { A: layer } } }, master: { id: 'A', name: 'A' } };
  const sums = (/** @type {any} */ p) => p.loops.map((/** @type {{ x: number, y: number }[]} */ q) => [q.length, Math.round(q.reduce((a, v, i) => a + (i + 1) * (v.x + 2 * v.y), 0))]);
  // Twice: the second plan is drawn from what the first one kept.
  for (const width of [12, 12]) assert.deepEqual(sums(inline.plan(layer, 'shape:*', { width }, env)), [[94, 2958180], [94, 3287180]]);
});

/** One closed path, or several, as a layer with an env of its own, for the #737 tests below. @param {any[][]} loops @param {number} [unitsPerEm] */
const alone737 = (loops, unitsPerEm = 1000) => {
  const layer = makeLayer('g', 'A', 500, loops.map((points) => ({ closed: true, points })));
  return { layer, env: { unitsPerEm, glyphs: { g: { name: 'g', layers: { A: layer } } }, master: { id: 'A', name: 'A' } } };
};

/** Each line a plan draws as its count of points and a weighted sum of them. @param {any} p */
const sums737 = (p) => p.loops.map((/** @type {{ x: number, y: number }[]} */ q) => [q.length, Math.round(q.reduce((a, v, i) => a + (i + 1) * (v.x + 2 * v.y), 0))]);

test('#737: a stroke whose corner was made sharp keeps the widths there in step with its points', () => {
  // An L whose upright narrows: with the widths left as they were before its corner was made sharp, they no longer
  // belong to the points beside them, and the channel stops elsewhere at its top.
  const { layer, env } = alone737([[[0, 0], [680, 40], [680, 120], [100, 150], [80, 390], [0, 390]]]);
  const p = /** @type {any} */ (inline.plan(layer, 'shape:*', { width: 8 }, env));
  assert.deepEqual(sums737(p), [[122, 3756404]]);
});

test('#737: the ink a stroke covers is judged alike by the segment tried first and by the rest', () => {
  // An L whose upright widens to a foot at its top, which its stroke leaves bare by a little.
  const { layer, env } = alone737([[[0, 0], [610, -20], [610, 60], [130, 80], [180, 340], [0, 340]]]);
  assert.match(/** @type {any} */ (inline.plan(layer, 'shape:*', { width: 24 }, env)).reason, /near 144, 307 has no stroke/);
});

test('#737: one outline read at two sizes of em is read afresh at each, its skeleton too', async () => {
  const { layer, env } = alone737([[[0, 0], [680, 40], [680, 120], [100, 150], [80, 390], [0, 390]]]);
  const at = (/** @type {any} */ from, /** @type {number} */ unitsPerEm) => JSON.stringify(from.plan(layer, 'shape:*', { width: 8 }, { ...env, unitsPerEm }));
  const { inline: fresh } = await import(new URL('../src/treatments/inline.js?em737', import.meta.url).href);
  at(inline, 1000);
  assert.equal(at(inline, 500), at(fresh, 500));
});

test('#737: a stroke that meets itself is cut where it lies on itself, not at its own end', () => {
  // A 6: its bowl comes round to meet its own stem. The points and a weighted sum of each line, from before the search
  // for the nearest place was made in the stroke's own points.
  const { layer, env } = alone737([[[0, 0], [400, 0], [400, 400], [80, 400], [80, 620], [300, 620], [300, 700], [0, 700]], [[80, 80], [80, 320], [320, 320], [320, 80]]]);
  const p = /** @type {any} */ (inline.plan(layer, 'shape:*', { width: 12 }, env));
  assert.deepEqual(sums737(p), [[80, 2310746], [154, 12466379]]);
});

test('#737: a stroke that meets itself beside its other end, or on its first piece, is read over the whole of the stretch left', () => {
  // Two 6s whose bowl comes back next to the stem's end. Read a segment short at its far end, the first meets itself
  // three units away, near 226, 466; at its near end, the second is refused for two joins near 35, 359.
  const why = (/** @type {number[][][]} */ loops) => { const { layer, env } = alone737(loops); return /** @type {any} */ (inline.plan(layer, 'shape:*', { width: 12 }, env)).reason; };
  assert.match(why([[[0, 0], [270, 30], [270, 400], [120, 380], [130, 430], [230, 390], [230, 540], [0, 540]], [[110, 110], [130, 300], [180, 320], [190, 120]]]), /^the stroke near 229, 465 in g is too short/);
  assert.match(why([[[0, 0], [360, 30], [370, 440], [140, 430], [150, 490], [190, 530], [190, 600], [0, 600]], [[110, 110], [70, 350], [240, 360], [280, 90]]]), /^the stroke near 55, 55 in g is too short/);
  // And beside the end that meets, up to where the stretch left out begins: read a segment short there, each of these two is
  // refused in the other's words.
  assert.match(why([[[0, 20], [290, 0], [290, 560], [170, 560], [50, 440], [150, 410], [150, 330], [0, 350]], [[220, 270], [180, 110], [80, 90], [110, 270]]]), /^two joins or corners on the stroke near 247, 301 in g are too close/);
  assert.match(why([[[150, 400], [150, 450], [250, 560], [0, 560], [0, 0], [290, 20], [280, 360], [110, 340]], [[110, 110], [100, 280], [180, 250], [210, 90]]]), /^two joins or corners on the stroke near 60, 315 in g are too close/);
});

test('#737: an offset edge is trimmed where a piece runs at right angles to its centre line, and where only the last piece of a ring runs back', () => {
  const xy = (/** @type {number[][]} */ list) => list.map(([x, y]) => ({ x, y }));
  // Right, then up, with the inside edge 6 away: its piece at the corner runs straight up, at right angles to the centre line's.
  const bend = xy([[0, 0], [10, 0], [20, 0], [30, 0], [40, 0], [40, 10], [40, 20], [40, 30], [40, 40], [40, 50], [40, 60]]);
  const inside = [[0, 6], [10, 6], [20, 6], [33, 6], [33, 12], [34, 13], [34, 20], [34, 30], [34, 40], [34, 50], [34, 60]];
  assert.deepEqual(trimmed(xy(inside), bend, false), xy(inside.with(3, [34, 6]).with(4, [34, 6])));
  // A square 40 a side, its inside edge 3 away: only the piece from its last point to its first runs back.
  const square = xy([[0, 0], [10, 0], [20, 0], [30, 0], [40, 0], [40, 10], [40, 20], [40, 30], [40, 40], [30, 40], [20, 40], [10, 40], [0, 40], [0, 30], [0, 20], [0, 10]]);
  const ring = [[4, 3], [10, 3], [20, 3], [30, 3], [37, 3], [37, 10], [37, 20], [37, 30], [37, 37], [30, 37], [20, 37], [10, 37], [3, 37], [3, 30], [3, 20], [3, 2]];
  assert.deepEqual(trimmed(xy(ring), square), xy(ring.with(0, [3, 3]).with(15, [3, 3])));
});

test('#737: a single stroke\'s ends, kept with the first master\'s path, are read again at another size of em', () => {
  // A bar with its corners cut by 14: at 1,000 units per em a corner is read over 10, so the cut
  // corners are read one by one; at 4,000, over 40, each cut is one corner.
  const bar = [[14, 0], [66, 0], [80, 14], [80, 586], [66, 600], [14, 600], [0, 586], [0, 14]];
  const layers = () => ({ A: makeLayer('g', 'A', 500, [{ closed: true, points: bar }]), B: makeLayer('g', 'B', 500, [{ closed: true, points: bar.map(([x, y]) => [x * 1.2, y]) }]) });
  const plan = (/** @type {any} */ l, /** @type {number} */ unitsPerEm) => JSON.stringify(fillLines.plan(l.B, 'shape:*', { pattern: 'flow', count: 3, weight: 4 }, { unitsPerEm, glyphs: { g: { name: 'g', layers: l } }, master: { id: 'B', name: 'B' } }));
  const kept = layers(), fine = plan(kept, 1000), coarse = plan(kept, 4000);
  assert.notEqual(fine, coarse);
  assert.equal(coarse, plan(layers(), 4000));
});

// #737: outlines whose paths are em units per em long together, for the bound that live lines have. None is so long that a
// plan without the bound would not end: these tests fail then, and do not hang.
const box = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h, cw = false) => { const p = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; return cw ? p.reverse() : p; };
const longBar = (/** @type {number} */ em) => [box(0, 0, 100, em * 500 - 100)];
const bigRing = (/** @type {number} */ em) => { const w = (em * 1000) / 6; return [box(0, 0, w, w), box(w / 4, w / 4, w / 2, w / 2, true)]; };
const planOf = (/** @type {any} */ treatment, /** @type {any[][]} */ loops, /** @type {any} */ params, /** @type {any[][] | null} */ first = null) => {
  const layer = (/** @type {string} */ id, /** @type {any[][]} */ l) => makeLayer('g', id, 600, l.map((points) => ({ closed: true, points })));
  const own = layer('B', loops), layers = first ? { A: layer('A', first), B: own } : { B: own };
  return treatment.plan(own, 'shape:*', params, { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers } }, master: { id: 'B', name: 'B' } });
};

test('#737: tooLarge measures an outline before any line follows it, and names a point only where it has strayed', () => {
  const of = (/** @type {any[][]} */ loops, spacing = 8) => tooLarge(makeLayer('g', 'A', 600, loops.map((points) => ({ closed: true, points }))).paths, spacing, 'g');
  const large = (/** @type {number | string} */ length, /** @type {string} */ mend) => `the outline of g is too large to draw lines in: its paths together are ${length} units long, and lines can follow 100000 at most; ${mend}`;
  assert.equal(of(longBar(100)), null, 'at the bound');
  assert.equal(of(longBar(100.01)), large(100010, 'draw a smaller shape'), 'no point has strayed');
  assert.equal(of([...longBar(51), ...longBar(51)]), large(102000, 'draw a smaller shape'), 'all its paths together');
  // In a font of 16,384 units per em the bound is as many times longer.
  assert.equal(of([box(0, 0, 100, 8e5)], 16384 / 125), null);
  // One node or one handle far away is enough, however far.
  const stray = (/** @type {number} */ v) => of([[[0, 0], [100, 0], [v, 200, 'o'], [100, 400, 'o'], [100, 600], [0, 600]]]);
  assert.match(stray(1e9) ?? '', /are \d{10} units long, .*; bring back the node or handle near 1000000000, 200, far from the others, or draw a smaller shape$/);
  assert.match(of([[...box(0, 0, 100, 600), [-1e12, 5]]]) ?? '', /bring back the node or handle near -1000000000000, 5,/);
  assert.match(stray(1.7e308) ?? '', /are too long to measure, /);
  // In a glyph that stands far from 0, 0 the point that went back there has strayed.
  assert.match(of([[...box(5e6, 0, 100, 600), [0, 7]]]) ?? '', /bring back the node or handle near 0, 7, far from the others/);
  // A shape too large wherever it stands is not asked back.
  assert.equal(of([box(5e6, 0, 6e4, 600)]), large(121200, 'draw a smaller shape'));
  // A node may have two handles out with it. Where more points are that far out none is named, as with a comb's tips.
  const out = (/** @type {number} */ n, /** @type {number} */ x) => of([[...box(0, 0, 100, 600), [50, 700], [0, 650], [-50, 600], ...Array.from({ length: n }, (_, i) => [x, 600 - i * 10])]]);
  assert.match(out(3, 9e4) ?? '', /; bring back the node or handle near 90000, \d+, far from the others, or draw a smaller shape$/);
  assert.match(out(4, 9e4) ?? '', / at most; draw a smaller shape$/);
  const tips = Array.from({ length: 20 }, (_, i) => [[i * 20, 0], [i * 20, 2600], [i * 20 + 10, 2600], [i * 20 + 10, 0]]).flat();
  assert.match(of([[...tips, [400, 0], [400, -60], [0, -60]].reverse()]) ?? '', / at most; draw a smaller shape$/);
  // A point four times as far from the middle as most lie has strayed, and one nearer has not.
  const row = (/** @type {number} */ x) => of([[[0, 0], [2e4, 0], [2e4, 10], [0, 10], [-2e4, 10], [-2e4, 0], [x, 5]]]);
  assert.match(row(8.1e4) ?? '', /bring back the node or handle near 81000, 5,/);
  assert.match(row(7.9e4) ?? '', / at most; draw a smaller shape$/);
  // An outline of very many points is refused at once: 6,144 took 5.7 s where the middle was looked for at every point.
  const rings = Array.from({ length: 512 }, (_, i) => Array.from({ length: 12 }, (__, k) => [i * 200 + 50 * Math.cos(k * Math.PI / 6), 50 * Math.sin(k * Math.PI / 6)]));
  const t0 = performance.now();
  assert.match(of(rings) ?? '', / at most; draw a smaller shape$/);
  assert.ok(performance.now() - t0 < 1000, `${Math.round(performance.now() - t0)} ms for 6,144 points`);
  // A point with no place is refused whatever the size.
  for (const [v, what] of /** @type {[number, string][]} */ ([[Infinity, 'an infinite coordinate'], [-Infinity, 'an infinite coordinate'], [NaN, 'a coordinate that is not a number']])) assert.equal(stray(v), `a node or handle has ${what}, so there is no stroke to follow in g`);
});

test('#737: tooLarge refuses an outline that stands too far from 0, 0 for its curves to be placed, and says where', () => {
  const of = (/** @type {any[][]} */ loops) => tooLarge(makeLayer('g', 'A', 600, loops.map((points) => ({ closed: true, points }))).paths, 8, 'g');
  const far = (/** @type {string} */ at) => `the outline of g stands too far from 0, 0 to draw lines in, near ${at}; move it back`;
  for (const [x, y] of [[1e9 - 100, 0], [100 - 1e9, 0], [0, 1e9 - 600]]) assert.equal(of([box(x, y, 100, 600)]), null, 'within it');
  assert.equal(of([box(1e9 - 50, 0, 100, 600)]), far('1000000050, 0'), 'two points past it');
  assert.equal(of([box(0, -2e9, 100, 600)]), far('0, -2000000000'));
  assert.equal(of([box(0, 0, 100, 600), box(3e19, 0, 100, 600)]), far('3.00e+19, 0'), 'one path of two');
  // Out there the length says little, so a path that stands there is asked back however long it measures.
  assert.equal(of([box(1e300, 0, 100, 600)]), far('1.00e+300, 0'));
  assert.equal(of([box(0, 0, 100, 600), [[1e21, 0], [1e21 + 2e5, 0], [1e21, 600]]]), far('1.00e+21, 0'));
  assert.equal(of([[[0, 0], [2e9, 0], [2e9, 600], [2e9 - 100, 600]]]), far('2000000000, 0'), 'three corners of four: the one left at 0, 0 has not strayed');
  assert.match(of([box(0, 0, 2e9, 600)]) ?? '', /is too large to draw lines in: .* at most; draw a smaller shape$/, 'half of its corners');
  // One node there is a node that strayed; where another path stands there too, that path is named and not the node.
  const strayed = [...box(0, 0, 100, 600), [3e9, 5]];
  assert.match(of([strayed]) ?? '', /is too large to draw lines in: .*; bring back the node or handle near 3000000000, 5,/);
  assert.equal(of([strayed, box(0, 7e9, 100, 600)]), far('0, 7000000000'));
});

test('#737: concentric lines, flow strands and an inline refuse an outline over the bound and draw one under it', () => {
  for (const [name, treatment, params, shape] of /** @type {[string, any, any, (em: number) => number[][][]][]} */ ([
    ['concentric', fillLines, { pattern: 'concentric', count: 3 }, bigRing],
    ['flow', fillLines, { pattern: 'flow', count: 3 }, longBar],
    ['flow, by its skeleton', fillLines, { pattern: 'flow', count: 3 }, bigRing],
    ['inline', inline, {}, longBar],
    ['through', inline, { end: 'through' }, longBar],
  ])) {
    assert.equal(planOf(treatment, shape(99), params).reason, undefined, name);
    assert.match(planOf(treatment, shape(101), params).reason ?? 'drew', /^the outline of (g|the glyph) is too large to draw lines in: its paths together are 101000 units long/, name);
  }
  // Hatching has a limit on its lines instead.
  assert.equal(planOf(fillLines, longBar(101), { pattern: 'hatch', angle: 90, step: 20, weight: 5 }).ok, true);
});

test('#737: every live fill refuses an outline with a point at infinity, or at no number, or far too far away', () => {
  // Such points can be in a file. Without the check many of these never end and fill the memory, so they run in a process
  // of their own, which stops at the first answer that is not the refusal, or after 20 seconds.
  const at = (/** @type {string} */ file) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);
  const code = `
    import { makeLayer } from ${at('core/model.js')};
    import { fillLines } from ${at('treatments/fillLines.js')};
    import { inline } from ${at('treatments/inline.js')};
    const lost = ' coordinate, so there is no stroke to follow in ', large = ' is too large to draw lines in: its paths together are ';
    let asked = 0;
    for (const [v, why] of [[NaN, 'a node or handle has a coordinate that is not a number, so'], [Infinity, 'a node or handle has an infinite' + lost], [-Infinity, 'a node or handle has an infinite' + lost], [1e9, large], [1e300, large]]) {
      for (const points of [[[0, 0], [100, 0], [100, 600], [v, 600]], [[0, 0], [100, 0], [100, v], [0, 600]], [[0, 0], [100, 0], [v, 200, 'o'], [100, 400, 'o'], [100, 600], [0, 600]]]) {
        const layer = makeLayer('g', 'A', 600, [{ closed: true, points }]);
        for (const target of ['shape:*', 'shape:' + layer.paths[0].id]) for (const [t, params] of [[fillLines, { pattern: 'concentric' }], [fillLines, { pattern: 'flow' }], [inline, {}], [inline, { end: 'through' }]]) {
          const r = t.plan(layer, target, params, { unitsPerEm: 1000 });
          if (r.ok || !r.reason.includes(why)) { console.log(v, target, JSON.stringify(params), r.reason ?? 'drew'); process.exit(); }
          asked++;
        }
      }
    }
    console.log(asked);`;
  const run = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL' });
  assert.equal(run.stdout.trim(), '120', run.stderr.slice(0, 400));
});

test('#737: outlines moved whole are refused beyond the distance from 0, 0, in many small parts too, and drawn within it', () => {
  // Out there a curve is rounding noise, up to millions of units long, and each part's is followed afresh: without the
  // refusal these take seconds, or do not end, or fill the memory. So each runs in a process of its own, stopped after 10 seconds.
  const at = (/** @type {string} */ file) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);
  const ask = (/** @type {string} */ shape, /** @type {number} */ far, /** @type {string} */ fill, first = false, timed = false) => {
    const code = `
      import { makeLayer } from ${at('core/model.js')};
      import { fillLines } from ${at('treatments/fillLines.js')};
      import { inline } from ${at('treatments/inline.js')};
      import { createSampleFont } from ${at('data/sampleFont.js')};
      const o = Object.values(createSampleFont().glyphs.o.layers)[0], fill = ${JSON.stringify(fill)}, shape = ${JSON.stringify(shape)};
      const disc = (cy) => [[0, cy - 90], [50, cy - 90, 'o'], [90, cy - 50, 'o'], [90, cy], [90, cy + 50, 'o'], [50, cy + 90, 'o'], [0, cy + 90], [-50, cy + 90, 'o'], [-90, cy + 50, 'o'], [-90, cy], [-90, cy - 50, 'o'], [-50, cy - 90, 'o']];
      const paths = shape === 'counter' ? o.paths : makeLayer('g', 'B', 600, shape === 'discs' ? Array.from({ length: 16 }, (_, i) => ({ closed: true, points: disc(i * 200) })) : [{ closed: true, points: [[0, 0], [100, 0], [100, 600], [0, 600]] }]).paths;
      const layer = (id, dx) => ({ ...o, glyph: 'g', masterId: id, paths: paths.map((p, k) => (shape === 'counter' && !k ? p : { ...p, points: p.points.map((q) => ({ ...q, x: q.x + dx })) })) });
      const plan = (own, layers) => (fill === 'inline' ? inline : fillLines).plan(own, 'shape:*', fill === 'inline' ? {} : { pattern: fill, count: 2, weight: 4 }, { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers } }, master: { id: 'B', name: 'B' } }).reason ?? 'drew';
      // The best of five plans, each at a new place.
      const best = (dx) => Math.min(...[1, 2, 3, 4, 5].map((i) => { const own = layer('B', dx + i), t = performance.now(); plan(own, { B: own }); return performance.now() - t; }));
      const own = layer('B', ${first ? 0 : far});
      console.log(${timed} ? best(${far}) / best(0) : plan(own, ${first} ? { A: layer('A', ${far}), B: own } : { B: own }));`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
    return run.stdout.trim() || `no answer (${run.signal ?? run.stderr.slice(0, 200)})`;
  };
  assert.match(ask('discs', 2e19, 'inline'), /stands too far from 0, 0 to draw lines in, near 2.00e\+19, -90; move it back$/);
  // The first master is not planned, so what reads it asks.
  for (const fill of ['flow', 'inline']) for (const first of [false, true]) assert.match(ask('counter', 1e21, fill, first), /stands too far from 0, 0 to draw lines in, near 1.00e\+21, /, `${fill}, first master ${first}`);
  // A straight outline and concentric lines, which had no such noise, give up there too, and draw within it.
  for (const fill of ['concentric', 'flow', 'inline']) assert.match(ask('bar', 1e300, fill), /stands too far from 0, 0/, fill);
  for (const fill of ['flow', 'inline']) assert.equal(ask('bar', 9e8, fill), 'drew', fill);
  // Discs have no stroke for an inline, but each is read first. That takes about as long as beside 0, 0; with noise to follow it took over a hundred times that.
  assert.equal(ask('discs', 9e8, 'inline'), 'g has no stroke for an inline: none of its parts has two walls');
  const times = Number(ask('discs', 9e8, 'inline', false, true));
  assert.ok(times < 10, `${times} times as long`);
});

test('#737: a stroke whose two ends share a corner is refused by flow strands in words', () => {
  // Cut down from a glyph of Mishafi: one side of the stroke has no length.
  const hook = [[[0, 0], [-50, -20], [-30, 0], [-30, -20, 'o'], [-30, -20, 'o'], [-20, -20], [-10, -20, 'o'], [-10, -20, 'o'], [-10, -10]]];
  assert.equal(planOf(fillLines, hook, { pattern: 'flow', count: 3, weight: 4 }).reason, 'the stroke has a side with no length, so its strands have nothing to run along in the glyph');
});

test('#737: strands and an inline that match a first master over the bound are refused, and say it is the first master', () => {
  // The first master is read part by part and not planned, so the bound must hold there too, for all its parts together.
  const H = (/** @type {number} */ k) => [[[0, 0], [100, 0], [100, 300], [300, 300], [300, 0], [400, 0], [400, 700], [300, 700], [300, 400], [100, 400], [100, 700], [0, 700]].map(([x, y]) => [x * k, y * k])];
  for (const [treatment, params] of /** @type {[any, any][]} */ ([[fillLines, { pattern: 'flow', count: 2, weight: 4 }], [inline, {}]])) {
    assert.equal(planOf(treatment, H(1), params, H(1.1)).reason, undefined);
    assert.match(planOf(treatment, H(1), params, H(60)).reason ?? 'drew', /^the first master's (skeleton|strokes) of (g|the glyph) cannot be read \(the outline is too large to draw lines in/);
    const four = (/** @type {number} */ em) => Array.from({ length: 4 }, (_, i) => box(i * 200, 0, 100, em * 500 - 100)), small = four(1.5);
    assert.equal(planOf(treatment, small, params, four(24)).reason, undefined, 'four parts, 96 em together');
    assert.match(planOf(treatment, small, params, four(26)).reason ?? 'drew', /^the first master's (skeleton|strokes) of (g|the glyph) cannot be read \(the outline is too large to draw lines in: its paths together are 104000 units long, and lines can follow 100000 at most; draw a smaller shape\), so /);
    // The same with parts that are read as skeletons, not single strokes.
    const rings = (/** @type {number} */ em) => Array.from({ length: 4 }, (_, i) => bigRing(em).map((loop) => loop.map(([x, y]) => [x + i * em * 200, y]))).flat();
    assert.match(planOf(treatment, rings(1), params, rings(26)).reason ?? 'drew', /^the first master's (skeleton|strokes) of (g|the glyph) cannot be read \(the outline is too large to draw lines in: its paths together are 104000 units long/);
  }
  // A reader of one part that does not ask is held by skeletonOf.
  assert.match(/** @type {any} */ (skeletonOf(makeLayer('g', 'A', 600, longBar(101).map((points) => ({ closed: true, points }))).paths, { spacing: 8, reach: 10 })).reason ?? 'read', /^the outline is too large/);
});

test('#737: a live fill gives up while a node is far away, leaves the plain outline drawn, and draws again', async () => {
  for (const command of ['apply fillLines o --pattern concentric', 'apply fillLines o --pattern flow --count 3 --weight 4', 'apply inline o']) {
    const s = fresh('o');
    await runCommand(s, command);
    const live = () => s.live(s.layer, s.state.master), before = live();
    assert.equal(before.applied.length, 1, command);
    const drawn = JSON.stringify(before.layer.paths), id = s.layer.paths[0].points.find((/** @type {any} */ p) => p.kind === 'node').id;
    const move = async (/** @type {number} */ dx) => { await runCommand(s, `edit ${JSON.stringify([{ op: 'moveNodes', args: { ids: [id], dx, dy: 0 } }])} -- Move a node`); };
    await move(90000);
    const far = live();
    assert.equal(far.applied.length, 0, command);
    assert.match(far.skipped[0].reason, /^the outline of (o|the glyph) is too large to draw lines in: .* bring back the node or handle near 90\d{3}, .*, far from the others/);
    assert.deepEqual(far.layer.paths, s.layer.paths, 'the plain outline is drawn');
    assert.equal(s.layer.treatments.length, 1, 'the treatment stays');
    // An apply on the outline as it is now says the same, and attaches nothing.
    const other = fresh('o');
    await runCommand(other, `edit ${JSON.stringify([{ op: 'moveNodes', args: { ids: [id], dx: 90000, dy: 0 } }])} -- Move a node`);
    const refused = /** @type {any} */ (await runCommand(other, command));
    assert.equal(refused.applied, false, command);
    assert.match(JSON.stringify(refused.skipped), /too large to draw lines in: .* bring back the node or handle near 90/);
    assert.equal(other.layer.treatments?.length ?? 0, 0);
    await move(-90000);
    assert.equal(JSON.stringify(live().layer.paths), drawn, 'back to size, it draws as it did');
    await move(90000);
    await runCommand(s, 'undo');
    assert.equal(JSON.stringify(live().layer.paths), drawn, 'undo draws it again');
  }
});

test('#737: a distance asked far from a small loop, or along a long slanted or thin one, takes no more work', () => {
  const at = (/** @type {number[][]} */ l) => l.map(([x, y]) => ({ x, y }));
  // In cells of 1 the first two have grids of 4 million cells unless they are held to about 2^18, so the memory
  // of the grid is what is asked. Without a start at the first ring of cells that holds one the third does not end, so
  // they run in a process that is stopped after 20 seconds.
  const slant = [at([[0, 0], [2048, 2048], [1978, 2118], [-70, 70]])], thin = [at([[0, 0], [2 ** 22, 0], [2 ** 22, 1], [0, 1]])], small = [at([[0, 0], [8, 0], [8, 8], [0, 8]])];
  const asked = [[slant, at([[1024, 1084], [0, 2048], [2048, 0], [-3e4, 40]])], [thin, at([[5, 9], [-40, 0], [1e6, -7]])], [small, at([[1e12, 4], [4, -1e12], [11, 12], [4, 5]])]];
  const code = `import { distanceToEdges } from ${JSON.stringify(new URL('../src/treatments/fillLines.js', import.meta.url).href)};
    console.log(JSON.stringify(${JSON.stringify(asked)}.map(([loops, points]) => {
      const before = process.memoryUsage().arrayBuffers, d = distanceToEdges(loops, 1), size = process.memoryUsage().arrayBuffers - before;
      return size < 8e6 ? points.map(d) : 'a grid of ' + size + ' bytes';
    })));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL' });
  assert.equal(run.stdout.trim(), JSON.stringify(asked.map(([loops, points]) => points.map(nearestEdge(loops)))), run.stderr.slice(0, 400));
});

test('#737: the walls beside open ends leave out each opening, one across the loop\'s start too', () => {
  // A square 100 across with an opening from 70 to 75 along its first edge, and one from 0.1 before its start to 0.1
  // after: the first edge keeps 10 to 70 and 75 to 100, the last edge stops 10 short of the start.
  const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const walls = wallsBeside(/** @type {any} */ ([{ flat: sq }]), /** @type {any} */ ([{ k: 0, arrive: { path: 0, flat: 0.7 }, leave: { flat: 0.75 } }, { k: 0, arrive: { path: 0, flat: 3.9 }, leave: { flat: 4.1 } }]), /** @type {any} */ ([{ median: 0 }]));
  assert.deepEqual(walls, [[{ x: 9.999999999999964, y: 0 }, { x: 70, y: 0 }], [{ x: 74.99999999999997, y: 0 }, { x: 100, y: 0 }], [{ x: 100, y: 0 }, { x: 100, y: 100 }], [{ x: 100, y: 100 }, { x: 0, y: 100 }], [{ x: 0, y: 100 }, { x: 0, y: 10.000000000000014 }]]);
});

test('#700: what an inline is checked against follows each glyph\'s own layers and every edit to them', () => {
  const A = four695(130, 130, 0), B = four695(0, 130, 130);
  const { font, layer, why } = inlineFont([['Light', { wght: 300 }, A], ['Bold', { wght: 700 }, B], ['Bold~i1', { wght: 600 }, B]]);
  // h has the intermediate layer and g does not: one env serves both, and each finds its own neighbour.
  const asH = (/** @type {any} */ l) => ({ ...l, glyph: 'h' });
  font.glyphs.h = { name: 'h', layers: { Light: asH(font.glyphs.g.layers.Light), Bold: asH(font.glyphs.g.layers.Bold) }, intermediates: { i1: asH(font.glyphs.g.intermediates.i1) } };
  font.glyphs.g = { ...font.glyphs.g, intermediates: undefined };
  assert.match(why('Bold'), /between Light and Bold/);
  assert.equal(why('Bold', 'h'), '', 'h\'s Bold blends with its intermediate layer');
  // An edit to h's intermediate layer redraws h's Bold, and deleting it there alone sends h's Bold back to Light.
  font.glyphs = { ...font.glyphs, h: { ...font.glyphs.h, intermediates: { i1: asH(layer('Bold', A)) } } };
  assert.match(why('Bold', 'h'), /between Bold~i1 \(\{600\}\) and Bold/);
  font.glyphs = { ...font.glyphs, h: { ...font.glyphs.h, intermediates: {} } };
  assert.match(why('Bold', 'h'), /between Light and Bold/);
  // An edit to Regular redraws Bold.
  const three = inlineFont([['Light', { wght: 300 }, A], ['Regular', { wght: 500 }, B], ['Bold', { wght: 700 }, B]]);
  assert.equal(three.why('Bold'), '');
  three.font.glyphs = { g: { ...three.font.glyphs.g, layers: { ...three.font.glyphs.g.layers, Regular: three.layer('Regular', A) } } };
  assert.match(three.why('Bold'), /between Regular and Bold/);
  // Regular's drawing is kept for the first master it matched: a wider Light has other point counts, and Regular's
  // drawing kept from before would not match Bold's, so the tangle would go unseen.
  const wide = (/** @type {number[][][]} */ loops) => loops.map((l) => l.map(([x, y]) => [x * 1.3, y]));
  three.font.glyphs = { g: { ...three.font.glyphs.g, layers: { ...three.font.glyphs.g.layers, Regular: three.layer('Regular', B), Bold: three.layer('Bold', A) } } };
  assert.match(three.why('Bold'), /between Regular and Bold/);
  three.font.glyphs = { g: { ...three.font.glyphs.g, layers: { ...three.font.glyphs.g.layers, Light: three.layer('Light', wide(A)) } } };
  assert.match(three.why('Bold'), /between Regular and Bold/);
});

test('#695: masters whose corners match in order but not in place are refused where the inline between them would tangle', () => {
  // A square 4 whose stroke turns three times, any of the turns rounded to a radius; each rounded corner is seven points.
  const soft = (/** @type {number[][]} */ pts, /** @type {Record<number, number>} */ radii) => pts.flatMap((p, i) => {
    const r = radii[i], a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length];
    if (!r) return [p];
    return Array.from({ length: 7 }, (_, k) => [0, 1].map((q) => p[q] + r * (1 - Math.sin((k * Math.PI) / 12)) * Math.sign(a[q] - p[q]) + r * (1 - Math.cos((k * Math.PI) / 12)) * Math.sign(b[q] - p[q])));
  });
  const four = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c) => [
    soft([[330, 0], [330, 170], [450, 170], [450, 230], [330, 230], [330, 700], [0, 700], [0, 170], [270, 170], [270, 0]], { 5: a && a + 30, 6: b && b + 30, 7: c && c + 30 }),
    soft([[60, 230], [60, 640], [270, 640], [270, 230]], { 0: c && c - 30, 1: b && b - 30, 2: a && a - 30 }),
  ];
  // Each master keeps one sharp corner: the last turn in one, the first in the other. Rounded to 130, the channel is clean
  // half way between them and tangled on either side.
  for (const r of [110, 130]) for (const [g, params] of [inlineGlyph(four(r, r, 0), four(0, r, r))].flatMap((g) => /** @type {[any, any][]} */ ([[g, {}], [g, { end: 'through' }]]))) {
    assert.ok(g.plan('m-light', params).ok, g.plan('m-light', params).reason);
    assert.match(g.plan('m-bold', params).reason, /would cross itself between the first master and Bold, 0\.[3-7] of the way from the first master to Bold, near \d+, \d+: their strokes turn in different places/);
  }
  // Each draws with a master like itself, and so do masters whose corners are in the same places.
  for (const f of [four(110, 110, 0), four(0, 110, 110), four(0, 0, 0)]) assert.ok(inlineGlyph(f).plan('m-bold').ok);

  // The first master is drawn with its own lengths, and what is kept of it answers only for those (#700): each
  // frame of a scrub says what a glyph seen for the first time says, the place of the tangle included.
  const masters = { 'm-light': { id: 'm-light', name: 'Light' }, 'm-bold': { id: 'm-bold', name: 'Bold' } };
  const pair = () => inlineGlyph(four(130, 130, 0), four(0, 130, 130)).layers;
  const ask = (/** @type {any} */ layers, /** @type {any} */ params) => /** @type {any} */ (inline.plan(layers['m-bold'], 'shape:*', params, { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers } }, masters, master: masters['m-bold'] }));
  const kept = pair();
  const said = [];
  for (const params of [{ width: 4 }, { width: 4, offset: 18 }, { width: 4, offset: -18 }, { width: 9 }, { width: 4 }, { width: { Light: 4, Bold: 9 } }, { width: { Light: 12, Bold: 9 } }]) {
    const r = ask(kept, params);
    assert.match(r.reason, /would cross itself between Light and Bold, 0\.[3-7] of the way from Light to Bold/, JSON.stringify(params));
    assert.equal(r.reason, ask(pair(), params).reason, JSON.stringify(params));
    said.push(r.reason);
  }
  assert.ok(new Set(said).size > 3, 'the place moves with the lengths, so an answer kept for other lengths would show');
});

test('#700: an inline keeps its reading of an outline only while the outline is the same, and as its own copy', () => {
  const env = { unitsPerEm: 1000, master: { id: 'm-light', name: 'Light' } };
  const draw = (/** @type {any} */ layer, /** @type {any} */ params) => JSON.stringify(inline.plan(layer, 'shape:*', { width: 12, ...params }, env));
  const h = () => structuredClone(inlineGlyph(INLINE_SHAPES.H[0]).layers['m-light']);
  const layer = h(), first = draw(layer, {}), through = draw(layer, { end: 'through' });
  assert.match(first, /"ok":true/);
  // Another size of em reads the outline again, as a layer seen for the first time there does.
  const em = (/** @type {any} */ l, /** @type {number} */ unitsPerEm) => JSON.stringify(inline.plan(l, 'shape:*', { width: 12 }, { ...env, unitsPerEm }));
  const tiny = [400, 1000, 16000].map((u) => em(h(), u));
  assert.deepEqual([16000, 400, 1000].map((u) => em(h(), u)), [tiny[2], tiny[0], tiny[1]]);
  assert.ok(new Set(tiny).size > 1, 'the size of the em changes the reading');
  // A wider channel and back: the same drawing, so a kept reading is not changed by use.
  assert.notEqual(draw(layer, { width: 20 }), first);
  assert.equal(draw(h(), {}), first);
  // The same paths moved in place: read again, and the kept reading of the old outline still answers for it.
  for (const p of layer.paths) for (const q of p.points) q.x += 25;
  assert.notEqual(draw(layer, {}), first);
  assert.equal(draw(h(), {}), first);
  assert.equal(draw(h(), { end: 'through' }), through);
  // Through the ends, the plan hands on the points it keeps: the layer's as it is now, not another layer's.
  const opened = JSON.parse(draw(layer, { end: 'through' }));
  if (opened.ok) for (const o of opened.opened) assert.deepEqual(o.source.points.map((/** @type {any} */ q) => [q.id, q.x]), layer.paths.find((/** @type {any} */ p) => p.id === o.source.id).points.map((/** @type {any} */ q) => [q.id, q.x]));
  assert.ok(opened.ok, opened.reason);

  // A ring is numbered from the first master's start. The same ring drawn as a first master and then as the second of one
  // that starts at another corner keeps both numberings apart.
  const box = (/** @type {number} */ tilt) => [[[0, 0], [400, 0], [400, 600], [0, 600]], [[100, 100], [100, 500], [300, 500], [300, 100]]].map((ring) => ring.map(([x, y]) => [x, y + tilt * x]));
  const alone = () => JSON.stringify(inlineGlyph(box(0)).plan('m-light', { width: 12 }));
  const was = alone();
  const under = inlineGlyph(box(-0.1), box(0)).plan('m-bold', { width: 12 });
  assert.ok(under.ok, under.reason);
  assert.notDeepEqual(under.loops[0][0], JSON.parse(was).loops[0][0], 'the tilted master starts the ring at its other bottom corner');
  assert.equal(alone(), was);
});

test('#461 slice 2b: masters that join differently are refused, and the offset keeps its side in every master', () => {
  // The same eight points, read as a T in Light and as a bent stroke (a corner, no meet) in Bold.
  const H = INLINE_SHAPES.H[0];
  const bent = inlineGlyph(INLINE_SHAPES.T[0], [[[0, 0], [100, 0], [100, 600], [400, 600], [400, 700], [0, 700], [0, 650], [0, 600]]]);
  assert.ok(bent.plan('m-light').ok);
  assert.match(bent.plan('m-bold').reason, /the strokes of g join differently in Bold than in the first master/);
  // Offset: positive moves the H's two stems the same way (left of upward), the o's channel outward.
  const h = inlineGlyph(H);
  const stemsX = (/** @type {any} */ r) => r.loops[0].map((/** @type {any} */ p) => p.x).filter((/** @type {number} */ x) => x < 200).sort((a, b) => a - b);
  const centred = stemsX(h.plan('m-light')), moved = stemsX(h.plan('m-light', { offset: 10 }));
  assert.ok(Math.abs(moved[0] - (centred[0] - 10)) < 0.01, `the left stem's channel moves left by 10 (${centred[0]} to ${moved[0]})`);
  const right = (/** @type {any} */ r) => Math.max(...r.loops[0].map((/** @type {any} */ p) => p.x));
  assert.ok(Math.abs(right(h.plan('m-light', { offset: 10 })) - (right(h.plan('m-light')) - 10)) < 0.01, 'the right stem\'s channel moves left too');
  const font = createSampleFont();
  const o = (/** @type {number} */ offset) => /** @type {any} */ (inline.plan(font.glyphs.o.layers['m-bold'], 'shape:*', { offset }, { unitsPerEm: 1000, glyphs: font.glyphs, master: { id: 'm-bold', name: 'Bold' } }));
  const area = (/** @type {any} */ r) => Math.abs(polygonArea(r.loops[0]));
  assert.ok(area(o(10)) > area(o(0)), 'the o\'s channel moves outward');
  // A U is one stroke: read left to right, positive offset moves both stems inward.
  const U = [[0, 700]];
  for (let a = 180; a <= 360; a += 10) U.push([200 + 200 * Math.cos((a * Math.PI) / 180), 200 + 200 * Math.sin((a * Math.PI) / 180)]);
  U.push([400, 700], [300, 700]);
  for (let a = 360; a >= 180; a -= 10) U.push([200 + 100 * Math.cos((a * Math.PI) / 180), 200 + 100 * Math.sin((a * Math.PI) / 180)]);
  U.push([100, 700]);
  const u = inlineGlyph([U]);
  const atTop = (/** @type {any} */ r) => r.loops[0].filter((/** @type {any} */ p) => p.y > 500).map((/** @type {any} */ p) => p.x);
  const u0 = atTop(u.plan('m-light')), u1 = atTop(u.plan('m-light', { offset: 10 }));
  assert.ok(Math.min(...u1) > Math.min(...u0) && Math.max(...u1) < Math.max(...u0), 'both stems move inward');
  // A diagonal at 136° in Light and 134° in Bold: read on its own, Light's would take 'left of rightward'
  // and Bold's 'left of upward', which are opposite here. The side is read once, in the first master, so
  // both masters move the same way.
  const bar = (/** @type {number} */ deg) => { const r = (deg * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r); return [[[0, 0], [600 * c, 600 * sn], [600 * c - 100 * sn, 600 * sn + 100 * c], [-100 * sn, 100 * c]]]; };
  const d = inlineGlyph(bar(136), bar(134));
  const centre = (/** @type {any} */ r) => { const l = r.loops[0]; return { x: l.reduce((/** @type {number} */ t, /** @type {any} */ p) => t + p.x, 0) / l.length, y: l.reduce((/** @type {number} */ t, /** @type {any} */ p) => t + p.y, 0) / l.length }; };
  const moves = (/** @type {const} */ (['m-light', 'm-bold'])).map((m) => { const a = centre(d.plan(m)), b = centre(d.plan(m, { offset: 10 })); return { x: b.x - a.x, y: b.y - a.y }; });
  for (const v of moves) assert.ok(Math.abs(Math.hypot(v.x, v.y) - 10) < 0.5, `the channel moves 10 across: ${JSON.stringify(v)}`);
  assert.ok(moves[0].x * moves[1].x > 0 && moves[0].y * moves[1].y > 0, `both masters move the same way: ${JSON.stringify(moves)}`);
});

test('#461 slice 2b: a ring with corners and no joins is numbered from the first master\'s corner in every master', () => {
  // The lowest corner is the bottom left in Light and the bottom right in Bold; Bold still starts at the bottom left.
  const g = inlineGlyph([[[0, -0.6], [400, 0], [400, 400], [0, 400]], [[80, 80], [80, 320], [320, 320], [320, 80]]], [[[0, 0], [400, -3], [400, 400], [0, 400]], [[120, 120], [120, 280], [280, 280], [280, 120]]]);
  const [light, bold] = [g.plan('m-light'), g.plan('m-bold')];
  assert.ok(light.ok && bold.ok, light.reason ?? bold.reason);
  assert.deepEqual(bold.loops.map((/** @type {any[]} */ l) => l.length), light.loops.map((/** @type {any[]} */ l) => l.length));
  for (const r of [light, bold]) for (const l of r.loops) assert.ok(l[0].x < 200 && l[0].y < 200, `starts at the bottom left: ${l[0].x}, ${l[0].y}`);
});

test('#461 slice 2b: an equals sign with bars 100 and 60 thick gets one channel width, from the glyph\'s stem', () => {
  const r = inlineGlyph([[[0, 0], [400, 0], [400, 100], [0, 100]], [[0, 300], [400, 300], [400, 360], [0, 360]]]).plan('m-light');
  assert.ok(r.ok, r.reason);
  assert.equal(r.stem, 100);
  const heights = r.loops.map((/** @type {{ y: number }[]} */ l) => Math.max(...l.map((p) => p.y)) - Math.min(...l.map((p) => p.y)));
  assert.deepEqual(heights.map((h) => Math.round(h * 100) / 100), [15, 15]);
});

test('#461 slice 2b: islands keep their order across masters, and each check holds on its own fixture (Fable\'s review of PR 522)', () => {
  // A ring with a bar across it, the bar 100 units higher in Bold: the two islands come lower then upper in
  // both masters, so the instance pairs each with itself (an order by area swapped them).
  const barRing = (/** @type {number} */ y) => [[[0, 0], [400, 0], [400, 700], [0, 700]], [[80, 80], [80, y], [320, y], [320, 80]], [[80, y + 80], [80, 620], [320, 620], [320, y + 80]]];
  for (const [lo, hi] of [[310, 410], [250, 380]]) {
    const g = inlineGlyph(barRing(lo), barRing(hi));
    const [light, bold] = [g.plan('m-light'), g.plan('m-bold')];
    assert.ok(light.ok && bold.ok, light.reason ?? bold.reason);
    const meanY = (/** @type {{ y: number }[]} */ l) => l.reduce((t, p) => t + p.y, 0) / l.length;
    assert.deepEqual(bold.loops.map((/** @type {any[]} */ l) => l.length), light.loops.map((/** @type {any[]} */ l) => l.length), `bar at ${lo} and ${hi}: the same counts in order`);
    for (const r of [light, bold]) assert.ok(meanY(r.loops[0]) < meanY(r.loops[1]), `bar at ${lo} and ${hi}: the lower island first`);
  }
  const plan = (/** @type {number[][][]} */ loops, params = {}) => inlineGlyph(loops).plan('m-light', params);
  // Coverage is judged against each part's own stem: a swallowed tab beside a heavier bar is still refused.
  assert.match(plan([...tabRing(240, 500, 20, 100, 80, 0), [[500, 0], [600, 0], [600, 500], [500, 500]]], { width: 3 }).reason, /has no stroke; the inline would miss it/);
  // The key compares events and their sides: an S-bend in Light and a C-bend in Bold are refused.
  const sc = inlineGlyph([[[0, 0], [300, 0], [300, 300], [400, 300], [400, 400], [200, 400], [200, 100], [0, 100]]], [[[0, 0], [300, 0], [300, 400], [0, 400], [0, 300], [200, 300], [200, 100], [0, 100]]]);
  assert.ok(sc.plan('m-light').ok);
  assert.match(sc.plan('m-bold').reason, /join differently in Bold/);
  // The offset counts against the wall: an L whose 60-unit foot is too narrow for the channel moved 0.2 stem off its centre.
  assert.match(plan([[[0, 0], [400, 0], [400, 60], [100, 60], [100, 700], [0, 700]]], { offset: '0.2stem' }).reason, /comes closer to the outline than one wall/);
  // The wall check walks each segment and asks a whole wall: on a tight arc the samples clear the outline but
  // the chord between them does not, and with half a wall asked the arc is drawn.
  const arc = [];
  for (let a = 0; a <= 270; a += 10) arc.push([100 + 24 * Math.cos((a * Math.PI) / 180), 100 + 24 * Math.sin((a * Math.PI) / 180)]);
  for (let a = 270; a >= 0; a -= 10) arc.push([100 + 12 * Math.cos((a * Math.PI) / 180), 100 + 12 * Math.sin((a * Math.PI) / 180)]);
  assert.match(plan([arc], { width: 5 }).reason, /comes closer to the outline than one wall/);
});

test('#461 slice 2b: distanceToEdges gives the exact distance to the nearest edge of any loop, inside and outside its grid', () => {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const loops = [[[0, 0], [400, 0], [400, 700], [0, 700]], [[80, 80], [80, 310], [320, 310], [320, 80]], [[150, 400], [300, 450], [200, 640]]].map((l) => l.map(([x, y]) => ({ x, y })));
  // Many short edges: the nearest one often lies in a side column of a ring of cells.
  loops.push(Array.from({ length: 100 }, (_, i) => ({ x: 600 + 90 * Math.cos(i * Math.PI / 50), y: 350 + 90 * Math.sin(i * Math.PI / 50) })));
  const brute = (/** @type {{ x: number, y: number }} */ p) => Math.min(...loops.flatMap((l) => l.map((a, i) => { const b = l[(i + 1) % l.length], dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))); return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y); })));
  for (const size of [4, 16, 100]) {
    const dist = distanceToEdges(loops, size);
    for (let i = 0; i < 300; i++) {
      const p = { x: rnd() * 1000 - 300, y: rnd() * 1300 - 300 };
      assert.ok(Math.abs(dist(p) - brute(p)) < 1e-9, `size ${size} at ${p.x}, ${p.y}: ${dist(p)} against ${brute(p)}`);
    }
    for (const p of [{ x: -5000, y: 300 }, { x: 200, y: 9000 }]) assert.ok(Math.abs(dist(p) - brute(p)) < 1e-9, `size ${size}, far outside the grid`);
  }
  for (const none of [[], [[]]]) assert.equal(distanceToEdges(none, 4)({ x: 0, y: 0 }), Infinity, 'no edge is nowhere near');
});

test('#461 slice 2b: joinedSkeleton returns the pieces it added, as the strokes\' own points', () => {
  const paths = makeLayer('g', 'm', 500, [{ closed: true, points: INLINE_SHAPES.T[0][0] }]).paths;
  const j = /** @type {any} */ (joinedSkeleton(/** @type {any} */ (skeletonOf(paths, { spacing: 8, reach: 10 })), paths));
  assert.equal(j.added.length, 2, 'the bridge through the junction and the stem carried to the bar\'s centre line');
  for (const [a, b] of j.added) assert.ok(j.strokes.some((/** @type {any} */ s) => s.points.includes(a) && s.points.includes(b)), 'both ends are points of one stroke');
  const [bridge, carried] = j.added;
  assert.ok(Math.abs(bridge[0].y - 650) < 2 && Math.abs(bridge[1].y - 650) < 2, 'the bridge runs along the bar\'s centre line');
  assert.ok(Math.abs(carried[1].y - 650) < 2 && Math.abs(carried[1].x - 200) < 2, `the stem meets the bar at 200, 650, not ${carried[1].x}, ${carried[1].y}`);
});

test('#521: a treatment whose lengths are given per master bakes to what it drew, in every master', async () => {
  const cases = /** @type {const} */ ([
    ['o', 'fillLines', { shape: '*' }, { pattern: 'concentric', count: 3, weight: { Light: 4, Bold: 9 } }],
    ['o', 'fillLines', { shape: '*' }, { pattern: 'hatch', step: { Light: 14, Bold: 20 }, weight: { Light: 4, Bold: 8 } }],
    ['o', 'inline', { shape: '*' }, { width: { Light: 8, Bold: 16 } }],
  ]);
  for (const [glyph, type, target, params] of cases) {
    const s = createSession({ font: createSampleFont(), glyph });
    s.tools.edit([{ op: 'attachTreatment', glyph, args: { type, target, params } }], { why: 'Test', glyph });
    const drawn = s.font.masters.map((/** @type {any} */ m) => liveLayer(s.font.glyphs[glyph].layers[m.id], treatmentEnv(s.font, m.id)));
    assert.ok(drawn.every((d) => d.applied.length === 1), `${type} draws in every master`);
    const r = s.tools.edit([{ op: 'bakeTreatments', glyph, args: {} }], { why: 'Test', glyph, caller: 'person' });
    assert.ok(!r.proposal, 'the person\'s bake applies');
    s.font.masters.forEach((/** @type {any} */ m, /** @type {number} */ i) => {
      const layer = s.font.glyphs[glyph].layers[m.id];
      assert.equal(layer.treatments, undefined);
      const say = `${type} ${/** @type {any} */ (params).pattern ?? ''} in ${m.name}`;
      assert.equal(layer.paths.length, drawn[i].layer.paths.length, say);
      // A bake rounds to whole units and may join short curves, so the outlines are compared, not the nodes.
      const off = (/** @type {any} */ q, /** @type {any[]} */ poly) => Math.min(...poly.map((a, k) => {
        const b = poly[(k + 1) % poly.length], dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
        const t = l ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l)) : 0;
        return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy);
      }));
      layer.paths.forEach((/** @type {any} */ p, /** @type {number} */ k) => {
        const baked = flattenPath(p, 8), live = flattenPath(drawn[i].layer.paths[k], 8);
        assert.ok(baked.every((q) => off(q, live) < 1) && live.every((q) => off(q, baked) < 1), `${say}, path ${k + 1}`);
      });
    });
  }
});

test('flow strands that would leave the letter are refused, and the hatch pattern draws it', () => {
  const layer = (/** @type {number[][][]} */ paths) => ({ id: 'm', width: 500, anchors: [], components: [], guidelines: [], paths: paths.map((pts, i) => ({ id: `p${i}`, closed: true, points: pts.map(([x, y], n) => ({ id: `${i}n${n}`, x, y, kind: 'node', nodeType: 'corner' })) })) });
  const stem = (/** @type {number[][]} */ arm, w = 200, h = 580) => [[0, 0], [w, 0], ...arm, [w, h], [0, h]];
  const plan = (/** @type {number[][][]} */ paths, /** @type {any} */ params) => fillLines.plan(/** @type {any} */ (layer(paths)), 'shape:*', params, { unitsPerEm: 1000 });
  for (const [what, count, reason, paths] of /** @type {[string, number, RegExp, number[][][]][]} */ ([
    ['across the white below a slanted arm', 3, /^strand 2 of 3 would run 57 units outside the glyph; use the hatch pattern$/, [stem([[200, 90], [520, -90], [510, -30], [200, 150]])]],
    ['between two points of the strand, which are both near the letter', 3, /^strand 2 of 3 would run 19 units outside/, [[[0, 0], [160, 0], [160, 70], [340, -170], [370, 10], [160, 240], [160, 540], [0, 570]]]],
    ['into the counter', 2, /^strand 2 of 2 would run 23 units outside/, [[[-40, 0], [390, 10], [310, 580], [20, 650]], [[60, 60], [110, 480], [250, 590], [290, 60]]]],
  ])) {
    const r = plan(paths, { pattern: 'flow', count });
    assert.equal(r.ok, false, what);
    assert.match(r.reason, reason, what);
    assert.equal(plan(paths, { pattern: 'hatch' }).ok, true, what);
  }
  // A single stroke, by a line too heavy for its bend.
  assert.match(plan([[[104, 7], [109, 424], [-125, 188], [-104, -7]]], { pattern: 'flow', count: 1, weight: '0.61stem' }).reason, /^strand 1 of 1 would run 65 units outside the glyph; use a lighter weight or the hatch pattern$/);
  // An outline that lies over itself, as the arms of this V do at the top, is ink there.
  for (const count of [1, 2, 3, 4]) assert.equal(plan([[[150, 0], [290, 0], [440, 700], [190, 700], [220, 250], [250, 700], [0, 700]]], { pattern: 'flow', count }).ok, true, `${count}`);
  assert.equal(plan([stem([[200, 220], [500, 220], [500, 340], [200, 340]])], { pattern: 'flow', count: 3 }).ok, true, 'a straight arm draws');
});
