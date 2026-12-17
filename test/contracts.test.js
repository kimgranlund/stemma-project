// The prototype's operation contracts as property tests. Each of our operations with a
// `kb` link to a prototype operation concept (src/vocab/schemes/operation.json) runs on
// seeded random layers and on the sample font, with arguments that plant the operation's
// precondition, and every unconditional `preserved: true` invariant of the linked contract
// is checked by kind (test/support/contracts.js). Effects are checked too: the kinds named
// in `must` change in every case, so an operation that does nothing fails.
//
// READINGS says what a kind means in that contract, written from the clause's text. Real
// differences between our operation and the contract go in DEVIATIONS with a reason; an
// unlisted failure fails the test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../src/kernel/index.js';
import { schemes } from '../src/vocab/index.js';
import { segmentsOf, segmentCubic, makeLayer, clone } from '../src/core/model.js';
import { cubicExtrema } from '../src/core/geometry.js';
import { measureLayer } from '../src/measure/index.js';
import { tunni } from '../src/core/geometry.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { checkContract, classify, KINDS } from './support/contracts.js';
import { loadFixture } from './support/prototype.js';
import { randomLayer, rng, starSpec } from './support/random.js';

const contracts = new Map(loadFixture('operations').operations.map((o) => [o.id, o.contract]));
const opConcepts = schemes.find((s) => s.id === 'operation').concepts;

// ------------------------------------------------------------------ layers

const SEEDS = Array.from({ length: 24 }, (_, i) => i + 1);
const font = createSampleFont();
const sampleLayers = Object.values(font.glyphs).flatMap((g) => Object.values(g.layers)).filter((l) => l.paths.length);
const layers = () => [...SEEDS.map(randomLayer), ...sampleLayers];

const nodesOf = (layer, pred = () => true) => layer.paths.flatMap((path) => path.points.map((p, i) => ({ path, p, i })).filter((x) => x.p.kind === 'node' && pred(x)));
const handlesOf = (layer) => layer.paths.flatMap((path) => path.points.filter((p) => p.kind === 'handle'));
const cubicSegs = (layer) => layer.paths.flatMap((path) => segmentsOf(path).filter((s) => s.type === 'cubic').map((seg) => ({ path, seg, c: segmentCubic(path, seg) })));
const lineSegs = (layer) => layer.paths.flatMap((path) => segmentsOf(path).filter((s) => s.type === 'line').map((seg) => ({ path, seg })));
const neighbours = (path, i) => segmentsOf(path).filter((s) => s.start === i || s.end === i);

/** A layer with a node planted in the middle of a straight line, and a duplicate node. */
function withRedundantNodes(seed) {
  const layer = randomLayer(seed);
  const lines = lineSegs(layer);
  if (!lines.length) return null;
  const { path, seg } = lines[0];
  const a = path.points[seg.start], b = path.points[seg.end];
  const mid = { id: `n${900 + seed}`, kind: 'node', nodeType: 'corner', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  path.points.splice(seg.end === 0 ? path.points.length : seg.end, 0, mid);
  return layer;
}

/** Two overlapping squares, the second drawn as its own path. */
function overlapping(seed) {
  const r = rng(seed);
  const s = r.int(150, 250), dx = r.int(60, 120), dy = r.int(-60, 60);
  const sq = (x, y) => ({ closed: true, points: [[x, y], [x + s, y], [x + s, y + s], [x, y + s]] });
  return makeLayer('x', 'm1', 1000, [sq(100, 100), sq(100 + dx, 100 + dy)]);
}

/** An open path: a random star with its closing segment removed. */
function openLayer(seed) {
  const layer = randomLayer(seed);
  layer.paths = [layer.paths[0]];
  layer.paths[0].closed = false;
  // An open path ends on a node: drop trailing handles of the old closing segment.
  while (layer.paths[0].points.at(-1).kind === 'handle') layer.paths[0].points.pop();
  return layer;
}

// ------------------------------------------------------------------ the table

const S = (n) => SEEDS.slice(0, n);

/**
 * op: our operation; kb: the prototype concept whose contract is checked; cases(layer, r)
 * returns argument sets (an empty list when the precondition is not met); from: layers to
 * use (default: random layers and the sample font); must: effect kinds that change in
 * every case; readings / include / effectReadings: see test/support/contracts.js.
 */
/** Layers with a top anchor, for the anchor operations that need one. */
const withAnchor = () => layers().map((l) => { const c = clone(l); c.anchors = [{ id: 'a900', name: 'top', x: 250, y: 700 }]; return c; });

const TABLE = [
  // Anchors are not outline: the anchor rows check that the outline is untouched; the anchor itself is tested in test/anchors.test.js.
  { op: 'addAnchor', kb: 'operation:add-anchor', must: [], cases: (l, r) => [{ name: 'top', x: r.int(0, 500), y: r.int(500, 800) }] },
  { op: 'moveAnchor', kb: 'operation:move-anchor', must: [], from: withAnchor, cases: (l, r) => [{ id: 'a900', dx: r.int(-40, 40), dy: r.int(-40, 40) }] },
  { op: 'setAnchor', kb: 'operation:move-anchor', must: [], from: withAnchor, cases: (l, r) => [{ id: 'a900', x: r.int(0, 500), y: r.int(500, 800) }] },
  { op: 'renameAnchor', kb: 'operation:rename-anchor', must: [], from: withAnchor, cases: () => [{ id: 'a900', name: 'top_1' }] },
  {
    op: 'moveNodes', kb: 'operation:move-points', must: ['point-positions', 'shape'],
    cases: (l, r) => { const ns = nodesOf(l); return [{ ids: [r.pick(ns).p.id, r.pick(ns).p.id], dx: r.int(5, 40), dy: -r.int(5, 40) }]; },
  },
  {
    op: 'nudgeNodes', kb: 'operation:move-points', must: ['point-positions', 'shape'],
    cases: (l, r) => [{ ids: [r.pick(nodesOf(l)).p.id], dx: r.pick([1, 10, 100]), dy: 0 }],
  },
  {
    op: 'moveHandle', kb: 'operation:move-points', must: ['point-positions', 'shape'],
    cases: (l, r) => { const hs = handlesOf(l); return hs.length ? [{ id: r.pick(hs).id, dx: r.int(5, 30), dy: r.int(5, 30) }] : []; },
  },
  {
    op: 'transformPoints', kb: 'operation:transform-points', must: ['point-positions', 'shape'],
    cases: (l, r) => {
      const ids = l.paths[0].points.map((p) => p.id);
      const a = (r() - 0.5) * 0.6, s = 0.8 + r() * 0.4;
      return [{ ids, matrix: [s * Math.cos(a), s * Math.sin(a), -s * Math.sin(a), s * Math.cos(a), r.int(-50, 50), r.int(-50, 50)] }];
    },
  },
  {
    op: 'transformPoints', kb: 'operation:move-points', must: ['point-positions', 'shape'],
    cases: (l, r) => [{ ids: l.paths[0].points.map((p) => p.id), matrix: [1, 0, 0, 1, r.int(1, 50), r.int(1, 50)] }],
  },
  {
    op: 'insertNode', kb: 'operation:insert-point', must: ['point-count'],
    cases: (l, r) => {
      const segs = l.paths.flatMap((path) => segmentsOf(path));
      return [{ segment: r.pick(segs).id, at: { t: 0.2 + r() * 0.6 } }, { segment: r.pick(segs).id, at: { arc: 0.5 } }];
    },
  },
  {
    op: 'insertNodeAtExtremum', kb: 'operation:insert-point', must: ['point-count'],
    cases: (l) => cubicSegs(l).filter(({ c }) => cubicExtrema(c, 'x').length + cubicExtrema(c, 'y').length > 0).slice(0, 2).map(({ seg }) => ({ segment: seg.id, axis: 'any' })),
  },
  {
    op: 'addExtremes', kb: 'operation:insert-point', must: ['point-count'],
    // "the shape" is kept to half a unit, as far as rounding on commit moves it: a split piece's handles are shortened to stay
    // in their triangle once rounded only where the piece moves no further (#339, 16 December 2026).
    readings: { shape: { tolerance: 0.5 } },
    cases: (l) => l.paths.filter((path) => segmentsOf(path).some((s) => s.type === 'cubic' && cubicExtrema(segmentCubic(path, s), 'x').length + cubicExtrema(segmentCubic(path, s), 'y').length)).map((p) => ({ paths: [p.id] })),
  },
  {
    // Nothing in simplify-contour is preserved unconditionally; the effect is checked.
    op: 'deleteNodes', kb: 'operation:simplify-contour', must: ['point-count'],
    cases: (l, r) => { const ns = nodesOf(l, ({ path }) => nodesOf({ paths: [path] }).length > 4); return ns.length ? [{ ids: [r.pick(ns).p.id] }] : []; },
  },
  {
    op: 'setNodeType', kb: 'operation:set-point-smoothness', must: ['geometric-continuity'],
    // A corner between two curves, so making it smooth changes the join.
    cases: (l, r) => {
      const m = measureLayer(l).nodes;
      const ns = nodesOf(l, ({ path, p, i }) => m.get(p.id)?.isCorner && neighbours(path, i).every((s) => s.type === 'cubic'));
      return ns.length ? [{ ids: [r.pick(ns).p.id], type: 'smooth' }] : [];
    },
  },
  {
    op: 'setNodeType', kb: 'operation:make-join-curvature-continuous', must: ['geometric-continuity'],
    include: { 'at a curve-to-curve join': true }, // the cases below are such joins
    cases: (l, r) => {
      const m = measureLayer(l).nodes;
      const ns = nodesOf(l, ({ path, p, i }) => m.get(p.id)?.isCorner && neighbours(path, i).every((s) => s.type === 'cubic'));
      return ns.length ? [{ ids: [r.pick(ns).p.id], type: 'g2' }] : [];
    },
  },
  {
    op: 'alignPoints', kb: 'operation:align-points', must: ['point-positions'],
    include: { 'points outside the selection': true }, readings: { 'point-positions': { points: 'unselected' } },
    cases: (l, r) => {
      const axis = r.pick(['x', 'y']), ns = nodesOf(l), a = r.pick(ns);
      const others = ns.filter((x) => Math.abs(x.p[axis] - a.p[axis]) > 1);
      return others.length ? [{ ids: [a.p.id, r.pick(others).p.id], axis }] : [];
    },
  },
  {
    op: 'balanceHandles', kb: 'operation:balance-handles', must: ['point-positions'],
    readings: { 'point-positions': { points: 'nodes' } },
    cases: (l) => {
      const ok = cubicSegs(l).filter(({ c }) => { const t = tunni(c); return t && Math.abs(t.t1 - t.t2) > 0.05; });
      return ok.length ? [{ segments: ok.slice(0, 3).map(({ seg }) => seg.id) }] : [];
    },
  },
  {
    op: 'splitPath', kb: 'operation:cut-contour', must: ['point-count'],
    cases: (l, r) => [{ segment: r.pick(segmentsOf(l.paths[0])).id, at: { t: 0.5 } }],
  },
  {
    op: 'openPathAtNode', kb: 'operation:cut-contour', must: ['point-count'],
    cases: (l, r) => [{ id: r.pick(nodesOf({ paths: [l.paths[0]] })).p.id }],
  },
  {
    op: 'closePath', kb: 'operation:close-contour', must: ['segment-types'], from: () => S(12).map(openLayer),
    // "the positions of all other points": the joined ends may merge, every other point stays.
    include: { 'for all points other than the joined ends': true }, readings: { 'point-positions': { points: 'all' } },
    cases: (l) => [{ path: l.paths[0].id }],
  },
  {
    op: 'setStartNode', kb: 'operation:set-start-point', must: ['start-point'],
    cases: (l, r) => [{ id: r.pick(nodesOf({ paths: [l.paths[0]] }).slice(1)).p.id }],
  },
  {
    // Every contour keeps its points and direction; only their stored order changes (layers with two or more paths).
    op: 'setPathOrder', kb: 'operation:reorder-contours', must: ['contour-order'],
    from: () => layers().filter((l) => l.paths.length >= 2),
    cases: (l) => [{ order: [...l.paths].reverse().map((p) => p.id) }],
  },
  {
    op: 'reversePath', kb: 'operation:reverse-contour-direction', must: ['direction', 'point-order'],
    // Reversing keeps each segment's type but walks them in the other order.
    readings: { 'segment-types': { segments: 'multiset' } },
    cases: (l) => l.paths.map((p) => ({ path: p.id })),
  },
  {
    op: 'tidyPaths', kb: 'operation:remove-redundant-points', must: ['point-count'], from: () => SEEDS.map(withRedundantNodes).filter(Boolean),
    include: { 'the count can only fall': true }, readings: { 'point-count': { countMay: 'fall' } },
    cases: () => [{}],
  },
  {
    op: 'addPath', kb: 'operation:draw-contour', must: ['contour-count', 'point-count'],
    readings: { 'point-positions': { points: 'existing' } },
    cases: (l, r) => [{ points: starSpec(r, { cx: 200, cy: 200, r0: 40, r1: 80 }).points, closed: true }],
  },
  {
    op: 'addRectangle', kb: 'operation:draw-contour', must: ['contour-count', 'point-count'],
    readings: { 'point-positions': { points: 'existing' } },
    cases: (l, r) => [{ x: r.int(0, 300), y: r.int(0, 300), width: r.int(20, 200), height: r.int(20, 400) }],
  },
  {
    op: 'addEllipse', kb: 'operation:draw-contour', must: ['contour-count', 'point-count'],
    readings: { 'point-positions': { points: 'existing' } },
    cases: (l, r) => [{ cx: r.int(100, 400), cy: r.int(100, 400), rx: r.int(20, 200), ry: r.int(20, 200), squareness: 0.3 + r() * 0.7 }],
  },
  {
    // boolean-operation preserves nothing unconditionally; the effect is checked.
    op: 'removeOverlap', kb: 'operation:boolean-operation', must: ['contour-count'], from: () => S(12).map(overlapping),
    cases: () => [{}],
  },
  {
    op: 'setSidebearings', kb: 'operation:set-sidebearing', must: ['sidebearings', 'point-positions'],
    // "the shape" is kept as drawn: setting the left sidebearing slides the outline sideways.
    readings: { shape: { modulo: 'x-translation' } },
    cases: (l, r) => [{ left: r.int(10, 120), right: r.int(10, 120) }, { left: r.int(10, 120) }],
  },
];

/** Real differences between our operation and the linked contract. Empty: none found. */
const DEVIATIONS = {};

/**
 * Links the table cannot test yet, with the reason. The checkers read paths only, so a
 * contract about components needs the font to resolve them.
 */
const UNTESTED = {
  'addComponent operation:add-component': 'its invariants (own contours, base glyph) are not checkable, and its shape effect needs components resolved against the font',
  'decomposeComponents operation:decompose-component': 'its shape invariant compares a component before with paths after, which needs components resolved against the font',
};

// ------------------------------------------------------------------ the segment-types reading

// segment-types compares per path in order; for a reversed path the reading compares the
// types as a multiset. Wrapped here so the shared checker stays strict by default.
const strictSegTypes = KINDS['segment-types'];
KINDS['segment-types'] = (b, a, ctx) => {
  if (ctx.reading?.segments !== 'multiset') return strictSegTypes(b, a, ctx);
  for (const pb of b.paths) {
    const pa = a.paths.find((p) => p.id === pb.id);
    if (!pa) continue;
    const types = (path) => segmentsOf(path).map((s) => s.type).sort().join(',');
    if (types(pa) !== types(pb)) return `${pb.id} segment types ${types(pb)} -> ${types(pa)}`;
  }
  return null;
};

// ------------------------------------------------------------------ tests

test('every kind in the prototype contracts is checkable or listed as not checkable', () => {
  for (const [id, c] of contracts) {
    if (!c) continue;
    for (const clause of [...(c.invariants ?? []), ...(c.effect ?? [])]) for (const k of clause.kinds ?? []) assert.doesNotThrow(() => classify(k), `${id}: ${k}`);
  }
});

test('every registered operation with an operation kb link is in the table', () => {
  for (const c of opConcepts) {
    if (c.status === 'planned') continue;
    for (const k of c.kb ?? []) {
      if (!k.startsWith('operation:') || !contracts.get(k)) continue;
      assert.ok(TABLE.some((row) => row.op === c.id && row.kb === k) || UNTESTED[`${c.id} ${k}`], `${c.id} -> ${k} has no row`);
    }
  }
});

test('the table only links operations the vocabulary links', () => {
  for (const row of TABLE) assert.ok(opConcepts.find((c) => c.id === row.op)?.kb?.includes(row.kb), `${row.op} does not link ${row.kb}`);
});

for (const row of TABLE) {
  test(`${row.op} keeps the contract of ${row.kb}`, (t) => {
    const contract = contracts.get(row.kb);
    const fn = (layer, args) => registry.apply(layer, { op: row.op, args });
    const ins = row.from ? row.from() : layers();
    let ran = 0;
    const checked = new Set(), skipped = new Set();
    ins.forEach((layer, k) => {
      const r = rng(1000 + k);
      for (const args of row.cases(clone(layer), r)) {
        const before = clone(layer);
        const { layer: after } = fn(before, args);
        const res = checkContract(contract, before, after, { args, readings: row.readings, include: row.include, effectReadings: row.effectReadings });
        res.checked.forEach((x) => checked.add(x));
        res.skipped.forEach((x) => skipped.add(`${x.kind} (${x.why})`));
        const problems = res.problems.filter((p) => !DEVIATIONS[`${row.op} ${row.kb} ${p.split(' ')[0]}`]);
        assert.deepEqual(problems, [], `${row.op} ${JSON.stringify(args)} on layer ${k}`);
        for (const kind of row.must) assert.ok(res.effects[kind] ?? KINDS[kind](before, after, { args }) !== null, `${row.op} ${JSON.stringify(args)} on layer ${k}: no ${kind} change`);
        ran++;
      }
    });
    assert.ok(ran >= 5, `${row.op}: only ${ran} cases met the precondition`);
    t.diagnostic(`${ran} cases; checked ${[...checked].join(', ') || 'no invariants'}; skipped ${[...skipped].join(', ') || 'none'}`);
  });
}

test('negative control: an operation that drops a point breaks move-points', () => {
  const contract = contracts.get('operation:move-points');
  const before = randomLayer(3);
  const after = clone(before);
  after.paths[0].points.splice(1, 1);
  for (const p of after.paths[0].points) p.x += 5;
  const res = checkContract(contract, before, after, { args: { ids: [] } });
  assert.ok(res.problems.some((p) => p.startsWith('point-count')), res.problems.join('\n'));
});

test('negative control: a reversal that moves a point breaks reverse-contour-direction', () => {
  const contract = contracts.get('operation:reverse-contour-direction');
  const before = randomLayer(4);
  const { layer: after } = registry.apply(before, { op: 'reversePath', args: { path: before.paths[0].id } });
  after.paths[0].points[2].y += 3;
  const res = checkContract(contract, before, after, { readings: { 'segment-types': { segments: 'multiset' } } });
  assert.ok(res.problems.some((p) => p.startsWith('point-positions')), res.problems.join('\n'));
  assert.ok(res.problems.some((p) => p.startsWith('shape')), res.problems.join('\n'));
});
