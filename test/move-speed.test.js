import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '../src/kernel/index.js';
import { runOnGlyph } from '../src/core/compose.js';
import { makeLayer, clone } from '../src/core/model.js';
import { nodeSides, nodeSidesTable } from '../src/ops/util.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { signedTurn, sub } from '../src/core/geometry.js';
import { ovalLayer, squareLayer } from './helpers.js';

// A closed contour of n smooth nodes, each with two short handles (the browser smoke test's bench glyph).
function ringLayer(n = 500) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, r = 300 + 40 * Math.sin(i * 0.7);
    const x = 400 + r * Math.cos(a), y = 300 + r * Math.sin(a);
    const tx = -Math.sin(a) * 4, ty = Math.cos(a) * 4;
    pts.push([x - tx, y - ty, 'o'], [x, y, 'smooth'], [x + tx, y + ty, 'o']);
  }
  pts.push(pts.shift());
  return makeLayer('ring', 'm1', 800, [{ closed: true, points: pts }]);
}

const sideShape = (s) => s && { seg: s.seg.id, handle: s.handle, line: s.line };

test('nodeSidesTable gives the same sides as nodeSides for every node', () => {
  const layers = [ovalLayer(), squareLayer(), ringLayer(50)];
  for (const g of Object.values(createSampleFont().glyphs)) layers.push(...Object.values(g.layers));
  let nodes = 0;
  for (const layer of layers) for (const path of layer.paths) {
    const table = nodeSidesTable(path);
    path.points.forEach((p, i) => {
      if (p.kind !== 'node') { assert.equal(table[i], undefined); return; }
      const want = nodeSides(path, i);
      assert.deepEqual({ in: sideShape(table[i].in), out: sideShape(table[i].out) }, { in: sideShape(want.in), out: sideShape(want.out) }, `${layer.glyph} ${p.id}`);
      nodes++;
    });
  }
  assert.ok(nodes > 50);
});

test('moveNodes on 20 of 500 nodes keeps smooth nodes smooth and stays far inside the frame budget', () => {
  const layer = ringLayer(500);
  const glyph = { name: 'ring', layers: { m1: layer, m2: clone(layer) } };
  const P = layer.paths[0].points;
  const ids = P.filter((p) => p.kind === 'node').slice(0, 20).map((p) => p.id);
  const r = runOnGlyph(registry, glyph, 'm1', { op: 'moveNodes', args: { ids, dx: 12, dy: -7 } });
  const Q = r.glyph.layers.m1.paths[0].points;
  Q.forEach((q, i) => {
    const moves = ids.includes(q.id) || ids.includes(Q[(i + 1) % Q.length].id) || ids.includes(Q[(i - 1 + Q.length) % Q.length].id);
    const dx = moves ? 12 : 0, dy = moves ? -7 : 0;
    assert.ok(Math.abs(q.x - P[i].x - dx) < 1e-9 && Math.abs(q.y - P[i].y - dy) < 1e-9, `${q.id} moved by (${q.x - P[i].x}, ${q.y - P[i].y})`);
    if (q.kind === 'node') assert.ok(Math.abs(signedTurn(sub(q, Q[i - 1] ?? Q.at(-1)), sub(Q[(i + 1) % Q.length], q))) < 1e-6, `${q.id} stays smooth`);
  });
  assert.equal(r.glyph.layers.m2, glyph.layers.m2, 'the other master is untouched');
  assert.equal(P[1].x, layer.paths[0].points[1].x, 'the input layer is not mutated');

  // Timing: the op ran in 23 ms before it was made linear; it now takes well under 1 ms.
  // The bound is loose so a slow CI machine does not fail it, but a quadratic pass would.
  const times = [];
  for (let i = 0; i < 40; i++) {
    const t0 = performance.now();
    runOnGlyph(registry, glyph, 'm1', { op: 'moveNodes', args: { ids, dx: i, dy: 0 } });
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const median = times[times.length >> 1];
  assert.ok(median < 4, `moveNodes median ${median.toFixed(2)} ms on a 500-node layer`);
});

test('clone deep-copies model data and falls back to structuredClone for anything else', () => {
  const layer = ovalLayer();
  layer.lib = { 'com.stemma.tags': { n2: ['bowl'] }, data: new Float64Array([1, 2]) };
  const c = clone(layer);
  assert.deepEqual(c, layer);
  c.paths[0].points[0].x = -1;
  c.lib['com.stemma.tags'].n2.push('x');
  c.lib.data[0] = 9;
  assert.equal(layer.paths[0].points[0].x, 300);
  assert.deepEqual(layer.lib['com.stemma.tags'].n2, ['bowl']);
  assert.equal(layer.lib.data[0], 1);
  assert.ok(c.lib.data instanceof Float64Array);
});
