import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../src/kernel/index.js';
import { segmentsOf, segmentCubic, pathDirection, findPoint, makeLayer, roundLayer } from '../src/core/model.js';
import { cubicAt, cubicNearest, cubicExtrema, splitCubic, dist, signedTurn, sub, cross, norm } from '../src/core/geometry.js';
import { checkHandleTriangle } from '../src/core/checks.js';
import { forAllMasters } from '../src/core/compose.js';
import { blendLayers } from '../src/core/interpolate.js';
import { outlineQuality } from '../src/measure/quality.js';
import { ovalLayer, squareLayer, pt, near } from './helpers.js';

const apply = (layer, op, args) => registry.apply(layer, { op, args });
const shape = (layer, n = 32) => layer.paths.flatMap((p) => segmentsOf(p).flatMap((s) => {
  const c = segmentCubic(p, s);
  return Array.from({ length: n }, (_, i) => cubicAt(c, i / n));
}));
/** Max distance from each sample of a to the outline of b. */
function deviation(a, b) {
  const curves = b.paths.flatMap((p) => segmentsOf(p).map((s) => segmentCubic(p, s)));
  return Math.max(...shape(a).map((p) => Math.min(...curves.map((c) => cubicNearest(c, p, 32).distance))));
}

test('insertNode keeps the shape and adds a smooth node at the arc midpoint', () => {
  const L = ovalLayer();
  const r = apply(L, 'insertNode', { segment: 's5', at: { arc: 0.5 } });
  const id = r.info.created[0];
  assert.equal(findPoint(r.layer, id).point.nodeType, 'smooth');
  assert.equal(r.layer.paths[0].points.length, L.paths[0].points.length + 3);
  assert.ok(deviation(r.layer, L) < 0.5);
});

test('insertNode on a line adds a corner node at the middle', () => {
  const r = apply(squareLayer(), 'insertNode', { segment: 's3' });
  const n = findPoint(r.layer, r.info.created[0]).point;
  assert.deepEqual([n.x, n.y, n.nodeType], [50, 0, 'corner']);
});

test('deleteNodes refits the curve so the shape barely changes', () => {
  const L = ovalLayer();
  const ins = apply(L, 'insertNode', { segment: 's5', at: { t: 0.4 } });
  const del = apply(ins.layer, 'deleteNodes', { ids: ins.info.created });
  for (const id of ['h3', 'h4']) assert.ok(dist(pt(del.layer, id), pt(L, id)) < 0.05, id);
  assert.ok(del.layer.paths[0].closed);
});

test('moveNodes carries handles; keepHandles false leaves them', () => {
  const L = ovalLayer();
  const a = apply(L, 'moveNodes', { ids: ['n5'], dx: 10, dy: 0 });
  assert.equal(pt(a.layer, 'h4').x, 510);
  assert.equal(pt(a.layer, 'h6').x, 510);
  const b = apply(L, 'moveNodes', { ids: ['n5'], dx: 10, dy: 0, keepHandles: false });
  assert.equal(pt(b.layer, 'h4').x, 500);
});

test('moveNodes moves a selected handle once, not twice', () => {
  const r = apply(ovalLayer(), 'moveNodes', { ids: ['n5', 'h4'], dx: 10, dy: 0 });
  assert.equal(pt(r.layer, 'h4').x, 510);
});

test('moveHandle on a smooth node keeps the opposite handle collinear and its length', () => {
  const L = ovalLayer();
  const r = apply(L, 'moveHandle', { id: 'h4', x: 470, y: 120 });
  const n = pt(r.layer, 'n5'), a = pt(r.layer, 'h4'), b = pt(r.layer, 'h6');
  assert.ok(Math.abs(signedTurn(sub(n, a), sub(b, n))) < 1e-6);
  assert.ok(near(dist(n, b), dist(pt(L, 'n5'), pt(L, 'h6'))));
});

test('moveHandle keepAngle changes only the length; mirror mirrors', () => {
  const L = ovalLayer();
  const k = apply(L, 'moveHandle', { id: 'h4', dx: 30, dy: -20, keepAngle: true });
  assert.equal(pt(k.layer, 'h4').x, 500);
  assert.equal(pt(k.layer, 'h4').y, 80);
  const m = apply(L, 'moveHandle', { id: 'h4', x: 480, y: 150, mirror: true });
  assert.deepEqual([pt(m.layer, 'h6').x, pt(m.layer, 'h6').y], [520, 350]);
});

test('moveHandle on a corner leaves the opposite handle alone', () => {
  const L = ovalLayer();
  const c = apply(L, 'setNodeType', { ids: ['n5'], type: 'corner' }).layer;
  const r = apply(c, 'moveHandle', { id: 'h4', x: 470, y: 120 });
  assert.deepEqual([pt(r.layer, 'h6').x, pt(r.layer, 'h6').y], [500, 400]);
});

test('setNodeType smooth snaps handles to their length-weighted mean angle', () => {
  const L = apply(ovalLayer(), 'setNodeType', { ids: ['n5'], type: 'corner' }).layer;
  const bent = apply(L, 'moveHandle', { id: 'h4', x: 460, y: 140 }).layer;
  const r = apply(bent, 'setNodeType', { ids: ['n5'], type: 'smooth' });
  const n = pt(r.layer, 'n5');
  assert.ok(Math.abs(signedTurn(sub(n, pt(r.layer, 'h4')), sub(pt(r.layer, 'h6'), n))) < 1e-6);
});

test('setNodeType keepShape only marks nodes already within 0.5 degrees', () => {
  const L = apply(ovalLayer(), 'setNodeType', { ids: ['n5'], type: 'corner' }).layer;
  const bent = apply(L, 'moveHandle', { id: 'h4', x: 460, y: 140 }).layer;
  const r = apply(bent, 'setNodeType', { ids: ['n5'], type: 'smooth', keepShape: true });
  assert.equal(pt(r.layer, 'n5').nodeType, 'corner');
  assert.equal(r.warnings[0].code, 'notCollinear');
});

test('setNodeType g2 slides the node until curvature matches', async () => {
  const { measureLayer } = await import('../src/measure/index.js');
  const L = apply(ovalLayer(), 'moveHandle', { id: 'h4', x: 500, y: 40 }).layer;
  const r = apply(L, 'setNodeType', { ids: ['n5'], type: 'g2' });
  assert.equal(r.warnings.length, 0);
  assert.equal(measureLayer(r.layer).nodes.get('n5').continuity, 'G2');
});

test('lineToCurve keeps the shape; curveToLine removes the handles', () => {
  const L = squareLayer();
  const c = apply(L, 'lineToCurve', { segment: 's3' });
  const h = c.layer.paths[0].points.filter((p) => p.kind === 'handle').map((p) => [Math.round(p.x * 100) / 100, p.y]);
  assert.deepEqual(h, [[33.33, 0], [66.67, 0]]);
  const back = apply(c.layer, 'curveToLine', { segment: 's3' });
  assert.equal(back.layer.paths[0].points.length, 4);
});

test('retract both handles of a curve makes it a line', () => {
  const c = apply(squareLayer(), 'lineToCurve', { segment: 's3' }).layer;
  const ids = c.paths[0].points.filter((p) => p.kind === 'handle').map((p) => p.id);
  const one = apply(c, 'deleteHandles', { ids: [ids[0]] });
  assert.equal(one.layer.paths[0].points.length, 6);
  const both = apply(c, 'deleteHandles', { ids });
  assert.equal(both.layer.paths[0].points.length, 4);
});

test('reversePath keeps the start node and flips direction; correctDirection fixes it back', () => {
  const L = squareLayer();
  const r = apply(L, 'reversePath', { path: 'p1' });
  assert.equal(r.layer.paths[0].points[0].id, 'n2');
  assert.equal(pathDirection(r.layer.paths[0]), 'clockwise');
  const fixed = apply(r.layer, 'correctDirection', {});
  assert.equal(pathDirection(fixed.layer.paths[0]), 'counterclockwise');
});

test('breakAt opens a closed path; closePath closes it again', () => {
  const b = apply(squareLayer(), 'openPathAtNode', { id: 'n3' });
  const path = b.layer.paths[0];
  assert.equal(path.closed, false);
  assert.equal(path.points[0].id, 'n3');
  assert.equal(path.points.length, 5);
  const c = apply(b.layer, 'closePath', { path: 'p1' });
  assert.equal(c.layer.paths[0].closed, true);
  assert.equal(c.layer.paths[0].points.length, 4);
});

test('split inserts a node and breaks the path there', () => {
  const r = apply(squareLayer(), 'split', { segment: 's3', at: { t: 0.5 } });
  assert.equal(r.layer.paths[0].closed, false);
  assert.deepEqual([r.layer.paths[0].points[0].x, r.layer.paths[0].points[0].y], [50, 0]);
});

test('setStartNode rotates the path', () => {
  const r = apply(squareLayer(), 'setStartNode', { id: 'n4' });
  assert.equal(r.layer.paths[0].points[0].id, 'n4');
});

test('addExtremes inserts nodes at interior extrema', () => {
  const L = registry.apply(ovalLayer(), { op: 'setStartNode', args: { id: 'n2' } }).layer;
  const tilted = apply(L, 'moveHandle', { id: 'h3', x: 420, y: -40 }).layer;
  const r = apply(tilted, 'addExtremes', {});
  assert.ok(r.info.created.length >= 1);
  assert.ok(deviation(r.layer, tilted) < 0.5);
});

// #339, 16 December 2026: addExtremes keeps a split piece's handles in their triangle once rounded, where that moves the piece
// half a unit at most; elsewhere it keeps the exact split.
/** One open cubic as a layer. @param {number[][]} c */
const cubicLayer = (c) => makeLayer('c', 'm1', 600, [{ closed: false, points: [c[0], [...c[1], 'o'], [...c[2], 'o'], c[3]] }]);
/** The layer rounded as commit rounds it. @param {any} layer */
const rounded = (layer) => roundLayer(structuredClone(layer));

test('addExtremes keeps a split piece\'s handles in their triangle once rounded, moving only handle lengths (#339)', () => {
  // A bowl with two extrema; the exact split leaves one handle that rounds past its crossing.
  const c = [[82, 130], [294, 113], [273, 209], [47, 275]];
  const L = cubicLayer(c);
  const r = apply(L, 'addExtremes', {});
  assert.deepEqual(checkHandleTriangle(rounded(r.layer)), []);
  // The exact split, to compare: the same nodes, and every handle on the same line out of its node.
  const C = c.map(([x, y]) => ({ x, y }));
  const ts = [...cubicExtrema(C, 'x'), ...cubicExtrema(C, 'y')].filter((t) => t > 0.02 && t < 0.98).sort((a, b) => a - b);
  const exact = [], pieces = [];
  let rest = C, done = 0;
  for (const t of ts) { const [a, b] = splitCubic(rest, (t - done) / (1 - done)); pieces.push(a); rest = b; done = t; }
  pieces.push(rest);
  for (const q of pieces) exact.push(q[0], q[1], q[2]);
  exact.push(rest[3]);
  const got = r.layer.paths[0].points;
  assert.equal(got.length, exact.length);
  got.forEach((p, i) => {
    const node = p.kind === 'node', home = node ? exact[i] : exact[i % 3 === 1 ? i - 1 : i + 1];
    if (node) assert.ok(dist(p, exact[i]) < 1e-9, `node ${i} moved`);
    else assert.ok(Math.abs(cross(norm(sub(p, home)), norm(sub(exact[i], home)))) < 1e-9 && dist(p, home) <= dist(exact[i], home) + 1e-9, `handle ${i} left its line or grew`);
  });
  assert.ok(got.some((p, i) => p.kind === 'handle' && dist(p, exact[i]) > 1e-6), 'a handle was cut');
  assert.ok(deviation(r.layer, L) < 0.5 && deviation(L, r.layer) < 0.5);
});

test('addExtremes keeps the exact split of an S-curve and a hook, whose pieces a cut would move (#339)', () => {
  // Cutting these pieces' handles to their triangle would move them 46 and 11 units (Fable's plan review, finding 1).
  for (const c of [[[45, 9], [248, 300], [107, 327], [334, 319]], [[323, 55], [255, 259], [297, 383], [94, 56]]]) {
    const C = c.map(([x, y]) => ({ x, y }));
    const ts = [...cubicExtrema(C, 'x'), ...cubicExtrema(C, 'y')].filter((t) => t > 0.02 && t < 0.98).sort((a, b) => a - b);
    const r = apply(cubicLayer(c), 'addExtremes', {});
    const exact = [];
    let rest = C, done = 0;
    for (const t of ts) { const [a, b] = splitCubic(rest, (t - done) / (1 - done)); exact.push(a[0], a[1], a[2]); rest = b; done = t; }
    exact.push(...rest);
    const got = r.layer.paths[0].points;
    assert.equal(got.length, exact.length, JSON.stringify(c));
    got.forEach((p, i) => assert.ok(dist(p, exact[i]) < 1e-9, `${JSON.stringify(c)}: point ${i} moved ${dist(p, exact[i])}`));
  }
});

/** The pieces addExtremes cuts a cubic into at its extremes with no handle changed (the exact split). */
function exactPieces(C) {
  const ts = [...cubicExtrema(C, 'x'), ...cubicExtrema(C, 'y')].filter((t) => t > 0.02 && t < 0.98).sort((a, b) => a - b);
  const pieces = [];
  let rest = C, done = 0;
  for (const t of ts) { const [a, b] = splitCubic(rest, (t - done) / (1 - done)); pieces.push(a); rest = b; done = t; }
  pieces.push(rest);
  return pieces;
}
/** Hausdorff distance between two cubics, on 2,000 samples each (point to point, so a hair over). */
function hausdorff(c, d) {
  const sample = (e) => Array.from({ length: 2001 }, (_, i) => cubicAt(e, i / 2000));
  const P = sample(c), Q = sample(d);
  const far = (A, B) => Math.max(...A.map((a) => Math.min(...B.map((b) => dist(a, b)))));
  return Math.max(far(P, Q), far(Q, P));
}

test('addExtremes keeps a cut only where it moves the piece half a unit at most (#339)', () => {
  // Each cubic is one a wider gate would cut and move: 11.98 units (pieceDistance) at cap-height scale with no gate,
  // 2.10 with a gate of 5, 0.60 with a gate of 0.7 or more (Fable's reviews of #474). Piece by piece against the
  // exact split, so a gate above half a unit fails here.
  for (const c of [
    [[1394, 317], [1351, 3662], [1367, 3677], [5091, 3724]],
    [[3518, 994], [1104, 2127], [1558, 3078], [132, 121]],
    [[1999, 3057], [2787, 15], [2103, 207], [191, 745]],
  ]) {
    const C = c.map(([x, y]) => ({ x, y }));
    const exact = exactPieces(C);
    const r = apply(cubicLayer(c), 'addExtremes', {});
    assert.ok(r.info.created.length >= 1, `${JSON.stringify(c)}: addExtremes split the piece`);
    const P = r.layer.paths[0].points;
    assert.equal(P.length, 3 * exact.length + 1, JSON.stringify(c));
    exact.forEach((e, k) => {
      const got = [P[3 * k], P[3 * k + 1], P[3 * k + 2], P[3 * k + 3]];
      const moved = hausdorff(e, got);
      assert.ok(moved <= 0.5, `${JSON.stringify(c)}: piece ${k} moved ${moved}`);
    });
  }
});

// #483, 17 December 2026: addExtremes decides its splits once from every master, so a key (axis and side) one master has
// and another lacks is split in all or skipped in all, and the masters keep one structure.
/** A glyph with one open cubic per master. @param {Record<string, number[][]>} byMaster @param {any} [extra] */
const cubicGlyph = (byMaster, extra = {}) => /** @type {any} */ ({
  name: 'c', unicodes: [],
  layers: Object.fromEntries(Object.entries(byMaster).map(([m, c]) => [m, makeLayer('c', m, 600, [{ closed: false, points: [c[0], [...c[1], 'o'], [...c[2], 'o'], c[3]] }])])),
  ...extra,
});
const extremesAll = (/** @type {any} */ glyph, /** @type {any} */ args = {}, /** @type {any} */ opts = {}) => forAllMasters(registry, 'addExtremes')(glyph, args, opts);
/** Each layer's point ids and kinds, which must match across masters. @param {any} layer */
const structure = (layer) => layer.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => `${q.id}:${q.kind}`).join(' '));
const dip = [[0, 20], [40, -10], [200, 100], [200, 200]]; // a vertical min 18.7 units from its start node
const flat = [[0, 20], [40, 20], [200, 100], [200, 200]]; // the same stroke with no interior extremum

test('addExtremes splits every master for an extremum one master has far from its nodes, at its t, the others at the carried t (#483)', () => {
  const r = extremesAll(cubicGlyph({ L: dip, B: flat }));
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.info.L.created, r.info.B.created);
  assert.equal(r.info.L.created.length, 1);
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
  // The master that has the extremum gets its node on it: a level node at the lowest point.
  const L = r.glyph.layers.L.paths[0].points, n = L.findIndex((p) => p.id === r.info.L.created[0]);
  assert.ok(near(L[n - 1].y, L[n].y) && near(L[n + 1].y, L[n].y), 'the new node in L is a vertical extremum');
  for (const m of ['L', 'B']) assert.ok(deviation(r.glyph.layers[m], cubicGlyph({ L: dip, B: flat }).layers[m]) < 0.5, `${m} keeps its shape`);
});

test('addExtremes splits each master at its own t where every master has the extremum (#483)', () => {
  const r = extremesAll(cubicGlyph({ L: dip, B: [[0, 30], [60, -20], [200, 100], [200, 200]] }));
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
  for (const m of ['L', 'B']) {
    const P = r.glyph.layers[m].paths[0].points, n = P.findIndex((p) => p.id === r.info[m].created[0]);
    assert.ok(near(P[n - 1].y, P[n].y) && near(P[n + 1].y, P[n].y), `${m} has its node on its own extremum`);
  }
});

test('addExtremes skips in every master an extremum each master that has it holds near a node, and warns where it is (#483)', () => {
  const bold = [[0, 2], [10, -1], [40, 20], [40, 40]]; // a vertical min 2.2 units from its start node
  const r = extremesAll(cubicGlyph({ L: [[0, 2], [10, 2], [40, 20], [40, 40]], B: bold }));
  assert.deepEqual(r.info.L.created, []);
  assert.deepEqual(r.info.B.created, []);
  const skipped = r.warnings.filter((/** @type {any} */ w) => w.code === 'extremumSkipped');
  assert.equal(skipped.length, 1, 'one warning, in the master that has the extremum');
  assert.equal(skipped[0].master, 'B');
  assert.match(skipped[0].message, /2\.2 units/);
  assert.equal(r.undo.args.plan.skipped[0].reason, 'near', 'skipped as near, before the room rules');
  assert.deepEqual(r.warnings.filter((/** @type {any} */ w) => w.code !== 'extremumSkipped'), []);
});

test('addExtremes splits intermediate and smart layers as their masters, from one plan (#483)', () => {
  const g = cubicGlyph({ L: dip, B: flat });
  g.intermediates = { i1: makeLayer('c', 'L', 600, [{ closed: false, points: [[0, 20], [40, 5, 'o'], [200, 100, 'o'], [200, 200]] }]) };
  g.smartLayers = { L: [{ ...makeLayer('c', 'L', 600, [{ closed: false, points: [[0, 20], [40, 20, 'o'], [220, 100, 'o'], [220, 200]] }]), smartId: 'wide' }] };
  const r = extremesAll(g);
  const want = structure(r.glyph.layers.L);
  assert.deepEqual(structure(r.glyph.layers.B), want);
  assert.deepEqual(structure(r.glyph.intermediates.i1), want);
  assert.deepEqual(structure(r.glyph.smartLayers.L[0]), want);
  assert.deepEqual(r.warnings, []);
});

test('addExtremes keeps the masters together where a stray layer has a line or lacks the path (#483, self-review)', () => {
  // An intermediate layer whose segment is a line is incompatible already; it must not take the segment out of the plan.
  const g = cubicGlyph({ L: dip, B: flat });
  g.intermediates = { i1: makeLayer('c', 'L', 600, [{ closed: false, points: [[0, 20], [200, 200]] }]) };
  const r = extremesAll(g);
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
  assert.equal(r.info.L.created.length, 1);
  // A path the first master lacks is still planned in the masters that share it.
  const h = cubicGlyph({ A: flat, L: dip, B: flat });
  h.layers.A = { ...h.layers.A, paths: [] };
  const q = extremesAll(h);
  assert.deepEqual(structure(q.glyph.layers.L), structure(q.glyph.layers.B));
  assert.equal(q.info.L.created.length, 1);
});

// Fable's review of PR 513: one case per planning rule, each found by a seeded search and checked to need its rule.
/** The plan addExtremes resolves for a glyph. @param {any} g */
const planOf = (g) => registry.get('addExtremes').resolveArgs(g.layers.L, {}, {}, g.layers).plan;
const ruleCases = [
  // [rule, Light, Bold, the key skipped (axis + side)]
  ['end', [[17, 274], [69, 10], [125, 295], [121, 242]], [[9, 265], [80, 2], [114, 280], [128, 255]], 'xmax'],
  ['crowded', [[208, 33], [253, 107], [83, 184], [142, 167]], [[206, 47], [240, 110], [88, 174], [145, 175]], 'ymax'],
  ['unsound', [[123, 232], [222, 113], [278, 225], [157, 125]], [[114, 247], [215, 125], [266, 217], [155, 112]], 'ymin'],
  ['kink', [[112, 24], [26, 82], [26, 288], [283, 190]], [[124, 102], [22, -42], [-41, 389], [166, 104]], 'ymin'],
];
for (const [rule, light, bold, key] of ruleCases) {
  test(`addExtremes skips a reconciled extreme in every master by its ${rule} rule, and warns (#483)`, () => {
    const g = cubicGlyph({ L: light, B: bold });
    const skip = planOf(g).skipped.find((/** @type {any} */ x) => x.axis + x.side === key);
    assert.ok(skip, `${key} is skipped`);
    assert.deepEqual([skip.reason, skip.room], ['room', rule]);
    const r = extremesAll(g);
    assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
    assert.deepEqual(r.info.L.created, r.info.B.created);
    assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'extremumSkipped'));
    assert.deepEqual(r.warnings.filter((/** @type {any} */ w) => !['extremumSkipped'].includes(w.code)), []);
  });
}

test('addExtremes tests soundness again after a kink skip lengthens a neighbour (#483, Fable\'s second review of PR 513)', () => {
  // Skipping the vertical max for a kink lengthens the piece beside the vertical min, which then does not round clean;
  // that key goes too, as unsound.
  const g = cubicGlyph({ L: [[463.14, 400], [463.14, 375.92], [462.51, 357.44], [450.12, 342.02]], B: [[370.59, 400], [370.59, 322.1], [442.04, 377.53], [446.04, 347.07]] });
  assert.deepEqual(planOf(g).skipped.map((/** @type {any} */ x) => `${x.axis}${x.side}:${x.room}`), ['ymax:kink', 'ymin:unsound']);
  const r = extremesAll(g);
  assert.deepEqual(checkHandleTriangle(rounded(r.glyph.layers.B)), []);
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
});

test('addExtremes tests a kink on the node it draws, where the masters meet their extremes in another order (#516)', () => {
  /** @param {number[][]} L @param {number[][]} B */
  const drawn = (L, B) => {
    const g = cubicGlyph({ L, B }), r = extremesAll(g);
    assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
    const halfway = blendLayers(['L', 'B'].map((m) => roundLayer(r.glyph.layers[m])), [0.5, 0.5], 'c').layer;
    return { skipped: planOf(g).skipped.map((/** @type {any} */ x) => `${x.axis}${x.side}:${x.room}`), kinks: outlineQuality(halfway).rows.find((x) => x.check === 'smoothness')?.at.length ?? 0 };
  };
  // Each key's own splits kink as a pair, but the nodes drawn pair other splits and are smooth: main left the extreme out.
  assert.deepEqual(drawn([[248, 293], [19, 129], [32, 72], [77, 239]], [[224, 230], [76, 204], [60, 67], [32, 171]]), { skipped: [], kinks: 0 });
  // The other way round: the key's own splits are smooth as a pair, and the node drawn kinked on main.
  assert.deepEqual(drawn([[110, 263], [191, 281], [224, 203], [169, 178]], [[58, 228], [144, 205], [178, 268], [176, 215]]), { skipped: ['ymin:kink'], kinks: 0 });
  // Within what rounding may turn a handle, but a kink once each master is rounded: left out.
  assert.deepEqual(drawn([[154, 156], [239, 115], [262, 206], [50, 102]], [[221, 94], [226, 138], [198, 154], [2, 68]]), { skipped: ['ymin:kink'], kinks: 0 });
  // What rounding may turn a handle is read off the halfway outline's own handles, not twice as long.
  assert.deepEqual(drawn([[145, 25], [227, 185], [70, 129], [106, 171]], [[240, 53], [161, 185], [45, 74], [161, 54]]), { skipped: [], kinks: 0 });
  // And the reverse: smooth as it is drawn, so kept.
  assert.deepEqual(drawn([[296, 46], [195, 238], [132, 41], [158, 153]], [[286, 16], [193, 293], [70, 105], [228, 94]]), { skipped: [], kinks: 0 });
  // The extreme's own node is smooth, but splitting there kinks the node beside it, which pairs two other extremes.
  assert.deepEqual(drawn([[110, 12], [206, 168], [105, 160], [169, 158]], [[31, 23], [278, 145], [101, 136], [108, 132]]), { skipped: ['xmin:kink'], kinks: 0 });
  // The kink is at an extreme both masters have: leaving out either of the other two alone does not cure it, both do (the
  // second review of PR #632).
  const both = [[[340, 97], [529, 213], [926, 215], [622, 60]], [[578, 813], [436, 918], [435, 524], [353, 698]]];
  assert.deepEqual(drawn(both[0], both[1]), { skipped: ['ymin:kink', 'xmax:unsound'], kinks: 0 });
  // Cut as the drawing cuts it, from the end backward: cut piece by piece, rounding noise hid this kink (the same review).
  assert.equal(drawn([[20, 161], [83, 119], [17, 59], [20, 161]], [[131, 127], [61, 98], [61, 98], [43, 165]]).kinks, 0);
  // Either of two extremes cures the kink, and so does leaving out both: one goes.
  assert.deepEqual(drawn([[127, 182], [71, 284], [36, 56], [182, 27]], [[187, 138], [214, 294], [19, 199], [68, 250]]), { skipped: ['xmax:kink'], kinks: 0 });
  // Leaving out one extreme as unsound lengthens its neighbour's piece, which is then unsound too.
  assert.deepEqual(drawn([[222, 58], [56, 252], [120, 292], [91, 100]], [[124, 225], [212, 215], [164, 112], [105, 98]]), { skipped: ['xmax:unsound', 'ymax:unsound'], kinks: 0 });
  // A kink that leaving out an extreme would not cure takes no extreme with it.
  assert.deepEqual(drawn([[215, 26], [159, 197], [271, 271], [73, 165]], [[191, 95], [99, 186], [167, 178], [246, 87]]), { skipped: [], kinks: 1 });
  // Which master comes first does not decide what is left out.
  for (const [L, B] of [[[[110, 263], [191, 281], [224, 203], [169, 178]], [[58, 228], [144, 205], [178, 268], [176, 215]]], [[[296, 46], [195, 238], [132, 41], [158, 153]], [[286, 16], [193, 293], [70, 105], [228, 94]]]]) {
    assert.deepEqual(drawn(L, B).skipped, drawn(B, L).skipped);
  }
  // Nor with three, where thirds added in another order differ by a rounding error (the third review of PR #632).
  const three = [
    { A: [[230, 47], [150, 17], [249, 132], [235, 106]], B: [[167, 100], [159, -24], [291, 138], [214, 76]], C: [[154, 71], [152, 23], [204, 58], [229, 34]] },
    { A: [[109, 268], [217, 131], [274, 336], [123, 191]], B: [[199, 322], [171, 200], [316, 252], [95, 200]], C: [[173, 234], [243, 188], [245, 246], [136, 124]] },
  ];
  for (const sets of three) {
    const plans = ['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA'].map((order) => planOf(cubicGlyph(Object.fromEntries([...order].map((m) => [m, sets[/** @type {'A' | 'B' | 'C'} */ (m)]])))));
    for (const plan of plans) assert.deepEqual(plan.skipped.map((/** @type {any} */ x) => `${x.axis}${x.side}:${x.room}`), plans[0].skipped.map((/** @type {any} */ x) => `${x.axis}${x.side}:${x.room}`));
  }
  // Two splits whose handles point opposite ways nearly cancel: what is left is too short to judge by its own length
  // before rounding, and kinks (the review of PR #632).
  assert.equal(drawn([[167, 142], [225, 256], [8, 81], [207, 39]], [[256, 256], [66, 201], [223, 270], [122, 124]]).kinks, 0);
});

test('addExtremes splits a master that lacks an extreme at its own root hidden by the margin, where that has room (#483)', () => {
  // Light's horizontal max is inside the margin; Bold's is hidden by it (t 0.98+), with room and clean pieces.
  const g = cubicGlyph({ L: [[117, 33], [248, 170], [277, 41], [276, 189]], B: [[103, 32], [239, 176], [284, 39], [282, 176]] });
  const rec = planOf(g).reconciled.find((/** @type {any} */ x) => x.axis + x.side === 'xmax');
  assert.ok(rec, 'xmax is reconciled');
  assert.deepEqual(rec.carried, [], 'no master takes the carried t');
  const bold = g.layers.B.paths[0].points.map((/** @type {any} */ q) => ({ x: q.x, y: q.y }));
  assert.ok(Math.abs(cubicExtrema(bold, 'x').find((t) => t > 0.97) - rec.at.B) < 1e-9, 'Bold splits at its own root');
  const r = extremesAll(g);
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
});

test('addExtremes reconciles a pair the masters merge differently (#483)', () => {
  // Both masters have a horizontal and a vertical min within 0.01 in t, which merge: Light keeps the horizontal one and
  // Bold the vertical one. So each key is one a master lacks; the vertical min crowds and goes, the horizontal one stays.
  const g = cubicGlyph({ L: [[293, 237], [201, 175], [145, 80], [289, 273]], B: [[296, 240], [198, 178], [147, 78], [293, 276]] });
  const rec = planOf(g).reconciled.find((/** @type {any} */ x) => x.axis + x.side === 'xmin');
  assert.ok(rec, 'xmin is reconciled, not split per master');
  assert.deepEqual(rec.carried, ['B']);
  const r = extremesAll(g);
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
});

test('addExtremes pairs splits by path order where the masters meet their extremes in a different order (#483)', () => {
  const g = cubicGlyph({ L: [[213, 179], [47, 85], [238, 225], [149, 26]], B: [[220, 166], [35, 80], [230, 218], [153, 28]] });
  const plan = planOf(g);
  assert.deepEqual(plan.skipped, []);
  assert.equal(plan.splits.s5.L.length, 4);
  const r = extremesAll(g);
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
  assert.deepEqual(r.info.L.created, r.info.B.created);
});

test('addExtremes then deleteNodes on the new nodes gives back every master (#483)', () => {
  const g = cubicGlyph({ L: dip, B: flat });
  const r = extremesAll(g);
  const back = forAllMasters(registry, 'deleteNodes')(r.glyph, { ids: r.info.L.created });
  for (const m of ['L', 'B']) {
    assert.deepEqual(structure(back.glyph.layers[m]), structure(g.layers[m]));
    assert.ok(deviation(back.glyph.layers[m], g.layers[m]) < 0.5, `${m} keeps its shape`);
  }
});

test('addExtremes refuses a plan that does not fit the masters, whole (#483)', () => {
  const g = cubicGlyph({ L: dip, B: flat });
  assert.throws(() => extremesAll(g, { plan: { splits: { s5: { L: [0.5] } } } }), /plan\.splits\.s5 has no entry for layer B/);
  assert.throws(() => extremesAll(g, { plan: { splits: { s5: { L: [0.5], B: [0.6, 0.3] } } } }), /a different number of times/);
  assert.throws(() => extremesAll(g, { plan: { splits: { s5: { L: [0.3, 0.6], B: [0.3, 0.6] } } } }), /largest first/);
  assert.throws(() => extremesAll(g, { plan: { splits: { s5: { L: [0.5], B: [0.4] }, s9: { L: [0.5], B: [0.5] } } } }), /not a curve segment/);
  assert.throws(() => extremesAll(g, { plan: { splits: {} } }), /no entry for s5/, 'a plan that leaves out a shared curve');
  // A malformed skip is refused in every master alike, so none is split (Fable's review of PR 513).
  assert.throws(() => extremesAll(g, { plan: { splits: { s5: { L: [0.5], B: [0.5] } }, skipped: [{ distance: { L: 1 } }] } }), /skipped/);
  // One master given a plan for another (scope this) is refused, not split on its own.
  assert.throws(() => extremesAll(g, { plan: { splits: { s5: { L: [0.5] } } } }, { masters: ['B'] }), /no splits for layer B/);
  // A plan that fits is run as given.
  const r = extremesAll(g, { plan: { splits: { s5: { L: [0.5], B: [0.4] } } } });
  assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
  assert.equal(r.info.L.created.length, 1);
});

// #503, 19 December 2026: insertNodeAtExtremum takes one extremum, by axis and side, in every master.
const atExtremum = (/** @type {any} */ glyph, /** @type {any} */ args = {}, /** @type {any} */ opts = {}) => forAllMasters(registry, 'insertNodeAtExtremum')(glyph, { segment: 's5', ...args }, opts);
/** The axis on which the node a master got is an extremum of its curve. @param {any} r @param {string} m */
const extremeAxes = (r, m) => {
  const P = r.glyph.layers[m].paths[0].points, n = P.findIndex((/** @type {any} */ p) => p.id === r.info[m].created[0]);
  return ['x', 'y'].filter((k) => near(P[n - 1][k], P[n][k]) && near(P[n + 1][k], P[n][k])).join('');
};
// Each has one lowest and one rightmost point; L meets the lowest first, B the rightmost.
const lowFirst = [[130, 180], [190, 120], [170, 170], [170, 180]], rightFirst = [[50, 130], [160, 90], [120, 20], [70, 80]];

test('insertNodeAtExtremum takes the edited master\'s first extremum in every master (#503)', () => {
  const g = cubicGlyph({ L: lowFirst, B: rightFirst });
  for (const [primary, axis] of [['L', 'y'], ['B', 'x']]) {
    const r = atExtremum(g, {}, { primary });
    assert.deepEqual(r.warnings, []);
    assert.deepEqual([extremeAxes(r, 'L'), extremeAxes(r, 'B')], [axis, axis], `edited in ${primary}`);
    assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
  }
  assert.equal(extremeAxes(atExtremum(g, { axis: 'x' }, { primary: 'L' }), 'L'), 'x', 'on the axis asked for');
});

test('insertNodeAtExtremum tells a lowest point from a highest one (#503)', () => {
  // L has a lowest point only; B meets a highest point first, then its lowest.
  const bold = [[30, 80], [110, 190], [70, 120], [170, 150]];
  const r = atExtremum(cubicGlyph({ L: [[50, 180], [110, 110], [80, 90], [140, 200]], B: bold }), { axis: 'y' }, { primary: 'L' });
  assert.deepEqual(r.warnings, []);
  const [highest, lowest] = cubicExtrema(bold.map(([x, y]) => ({ x, y })), 'y');
  assert.ok(highest < lowest && near(r.info.B.t, lowest), `B has its node at t=${r.info.B.t}, its lowest point`);
});

test('insertNodeAtExtremum passes over an extremum that is only rounding beside an end (#503, self-review)', () => {
  // L's first handle leans one unit left, so x has a lowest point at t=0.01, ahead of the top both masters have.
  const lean = [[100, 0], [99, 100], [200, 100], [300, 0]], plumb = [[100, 0], [100, 120], [200, 120], [300, 0]];
  const sliver = cubicExtrema(lean.map(([x, y]) => ({ x, y })), 'x');
  assert.ok(sliver.length && sliver[0] < 0.02, `L has the sliver at t=${sliver[0]}`);
  for (const g of [cubicGlyph({ L: lean, B: plumb }), cubicGlyph({ L: lean })]) {
    const r = atExtremum(g, {}, { primary: 'L' });
    assert.deepEqual(r.warnings, []);
    for (const m of Object.keys(g.layers)) assert.ok(near(r.info[m].t, 0.5), `${m} has its node on the top`);
  }
  // Asked for the sliver's own axis, where no master has another, it is taken, at one t in both.
  const x = atExtremum(cubicGlyph({ L: lean, B: plumb }), { axis: 'x' }, { primary: 'L' });
  assert.equal(x.info.B.t, x.info.L.t);
  // Where B has the same lowest point clear of its end, L takes B's t and not its own sliver.
  const c = atExtremum(cubicGlyph({ L: lean, B: [[100, 0], [40, 100], [200, 100], [300, 0]] }), { axis: 'x' }, { primary: 'L' });
  assert.equal(c.info.L.t, c.info.B.t);
  assert.ok(c.info.L.t > 0.1);
});

test('insertNodeAtExtremum gives a master without the extremum its node at the others\' t, and warns there (#503)', () => {
  for (const primary of ['L', 'B']) {
    const g = cubicGlyph({ L: dip, B: flat });
    const r = atExtremum(g, {}, { primary });
    assert.deepEqual(r.info.L.created, r.info.B.created);
    assert.equal(r.info.L.created.length, 1);
    assert.equal(r.info.B.t, r.info.L.t);
    assert.deepEqual(structure(r.glyph.layers.L), structure(r.glyph.layers.B));
    assert.deepEqual(r.warnings.map((/** @type {any} */ w) => [w.code, w.master]), [['noExtremum', 'B']]);
    for (const m of ['L', 'B']) assert.ok(deviation(r.glyph.layers[m], g.layers[m]) < 0.5, `${m} keeps its shape`);
  }
  const none = atExtremum(cubicGlyph({ L: flat, B: flat }));
  assert.deepEqual([none.info.L.created, none.info.B.created], [[], []]);
  assert.deepEqual(none.warnings.map((/** @type {any} */ w) => w.code), ['noExtremum', 'noExtremum']);
});

test('insertNodeAtExtremum splits intermediate and smart layers as their masters, and refuses an at that leaves one out (#503)', () => {
  const g = cubicGlyph({ L: dip, B: flat });
  g.intermediates = { i1: makeLayer('c', 'L', 600, [{ closed: false, points: [[0, 20], [40, 5, 'o'], [200, 100, 'o'], [200, 200]] }]) };
  g.smartLayers = { L: [{ ...makeLayer('c', 'L', 600, [{ closed: false, points: [[0, 20], [40, 20, 'o'], [220, 100, 'o'], [220, 200]] }]), smartId: 'wide' }] };
  const r = atExtremum(g), want = structure(r.glyph.layers.L);
  for (const l of [r.glyph.layers.B, r.glyph.intermediates.i1, r.glyph.smartLayers.L[0]]) assert.deepEqual(structure(l), want);
  assert.throws(() => atExtremum(cubicGlyph({ L: dip, B: flat }), { at: { L: 0.5 } }), /at has no entry for layer B; leave at out/);
  assert.throws(() => atExtremum(cubicGlyph({ L: dip, B: flat }), { at: { L: 0.5 } }, { masters: ['B'] }), /at has no entry for layer B/);
  assert.throws(() => atExtremum(cubicGlyph({ L: flat, B: flat }), { at: { L: 0.5 } }), /at has no entry for layer B/, 'also where no master has an extremum');
  for (const bad of [1.5, 0, '0.5']) assert.throws(() => atExtremum(cubicGlyph({ L: dip, B: flat }), { at: { L: 0.5, B: bad } }), /not a number between 0 and 1/);
  assert.throws(() => atExtremum(cubicGlyph({ L: dip }), { at: { L: 1.5 } }), /not a number between 0 and 1/, 'in one master too');
});

test('addExtremes on paths one master lacks skips that master, as any op does (#483)', () => {
  const g = cubicGlyph({ L: dip, B: flat });
  g.layers.L = { ...g.layers.L, paths: [...g.layers.L.paths, { ...g.layers.L.paths[0], id: 'p2', points: g.layers.L.paths[0].points.map((/** @type {any} */ q) => ({ ...q, id: q.id + 'b' })) }] };
  const r = extremesAll(g, { paths: ['p2'] });
  assert.ok(r.warnings.some((/** @type {any} */ w) => w.code === 'skippedMaster' && w.master === 'B'));
});

test('tidy removes duplicate and collinear nodes', () => {
  const L = apply(squareLayer(), 'insertNode', { segment: 's3' }).layer;
  const r = apply(L, 'tidyPaths', {});
  assert.equal(r.layer.paths[0].points.length, 4);
});

test('balanceHandles equalises tensions', async () => {
  const { tension } = await import('../src/measure/index.js');
  const L = apply(ovalLayer(), 'moveHandle', { id: 'h3', x: 460, y: 0 }).layer;
  const r = apply(L, 'balanceHandles', { segments: ['s5'] });
  const [a, b] = tension(r.layer, 's5');
  assert.ok(Math.abs(a - b) < 1e-6);
});

test('addPath, deletePath, transform, alignPoints', () => {
  const a = apply(squareLayer(), 'addPath', { points: [[200, 0], [300, 0], [300, 100]], closed: true });
  assert.equal(a.layer.paths.length, 2);
  const d = apply(a.layer, 'deletePath', { path: a.info.created[0] });
  assert.equal(d.layer.paths.length, 1);
  const t = apply(squareLayer(), 'transform', { matrix: [2, 0, 0, 2, 0, 0] });
  assert.equal(pt(t.layer, 'n4').x, 200);
  const al = apply(squareLayer(), 'alignPoints', { ids: ['n2', 'n4'], axis: 'y' });
  assert.equal(pt(al.layer, 'n2').y, 50);
});

test('pullOut turns a line into a curve with one pulled handle', () => {
  const r = apply(squareLayer(), 'addHandle', { id: 'n2', side: 'out', x: 30, y: -20 });
  const h = findPoint(r.layer, r.info.handle).point;
  assert.deepEqual([h.x, h.y], [30, -20]);
  assert.equal(r.layer.paths[0].points.length, 6);
});

test('connectEnds joins two open paths', () => {
  let L = apply(squareLayer(), 'addPath', { points: [[300, 0], [400, 0]], closed: false }).layer;
  L = apply(L, 'addPath', { points: [[400, 10], [500, 10]], closed: false }).layer;
  const [p2, p3] = L.paths.slice(1);
  const r = apply(L, 'connectEnds', { a: p2.points[1].id, b: p3.points[0].id });
  assert.equal(r.layer.paths.length, 2);
  assert.equal(r.layer.paths[1].points.length, 4);
});

test('convertPathsToComponent puts the paths in a new glyph and one identity placement in their place', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const font = createSampleFont();
  const r = registry.apply(font, { op: 'convertPathsToComponent', args: { glyph: 'o', paths: [font.glyphs.o.layers['m-light'].paths[1].id], name: '_counter.o' } });
  for (const m of font.masters) {
    assert.equal(r.font.glyphs.o.layers[m.id].paths.length, font.glyphs.o.layers[m.id].paths.length - 1);
    assert.deepEqual(r.font.glyphs.o.layers[m.id].components.map((c) => c.base), ['_counter.o']);
    assert.equal(r.font.glyphs['_counter.o'].layers[m.id].paths.length, 1);
  }
  assert.equal(font.glyphs['_counter.o'], undefined, 'the input font is not changed');
});

// ---------------------------------------------------------------- renamePoints (#65)

const rectPath = (pts, id = 'p1', prefix = 'n') => ({ id, closed: true, points: pts.map(([x, y], i) => ({ id: `${prefix}${i + 1}`, x, y, kind: 'node', nodeType: 'corner' })) });
const STEM65 = [[50, 0], [150, 0], [150, 500], [50, 500]];

test('#65: renamePoints refuses a map that is not one to one, a handle id for a node, an id in use, and a junction it would break', () => {
  const L = { glyph: 'x', masterId: 'm', width: 200, paths: [rectPath(STEM65), rectPath([[300, 0], [400, 0], [400, 100], [300, 100]], 'p2', 'k')] };
  L.paths[1].points.forEach((q, i) => { q.id = `n${10 + i}`; });
  const run = (map, layer = L) => registry.apply(structuredClone(layer), { op: 'renamePoints', args: { path: 'p1', map } });
  assert.throws(() => run({ n1: 'n2' }), /already used/);
  assert.throws(() => run({ n1: 'n3', n2: 'n3' }), /one to one/);
  assert.throws(() => run({ n1: 'h7' }), /is a node/);
  assert.deepEqual(run({ n1: 'nx3x6', n2: 'n1' }).layer.paths[0].points.map((q) => q.id).slice(0, 2), ['nx3x6', 'n1'], 'an id removeOverlap made is a valid name');
  assert.throws(() => run({ n10: 'n1' }), /not a point of p1/);
  const ok = run({ n1: 'n2', n2: 'n1' });
  assert.deepEqual(ok.layer.paths[0].points.map((q) => [q.id, q.x]), [['n2', 50], ['n1', 150], ['n3', 150], ['n4', 50]]);
  // A node target follows its node; an ending follows its segment; a junction on these segments refuses.
  const T = { ...L, treatments: [{ id: 't1', type: 'inkTrap', target: { node: 'n1' } }, { id: 't2', type: 'serif', target: { ending: 's2' } }] };
  const moved = run({ n1: 'n2', n2: 'n1' }, T);
  assert.deepEqual(moved.layer.treatments.map((t) => t.target), [{ node: 'n2' }, { ending: 's1' }]);
  assert.throws(() => run({ n1: 'n2', n2: 'n1' }, { ...L, treatments: [{ id: 't3', type: 'inkTrap', target: { junction: 'nx2x11' } }] }), /junction nx2x11/);
  assert.ok(moved.layer.seq >= 2);
});

test('an op that names a point or path the layer does not have is refused, and names it', () => {
  const calls = [
    ['moveNodes', { ids: ['n999'], dx: 7, dy: 0 }, /no point n999 on this layer/],
    ['moveNodes', { ids: ['n5', 'n999', 'n998'], dx: 7, dy: 0 }, /no point n999, n998 on this layer/],
    ['nudgeNodes', { ids: ['n5', 'n999'], dx: 10, dy: 0 }, /no point n999 on this layer/],
    ['transformPoints', { ids: ['n5', 'n999'], matrix: [1, 0, 0, 1, 10, 0] }, /no point n999 on this layer/],
    ['deleteNodes', { ids: ['n5', 'n999'] }, /no point n999 on this layer/],
    ['setNodeType', { ids: ['n5', 'n999'], type: 'corner' }, /no point n999 on this layer/],
    ['addExtremes', { paths: ['p1', 'p99'] }, /no path p99 on this layer/],
  ];
  for (const [op, args, message] of calls) {
    const L = ovalLayer();
    const before = JSON.stringify(L);
    assert.throws(() => apply(L, op, args), message, op);
    // The known ids in the same call did not move either: the layer handed in is untouched.
    assert.equal(JSON.stringify(L), before, op);
  }
});

test('offsetPaths with horizontal and vertical: stems and horizontals move by their own distance', () => {
  // A square from 0 to 100: horizontal 15 widens it by 15 a side and leaves its height alone.
  const wide = apply(squareLayer(), 'offsetPaths', { horizontal: 15, vertical: 0 });
  assert.deepEqual(wide.layer.paths[0].points.map((p) => [Math.round(p.x), Math.round(p.y)]), [[-15, 0], [115, 0], [115, 100], [-15, 100]]);
  assert.deepEqual([wide.info.horizontal, wide.info.vertical], [15, 0]);
  // vertical alone thins or thickens the horizontals; distance is the default for the axis not given.
  const tall = apply(squareLayer(), 'offsetPaths', { distance: 5, vertical: -10 }).layer;
  assert.deepEqual(tall.paths[0].points.map((p) => [Math.round(p.x), Math.round(p.y)]), [[-5, 10], [105, 10], [105, 90], [-5, 90]]);
  // The point count and ids stay, so masters stay compatible.
  assert.deepEqual(tall.paths[0].points.map((p) => p.id), squareLayer().paths[0].points.map((p) => p.id));
  assert.throws(() => apply(squareLayer(), 'offsetPaths', { horizontal: 10 }), /give distance, or both horizontal and vertical/);
});

test('known ids still work: a point named twice moves once, and deleteNodes takes a repeated id', () => {
  const L = ovalLayer();
  const x = pt(L, 'n5').x;
  assert.equal(pt(apply(L, 'moveNodes', { ids: ['n5', 'n5'], dx: 10, dy: 0 }).layer, 'n5').x, x + 10);
  assert.deepEqual(apply(L, 'deleteNodes', { ids: ['n5', 'n5'] }).info.removed, ['n5']);
  // No ids at all: the whole layer, as before.
  assert.equal(pt(apply(L, 'transformPoints', { matrix: [1, 0, 0, 1, 10, 0] }).layer, 'n5').x, x + 10);
});

test('transformPoints on the whole layer moves anchors and component offsets; with ids, only those points', () => {
  const L = squareLayer();
  L.anchors = [{ id: 'a1', name: 'top', x: 50, y: 100 }];
  L.components = [
    { id: 'c1', base: 'acute', transform: [1, 0, 0, 1, 40, 120] },
    { id: 'c2', base: 'grave', transform: [1, 0, 0, 1, 40, 120], bind: { mode: 'live', anchor: 'top' } },
    { id: 'c3', base: 'dot', transform: [0.9, 0, 0, 0.9, 40, 120], bind: { mode: 'live', anchor: 'top' } },
  ];
  const whole = apply(L, 'transformPoints', { matrix: [0.8, 0, 0, 1, 0, 0] }).layer;
  assert.deepEqual([whole.anchors[0].x, whole.anchors[0].y], [40, 100]);
  assert.deepEqual(whole.components[0].transform, [1, 0, 0, 1, 32, 120], 'offset scales, the component\'s own scale does not');
  assert.deepEqual(whole.components[1].transform, [1, 0, 0, 1, 40, 120], 'a moved placement that follows an anchor is left to it');
  assert.deepEqual(whole.components[2].transform, [0.9, 0, 0, 0.9, 32, 120], 'a scaled one, which the binder refuses, is moved here');
  // The translation is not added to offsets: the base glyph gets it in its own layer, so the composite would move twice.
  const lifted = apply(L, 'transformPoints', { matrix: [1, 0, 0, 0.9, 0, 5] }).layer;
  assert.deepEqual(lifted.components[0].transform, [1, 0, 0, 1, 40, 108]);
  assert.deepEqual([lifted.anchors[0].x, lifted.anchors[0].y], [50, 95]);
  const some = apply(L, 'transformPoints', { ids: [L.paths[0].points[0].id], matrix: [0.8, 0, 0, 1, 0, 0] }).layer;
  assert.equal(some.anchors[0].x, 50);
  assert.equal(some.components[0].transform[4], 40);
});

test('tidyPaths refuses a path the layer does not have', () => {
  assert.throws(() => apply(squareLayer(), 'tidyPaths', { paths: ['p99'] }), /no path p99 on this layer/);
});

test('offsetPaths moves nodes away from the ink with mitred corners, counters inward, and keeps the points', async () => {
  const { makeLayer } = await import('../src/core/model.js');
  const sq = apply(squareLayer(), 'offsetPaths', { distance: 10 }).layer;
  assert.deepEqual(sq.paths[0].points.map((p) => [Math.round(p.x), Math.round(p.y)]), [[-10, -10], [110, -10], [110, 110], [-10, 110]]);
  // A ring drawn the wrong way round still grows away from its ink: the outer path runs clockwise here.
  const ring = makeLayer('o', 'm1', 400, [
    { closed: true, points: [[0, 0], [0, 300], [300, 300], [300, 0]] },
    { closed: true, points: [[100, 100], [200, 100], [200, 200], [100, 200]] },
  ]);
  const out = apply(ring, 'offsetPaths', { distance: 10 }).layer;
  assert.deepEqual([out.paths[0].points[0].x, out.paths[0].points[0].y], [-10, -10]);
  assert.deepEqual([out.paths[1].points[0].x, out.paths[1].points[0].y], [110, 110], 'the counter shrinks');
  // Handles move with their node, and the point count and order do not change.
  const oval = ovalLayer();
  const before = oval.paths[0].points.map((p) => p.id);
  const thin = apply(oval, 'offsetPaths', { distance: -20 }).layer;
  assert.deepEqual(thin.paths[0].points.map((p) => p.id), before);
  assert.equal(pt(thin, 'n2').y, 20);
  assert.equal(thin.paths[0].points[1].y, 20, 'the handle after the bottom node moved up with it');
  assert.throws(() => apply(squareLayer(), 'offsetPaths', { distance: 5, paths: ['p9'] }), /no path p9/);
  // Quadratics: the inner off-curves of a qcurve run move too.
  const h = (id, x, y, kind = 'handle', ufoType) => ({ id, kind, x, y, ...(ufoType ? { ufoType } : {}) });
  const quad = makeLayer('q', 'm1', 400, []);
  quad.paths = [
    { id: 'p1', closed: true, points: [h('n1', 0, 100, 'node', 'qcurve'), h('h2', 0, 0), h('h3', 100, 0), h('h4', 200, 0), h('n5', 200, 100, 'node', 'qcurve'), h('h6', 200, 200), h('h7', 0, 200)] },
    { id: 'p2', closed: true, points: [h('s1', 300, 0), h('s2', 400, 0), h('s3', 400, 100), h('s4', 300, 100)] },
  ];
  const q = apply(quad, 'offsetPaths', { distance: 10 });
  const at = (pid, id) => q.layer.paths.find((p) => p.id === pid).points.find((p) => p.id === id);
  assert.ok(at('p1', 'h3').y < 0, `the middle off-curve h3 moved out of the ink, to y ${at('p1', 'h3').y}`);
  // A path of handles only has no direction the model can read (no on-curve node), so it is left alone and not listed.
  assert.deepEqual([at('p2', 's1').x, at('p2', 's1').y], [300, 0]);
  assert.deepEqual(q.info.moved, ['p1']);
});
