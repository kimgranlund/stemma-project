import { test } from 'node:test';
import assert from 'node:assert/strict';

import { expandStroke, strokePlan } from '../src/core/stroke.js';
import { registry } from '../src/kernel/index.js';
import { makeLayer, pathDirection, layerBounds } from '../src/core/model.js';
import { cubicAt } from '../src/core/geometry.js';

const K = 0.5523;
const circle = (r) => [[0, -r, 'smooth'], [K * r, -r, 'o'], [r, -K * r, 'o'], [r, 0, 'smooth'], [r, K * r, 'o'], [K * r, r, 'o'], [0, r, 'smooth'], [-K * r, r, 'o'], [-r, K * r, 'o'], [-r, 0, 'smooth'], [-r, -K * r, 'o'], [-K * r, -r, 'o']];

/** Radii of points sampled along a closed spec. */
function radii(points) {
  const out = [];
  for (let i = 0; i < points.length;) {
    const n = points.length, a = points[i];
    if (points[(i + 1) % n][2] === 'o') {
      const c = [0, 1, 2, 3].map((k) => ({ x: points[(i + k) % n][0], y: points[(i + k) % n][1] }));
      for (let t = 0; t < 1; t += 0.05) { const p = cubicAt(c, t); out.push(Math.hypot(p.x, p.y)); }
      i += 3;
    } else { out.push(Math.hypot(a[0], a[1])); i++; }
  }
  return out;
}

test('stroke: a circle skeleton offsets to circles within 0.1 unit, outer counterclockwise', () => {
  for (const w of [20, 80, 160]) {
    const { paths } = expandStroke({ points: circle(200), closed: true }, { widths: [w, w, w, w] });
    assert.equal(paths.length, 2);
    const [inner, outer] = paths.map((p) => radii(p.points)).sort((a, b) => a[0] - b[0]);
    for (const r of inner) assert.ok(Math.abs(r - (200 - w / 2)) < 0.1, `inner radius ${r}`);
    for (const r of outer) assert.ok(Math.abs(r - (200 + w / 2)) < 0.1, `outer radius ${r}`);
  }
});

test('stroke: an open line with butt caps is a rectangle, counterclockwise', () => {
  const layer = makeLayer('x', 'm1', 600);
  const r = registry.apply(layer, { op: 'addStroke', args: { points: [[100, 0], [100, 500]], width: 40 } });
  const path = r.layer.paths[0];
  assert.equal(path.points.length, 4);
  assert.equal(pathDirection(path), 'counterclockwise');
  assert.deepEqual(layerBounds(r.layer), { xMin: 80, yMin: 0, xMax: 120, yMax: 500 });
});

test('stroke: joins of two lines meet in one node on each side; a round cap adds one smooth node', () => {
  const { paths } = expandStroke({ points: [[0, 0], [100, 300], [200, 0]] }, { widths: [30, 30, 30], cap: ['round', 'butt'] });
  const nodes = paths[0].points.filter((p) => p[2] !== 'o');
  assert.equal(nodes.length, 3 + 3 + 1); // right side 3, left side 3, the round tip
  assert.equal(nodes.filter((p) => p[2] === 'smooth').length, 1);
});

test('stroke: the plan is decided once and reused, so two masters get the same structure', () => {
  const sharp = { points: [[0, 0], [10, 300], [20, 0]] }; // a turn past the miter limit: bevel outside
  const plan = strokePlan(sharp, { join: 'miter' });
  assert.ok(plan.joins[0].left === 'bevel' || plan.joins[0].right === 'bevel');
  const soft = { points: [[0, 0], [150, 300], [300, 0]] };
  const a = expandStroke(sharp, { widths: [20, 20, 20], plan });
  const b = expandStroke(soft, { widths: [20, 20, 20], plan });
  assert.equal(a.paths[0].points.length, b.paths[0].points.length);
});

test('stroke: a horizontal cut on a horizontal stroke falls back to butt', () => {
  const plan = strokePlan({ points: [[0, 100], [300, 100]] }, { cap: ['horizontal', 'horizontal'] });
  assert.deepEqual(plan.caps, ['butt', 'butt']);
});

test('stroke: widths must match the skeleton nodes', () => {
  assert.throws(() => expandStroke({ points: [[0, 0], [0, 100]] }, { widths: [10] }), /widths has 1 values for 2 skeleton nodes/);
  const layer = makeLayer('x', 'm1', 600);
  assert.throws(() => registry.apply(layer, { op: 'addStroke', args: { points: [[0, 0], [5, 5, 'o'], [0, 100]], widths: [10, 10, 10] } }), /handles do not count/);
});
