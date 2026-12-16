// Masters beyond two: a one-master path-order repair (setPathOrder, a layer-wide renamePoints and
// the landmarks report that proposes them), on a three-master font whose default sits in the middle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { runStepsOnGlyph } from '../src/core/compose.js';
import { correspondence } from '../src/core/correspondence.js';
import { glyphAt } from '../src/core/interpolate.js';
import { designAxes } from '../src/formats/designspace.js';
import { pathArea } from '../src/core/model.js';
import { threeMasterFont } from './helpers.js';

/** A closed rectangle path from corners, its nodes numbered from `first`. */
const rect = (pts, id, first) => ({ id, closed: true, points: pts.map(([x, y], i) => ({ id: `n${first + i}`, x, y, kind: 'node', nodeType: 'corner' })) });
const box = (x0, x1, y1 = 500) => [[x0, 0], [x1, 0], [x1, y1], [x0, y1]];
const MASTERS = ['m-light', 'm-regular', 'm-bold'];

/** A glyph of two stems, a narrow left (p1) and a wide right (p2), in every master; Bold's paths are
 * swapped in the path order, keep their own ids, and (startLater) its right stem starts two corners on. */
function stemsFont({ startLater = false } = {}) {
  const font = threeMasterFont();
  const layer = (mid, paths) => ({ glyph: 'll', masterId: mid, width: 600, paths, seq: 8 });
  const right = box(300, 500);
  font.glyphs.ll = { name: 'll', unicodes: [], layers: {
    'm-light': layer('m-light', [rect(box(0, 80), 'p1', 1), rect(right, 'p2', 5)]),
    'm-regular': layer('m-regular', [rect(box(0, 100), 'p1', 1), rect(right, 'p2', 5)]),
    'm-bold': layer('m-bold', [
      rect(startLater ? [right[2], right[3], right[0], right[1]] : right, 'p1', 1),
      rect(box(0, 140), 'p2', 5),
    ]),
  } };
  return font;
}
const areas = (font, wght) => glyphAt(font, 'll', { wght }, { axes: designAxes(font) }).layer.paths.map((p) => Math.abs(pathArea(p)));
const json = (font, mid) => JSON.stringify(font.glyphs.ll.layers[mid]);

test('setPathOrder: refuses an order that leaves out, repeats or invents a path; runs in every master; undo restores it', async () => {
  const font = stemsFont();
  const g = font.glyphs.ll;
  const run = (order) => runStepsOnGlyph(registry, g, 'm-regular', [{ op: 'setPathOrder', args: { order } }]);
  assert.throws(() => run(['p1']), /leaves out p2/);
  assert.throws(() => run(['p1', 'p1']), /p1 is listed twice/);
  assert.throws(() => run(['p1', 'p9']), /no path p9/);
  const r = run(['p2', 'p1']);
  for (const m of MASTERS) assert.deepEqual(r.glyph.layers[m].paths.map((p) => p.id), ['p2', 'p1'], `structural: ${m} follows`);
  assert.equal(JSON.stringify(r.glyph.layers['m-light'].paths[1]), JSON.stringify(g.layers['m-light'].paths[0]), 'no path changes, only its place');
  const same = run(['p1', 'p2']);
  assert.ok(same.warnings.some((w) => w.code === 'noChange'));
  const s = createSession({ font, glyph: 'll' });
  s.tools.edit([{ op: 'setPathOrder', args: { order: ['p2', 'p1'] } }], { why: 'Reorder' });
  assert.deepEqual(s.font.glyphs.ll.layers['m-bold'].paths.map((p) => p.id), ['p2', 'p1']);
  await runCommand(s, 'undo');
  assert.deepEqual(s.font.glyphs.ll.layers['m-bold'].paths.map((p) => p.id), ['p1', 'p2']);
});

test('renamePoints: without a path it swaps two paths\' point and path ids in one step; with a path it is as before', () => {
  const g = stemsFont().glyphs.ll;
  const swap = { n1: 'n5', n2: 'n6', n3: 'n7', n4: 'n8', n5: 'n1', n6: 'n2', n7: 'n3', n8: 'n4' };
  const r = runStepsOnGlyph(registry, g, 'm-bold', [{ op: 'renamePoints', args: { map: swap, paths: { p1: 'p2', p2: 'p1' } } }], { allMasters: false });
  const bold = r.glyph.layers['m-bold'];
  assert.deepEqual(bold.paths.map((p) => [p.id, p.points[0].id, p.points[0].x]), [['p2', 'n5', 300], ['p1', 'n1', 0]]);
  assert.equal(json({ glyphs: { ll: r.glyph } }, 'm-light'), json({ glyphs: { ll: g } }, 'm-light'), 'local: Light is untouched');
  assert.notEqual(bold.idEpoch, undefined, 'held ids are let go');
  // Negative control: the same swap one path at a time clashes halfway.
  assert.throws(() => runStepsOnGlyph(registry, g, 'm-bold', [{ op: 'renamePoints', args: { path: 'p1', map: { n1: 'n5', n2: 'n6', n3: 'n7', n4: 'n8' } } }], { allMasters: false }), /n5 is already used/);
  // Path ids keep their prefix, stay one to one and never take a kept path's id.
  const bad = (paths) => () => runStepsOnGlyph(registry, g, 'm-bold', [{ op: 'renamePoints', args: { map: {}, paths } }], { allMasters: false });
  assert.throws(bad({ p1: 'n9' }), /starts with p/);
  assert.throws(bad({ p1: 'p2' }), /p2 is already used on this layer by a path/);
  assert.throws(bad({ p1: 'p3', p2: 'p3' }), /one to one/);
  assert.throws(() => runStepsOnGlyph(registry, g, 'm-bold', [{ op: 'renamePoints', args: { path: 'p1', map: { n5: 'n9' } } }], { allMasters: false }), /n5 is not a point of p1/);
});

test('renamePoints: a line fill on a renamed path follows it', () => {
  const g = stemsFont().glyphs.ll;
  g.layers['m-bold'].treatments = [{ id: 't1', type: 'lineFill', target: { shape: 'p1' }, params: {} }];
  const r = runStepsOnGlyph(registry, g, 'm-bold', [{ op: 'renamePoints', args: { map: {}, paths: { p1: 'p3' } } }], { allMasters: false });
  assert.deepEqual(r.glyph.layers['m-bold'].treatments[0].target, { shape: 'p3' });
});

test('landmarks, three masters: swapped stems in Bold are one proposal in Bold alone; the midpoint, ids and an all-master move come right', async () => {
  const { writeSources, readSources } = await import('../src/store/ufo.js');
  const s = createSession({ font: stemsFont({ startLater: true }), glyph: 'll', master: 'm-bold' });
  assert.equal(s.font.defaultMaster, 'm-regular');
  // Negative control: before the repair the halfway stems are the swapped blend, not two stems.
  const before = areas(s.font, 550);
  assert.ok(Math.abs(before[0] - 120 * 500) > 1, `before: ${before}`);
  const report = correspondence(s.font, 'll');
  assert.equal(report.reference, 'Regular');
  const bold = report.masters.find((m) => m.master === 'Bold');
  assert.deepEqual(report.masters.find((m) => m.master === 'Light').findings, [], 'Light is in step');
  assert.equal(bold.findings.length, 1, 'one finding: the start of p1 folds into the order');
  const [f] = bold.findings;
  assert.equal(f.kind, 'order');
  assert.match(f.problem, /order p2, p1/);
  assert.match(f.problem, /p1 should start at n3/);
  assert.deepEqual(f.repair.map((st) => st.op), ['setStartNode', 'setPathOrder', 'renamePoints']);
  assert.ok(f.repair.every((st) => st.master === 'Bold' && st.scope === 'this'));
  const kept = { light: json(s.font, 'm-light'), regular: json(s.font, 'm-regular') };
  const cli = await runCommand(s, 'landmarks ll');
  const proposed = await runCommand(s, cli.cli[0]);
  assert.ok(proposed.proposal, 'a one-master repair is a proposal');
  await runCommand(s, `accept ${proposed.proposal}`);
  assert.equal(json(s.font, 'm-light'), kept.light, 'Light is byte-identical');
  assert.equal(json(s.font, 'm-regular'), kept.regular, 'Regular is byte-identical');
  const after = areas(s.font, 550);
  assert.ok(Math.abs(after[0] - 120 * 500) < 1e-6 && Math.abs(after[1] - 200 * 500) < 1e-6, `after: ${after}`);
  const ids = (mid) => s.font.glyphs.ll.layers[mid].paths.map((p) => `${p.id}:${p.points.map((q) => q.id).join(',')}`);
  assert.deepEqual(ids('m-bold'), ids('m-regular'), 'Bold has Regular\'s path and point ids, in Regular\'s order');
  assert.deepEqual(s.font.glyphs.ll.layers['m-bold'].paths[1].points.map((q) => [q.id, q.x, q.y]), [['n5', 300, 0], ['n6', 500, 0], ['n7', 500, 500], ['n8', 300, 500]]);
  assert.deepEqual(correspondence(s.font, 'll').masters.flatMap((m) => m.findings), [], 'nothing left to repair');
  const w = writeSources(s.font, 'src');
  assert.deepEqual(readSources(w.files, w.designspace).report.problems.filter((p) => p.glyph === 'll'), [], 'reopening reports no id problem');
  // The lower-left corner of the right stem, moved in every master, is the same corner in all three.
  s.tools.edit([{ op: 'moveNodes', glyph: 'll', args: { ids: ['n5'], dx: -10, dy: 0 }, allMasters: true }], { why: 'Move it out' });
  for (const m of MASTERS) assert.deepEqual(s.font.glyphs.ll.layers[m].paths[1].points.find((q) => q.id === 'n5'), { id: 'n5', x: 290, y: 0, kind: 'node', nodeType: 'corner' }, m);
  await runCommand(s, 'undo'); await runCommand(s, 'undo');
  assert.deepEqual(s.font.glyphs.ll.layers['m-bold'].paths.map((p) => p.id), ['p1', 'p2'], 'undo puts the old order back');
});

test('landmarks, three masters: an intermediate or smart layer in that master, or a tie of path centres, keeps the order report read-only', () => {
  const inter = stemsFont();
  inter.designspace = { ...(inter.designspace ?? {}), intermediates: [{ id: 'i1', name: '{600}', master: 'm-bold', location: { wght: 600 }, layer: 'glyphs.{600}' }] };
  inter.glyphs.ll.intermediates = { i1: JSON.parse(json(inter, 'm-bold')) };
  const [f] = correspondence(inter, 'll').masters.find((m) => m.master === 'Bold').findings;
  assert.equal(f.repair, null);
  assert.match(f.why, /intermediate layer in Bold/);
  // An intermediate of another master does not block Bold's repair (negative control).
  inter.designspace.intermediates[0].master = 'm-light';
  assert.ok(correspondence(inter, 'll').masters.find((m) => m.master === 'Bold').findings[0].repair);
  const smart = stemsFont();
  smart.glyphs.ll.smartLayers = { 'm-bold': [{ glyph: 'll', masterId: 'm-bold', smartId: 'wide', paths: [] }] };
  assert.match(correspondence(smart, 'll').masters.find((m) => m.master === 'Bold').findings[0].why, /smart layers in Bold/);
  // The reference's top square sits exactly between Bold's two top squares: either could pair with it, so
  // the order is not guessed (the greedy match alone would take the first and offer a repair).
  const tie = threeMasterFont();
  const sq = (x, y, id, first) => rect([[x, y], [x + 100, y], [x + 100, y + 100], [x, y + 100]], id, first);
  const lay = (mid, paths) => ({ glyph: 't', masterId: mid, width: 1000, paths });
  const refT = () => [sq(450, 800, 'p1', 1), sq(0, 0, 'p2', 5), sq(900, 0, 'p3', 9)];
  tie.glyphs.t = { name: 't', unicodes: [], layers: {
    'm-light': lay('m-light', refT()), 'm-regular': lay('m-regular', refT()),
    'm-bold': lay('m-bold', [sq(0, 0, 'p1', 1), sq(200, 800, 'p2', 5), sq(700, 800, 'p3', 9)]),
  } };
  const tb = correspondence(tie, 't').masters.find((m) => m.master === 'Bold').findings.find((x) => x.kind === 'order');
  assert.ok(tb, 'the order is off');
  assert.equal(tb.repair, null);
  assert.match(tb.why, /ambiguous/);
});

test('landmarks: three paths where the greedy match differs from each pair\'s nearest offer no order repair', () => {
  const font = threeMasterFont();
  const sq = (x, id, first) => rect([[x, 0], [x + 100, 0], [x + 100, 100], [x, 100]], id, first);
  const lay = (mid, paths) => ({ glyph: 'g3', masterId: mid, width: 1000, paths });
  // Reference squares at 0, 400, 800; Bold's at 380, 0, 760: greedy gives p1 -> Bold's nearest to 0
  // (the one at 0, p2), p2 -> 380 (p1), p3 -> 760 (p3): each pair is mutually nearest, so it is certain.
  font.glyphs.g3 = { name: 'g3', unicodes: [], layers: {
    'm-light': lay('m-light', [sq(0, 'p1', 1), sq(400, 'p2', 5), sq(800, 'p3', 9)]),
    'm-regular': lay('m-regular', [sq(0, 'p1', 1), sq(400, 'p2', 5), sq(800, 'p3', 9)]),
    'm-bold': lay('m-bold', [sq(380, 'p1', 1), sq(0, 'p2', 5), sq(760, 'p3', 9)]),
  } };
  const ok = correspondence(font, 'g3').masters.find((m) => m.master === 'Bold').findings[0];
  assert.ok(ok.repair, 'mutually nearest: a repair');
  // Now Bold's middle square sits nearer the reference's first than Bold's first does: greedy takes
  // the first reference's nearest, leaving a pair that is not each other's nearest.
  font.glyphs.g3.layers['m-bold'].paths = [sq(150, 'p1', 1), sq(60, 'p2', 5), sq(800, 'p3', 9)];
  const unsure = correspondence(font, 'g3').masters.find((m) => m.master === 'Bold').findings.find((x) => x.kind === 'order');
  assert.ok(unsure, 'still an order finding');
  assert.equal(unsure.repair, null);
  assert.match(unsure.why, /ambiguous/);
});

test('landmarks: swapped open paths get an order repair; an open path against a closed one gets none and does not throw', () => {
  const line = (x, id, first) => ({ id, closed: false, points: [[x, 0], [x, 100], [x, 200], [x, 300]].map(([px, py], i) => ({ id: `n${first + i}`, x: px, y: py, kind: 'node', nodeType: 'corner' })) });
  const font = threeMasterFont();
  const lay = (mid, paths) => ({ glyph: 'w', masterId: mid, width: 600, paths });
  font.glyphs.w = { name: 'w', unicodes: [], layers: {
    'm-light': lay('m-light', [line(0, 'p1', 1), line(500, 'p2', 5)]),
    'm-regular': lay('m-regular', [line(0, 'p1', 1), line(500, 'p2', 5)]),
    'm-bold': lay('m-bold', [line(500, 'p1', 1), line(0, 'p2', 5)]),
  } };
  const [f] = correspondence(font, 'w').masters.find((m) => m.master === 'Bold').findings;
  assert.equal(f.kind, 'order');
  assert.deepEqual(f.repair.map((st) => st.op), ['setPathOrder', 'renamePoints']);
  const g = runStepsOnGlyph(registry, font.glyphs.w, 'm-bold', f.repair.map(({ op, args }) => ({ op, args })), { allMasters: false }).glyph;
  assert.deepEqual(g.layers['m-bold'].paths.map((p) => [p.id, p.points[0].id, p.points[0].x]), [['p1', 'n1', 0], ['p2', 'n5', 500]]);
  // An open path where Regular has a closed one: reported, never repaired, no TypeError.
  const mixed = threeMasterFont();
  mixed.glyphs.w = { name: 'w', unicodes: [], layers: {
    'm-light': lay('m-light', [line(0, 'p1', 1), rect(box(400, 500), 'p2', 5)]),
    'm-regular': lay('m-regular', [line(0, 'p1', 1), rect(box(400, 500), 'p2', 5)]),
    'm-bold': lay('m-bold', [rect(box(400, 500), 'p1', 1), { ...line(0, 'p2', 5), closed: true }]),
  } };
  const m = correspondence(mixed, 'w').masters.find((x) => x.master === 'Bold');
  assert.ok(m.findings.every((x) => x.repair === null), JSON.stringify(m.findings));
  // Two swapped open paths of one count but other segment types: the order branch runs, gets no repair, says why.
  const curvy = (x, id, first) => ({ id, closed: false, points: [[x, 0, 'node'], [x, 100, 'handle'], [x, 200, 'handle'], [x, 300, 'node']].map(([px, py, kind], i) => ({ id: `${kind === 'node' ? 'n' : 'h'}${first + i}`, x: px, y: py, kind, ...(kind === 'node' ? { nodeType: 'corner' } : {}) })) });
  const kinds = threeMasterFont();
  kinds.glyphs.w = { name: 'w', unicodes: [], layers: {
    'm-light': lay('m-light', [curvy(0, 'p1', 1), line(500, 'p2', 5)]),
    'm-regular': lay('m-regular', [curvy(0, 'p1', 1), line(500, 'p2', 5)]),
    'm-bold': lay('m-bold', [line(500, 'p1', 1), line(0, 'p2', 5)]),
  } };
  const ko = correspondence(kinds, 'w').masters.find((x) => x.master === 'Bold').findings.find((x) => x.kind === 'order');
  assert.ok(ko, 'an order finding');
  assert.equal(ko.repair, null);
  assert.match(ko.why, /cannot be paired with p1 point for point/);
});

test('landmarks: an o whose outer contour and counter are swapped is one order finding, not two reversals (paths match by box)', () => {
  const font = threeMasterFont();
  const bold = font.glyphs.o.layers['m-bold'];
  bold.paths = [bold.paths[1], bold.paths[0]];
  const findings = correspondence(font, 'o').masters.find((m) => m.master === 'Bold').findings;
  assert.deepEqual(findings.map((f) => f.kind), ['order']);
  assert.deepEqual(findings[0].repair.map((st) => st.op), ['setPathOrder']);
  assert.deepEqual(findings[0].repair[0].args.order, ['p1', 'p14']);
});

test('landmarks: a swapped pair\'s own problem is said once; with no order repair, a path in its place keeps its own repair', () => {
  // Same point count, other segment types: Regular's p1 is a node, two handles and three nodes; Bold's
  // matching path, which sits second, is six nodes. The pairing passes the count, so the order branch runs.
  const font = threeMasterFont();
  const pts = (spec, first) => spec.map(([x, y, kind], i) => ({ id: `${kind === 'handle' ? 'h' : 'n'}${first + i}`, x, y, kind, ...(kind === 'node' ? { nodeType: 'corner' } : {}) }));
  const curved = [[0, 0, 'node'], [30, 0, 'handle'], [60, 0, 'handle'], [100, 0, 'node'], [100, 500, 'node'], [0, 500, 'node']];
  const plain = [[0, 0, 'node'], [30, 0, 'node'], [60, 0, 'node'], [100, 0, 'node'], [100, 500, 'node'], [0, 500, 'node']];
  const layK = (mid, paths) => ({ glyph: 'k', masterId: mid, width: 600, paths });
  const refK = () => [{ id: 'p1', closed: true, points: pts(curved, 1) }, rect(box(300, 500), 'p2', 7)];
  font.glyphs.k = { name: 'k', unicodes: [], layers: {
    'm-light': layK('m-light', refK()), 'm-regular': layK('m-regular', refK()),
    'm-bold': layK('m-bold', [rect(box(300, 500), 'p1', 1), { id: 'p2', closed: true, points: pts(plain, 5) }]),
  } };
  const kf = correspondence(font, 'k').masters.find((m) => m.master === 'Bold').findings;
  assert.ok(kf.some((f) => f.kind === 'order'), JSON.stringify(kf));
  const problems = kf.map((f) => f.problem).join(' | ');
  assert.equal(problems.split('no start or direction lines up').length - 1, 1, problems);
  // An ambiguous order (the tie fixture) plus a rotated start on a path that stays in place.
  const tie = threeMasterFont();
  const sq = (x, y, id, first, rot = 0) => { const c = [[x, y], [x + 100, y], [x + 100, y + 100], [x, y + 100]]; return rect([...c.slice(rot), ...c.slice(0, rot)], id, first); };
  const lay = (mid, paths) => ({ glyph: 't', masterId: mid, width: 1000, paths });
  // A wide bar across the middle with five nodes, unlike any square, so it pairs only with itself.
  const bar = (rot) => { const c = [[0, 400], [500, 400], [1000, 400], [1000, 450], [0, 450]]; return rect([...c.slice(rot), ...c.slice(0, rot)], 'p4', 13); };
  const refT = () => [sq(450, 800, 'p1', 1), sq(0, 0, 'p2', 5), sq(900, 0, 'p3', 9), bar(0)];
  tie.glyphs.t = { name: 't', unicodes: [], layers: {
    'm-light': lay('m-light', refT()), 'm-regular': lay('m-regular', refT()),
    'm-bold': lay('m-bold', [sq(0, 0, 'p1', 1, 2), sq(200, 800, 'p2', 5), sq(700, 800, 'p3', 9), bar(2)]),
  } };
  const tf = correspondence(tie, 't').masters.find((m) => m.master === 'Bold').findings;
  assert.equal(tf.find((f) => f.kind === 'order').repair, null);
  const own = tf.find((f) => f.path === 'p4');
  assert.equal(own?.kind, 'start', JSON.stringify(tf));
  assert.ok(own.repair, `p4 is in its place and keeps its one-path repair: ${own.why}`);
  // A misplaced path keeps its finding, without a repair that would rename it to another path's ids.
  const misplaced = tf.filter((x) => (x.kind === 'start' || x.kind === 'direction') && x.path !== 'p4');
  assert.equal(misplaced.length, 1, JSON.stringify(tf));
  for (const f of misplaced) { assert.equal(f.repair, null); assert.match(f.why, /elsewhere in the path order/); }
});

test('setPathOrder is strict: a master without one of the ids fails the whole edit', () => {
  const g = stemsFont().glyphs.ll;
  g.layers['m-light'].paths[1].id = 'p9';
  assert.throws(() => runStepsOnGlyph(registry, g, 'm-regular', [{ op: 'setPathOrder', args: { order: ['p2', 'p1'] } }]), /in master m-light/);
});

test('renamePoints: a path id past the counter moves seq on, and the path map changes the id epoch', () => {
  const g = stemsFont().glyphs.ll;
  const ren = (args) => runStepsOnGlyph(registry, g, 'm-bold', [{ op: 'renamePoints', args }], { allMasters: false }).glyph.layers['m-bold'];
  assert.equal(ren({ map: {}, paths: { p1: 'p30' } }).seq, 30);
  assert.notEqual(ren({ map: {}, paths: { p1: 'p30' } }).idEpoch, ren({ map: {}, paths: { p1: 'p31' } }).idEpoch);
});

test('landmarks: a start repair is withheld when the glyph has an intermediate layer in that master', () => {
  const font = stemsFont({ startLater: true });
  // Put Bold's paths in Regular's order so only the start is off.
  const bold = font.glyphs.ll.layers['m-bold'];
  bold.paths = [{ ...bold.paths[1], id: 'p1', points: bold.paths[1].points.map((q, i) => ({ ...q, id: `n${1 + i}` })) }, { ...bold.paths[0], id: 'p2', points: bold.paths[0].points.map((q, i) => ({ ...q, id: `n${5 + i}` })) }];
  const start = () => correspondence(font, 'll').masters.find((m) => m.master === 'Bold').findings.find((f) => f.kind === 'start');
  assert.ok(start().repair, 'negative control: repairable without the intermediate');
  font.designspace = { ...(font.designspace ?? {}), intermediates: [{ id: 'i1', name: '{600}', master: 'm-bold', location: { wght: 600 }, layer: 'glyphs.{600}' }] };
  font.glyphs.ll.intermediates = { i1: JSON.parse(json(font, 'm-bold')) };
  assert.equal(start().repair, null);
  assert.match(start().why, /intermediate layer in Bold/);
});
