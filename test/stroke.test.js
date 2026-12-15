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
function arc(r, a0, a1, cx = 400, cy = 400) {
  const A = (a0 * Math.PI) / 180, B = (a1 * Math.PI) / 180, k = (4 / 3) * Math.tan((B - A) / 4);
  const p0 = [cx + r * Math.cos(A), cy + r * Math.sin(A)], p3 = [cx + r * Math.cos(B), cy + r * Math.sin(B)];
  return [p0, [p0[0] - k * r * Math.sin(A), p0[1] + k * r * Math.cos(A), 'o'], [p3[0] + k * r * Math.sin(B), p3[1] - k * r * Math.cos(B), 'o'], p3];
}

/** Check codes on a glyph drawn from one stroke in the sample font, after addExtremes and rounding on commit. */
async function strokeFindings(args, { extremes = true } = {}) {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args }, ...(extremes ? [{ op: 'addExtremes', glyph: 'g', args: {} }] : [])], { why: 'One stroke' });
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
  const pts = paths[0].points, n = pts.length;
  // The side nodes over the plumb start (y 400) and under the level end (x 400): each handle beside them runs plumb or level.
  const nodes = pts.map((p, i) => ({ p, i })).filter(({ p }) => p[2] !== 'o' && (Math.abs(p[1] - 400) < 1e-6 || Math.abs(p[0] - 400) < 1e-6));
  assert.equal(nodes.length, 4);
  for (const { p, i } of nodes) {
    const axis = Math.abs(p[1] - 400) < 1e-6 ? 0 : 1;
    for (const h of [pts[(i - 1 + n) % n], pts[(i + 1) % n]].filter((q) => q[2] === 'o')) assert.ok(Math.abs(h[axis] - p[axis]) < 1e-6, `handle ${h} beside node ${p} turns off the axis`);
  }
  const toLayer = (q) => ({ paths: [{ id: 'p1', closed: true, points: q.map(([x, y, t], i) => ({ id: `n${i}`, x, y, kind: t === 'o' ? 'offcurve' : 'curve', smooth: t === 'smooth' })) }] });
  assert.deepEqual(checkExtremes(toLayer(pts)), []);
});

test('stroke: a smooth node between two curves whose widths change at different rates stays smooth on both sides', () => {
  const a = arc(300, 20, 70), b = arc(300, 70, 120);
  const sk = [a[0], a[1], a[2], [...a[3].slice(0, 2), 'smooth'], b[1], b[2], b[3]];
  const { paths } = expandStroke({ points: sk }, { widths: [40, 140, 160] });
  const pts = paths[0].points, n = pts.length, mid = a[3];
  const near = pts.map((p, i) => ({ p, i })).filter(({ p }) => p[2] !== 'o' && Math.abs(Math.hypot(p[0] - mid[0], p[1] - mid[1]) - 70) < 0.5);
  assert.equal(near.length, 2, 'one node each side, half of 140 from the skeleton node');
  for (const { p, i } of near) {
    const h0 = pts[(i - 1 + n) % n], h1 = pts[(i + 1) % n];
    const u = [p[0] - h0[0], p[1] - h0[1]], v = [h1[0] - p[0], h1[1] - p[1]];
    const sin = (u[0] * v[1] - u[1] * v[0]) / (Math.hypot(...u) * Math.hypot(...v));
    assert.ok(Math.abs(sin) < 1e-6 && u[0] * v[0] + u[1] * v[1] > 0, `kink of ${Math.asin(sin)} rad at ${p}`);
  }
});

test('stroke: a curve beside a plumb stem keeps its extreme on the node, though the width changes', async () => {
  const sk = [[550, 100], [550, 400, 'smooth'], ...arc(150, 0, 90).slice(1)];
  for (const widths of [[40, 90, 90], [90, 40, 40], [40, 90, 40]]) assert.deepEqual(await strokeFindings({ points: sk, widths }, { extremes: false }), [], `widths ${widths}`);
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
  // A folded curve smoothly into a wide one: the wide one's inner side keeps its own tangent and stays inside the stroke.
  for (const [R2, w] of [[200, 100], [200, 90], [300, 120]]) {
    const end = arc(40, 20, 110)[3], u = [Math.cos((110 * Math.PI) / 180), Math.sin((110 * Math.PI) / 180)];
    const big = arc(R2, 110, 150, end[0] - R2 * u[0], end[1] - R2 * u[1]);
    const sk = [...arc(40, 20, 110).slice(0, 3), [end[0], end[1], 'smooth'], ...big.slice(1)];
    const { paths } = expandStroke({ points: sk }, { widths: [w, w, w] });
    const polys = paths.map((p) => flat(p.points)), segs = [sk.slice(0, 4), sk.slice(3)].map((q) => q.map(([x, y]) => ({ x, y })));
    const along = segs.flatMap((c) => Array.from({ length: 401 }, (_, k) => at(c, k / 400)));
    let spill = 0;
    for (let x = 100.5; x < 700; x += 3) for (let y = 100.5; y < 700; y += 3) {
      const best = Math.min(...along.map((p) => Math.hypot(p.x - x, p.y - y)));
      if (best > w / 2 + 2 && polys.reduce((t, p) => t + wind(p, x, y), 0) !== 0) spill++;
    }
    assert.deepEqual({ R2, w, spill }, { R2, w, spill: 0 });
  }
});

test('stroke: handlesInTriangle cuts a handle short of the crossing, keeps it there once rounded, and counts what the floor kept', async () => {
  const { handlesInTriangle } = await import('../src/core/geometry.js');
  const crosses = (p0, a, d0, p3, b, d1) => {
    const h0 = [Math.round(p0.x + a * d0.x) - Math.round(p0.x), Math.round(p0.y + a * d0.y) - Math.round(p0.y)];
    const h1 = [Math.round(p3.x + b * d1.x) - Math.round(p3.x), Math.round(p3.y + b * d1.y) - Math.round(p3.y)];
    // Handle lines from the rounded nodes cross at s along h0 and u along h1; inside the triangle both are at least 1.
    const ex = Math.round(p3.x) - Math.round(p0.x), ey = Math.round(p3.y) - Math.round(p0.y), det = h0[0] * -h1[1] + h1[0] * h0[1];
    return { s: (ex * -h1[1] + h1[0] * ey) / det, u: (h0[0] * ey - h0[1] * ex) / det };
  };
  // A long, flat triangle (found by search): rounding the cut handles' tips would turn the second one's line past the crossing.
  const p0 = { x: 0.1, y: 0.1 }, p3 = { x: 55.1, y: 1.4 }, r0d = (4.4 * Math.PI) / 180, r1d = (2.9 * Math.PI) / 180;
  const d0 = { x: Math.cos(r0d), y: Math.sin(r0d) }, d1 = { x: -Math.cos(r1d), y: Math.sin(r1d) };
  const raw = handlesInTriangle(p0, d0, 300, p3, d1, 300, { grid: 0 }), r0 = crosses(p0, raw.a, d0, p3, raw.b, d1);
  assert.equal(raw.clamped, 2);
  assert.ok(r0.u < 1, 'without the grid test, rounding carries the second handle past');
  const cut = handlesInTriangle(p0, d0, 300, p3, d1, 300), r = crosses(p0, cut.a, d0, p3, cut.b, d1);
  assert.ok(r.s >= 1 && r.u >= 1, `rounded, the handles cross at ${r.s}, ${r.u} of their length`);
  assert.ok(cut.b < raw.b && cut.a === raw.a && cut.short === 0);
  // A triangle too small for the margin: the floor keeps 1.5 units, and says so.
  const tiny = handlesInTriangle({ x: 0, y: 0 }, { x: 1, y: 0 }, 5, { x: 2, y: 1 }, { x: 0, y: -1 }, 5, { grid: 0 });
  assert.deepEqual([tiny.a, tiny.b, tiny.short], [1.5, 1.5, 2]);
  // An S-curve has no triangle and is left alone.
  assert.deepEqual(handlesInTriangle({ x: 0, y: 0 }, { x: 1, y: 0 }, 40, { x: 100, y: 50 }, { x: -1, y: 0 }, 40), { a: 40, b: 40, clamped: 0, short: 0 });
});
