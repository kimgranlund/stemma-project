import { test } from 'node:test';
import assert from 'node:assert/strict';

import { expandStroke, strokePlan } from '../src/core/stroke.js';
import { registry } from '../src/kernel/index.js';
import { makeLayer, pathDirection, layerBounds } from '../src/core/model.js';
import { cubicAt } from '../src/core/geometry.js';
import { checkExtremes } from '../src/core/checks.js';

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

test('stroke: joins of two lines meet in one node on each side; a round cap has a node at each of its extremes', () => {
  const { paths } = expandStroke({ points: [[0, 0], [100, 300], [200, 0]] }, { widths: [30, 30, 30], cap: ['round', 'butt'] });
  const nodes = paths[0].points.filter((p) => p[2] !== 'o');
  assert.equal(nodes.length, 3 + 3 + 2); // right side 3, left side 3, the slanted round cap's lowest and leftmost points
  assert.equal(nodes.filter((p) => p[2] === 'smooth').length, 2);
  const smooth = nodes.filter((p) => p[2] === 'smooth');
  assert.ok(smooth.some(([x, y]) => Math.abs(y + 15) < 1e-3 && Math.abs(x) < 1e-3), 'the lowest point, under the end node');
  assert.ok(smooth.some(([x, y]) => Math.abs(x + 15) < 1e-3 && Math.abs(y) < 1e-3), 'the leftmost point, beside it');
});

test('stroke: a round cap on a slanted end has no extremum inside a curve, and an upright end keeps one tip node', () => {
  const slanted = expandStroke({ points: [[0, 0], [100, 75]] }, { widths: [40, 40], cap: ['round', 'round'] });
  const toLayer = (pts) => ({ paths: [{ id: 'p1', closed: true, points: pts.map(([x, y, t], i) => ({ id: `n${i}`, x, y, kind: t === 'o' ? 'offcurve' : 'curve', smooth: t === 'smooth' })) }] });
  assert.deepEqual(checkExtremes(toLayer(slanted.paths[0].points)), []);
  assert.equal(slanted.paths[0].points.filter((p) => p[2] === 'smooth').length, 4);
  const upright = expandStroke({ points: [[0, 0], [0, 100]] }, { widths: [40, 40], cap: ['round', 'round'] });
  assert.deepEqual(upright.plan.capTurns, [[90], [90]]);
  // A plan from before capTurns puts one node at the tip, as it did.
  const old = expandStroke({ points: [[0, 0], [100, 75]] }, { widths: [40, 40], plan: { joins: [], caps: ['round', 'round'] } });
  assert.equal(old.paths[0].points.filter((p) => p[2] === 'smooth').length, 2);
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

test('stroke: rounding on commit keeps a round cap level at its lowest point, off the grid', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'slant' } }, { op: 'addStroke', glyph: 'slant', args: { points: [[833.9, 1798.9], [874.8, 1717.1]], width: 71.2, cap: 'round' } }], { why: 'A slanted stroke with round ends' });
  const found = checkGlyph(s.font.glyphs.slant).filter((w) => w.code === 'missingExtremum' || w.code === 'zeroHandle');
  assert.deepEqual(found, []);
});

/** An open arc of radius r around (400, 400) from angle a0 to a1 in degrees, one cubic. */
function arc(r, a0, a1) {
  const A = (a0 * Math.PI) / 180, B = (a1 * Math.PI) / 180, k = (4 / 3) * Math.tan((B - A) / 4);
  const p0 = [400 + r * Math.cos(A), 400 + r * Math.sin(A)], p3 = [400 + r * Math.cos(B), 400 + r * Math.sin(B)];
  return [p0, [p0[0] - k * r * Math.sin(A), p0[1] + k * r * Math.cos(A), 'o'], [p3[0] + k * r * Math.sin(B), p3[1] - k * r * Math.cos(B), 'o'], p3];
}

/** Check codes on a glyph drawn from one stroke in the sample font, after addExtremes and rounding on commit. */
async function strokeFindings(args) {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args }, { op: 'addExtremes', glyph: 'g', args: {} }], { why: 'One stroke' });
  return checkGlyph(s.font.glyphs.g).map((w) => w.code);
}

test('stroke: a tight curve whose width changes keeps every handle in its triangle (#339)', async () => {
  // Widths 30 to 120 round a radius of 80: with the skeleton's end tangents, both handles on the outer side reached past their crossing.
  assert.deepEqual(await strokeFindings({ points: arc(80, 10, 100), widths: [30, 120] }), []);
  assert.deepEqual(await strokeFindings({ points: arc(300, 20, 110), widths: [40, 160] }), []);
});

test('stroke: a side whose width changes leaves its nodes along the exact offset tangent', () => {
  const sk = arc(300, 20, 110), widths = [40, 160];
  const { paths } = expandStroke({ points: sk }, { widths, cap: ['butt', 'butt'] });
  const c = sk.map(([x, y]) => ({ x, y }));
  /** The exact left offset at t, half-width linear from 20 to 80. */
  const offset = (t) => {
    const p = cubicAt(c, t), e = 1e-6, q = cubicAt(c, Math.min(1, t + e)), r = cubicAt(c, Math.max(0, t - e));
    const d = Math.hypot(q.x - r.x, q.y - r.y), h = 20 + 60 * t;
    return { x: p.x - ((q.y - r.y) / d) * h, y: p.y + ((q.x - r.x) / d) * h };
  };
  const a = offset(0), b = offset(1e-4), want = Math.atan2(b.y - a.y, b.x - a.x);
  const pts = paths[0].points, i = pts.findIndex(([x, y]) => Math.hypot(x - a.x, y - a.y) < 1e-3);
  assert.ok(i >= 0, 'the left side starts on the exact offset');
  const n = pts.length, prev = pts[(i - 1 + n) % n], next = pts[(i + 1) % n];
  const h = prev[2] === 'o' ? prev : next;
  // The handle's line, either way along it, against the offset's tangent.
  const turn = Math.abs(Math.atan2(h[1] - a.y, h[0] - a.x) - want) % Math.PI, diff = Math.min(turn, Math.PI - turn);
  assert.ok(diff < 1e-3, `handle off the offset tangent by ${diff} rad`);
});

test('stroke: a level or plumb skeleton tangent stays so on both sides, though the width changes, so the extremes stay on nodes', () => {
  const { paths } = expandStroke({ points: arc(300, 0, 90) }, { widths: [40, 160] });
  const toLayer = (pts) => ({ paths: [{ id: 'p1', closed: true, points: pts.map(([x, y, t], i) => ({ id: `n${i}`, x, y, kind: t === 'o' ? 'offcurve' : 'curve', smooth: t === 'smooth' })) }] });
  assert.deepEqual(checkExtremes(toLayer(paths[0].points)), []);
});

test('stroke: a curve tighter than half its width folds on the inside without a hole, and its handles stay off their nodes', async () => {
  const { cubicAt: at } = await import('../src/core/geometry.js');
  const flat = (pts) => {
    const out = [];
    for (let i = 0; i < pts.length;) {
      const n = pts.length;
      if (pts[(i + 1) % n][2] === 'o') { const q = [0, 1, 2, 3].map((k) => ({ x: pts[(i + k) % n][0], y: pts[(i + k) % n][1] })); for (let t = 0; t < 1; t += 0.02) { const p = at(q, t); out.push([p.x, p.y]); } i += 3; } else { out.push(pts[i]); i++; }
    }
    return out;
  };
  const wind = (poly, x, y) => poly.reduce((w, [ax, ay], i) => {
    const [bx, by] = poly[(i + 1) % poly.length], side = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
    return ay <= y ? (by > y && side > 0 ? w + 1 : w) : (by <= y && side < 0 ? w - 1 : w);
  }, 0);
  for (const r of [30, 40, 60]) {
    const sk = arc(r, 20, 110), w = 100;
    const { paths } = expandStroke({ points: sk }, { widths: [w, w] });
    const polys = paths.map((p) => flat(p.points)), c = sk.map(([x, y]) => ({ x, y }));
    const along = Array.from({ length: 501 }, (_, k) => at(c, k / 500));
    let holes = 0, spill = 0;
    // Off the arc's centre by half a unit: both butt caps' lines run through it, so it is on the outline.
    for (let x = 250.5; x < 550; x += 3) for (let y = 250.5; y < 550; y += 3) {
      let best = Infinity, bi = 0;
      along.forEach((p, k) => { const d = Math.hypot(p.x - x, p.y - y); if (d < best) { best = d; bi = k; } });
      if (bi < 3 || bi > along.length - 4) continue; // beside a butt cap, the swept disc is not the stroke
      const ink = polys.reduce((s, p) => s + wind(p, x, y), 0) !== 0;
      if (best < w / 2 - 2 && !ink) holes++;
      if (best > w / 2 + 2 && ink) spill++;
    }
    assert.deepEqual({ r, holes, spill }, { r, holes: 0, spill: 0 });
    assert.deepEqual((await strokeFindings({ points: sk, width: w })).filter((code) => code === 'zeroHandle'), [], `radius ${r}`);
  }
});
