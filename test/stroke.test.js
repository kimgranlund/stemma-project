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

/**
 * How far a point is from one side's exact offset of skeleton segment k (half-width linear along it): the gap between its
 * distance to the segment and the half-width at the segment's nearest point.
 */
function onOffset(points, widths, k, [x, y]) {
  const nodes = [], segs = [];
  let pend = [];
  for (const [px, py, t] of points) {
    if (t === 'o') { pend.push({ x: px, y: py }); continue; }
    const q = { x: px, y: py };
    if (nodes.length) { const p0 = nodes[nodes.length - 1]; segs.push(pend.length === 2 ? [p0, pend[0], pend[1], q] : [p0, { x: p0.x + (q.x - p0.x) / 3, y: p0.y + (q.y - p0.y) / 3 }, { x: p0.x + (2 * (q.x - p0.x)) / 3, y: p0.y + (2 * (q.y - p0.y)) / 3 }, q]); }
    nodes.push(q); pend = [];
  }
  let best = Infinity;
  for (let i = 0; i <= 20000; i++) {
    const t = i / 20000, b = cubicAt(segs[k], t), h = (widths[k] + (widths[k + 1] - widths[k]) * t) / 2;
    best = Math.min(best, Math.abs(Math.hypot(b.x - x, b.y - y) - h));
  }
  return best;
}

/**
 * How far an open stroke's outline strays from the region its skeleton sweeps (the normals c(t) ± h(t)·n(t), and a disc at
 * each node), on a one-unit grid: ink outside that region by its distance to it, paper inside it by its distance to the
 * outline's own edges. The largest of either, in units.
 */
function sweptError(points, widths, paths) {
  const bez = (c, t) => { const u = 1 - t; return [0, 1].map((k) => u * u * u * c[0][k] + 3 * u * u * t * c[1][k] + 3 * u * t * t * c[2][k] + t * t * t * c[3][k]); };
  const dbez = (c, t) => { const u = 1 - t; return [0, 1].map((k) => 3 * u * u * (c[1][k] - c[0][k]) + 6 * u * t * (c[2][k] - c[1][k]) + 3 * t * t * (c[3][k] - c[2][k])); };
  const nodes = [], normals = [];
  let pend = [];
  for (const p of points) {
    if (p[2] === 'o') { pend.push(p); continue; }
    if (nodes.length) {
      const a = nodes[nodes.length - 1], i = nodes.length - 1;
      const c = pend.length === 2 ? [a, pend[0], pend[1], p] : [a, [a[0] + (p[0] - a[0]) / 3, a[1] + (p[1] - a[1]) / 3], [a[0] + (2 * (p[0] - a[0])) / 3, a[1] + (2 * (p[1] - a[1])) / 3], p];
      for (let k = 0; k <= 400; k++) {
        const t = k / 400, o = bez(c, t), d = dbez(c, t), l = Math.hypot(d[0], d[1]) || 1, h = (widths[i] + (widths[i + 1] - widths[i]) * t) / 2;
        normals.push([[o[0] + (d[1] / l) * h, o[1] - (d[0] / l) * h], [o[0] - (d[1] / l) * h, o[1] + (d[0] / l) * h]]);
      }
    }
    nodes.push(p); pend = [];
  }
  const edges = [];
  for (const { points: P } of paths) {
    const poly = [], n = P.length;
    let j = P.findIndex((q) => q[2] !== 'o');
    for (let c = 0; c < n;) {
      if (P[(j + 1) % n][2] === 'o') { const cb = [0, 1, 2, 3].map((k) => P[(j + k) % n]); for (let s = 0; s < 24; s++) poly.push(bez(cb, s / 24)); j += 3; c += 3; } else { poly.push(P[j % n]); j++; c++; }
    }
    poly.forEach((a, i) => edges.push([a, poly[(i + 1) % poly.length]]));
  }
  const dseg = (p, a, b) => { const vx = b[0] - a[0], vy = b[1] - a[1], l = vx * vx + vy * vy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l)) : 0; return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy); };
  // The distance to the swept region: exact where it is 0.75 or more, else 0.75 (a grid cell's reach). Normals and node discs
  // are bucketed by 4-unit cells, so a point near none of them is answered at once.
  const near = new Map(), key = (i, j) => `${i},${j}`;
  const put = (x0, y0, x1, y1, item) => { for (let i = Math.floor((x0 - 1) / 4); i <= Math.floor((x1 + 1) / 4); i++) for (let j = Math.floor((y0 - 1) / 4); j <= Math.floor((y1 + 1) / 4); j++) { if (!near.has(key(i, j))) near.set(key(i, j), []); near.get(key(i, j)).push(item); } };
  normals.forEach(([a, b]) => put(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), (p) => dseg(p, a, b)));
  nodes.forEach((q, i) => { const r = widths[i] / 2; put(q[0] - r, q[1] - r, q[0] + r, q[1] + r, (p) => Math.max(0, Math.hypot(p[0] - q[0], p[1] - q[1]) - r)); });
  const all = [...near.values()].flat();
  const toTruth = (p, exact) => {
    const list = near.get(key(Math.floor(p[0] / 4), Math.floor(p[1] / 4)));
    let d = Infinity;
    for (const f of list ?? []) if ((d = Math.min(d, f(p))) < 0.75) return 0.75;
    if (exact) for (const f of all) d = Math.min(d, f(p));
    return Math.max(d, 0.75);
  };
  const xs = [...edges.map((e) => e[0][0]), ...normals.flat().map((q) => q[0])], ys = [...edges.map((e) => e[0][1]), ...normals.flat().map((q) => q[1])];
  let worst = 0;
  for (let y = Math.floor(Math.min(...ys)) + 0.37; y < Math.max(...ys); y++) {
    for (let x = Math.floor(Math.min(...xs)) + 0.41; x < Math.max(...xs); x++) {
      let w = 0;
      for (const [a, b] of edges) if ((a[1] <= y) !== (b[1] <= y) && a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) > x) w += b[1] > a[1] ? 1 : -1;
      const d = toTruth([x, y], w !== 0);
      if (w !== 0 && d > 0.75) worst = Math.max(worst, d);
      else if (w === 0 && d === 0.75) worst = Math.max(worst, Math.min(...edges.map(([a, b]) => dseg([x, y], a, b))));
    }
  }
  return worst;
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

/** The largest distance between an outline and the exact offset of its skeleton's cubics, half-width linear along each. */
function offsetError(pieces, outline) {
  const flatOut = [];
  for (let i = 0; i < outline.length;) {
    const n = outline.length;
    if (outline[(i + 1) % n][2] === 'o') { const q = [0, 1, 2, 3].map((k) => ({ x: outline[(i + k) % n][0], y: outline[(i + k) % n][1] })); for (let t = 0; t < 1; t += 0.02) { const p = cubicAt(q, t); flatOut.push([p.x, p.y]); } i += 3; } else { flatOut.push(outline[i]); i++; }
  }
  const side = (sg) => pieces.flatMap(({ c, w0, w1 }) => Array.from({ length: 101 }, (_, k) => {
    const t = k / 100, P = cubicAt(c, t), e = 1e-5, a = cubicAt(c, Math.min(1, t + e)), b = cubicAt(c, Math.max(0, t - e));
    const L = Math.hypot(a.x - b.x, a.y - b.y), h = (w0 + (w1 - w0) * t) / 2;
    return [P.x - (sg * h * (a.y - b.y)) / L, P.y + (sg * h * (a.x - b.x)) / L];
  }));
  const ref = [...side(-1), ...side(1).reverse()];
  const dseg = (p, a, b) => { const vx = b[0] - a[0], vy = b[1] - a[1], L = vx * vx + vy * vy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L)) : 0; return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy); };
  const dpoly = (p, poly) => poly.reduce((m, q, i) => Math.min(m, dseg(p, q, poly[(i + 1) % poly.length])), Infinity);
  return Math.max(...flatOut.map((q) => dpoly(q, ref)), ...ref.map((q) => dpoly(q, flatOut)));
}

/** Two arcs joined smoothly at angle mid: the first of radius r1, the second of radius r2, turning the same way. */
function twoArcs(r1, a0, mid, r2, a1) {
  const a = arc(r1, a0, mid), p = a[3], A = (mid * Math.PI) / 180, b = arc(r2, mid, a1, p[0] - r2 * Math.cos(A), p[1] - r2 * Math.sin(A));
  return { a, b, sk: [a[0], a[1], a[2], [p[0], p[1], 'smooth'], b[1], b[2], b[3]] };
}

test('stroke: a slanted smooth node stays smooth where the offset barely turns, and follows the offset where it turns more', () => {
  const kink = (pts, i) => {
    const n = pts.length, p = pts[i], h0 = pts[(i - 1 + n) % n], h1 = pts[(i + 1) % n];
    const u = [p[0] - h0[0], p[1] - h0[1]], v = [h1[0] - p[0], h1[1] - p[1]];
    return Math.asin((u[0] * v[1] - u[1] * v[0]) / (Math.hypot(...u) * Math.hypot(...v)));
  };
  // Widths 40, 60, 90 along two equal arcs: the own tangents differ by under 3 degrees, and the node is smooth on both sides.
  const gentle = twoArcs(300, 20, 70, 300, 120), mid = gentle.a[3];
  const { paths } = expandStroke({ points: gentle.sk }, { widths: [40, 60, 90] });
  const pts = paths[0].points, near = pts.map((p, i) => ({ p, i })).filter(({ p }) => p[2] !== 'o' && Math.abs(Math.hypot(p[0] - mid[0], p[1] - mid[1]) - 30) < 0.5);
  assert.equal(near.length, 2, 'one node each side, half of 60 from the skeleton node');
  for (const { i } of near) assert.ok(Math.abs(kink(pts, i)) < 1e-6, `kink of ${kink(pts, i)} rad`);
  // Where the width turns sharply at the node, each curve keeps the offset's own tangent: within a unit of the exact offset.
  const cases = [[twoArcs(300, 20, 70, 150, 110), [50, 80, 50]], [twoArcs(200, 20, 70, 100, 110), [40, 100, 50]], [twoArcs(250, 10, 50, 120, 80), [50, 100, 40]], [twoArcs(211, 65, 140, 82, 165), [38, 93, 46]]];
  for (const [{ a, b, sk }, ws] of cases) {
    const out = expandStroke({ points: sk }, { widths: ws }).paths[0].points;
    const err = offsetError([{ c: a.map(([x, y]) => ({ x, y })), w0: ws[0], w1: ws[1] }, { c: b.map(([x, y]) => ({ x, y })), w0: ws[1], w1: ws[2] }], out);
    assert.ok(err < 1, `${ws}: ${err.toFixed(2)} units off the exact offset`);
  }
});

test('stroke: a curve beside a slanted stem whose width changes stays on the exact offset', () => {
  const c = arc(200, 45, 110), A = (45 * Math.PI) / 180, p = c[0], back = [p[0] + 150 * Math.sin(A), p[1] - 150 * Math.cos(A)];
  const sk = [back, [p[0], p[1], 'smooth'], ...c.slice(1)];
  for (const ws of [[30, 90, 90], [30, 90, 30]]) {
    const out = expandStroke({ points: sk }, { widths: ws }).paths[0].points;
    const line = [0, 1, 2, 3].map((k) => ({ x: back[0] + ((p[0] - back[0]) * k) / 3, y: back[1] + ((p[1] - back[1]) * k) / 3 })); // even speed, as the width runs
    const err = offsetError([{ c: line, w0: ws[0], w1: ws[1] }, { c: c.map(([x, y]) => ({ x, y })), w0: ws[1], w1: ws[2] }], out);
    assert.ok(err < 1, `${ws}: ${err.toFixed(2)} units off the exact offset`);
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
  // A flat triangle where the grid test cuts the first handle down to the floor itself, where once rounded it holds (#339:
  // the cut used to stop a tenth above the floor, still past, and count it short).
  const f0 = { x: 0.7, y: 0.4 }, f3 = { x: 13.8, y: -0.6 }, g0 = (3.8 * Math.PI) / 180, g1 = (6.6 * Math.PI) / 180;
  const fa = { x: Math.cos(g0), y: Math.sin(g0) }, fb = { x: -Math.cos(g1), y: Math.sin(g1) };
  assert.equal(handlesInTriangle(f0, fa, 50, f3, fb, 50, { grid: 0 }).short, 0);
  const stop = handlesInTriangle(f0, fa, 50, f3, fb, 50), rs = crosses(f0, stop.a, fa, f3, stop.b, fb);
  assert.deepEqual([stop.a, stop.short], [1.5, 0]);
  assert.ok(rs.s >= 1 && rs.u >= 1, `rounded, the handles cross at ${rs.s}, ${rs.u} of their length`);
  // A triangle too small for the margin: the floor keeps 1.5 units, and says so.
  const s2 = Math.SQRT1_2, tiny = handlesInTriangle({ x: 0, y: 0 }, { x: s2, y: s2 }, 5, { x: 2, y: 0 }, { x: -s2, y: s2 }, 5, { grid: 0 });
  assert.deepEqual([tiny.a, tiny.b, tiny.short], [1.5, 1.5, 2]);
  // A level or plumb handle may go down to a unit: commit keeps it on its axis, so it cannot round onto its node (#339).
  const level = handlesInTriangle({ x: 0, y: 0 }, { x: 1, y: 0 }, 5, { x: 2, y: 1 }, { x: 0, y: -1 }, 5, { grid: 0 });
  assert.deepEqual([level.a, level.b, level.short], [1, 1, 1]); // the first fits a unit short of the crossing, 2 away; the second does not
  // The grid test rounds as commit does (roundLayer): a handle within a thousandth of level keeps its node's rounded y.
  // Here the node's y is 0.4999 and the handle's tip 0.5009, which rounded apart would tilt the handle a unit up and cut
  // the other handle from 3.54 to 2.58 (Fable's review of PR #462, note 2).
  const n0 = Math.hypot(1, 6.5e-5), g2 = Math.atan2(0.5218, 0.8531), lv = [{ x: 0, y: 0.4999 }, { x: 1 / n0, y: 6.5e-5 / n0 }, 15, { x: 20.35, y: 2.87 }, { x: -Math.cos(g2), y: -Math.sin(g2) }, 12];
  assert.equal(handlesInTriangle(...lv).b, handlesInTriangle(...lv, { grid: 0 }).b);
  // An S-curve has no triangle and is left alone.
  assert.deepEqual(handlesInTriangle({ x: 0, y: 0 }, { x: 1, y: 0 }, 40, { x: 100, y: 50 }, { x: -1, y: 0 }, 40), { a: 40, b: 40, clamped: 0, short: 0 });
});

test('stroke: handlesInTriangle keeps the tips in order along the chord where there is no triangle (#339)', async () => {
  const { handlesInTriangle } = await import('../src/core/geometry.js');
  const x = { x: 1, y: 0 }, back = { x: -1, y: 0 };
  // About parallel, tips crossed: the runaway handle is cut to what the other leaves, and the sane one keeps its length.
  const run = handlesInTriangle({ x: 0, y: 0 }, x, 100, { x: 10, y: 0.2 }, back, 4);
  assert.equal(run.b, 4);
  assert.ok(Math.abs(run.a - 5) < 0.01 && run.clamped === 1 && run.short === 0, `a ${run.a}`);
  // Both runaway: each gets half the room, short of the other tip by the margin.
  const both = handlesInTriangle({ x: 0, y: 0 }, { x: 0, y: 1 }, 75, { x: 2, y: 28 }, { x: 0, y: -1 }, 75);
  const k = 28 / Math.hypot(2, 28), room = Math.hypot(2, 28) - 1;
  assert.ok(Math.abs((both.a + both.b) * k - room) < 1e-9 && both.clamped === 2, `${both.a}, ${both.b}`);
  // Too short for any room: the floor keeps 1.5 units, and says so.
  assert.deepEqual(handlesInTriangle({ x: 0, y: 0 }, x, 5, { x: 2.4, y: 0 }, back, 5), { a: 1.5, b: 1.5, clamped: 2, short: 2 });
  // Guards (these hold on main too): a handle pointing back along the chord, as on a folded side, is left alone, and so are tips in order.
  assert.deepEqual(handlesInTriangle({ x: 0, y: 0 }, back, 30, { x: 10, y: 0.2 }, back, 30), { a: 30, b: 30, clamped: 0, short: 0 });
  assert.deepEqual(handlesInTriangle({ x: 0, y: 0 }, x, 3, { x: 10, y: 0.2 }, back, 3), { a: 3, b: 3, clamped: 0, short: 0 });
});

// Strokes the reader drew from the Ribbon and Dreams lettering pieces (scratch measurement, 2026-12-16): a short, almost
// plumb or level segment between a stem and a curve. On main their sides' handles crossed, and addExtremes split them
// into zero handles.
const RIBBON = { points: [[430.5, 3715.3], [430.5, 3468, 'smooth'], [430.5, 3454, 'o'], [430.6, 3440.3, 'o'], [430.6, 3426.9, 'smooth'], [430.6, 3371, 'o'], [428.5, 3319.1, 'o'], [406.7, 3264.4]], widths: [67.7, 67.7, 62.1, 38.7], cap: 'butt' };
const DREAMS = { points: [[1441.5, 1558.5], [1704.9, 1464.9, 'smooth'], [1741.8, 1445.4, 'o'], [1766.1, 1410.2, 'o'], [1799.4, 1410.2, 'smooth'], [1809.9, 1410.2, 'o'], [1821.3, 1413.7, 'o'], [1834.3, 1422.3]], width: 114.8, cap: 'butt' };

test('stroke: a short, almost straight segment between a stem and a curve has sides that run forward, so addExtremes leaves no zero handle (#339)', async () => {
  for (const st of [RIBBON, DREAMS]) assert.deepEqual(await strokeFindings(st), [], st === RIBBON ? 'Ribbon' : 'Dreams');
  for (const st of [RIBBON, DREAMS]) {
    const widths = st.widths ?? st.points.filter((p) => p[2] !== 'o').map(() => st.width);
    const pts = expandStroke(st, { widths, cap: ['butt', 'butt'] }).paths[0].points, n = pts.length;
    for (let i = 0; i < n; i++) {
      if (pts[i][2] === 'o' || pts[(i + 1) % n][2] !== 'o') continue;
      const [p0, p1, p2, p3] = [0, 1, 2, 3].map((k) => ({ x: pts[(i + k) % n][0], y: pts[(i + k) % n][1] }));
      const cx = p3.x - p0.x, cy = p3.y - p0.y, L2 = cx * cx + cy * cy;
      // Along its chord, sampled: no side turns back on itself (neither stroke folds anywhere).
      let last = -Infinity;
      for (let k = 0; k <= 100; k++) {
        const q = cubicAt([p0, p1, p2, p3], k / 100), u = ((q.x - p0.x) * cx + (q.y - p0.y) * cy) / L2;
        assert.ok(u >= last - 1e-9, `a side turns back along its chord at t ${k / 100}`);
        last = u;
      }
    }
  }
  // And the sides stay as near the exact offset (a line at even speed, then the two curves) as on main, 3.21 units at worst.
  const pc = (a, b, c, d) => [a, b, c, d].map(([x, y]) => ({ x, y }));
  const sk = RIBBON.points, line = [0, 1, 2, 3].map((k) => [sk[0][0], sk[0][1] + ((sk[1][1] - sk[0][1]) * k) / 3]);
  const out = expandStroke(RIBBON, { widths: RIBBON.widths, cap: ['butt', 'butt'] }).paths[0].points;
  const err = offsetError([{ c: pc(...line), w0: 67.7, w1: 67.7 }, { c: pc(sk[1], sk[2], sk[3], sk[4]), w0: 67.7, w1: 62.1 }, { c: pc(sk[4], sk[5], sk[6], sk[7]), w0: 62.1, w1: 38.7 }], out);
  assert.ok(err < 3.25, `${err.toFixed(2)} units off the exact offset`);
});

test('stroke: an S-curve whose tips overlap along the chord but which runs forward keeps the shape it had (#339, Fable review of #432)', () => {
  // A guard (main passes it). Found by Fable's sweep: cutting these whenever the tips overlapped moved the outline 14.93 and 6.42 units off the exact
  // offset, where main is 1.28 and 0.69 units off. They run forward along their chords, so they are left as they are.
  for (const [sk, w0, w1, main] of [[[[0, 0], [-198.8, -153.6, 'o'], [-29.9, -142.9, 'o'], [-107.4, -398.4]], 15, 15, 1.28], [[[0, 0], [176.9, 98.1, 'o'], [80.8, 122.3, 'o'], [235.5, 337]], 23.2, 20.9, 0.69]]) {
    const r = expandStroke({ points: sk }, { widths: [w0, w1], cap: ['butt', 'butt'] });
    const err = offsetError([{ c: sk.map(([x, y]) => ({ x, y })), w0, w1 }], r.paths[0].points);
    assert.ok(err < main + 0.05, `${err.toFixed(2)} units off the exact offset, main ${main}`);
  }
});

test('stroke: offset legs about parallel take the leg end, so the short segment\'s side handles are about a third of its span (#339)', () => {
  // Without the parallel test the legs met far off, and the tip cut alone left each handle near half the span.
  const pts = expandStroke(RIBBON, { widths: RIBBON.widths, cap: ['butt', 'butt'] }).paths[0].points, n = pts.length;
  let seen = 0;
  for (let i = 0; i < n; i++) {
    if (pts[i][2] === 'o' || pts[(i + 1) % n][2] !== 'o') continue;
    const [p0, p1, p2, p3] = [0, 1, 2, 3].map((k) => pts[(i + k) % n]), span = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
    if (span > 50) continue; // the short segment's two sides, 41 units each
    seen++;
    for (const [a, b] of [[p0, p1], [p3, p2]]) assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.4 * span, `handle ${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(1)} on a span of ${span.toFixed(1)}`);
  }
  assert.equal(seen, 2);
});

test('stroke: a smooth node whose offset turns is a corner on that side, decided once so every master has the same node types', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const { outlineQuality } = await import('../src/measure/quality.js');
  const typesAt = (pts, mid, d) => pts.filter((p) => p[2] !== 'o' && Math.abs(Math.hypot(p[0] - mid[0], p[1] - mid[1]) - d) < 0.5).map((p) => p[2]);
  // Gentle (own tangents under 3 degrees apart): smooth on both sides. Sharp: a corner on both sides.
  const gentle = twoArcs(300, 20, 70, 300, 120);
  assert.deepEqual(typesAt(expandStroke({ points: gentle.sk }, { widths: [40, 60, 90] }).paths[0].points, gentle.a[3], 30), ['smooth', 'smooth']);
  const sharp = twoArcs(200, 20, 70, 100, 110);
  assert.deepEqual(typesAt(expandStroke({ points: sharp.sk }, { widths: [40, 100, 50] }).paths[0].points, sharp.a[3], 50), ['corner', 'corner']);
  // 3.4 and 4 degrees apart (widths 40, 48, 90 on equal arcs): past the 3 degrees two curves may share, so corners.
  const four = expandStroke({ points: gentle.sk }, { widths: [40, 48, 90] });
  assert.deepEqual(typesAt(four.paths[0].points, gentle.a[3], 24), ['corner', 'corner']);
  // A curve beside a slanted stem shares no tangent: a corner where they differ.
  const c = arc(200, 45, 110), A = Math.PI / 4, p = c[0], back = [p[0] + 150 * Math.sin(A), p[1] - 150 * Math.cos(A)];
  const stem = [back, [p[0], p[1], 'smooth'], ...c.slice(1)];
  assert.deepEqual(typesAt(expandStroke({ points: stem }, { widths: [30, 90, 90] }).paths[0].points, p, 45), ['corner', 'corner']);
  assert.deepEqual(typesAt(expandStroke({ points: stem }, { widths: [90, 90, 90] }).paths[0].points, p, 45), ['smooth', 'smooth']);
  // Under 2 degrees apart is still a corner beside a line: only half a degree, what the quality row allows, stays smooth.
  assert.deepEqual(typesAt(expandStroke({ points: stem }, { widths: [80, 90, 90] }).paths[0].points, p, 45), ['corner', 'corner']);
  // About 0.4 degrees: within the quality row's half degree, but rounding could carry it past, so a corner too.
  assert.deepEqual(typesAt(expandStroke({ points: stem }, { widths: [88, 90, 90] }).paths[0].points, p, 45), ['corner', 'corner']);
  // Through addStroke, in a font whose masters differ in weight: the masters agree, and no smooth node kinks.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args: { points: sharp.sk, widths: [{ Light: 40, Bold: 60 }, { Light: 100, Bold: 160 }, { Light: 50, Bold: 70 }] } }], { why: 'Two arcs, thick in the middle' });
  assert.deepEqual(checkGlyph(s.font.glyphs.g).filter((w) => w.code === 'incompatible'), []);
  for (const layer of Object.values(s.font.glyphs.g.layers)) assert.deepEqual(outlineQuality(layer).rows.find((r) => r.check === 'smoothness').at, []);
});

test('stroke: a smooth node that kinks in one master only is a corner in every master, and each stays on its offset', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const { outlineQuality } = await import('../src/measure/quality.js');
  const { a, b, sk } = twoArcs(308, 23, 71, 92, 87);
  const c = arc(200, 45, 110), A = Math.PI / 4, p = c[0], back = [p[0] + 150 * Math.sin(A), p[1] - 150 * Math.cos(A)];
  const stem = [back, [p[0], p[1], 'smooth'], ...c.slice(1)];
  const line = [0, 1, 2, 3].map((k) => ({ x: back[0] + ((p[0] - back[0]) * k) / 3, y: back[1] + ((p[1] - back[1]) * k) / 3 }));
  const xy = (q) => q.map(([x, y]) => ({ x, y }));
  for (const [points, Bold, pieces] of [[sk, [124, 125, 56], (w) => [{ c: xy(a), w0: w[0], w1: w[1] }, { c: xy(b), w0: w[1], w1: w[2] }]], [stem, [30, 90, 90], (w) => [{ c: line, w0: w[0], w1: w[1] }, { c: xy(c), w0: w[1], w1: w[2] }]]]) {
    // Light, the master edited, is even; Bold has contrast.
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args: { points, widths: Bold.map((w) => ({ Light: 60, Bold: w })) } }], { why: 'Even in Light, contrasted in Bold' });
    const g = s.font.glyphs.g;
    assert.deepEqual(checkGlyph(g).filter((w) => w.code === 'incompatible'), []);
    for (const layer of Object.values(g.layers)) assert.deepEqual(outlineQuality(layer).rows.find((r) => r.check === 'smoothness').at, [], layer.masterId);
    const bold = Object.values(g.layers).find((l) => l.masterId === 'm-bold'), out = bold.paths[0].points.map((q) => [q.x, q.y, q.kind === 'handle' ? 'o' : 'corner']);
    const err = offsetError(pieces(Bold), out);
    assert.ok(err < 1.5, `Bold is ${err.toFixed(2)} units off its offset`);
  }
  // A plan made without widths (as stored before kinks were planned) has only merges: a merge that turns keeps each curve's own tangent.
  const ws = [124, 125, 56], old = expandStroke({ points: sk }, { widths: ws, plan: strokePlan({ points: sk }) });
  const err = offsetError([{ c: xy(a), w0: ws[0], w1: ws[1] }, { c: xy(b), w0: ws[1], w1: ws[2] }], old.paths[0].points);
  assert.ok(err < 1, `an old plan leaves the outline ${err.toFixed(2)} units off its offset`);
});

test('stroke: a skeleton that breaks in one master only is refused with the op and the master named', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.throws(
    () => s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args: { points: [[100, 0], [100, { Light: 300, Bold: 0 }], [200, 400]], width: 40 } }], { why: 'Two nodes meet in Bold' }),
    /addStroke: two skeleton nodes in a row are at the same place[\s\S]*\(in master Bold\)/,
  );
});

// #339, 16 December 2026: a node only where its handles survive the grid. A line or an arc a few degrees off level, with
// round caps: the cap's level or plumb node sat a few units from the side's end, and the arc between them had handles
// that rounded onto their nodes.
const capLine = (deg, ox, oy) => { const a = (deg * Math.PI) / 180; return [[100 + ox, 100 + oy], [100 + ox + 300 * Math.cos(a), 100 + oy + 300 * Math.sin(a)]]; };
const capArc = (deg, ox, oy) => arc(200, deg - 150, deg - 90, 400 + ox, 400 + oy); // ends travelling deg degrees off level
const OFFSETS = [[0, 0], [0.25, 0.4], [0.5, 0.15], [0.75, 0.7]];

/** Findings of each case, as 'width/angle/offset: codes', for the ones with any of `codes`. */
async function sweep(shape, widths, angles, codes, opts) {
  const bad = [];
  for (const w of widths) for (const d of angles) for (const [ox, oy] of OFFSETS) {
    const found = (await strokeFindings({ points: shape(d, ox, oy), width: w, cap: 'round' }, opts)).filter((c) => codes.includes(c));
    if (found.length) bad.push(`${w}/${d}/${ox}: ${found.join(' ')}`);
  }
  return bad;
}

test('stroke: a round cap a few degrees off level leaves no zero handle and no handle past its triangle, on a line or an arc (#339)', async () => {
  const near = [4, 5.8, 7.6, 9.4, 11.2, 13];
  // On main: 39 of the 48 line cases and 36 of the 48 arc cases had a zero handle.
  assert.deepEqual(await sweep(capLine, [12.9, 25.9], near, ['zeroHandle', 'handleTriangle', 'missingExtremum']), []);
  assert.deepEqual(await sweep(capArc, [12.9, 25.9], near, ['zeroHandle']), []);
  // addStroke's own outline, before addExtremes splits the arc's sides: no handle past its triangle (main: 9 of 48).
  assert.deepEqual(await sweep(capArc, [12.9, 25.9], near, ['handleTriangle'], { extremes: false }), []);
  // Past the threshold too: the rule is the handle's own length, (4/3)·tan(δ/4)·h under 1.5 units, not the bulge (Fable's
  // plan review: on main, width 12.9 still had zero handles at 24 to 28 degrees and handles past their triangle at 40 to 44).
  assert.deepEqual(await sweep(capLine, [12.9], [0.2, 1, 2, 3, 16, 20, 24, 26, 28, 32, 36, 40, 42, 44, 60, 80], ['zeroHandle', 'handleTriangle', 'missingExtremum']), []);
});

test('stroke: addExtremes keeps the arc\'s split pieces in their triangle once rounded, with round caps a few degrees off level (#339)', async () => {
  // On main, 4 of these 48 cases had a split piece whose handle rounded past its crossing (16 December 2026).
  assert.deepEqual(await sweep(capArc, [12.9, 25.9], [4, 5.8, 7.6, 9.4, 11.2, 13], ['handleTriangle']), []);
});

/** The largest distance between a one-segment stroke's outline and its exact envelope: both sides' offsets and, at each end, a half circle of the half-width there. */
function envelopeError(c, w0, w1, outline) {
  const flat = [];
  for (let i = 0; i < outline.length;) {
    const n = outline.length;
    if (outline[(i + 1) % n][2] === 'o') { const q = [0, 1, 2, 3].map((k) => ({ x: outline[(i + k) % n][0], y: outline[(i + k) % n][1] })); for (let t = 0; t < 1; t += 0.01) { const p = cubicAt(q, t); flat.push([p.x, p.y]); } i += 3; } else { flat.push(outline[i]); i++; }
  }
  const N = 400, side = (sg) => Array.from({ length: N + 1 }, (_, k) => {
    const t = k / N, P = cubicAt(c, t), e = 1e-6, a = cubicAt(c, Math.min(1, t + e)), b = cubicAt(c, Math.max(0, t - e));
    const L = Math.hypot(a.x - b.x, a.y - b.y), h = (w0 + (w1 - w0) * t) / 2;
    return [P.x - (sg * h * (a.y - b.y)) / L, P.y + (sg * h * (a.x - b.x)) / L];
  });
  const right = side(-1), leftSide = side(1);
  const half = (P, from, h) => { const a0 = Math.atan2(from[1] - P.y, from[0] - P.x); return Array.from({ length: 181 }, (_, k) => [P.x + h * Math.cos(a0 + (Math.PI * k) / 180), P.y + h * Math.sin(a0 + (Math.PI * k) / 180)]); };
  const ref = [...right, ...half(c[3], right[N], w1 / 2), ...leftSide.slice().reverse(), ...half(c[0], leftSide[0], w0 / 2)];
  const dseg = (p, a, b) => { const vx = b[0] - a[0], vy = b[1] - a[1], L = vx * vx + vy * vy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L)) : 0; return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy); };
  const dpoly = (p, poly) => poly.reduce((m, q, i) => Math.min(m, dseg(p, q, poly[(i + 1) % poly.length])), Infinity);
  return Math.max(...flat.map((q) => dpoly(q, ref)), ...ref.map((q) => dpoly(q, flat)));
}

test('stroke: an eased round cap stays within half a unit of the exact envelope, before rounding, in the master that eases and the one that does not (#339)', () => {
  const xy = (q) => q.map(([x, y]) => ({ x, y }));
  let worst = 0;
  for (const d of [1, 4, 7.6, 13, 20, 28, 36]) for (const shape of [capLine, capArc]) {
    const sk = shape(d, 0.25, 0.4), c = shape === capLine ? [0, 1, 2, 3].map((k) => ({ x: sk[0][0] + ((sk[1][0] - sk[0][0]) * k) / 3, y: sk[0][1] + ((sk[1][1] - sk[0][1]) * k) / 3 })) : xy(sk);
    // 12.9 eases (handles under 1.5 units); 160 does not, and must match the envelope as closely as on main.
    for (const w of [12.9, 160]) {
      const out = expandStroke({ points: sk }, { widths: [w, w], cap: ['round', 'round'] }).paths[0].points;
      const err = envelopeError(c, w, w, out);
      assert.ok(err < (w < 20 ? 0.5 : 0.05), `${shape === capLine ? 'line' : 'arc'} ${d} degrees, width ${w}: ${err.toFixed(3)} units off`);
      if (w < 20) worst = Math.max(worst, err);
    }
  }
  assert.ok(worst > 0.05, 'the sweep reaches the eased cases');
});

test('stroke: a cap eased in one master only gives every master the same points, and neither a zero handle (#339)', async () => {
  // Light, 12.9 wide, eases its caps; Bold, 160 wide, draws them as arcs. Easing moves where a side stops and adds no node.
  const codes = await strokeFindings({ points: capLine(7.6, 0.25, 0.4), widths: [{ Light: 12.9, Bold: 160 }, { Light: 12.9, Bold: 160 }], cap: 'round' });
  assert.deepEqual(codes, []);
  const a = expandStroke({ points: capLine(7.6, 0.25, 0.4) }, { widths: [12.9, 12.9], cap: ['round', 'round'] });
  const b = expandStroke({ points: capLine(7.6, 0.25, 0.4) }, { widths: [160, 160], cap: ['round', 'round'], plan: a.plan });
  assert.deepEqual(a.paths[0].points.map((p) => p[2]), b.paths[0].points.map((p) => p[2]));
  // A plan stored before (no free ends; a cap with one node where the old 3-degree gap left out the near one) still draws.
  const old = expandStroke({ points: capLine(2, 0, 0) }, { widths: [12.9, 12.9], plan: { joins: [], caps: ['round', 'round'], capTurns: [[92], [88]] } });
  assert.equal(old.paths[0].points.filter((p) => p[2] === 'smooth').length, 2);
});

// A level line into a quarter arc of radius 66.8, as Happy's stroke 41 (scratch measurement, 2026-12-16): half-widths of 0.9 to
// 1.5 times the radius fold the inner side, which ran a few units the wrong way and back where it kept the level tangent.
const foldStroke = (k, ox, oy, r = 66.8, K = 0.5523) => {
  const x0 = 500 + ox, y0 = 500 + oy;
  return { points: [[x0 - 150, y0], [x0, y0, 'smooth'], [x0 + K * r, y0, 'o'], [x0 + r, y0 - r + K * r, 'o'], [x0 + r, y0 - r, 'smooth'], [x0 + r, y0 - r - 200]], width: 2 * k * r, cap: 'round' };
};
const HAPPY41 = { points: [[2346.1, 1253.9], [2475.5, 1253.9, 'smooth'], [2515.7, 1253.9, 'o'], [2541.2, 1217.6, 'o'], [2541.2, 1177.4, 'smooth'], [2541.2, 1083.8, 'o'], [2518.6, 869, 'o'], [2392.5, 869], [2263.1, 900.3]], width: 139.2, cap: 'round' };

test('stroke: a curve that folds beside a level line takes a corner there, so addExtremes leaves no zero handle (#339)', async () => {
  const bad = [];
  // On main 5 of these 24 had a zero handle.
  for (const k of [0.9, 1, 1.1, 1.2, 1.35, 1.5]) for (const [ox, oy] of OFFSETS) {
    const found = await strokeFindings(foldStroke(k, ox, oy));
    if (found.length) bad.push(`${k}/${ox}: ${found.join(' ')}`);
  }
  assert.deepEqual(bad, []);
  assert.deepEqual(await strokeFindings(HAPPY41), []);
  // The choice is the plan's, made from every master: Bold folds and Light does not, and the masters stay compatible.
  const two = foldStroke(1.2, 0, 0), widths = two.points.filter((p) => p[2] !== 'o').map(() => ({ Light: 60, Bold: 160 }));
  assert.deepEqual(await strokeFindings({ points: two.points, widths, cap: 'round' }), []);
  const plan = strokePlan({ points: two.points }, { cap: ['round', 'round'], masters: [{ skeleton: { points: two.points }, widths: widths.map((w) => w.Light) }, { skeleton: { points: two.points }, widths: widths.map((w) => w.Bold) }] });
  assert.deepEqual(plan.free, { left: [], right: ['1:0', '1:1'] }); // both ends of the arc, beside the level line and the plumb one
  assert.deepEqual(plan.joins.map((j) => j.right), ['kink', 'kink']);
  // From Light alone (no fold) nothing is freed.
  assert.equal(strokePlan({ points: two.points }, { cap: ['round', 'round'], widths: widths.map((w) => w.Light) }).free, undefined);
});

// Strokes the reader drew from Create and Ribbon (scratch measurement, 2026-12-16): each left a handle past its triangle once rounded.
const CREATE16 = {points: [[1421.8, 2672.9], [1330.9, 2778.3, 'o'], [1223.8, 2890.1, 'o'], [1076.9, 2890.1, 'smooth'], [745.6, 2890.1], [693.1, 2982.2, 'smooth'], [660.9, 3035.1, 'o'], [584.8, 3088.8, 'o'], [520.7, 3088.8, 'smooth'], [415.4, 3088.8, 'o'], [284, 3006.9, 'o'], [284, 2887.6, 'smooth'], [284, 2801.4, 'o'], [333, 2706, 'o'], [414.2, 2669.5, 'smooth'], [487.2, 2636.7, 'o'], [582, 2656.1, 'o'], [640.7, 2588.3, 'smooth'], [698.9, 2521.3, 'o'], [765.3, 2307.7, 'o'], [875.7, 2307.7, 'smooth'], [988, 2307.7, 'o'], [1076.9, 2393.2, 'o'], [1076.9, 2508.9, 'smooth'], [1076.9, 2616.5, 'o'], [993.1, 2733.7, 'o'], [875.7, 2733.7], [743.9, 2699.9]], width: 85.3, cap: 'round'};
const RIBBON68 = {points: [[2713, 734.8], [2666.5, 851.6, 'o'], [2550.5, 936.8, 'o'], [2461.9, 1025.4, 'smooth'], [1929.9, 1557.4], [1726.7, 1760.6, 'smooth'], [1707.2, 1780.1, 'o'], [1675.3, 1826.9, 'o'], [1644.5, 1826.9, 'smooth'], [1606.9, 1826.9, 'o'], [1605.8, 1786.1, 'o'], [1605.8, 1756.5, 'smooth'], [1605.8, 1754.6, 'o'], [1605.8, 1752.7, 'o'], [1605.8, 1750.9, 'smooth'], [1604.8, 1494.6], [1604.8, 1102.8], [1542.9, 904.5], [1542.9, 862.9, 'o'], [1546.1, 820.3, 'o'], [1546.1, 778.3, 'smooth'], [1546.1, 711.8, 'o'], [1538.1, 646.7, 'o'], [1496.6, 589.4]], widths: [38.7, 67.7, 67.7, 67.7, 67.7, 67.7, 67.7, 67.7, 67.7, 67.7, 60.2, 48.4], cap: 'butt'};
const RIBBON60 = { points: [[455, 1891.8], [465.8, 1844.1, 'o'], [494.2, 1828.9, 'o'], [518.9, 1789.6], [541.9, 1726.3]], widths: [23.2, 48.4, 23.2], cap: 'butt' };

test('stroke: a joined node is placed before its handles are cut, and a handle at its floor lets the other be cut, so none leaves its triangle once rounded (#339)', async () => {
  // Create: a smooth node moved by a hundredth of a unit after the grid test rounded the other way. Ribbon: a level handle
  // at its floor of a unit was still past, and only cutting the slanted one turned its rounded line enough.
  for (const [name, st] of [['Create 16', CREATE16], ['Ribbon 60', RIBBON60], ['Ribbon 68', RIBBON68]]) {
    assert.deepEqual((await strokeFindings(st)).filter((c) => c === 'handleTriangle'), [], name);
  }
});

// Fable's review of PR #462, 16 December 2026: an arc whose end is a hundredth to a tenth of a degree off level. The
// eased side stopped about 31 units short on one side and 3 on the other, the node polygon then ran clockwise, and a
// thin Light master was reversed while its Bold was not.
test('stroke: a thin curved stroke whose end is a hundredth of a degree off level keeps its direction and its masters compatible (#339)', async () => {
  const bad = [];
  for (const d of [0.011, 0.03, 0.05, 0.1]) {
    for (const light of [6, 8, 10]) for (const bold of [30, 60]) {
      const found = await strokeFindings({ points: capArc(d, 0, 0), widths: [{ Light: light, Bold: bold }, { Light: light, Bold: bold }], cap: 'round' }, { extremes: false });
      if (found.length) bad.push(`${d}/${light}/${bold}: ${found.join(' ')}`);
    }
    // One master: no finding of addStroke's own but a missing extreme, and none once addExtremes has run (at width 4 the
    // eased cubic would have had an extremum a fiftieth in, which addExtremes split into a handle that rounded away).
    for (const w of [4, 6, 8, 10]) {
      const found = [...(await strokeFindings({ points: capArc(d, 0, 0), width: w, cap: 'round' }, { extremes: false })).filter((c) => c !== 'missingExtremum'), ...(await strokeFindings({ points: capArc(d, 0, 0), width: w, cap: 'round' }))];
      if (found.length) bad.push(`${d}/${w}: ${found.join(' ')}`);
    }
  }
  assert.deepEqual(bad, []);
  // A thin arc of nearly half a circle with an eased cap: its node polygon crosses itself and has the wrong sign, so an
  // open stroke is no longer turned by it (it is counterclockwise by construction).
  for (const [r, a0, sweep, widths, cap] of [[293.2, 334.2, -168.3, [3.22, 10.23], 'round'], [200.3, 247.5, -160.9, [6.32, 7.11], ['butt', 'round']]]) {
    const found = (await strokeFindings({ points: arc(r, a0, a0 + sweep), widths, cap }, { extremes: false })).filter((c) => c !== 'missingExtremum');
    assert.deepEqual(found, [], `radius ${r}`);
  }
  // Where a side stops short of the end cap (easeAt), it stops within a few units of its end on both sides.
  for (const w of [8, 12.9]) {
    const sk = capArc(0.011, 0, 0), end = { x: sk[3][0], y: sk[3][1] };
    const near = expandStroke({ points: sk }, { widths: [w, w], cap: ['round', 'round'] }).paths[0].points
      .filter((p) => p[2] === 'corner').map((p) => Math.hypot(p[0] - end.x, p[1] - end.y) - w / 2).filter((r) => r < 60);
    assert.ok(near.length && near.every((r) => r < 6), `width ${w}: corners ${near.map((r) => r.toFixed(1)).join(', ')} units in from the cap`);
  }
});

// A two-master fuzz (16 December 2026): a side that folds at a round cap, or that a fast-changing width tilts past the
// cap's extreme, has no eased cubic whose handles survive the grid. The plan leaves the cap's node there to the side's end.
test('stroke: a cap node so near a side that easing cannot keep its handles is left out, in every master (#339)', async () => {
  // Bold folds its end (half-width 124.5 on a radius of 101) 0.59 degrees from the cap's level node.
  const fold = { points: [[315.31, 346.42], [333.92, 316.87, 'o'], [366.53, 299.08, 'o'], [401.46, 299.44]], widths: [{ Light: 60, Bold: 85.3 }, { Light: 100, Bold: 249.1 }], cap: 'round' };
  // Bold's end is 74 wide after 292 at the start, which tilts its side well past the cap's plumb node.
  const tilt = { points: [[541.48, 514.42], [566.4, 483.58, 'o'], [580.49, 445.41, 'o'], [581.59, 405.77]], widths: [{ Light: 20.3, Bold: 292.4 }, { Light: 266.6, Bold: 74.2 }], cap: 'round' };
  // Light's end is 145 wide after 23.5: its eased cubic's handles stay off their nodes but leave their triangle once rounded.
  const past = { points: [[324.67, 337.75], [309.58, 355.76, 'o'], [301.43, 378.56, 'o'], [301.69, 402.05]], widths: [{ Light: 23.5, Bold: 15.2 }, { Light: 144.7, Bold: 28.3 }], cap: 'round' };
  for (const [name, st] of [['fold', fold], ['tilt', tilt], ['past', past]]) {
    assert.deepEqual((await strokeFindings(st, { extremes: false })).filter((c) => c !== 'missingExtremum'), [], name);
  }
  // Light's side, 18.7 wide at the end, has its own level extreme two units before where it would stop short of the end
  // cap; addExtremes split it there into a piece whose handle rounded onto its node.
  const side = { points: [[479.65, 257.81], [455.38, 244.38, 'o'], [428.09, 237.36, 'o'], [400.36, 237.41]], widths: [{ Light: 11.79, Bold: 21.7 }, { Light: 18.71, Bold: 160.31 }], cap: 'round' };
  assert.deepEqual((await strokeFindings(side)).filter((c) => c === 'zeroHandle' || c === 'handleTriangle'), [], 'side');
  // Light alone does not fold: its own plan keeps both of the end cap's nodes; Bold's, and the plan from both, one.
  const one = (st, m) => strokePlan({ points: st.points }, { cap: ['round', 'round'], widths: st.widths.map((w) => w[m]) }).capTurns[1].length;
  const both = strokePlan({ points: fold.points }, { cap: ['round', 'round'], masters: ['Light', 'Bold'].map((m) => ({ skeleton: { points: fold.points }, widths: fold.widths.map((w) => w[m]) })) });
  assert.deepEqual([one(fold, 'Light'), one(fold, 'Bold'), both.capTurns[1].length], [2, 1, 1]);
});

// Fable's second review of PR #462: direction was pinned only on two thin arcs. An open stroke's points run right side
// forward, round the end, left side back, whatever way its skeleton runs; reversing that order turns every one of these.
test('stroke: a right-to-left line, a downward line and a self-crossing loop run counterclockwise in both masters (#339)', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const w = { Light: 24, Bold: 96 };
  const strokes = {
    'right to left': { points: [[500, 300], [100, 300]], widths: [w, w] },
    downward: { points: [[300, 700], [300, 0]], widths: [w, w], cap: 'round' },
    // Up the right, over the top and down the left, crossing its own rise to end lower right.
    loop: { points: [[100, 0], [500, 200, 'o'], [500, 600, 'o'], [300, 600], [100, 600, 'o'], [100, 200, 'o'], [500, 0]], widths: [w, w, w], cap: 'round' },
  };
  for (const [name, args] of Object.entries(strokes)) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args }], { why: name });
    const g = s.font.glyphs.g;
    const dirs = Object.values(g.layers).map((layer) => layer.paths.map((p) => pathDirection(p)).join(' '));
    assert.deepEqual(dirs, ['counterclockwise', 'counterclockwise'], name);
    assert.deepEqual(checkGlyph(g).map((c) => c.code).filter((c) => c === 'wrongDirection' || c === 'incompatible'), [], name);
  }
});

// #464, 16 December 2026: the inner side of two lines meets at their crossing only where that crossing lies inside both
// inner pieces, in every master; elsewhere it goes through the skeleton node (pivot), as a curve's inner side does.
const hairpin = (gap, h = 700) => [[0, 0], [gap / 2, h], [gap, 0]];
/** Signed area of an outline's node polygon, handles included (counterclockwise is positive). */
const polyArea = (pts) => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

test('stroke: a hairpin\'s inner join goes through its node, so the outline stays on its legs and runs counterclockwise (#464)', () => {
  for (const join of ['miter', 'round']) {
    const { paths, plan } = expandStroke({ points: hairpin(40) }, { widths: [144, 144, 144], cap: ['butt', 'butt'], join });
    // On main the inner miter node sat at (20, -1,821), 1,821 units below the legs' feet.
    assert.ok(Math.min(...paths[0].points.map((p) => p[1])) > -3, `${join}: a point below the legs`);
    assert.ok(polyArea(paths[0].points) > 0, `${join}: runs clockwise`);
    assert.equal(plan.joins[0].right, 'pivot');
  }
});

test('stroke: #464\'s hairpins in the sample font have no wrongDirection or zeroArea, with miter and round joins', async () => {
  for (const join of ['miter', 'round']) for (const [gap, w] of [[10, 80], [10, 144], [10, 200], [40, 200], [10, 40]]) {
    const codes = await strokeFindings({ points: hairpin(gap), width: w, join });
    assert.deepEqual(codes.filter((c) => c === 'wrongDirection' || c === 'zeroArea'), [], `gap ${gap}, width ${w}, ${join}`);
  }
});

test('stroke: a hairpin whose inner join fits in Light and overshoots in Bold pivots in both, and the masters match (#464)', async () => {
  const sk = { points: hairpin(40) };
  // Width 20 alone keeps the crossing (it lies 0.6 units back on 700-unit legs); width 144 alone overshoots.
  assert.equal(strokePlan(sk, { widths: [20, 20, 20] }).joins[0].right, 'intersect');
  const plan = strokePlan(sk, { masters: [{ skeleton: sk, widths: [20, 20, 20] }, { skeleton: sk, widths: [144, 144, 144] }] });
  assert.equal(plan.joins[0].right, 'pivot');
  const light = expandStroke(sk, { widths: [20, 20, 20], plan }), bold = expandStroke(sk, { widths: [144, 144, 144], plan });
  assert.deepEqual(light.paths[0].points.map((p) => p[2]), bold.paths[0].points.map((p) => p[2]));
  const codes = await strokeFindings({ points: hairpin(40), width: { Light: 20, Bold: 144 } });
  assert.deepEqual(codes.filter((c) => c === 'wrongDirection' || c === 'incompatible' || c === 'zeroArea'), []);
});

/** Grid cells where a one-stroke outline's nonzero fill differs from the union of its legs (rectangles) and the bevels at its joins. */
function cellsOffUnion(sk, w) {
  const { paths } = expandStroke({ points: sk }, { widths: sk.map(() => w), cap: ['butt', 'butt'], join: 'bevel' });
  const winding = (poly, x, y) => poly.reduce((n, a, i) => {
    const b = poly[(i + 1) % poly.length], c = (b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1]);
    return n + (a[1] <= y ? (b[1] > y && c > 0 ? 1 : 0) : (b[1] <= y && c < 0 ? -1 : 0));
  }, 0);
  const h = w / 2, normal = (a, b) => { const d = Math.hypot(b[0] - a[0], b[1] - a[1]); return [-(b[1] - a[1]) / d * h, (b[0] - a[0]) / d * h]; };
  const parts = [];
  for (let i = 0; i + 1 < sk.length; i++) {
    const [a, b] = [sk[i], sk[i + 1]], [nx, ny] = normal(a, b);
    parts.push([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]);
    if (i > 0) { const [mx, my] = normal(sk[i - 1], a); for (const s of [1, -1]) parts.push([a, [a[0] + s * mx, a[1] + s * my], [a[0] + s * nx, a[1] + s * ny]]); }
  }
  const outline = paths[0].points;
  let off = 0;
  for (let x = -200.3; x < 260; x += 2) for (let y = 300.3; y < 700; y += 2) {
    if ((winding(outline, x, y) !== 0) !== parts.some((q) => winding(q, x, y) !== 0)) off++;
  }
  return off;
}

test('stroke: a stub shorter than the half-width draws the union of its legs, with no hole where the inner join overshot (#464)', () => {
  // Fable's plan review, note 5: a Z zigzag and a short U already draw correctly on main; a stub this short did not (main:
  // 1,450 and 3,394 cells off on a finer grid). The stub's inner piece gives its whole length to the join's crossing.
  for (const sk of [[[0, 0], [0, 500], [30, 470]], [[0, 0], [0, 500], [20, 490]]]) for (const w of [80, 144]) {
    assert.equal(cellsOffUnion(sk, w), 0, `${JSON.stringify(sk)} at width ${w}`);
  }
});

test('stroke: a long V and an N keep their inner joins at the crossing, and their points', () => {
  for (const [sk, count] of [[[[0, 0], [300, 500], [600, 0]], 6], [[[0, 0], [0, 500], [300, 0], [300, 500]], 8]]) for (const w of [40, 144]) {
    const { paths, plan } = expandStroke({ points: sk }, { widths: sk.map(() => w), cap: ['butt', 'butt'] });
    // Each join's inner side, and with a miter its outer side too, meets at the crossing; an outer join gives up none of a piece.
    assert.ok(plan.joins.every((jn) => jn.left === 'intersect' && jn.right === 'intersect'), JSON.stringify(plan.joins));
    assert.equal(paths[0].points.length, count);
  }
});

test('stroke: a horizontal cap that cuts back a short leg\'s inner side past the join\'s crossing makes that join pivot (#464)', () => {
  // A leg 120 long at 45 degrees, width 80: the inner crossing takes 97 units of it, and the horizontal cap at its foot
  // another 40; on main the inner side ran from the crossing back up to the cut, the wrong way along the leg.
  const sk = { points: [[0, 0], [0, 500], [85, 415]] };
  assert.equal(expandStroke(sk, { widths: [80, 80, 80], cap: ['butt', 'butt'] }).plan.joins[0].right, 'intersect');
  assert.equal(expandStroke(sk, { widths: [80, 80, 80], cap: ['horizontal', 'horizontal'] }).plan.joins[0].right, 'pivot');
});

test('stroke: a tapered hairpin whose inner crossing lies ahead of its legs goes through its node (#464, Fable\'s review)', async () => {
  // Widths that taper toward the turn put the inner legs' crossing past the join, not behind it: on the PR's first
  // version (20, 2,102) above legs 700 high, kept as intersect because a crossing ahead counted as no share.
  for (const [points, widths] of [[[[0, 0], [20, 700], [40, 0]], [100, 40, 100]], [[[300, 0], [300, 700], [300, 0]], [53, 26, 48]]]) {
    const { paths, plan } = expandStroke({ points }, { widths, cap: ['butt', 'butt'] });
    assert.equal(plan.joins[0].right, 'pivot', JSON.stringify(points));
    assert.ok(Math.max(...paths[0].points.map((p) => p[1])) < 701, `${JSON.stringify(points)}: a point above the turn`);
  }
  const codes = await strokeFindings({ points: [[300, 0], [300, 700], [300, 0]], widths: [53, 26, 48].map((w, i) => ({ Light: w, Bold: w + [3, 1, -2][i] })) });
  assert.deepEqual(codes.filter((c) => c === 'wrongDirection' || c === 'incompatible' || c === 'zeroArea'), []);
});

test('stroke: an inner crossing ahead of one piece by less than its half-width keeps the corner (#464, Fable\'s note on #476)', () => {
  // A 10 to 28 degree turn between tapered pieces: the crossing lies 12 units past the first piece's end, inside the half-width
  // there (34), and the corner is sound. Pivoting it dipped three nodes to the skeleton node and crossed the outline.
  const { paths, plan } = expandStroke({ points: [[0, 0], [0, 400], [-20, 470]] }, { widths: [68, 68, 38], cap: ['butt', 'butt'] });
  assert.deepEqual(plan.joins[0], { left: 'intersect', right: 'intersect' });
  assert.equal(paths[0].points.length, 6);
});

test('stroke: an inner crossing ahead of one piece by more than its half-width pivots, and judges only its own join (#464, Fable\'s note on #476)', () => {
  // Ribbon stroke 19 (Stemma's own reading of Kim's lettering, widths 67.7 to 38.7): join 1 lies 158 units ahead of its piece,
  // a real overshoot; join 0 beside it is sound and used to pivot too, because join 1's share was Infinity.
  const ribbon19 = [[1036.4, 3478.3], [1025.4, 3443.8], [1025.4, 3090.7], [1039.9, 3023], [1039.9, 2976.6, 'o'], [1031.2, 2937.4, 'o'], [1025.4, 2892.4, 'smooth'], [1017.1, 2827.6, 'o'], [1026.7, 2776, 'o'], [1001.6, 2713]];
  const { plan } = expandStroke({ points: ribbon19 }, { widths: [67.7, 67.7, 67.7, 38.7, 67.7, 38.7], cap: ['butt', 'butt'] });
  assert.equal(plan.joins[1].left, 'pivot');
  assert.equal(plan.joins[0].left, 'intersect');
  // A leg of 419 into a short 136 at widths 91, 91, 34: the crossing lies ahead of the second piece by more than the half-width
  // there (45.5), so only the half-width clause pivots it.
  assert.equal(expandStroke({ points: [[0, 0], [0, 419], [-30, 552]] }, { widths: [91, 91, 34], cap: ['butt', 'butt'] }).plan.joins[0].left, 'pivot');
  // The neighbour of a sound short piece: its crossing is 4 units back on 360 units, so it stays whatever join 1 does.
  const sk = { points: [[0, 0], [10, 40], [10, 400], [-10, 470]] };
  assert.equal(expandStroke(sk, { widths: [68, 68, 68, 38], cap: ['butt', 'butt'] }).plan.joins[0].left, 'intersect');
});

test('stroke: a stroke plan does not depend on the order of its masters (#464, Fable\'s review)', () => {
  // Read in the order given, a pivot from the first master changed the second's shares: these swapped gave different joins.
  const sk = { points: [[378, 295], [221, 248], [27, 143], [189, 210]] };
  const a = { skeleton: sk, widths: [82, 94, 101, 81] }, b = { skeleton: sk, widths: [114, 56, 133, 7] };
  assert.deepEqual(strokePlan(sk, { widths: a.widths, masters: [a, b] }).joins, strokePlan(sk, { widths: a.widths, masters: [b, a] }).joins);
});

test('stroke: a horizontal cap at the start counts its cut on the first leg\'s inner side (#464)', () => {
  // The leg of the end-cap test above, drawn the other way round.
  const sk = { points: [[85, 415], [0, 500], [0, 0]] };
  assert.equal(expandStroke(sk, { widths: [80, 80, 80], cap: ['butt', 'butt'] }).plan.joins[0].left, 'intersect');
  assert.equal(expandStroke(sk, { widths: [80, 80, 80], cap: ['horizontal', 'butt'] }).plan.joins[0].left, 'pivot');
});

test('stroke: a cap\'s cut is measured as applyCut slides it, along the skeleton\'s end tangent (#464, Fable\'s review)', () => {
  // On a tapered leg the side's line tilts from the skeleton's. Measured along the side's line, the first stroke's cut end
  // seemed to pass its crossing and the join pivoted, though the cut end lies 7 units short of it; the second's cut end
  // seemed short of its crossing, though it lies a unit past it, so the side ran back.
  // (Its outer side's tip lies 405 units from the node, past 4 half-widths of 86, so since #478 that side is a bevel.)
  assert.equal(expandStroke({ points: [[263, 257], [57, 482], [115, 188]] }, { widths: [98, 172, 172], cap: ['horizontal', 'vertical'] }).plan.joins[0].left, 'intersect');
  assert.equal(expandStroke({ points: [[286, 248], [169, 463], [162, 202]] }, { widths: [150, 137, 64], cap: ['horizontal', 'horizontal'] }).plan.joins[0].left, 'pivot');
});

test('stroke: an outer join gives up none of a piece, and two parallel inner legs pivot (#464)', () => {
  // A wide N with a short diagonal, every join a miter: counted as shares, the outer crossings' distances would overrun
  // the diagonal and pivot its inner joins, which fit.
  const { plan } = expandStroke({ points: [[0, 0], [0, 300], [200, 0], [200, 300]] }, { widths: [144, 144, 144, 144], cap: ['butt', 'butt'] });
  assert.deepEqual(plan.joins.map((jn) => [jn.left, jn.right]), [['intersect', 'intersect'], ['intersect', 'intersect']]);
  // A hairpin with no gap: its inner legs are parallel and never cross.
  assert.equal(expandStroke({ points: hairpin(0) }, { widths: [80, 80, 80], cap: ['butt', 'butt'] }).plan.joins[0].right, 'pivot');
});

// #478, 17 December 2026: an outer miter whose widths taper. The outer offsets of two tapered pieces turn by another angle
// than the skeleton, so their crossing can lie behind the join or far ahead of it though the turn passes the angle limit.
const lowest = (paths) => Math.min(...paths.flatMap((p) => p.points.map((q) => q[1])));
const hasPoint = (paths, [x, y]) => paths.some((p) => p.points.some((q) => Math.abs(q[0] - x) < 0.1 && Math.abs(q[1] - y) < 0.1));

test('stroke: an outer join whose tapered offsets cross behind it is a bevel, not a spike (#478)', () => {
  // The issue's stub: on main the outer node landed at y −4,359, below a stroke that starts at y 0.
  const { paths, plan } = expandStroke({ points: [[0, 0], [0, 500], [30, 470]] }, { widths: [199, 226, 139], cap: ['butt', 'butt'] });
  assert.equal(plan.joins[0].left, 'bevel');
  assert.ok(lowest(paths) > -1, `lowest point ${lowest(paths)}`);
  // Behind the first piece (s < 0) only: the crossing at (−37.5, 188) lies 24 units back on the first piece, inside the limit,
  // and cut the piece's outer corner (−40, 212) off the ink. Fails without the s half of "ahead of both".
  const back = expandStroke({ points: [[0, 0], [0, 212], [67, 301]] }, { widths: [35, 80, 211], cap: ['butt', 'butt'] });
  assert.equal(back.plan.joins[0].left, 'bevel');
  assert.ok(hasPoint(back.paths, [-40, 212]));
  // Ahead of the first piece but inside the second (u > 0) only: the corner cut the second piece's start (14.7, 262.3) off
  // the ink. Fails without the u half.
  const inside = expandStroke({ points: [[0, 0], [0, 248], [-34, 283]] }, { widths: [157, 41, 150], cap: ['butt', 'butt'] });
  assert.equal(inside.plan.joins[0].right, 'bevel');
  assert.ok(hasPoint(inside.paths, [14.7, 262.3]));
});

test('stroke: an outer crossing ahead of both pieces is kept only within 4 half-widths of the node (#478)', () => {
  // The turn passes the angle limit, and the crossing lies ahead of both pieces, yet its tip ran about 1,700 units out.
  const { paths, plan } = expandStroke({ points: [[0, 0], [0, 500], [83, 360]] }, { widths: [142, 193, 55], cap: ['butt', 'butt'] });
  assert.equal(plan.joins[0].left, 'bevel');
  // Every point lies within 4 half-widths of the skeleton (two lines: the distance to the nearer one).
  const toLine = ([x, y], [ax, ay], [bx, by]) => { const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2))); return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)); };
  const far = Math.max(...paths[0].points.map((q) => Math.min(toLine(q, [0, 0], [0, 500]), toLine(q, [0, 500], [83, 360]))));
  assert.ok(far <= 4 * (193 / 2), `farthest point ${far} from the skeleton`);
});

test('stroke: a curve\'s outer miter at a folded end is a bevel, constant width or not (#478, Fable\'s plan review, finding 3)', () => {
  // A line up into a tight hook at a constant 201: the hook's outer side folds at its start, so its offset tangent runs
  // backward and the miter met it behind, at (−100.5, 782.2), a spike 385 units above the node. SVG's angle limit passes it.
  const { paths, plan } = expandStroke({ points: [[0, 0], [0, 397], [14, 372, 'o'], [29, 372, 'o'], [43, 397]] }, { widths: [201, 201, 201], cap: ['butt', 'butt'] });
  assert.equal(plan.joins[0].left, 'bevel');
  assert.ok(Math.max(...paths[0].points.map((q) => q[1])) < 500);
});

test('stroke: an outer join that runs away in one master is a bevel in every master, before the pivots (#478)', async () => {
  // Light's outer crossing is sound; Bold's lies behind the join. Decided from Light alone, Bold drew the runaway corner.
  const sk = { points: [[0, 0], [0, 393], [125, 467]] };
  const light = { skeleton: sk, widths: [104, 182, 212] }, bold = { skeleton: sk, widths: [137, 135, 413] };
  assert.equal(strokePlan(sk, { widths: light.widths, masters: [light] }).joins[0].left, 'intersect');
  for (const masters of [[light, bold], [bold, light]]) assert.equal(strokePlan(sk, { widths: light.widths, masters }).joins[0].left, 'bevel');
  const widths = light.widths.map((w, k) => ({ Light: w, Bold: bold.widths[k] }));
  assert.ok(!(await strokeFindings({ points: sk.points, widths, cap: 'butt' }, { extremes: false })).includes('incompatible'));
  // Ribbon stroke 57 (Stemma's own reading of Kim's lettering): join 3's outer crossing lies behind it, and decided after the
  // pivots it took join 2's inner corner with it (Fable's note 2 on #479). Decided first, join 2 keeps its corner.
  const ribbon57 = { points: [[1297.5, 1930], [1272.8, 1865.4, 'o'], [1266.8, 1793.3, 'o'], [1266.8, 1720.4, 'smooth'], [1266.8, 1652.1, 'o'], [1272.1, 1583, 'o'], [1272.1, 1518.7, 'smooth'], [1272.1, 977], [1248.6, 885.1], [1258.9, 850.6]] };
  const joins = strokePlan(ribbon57, { cap: ['butt', 'butt'], widths: [38.7, 53.7, 67.7, 67.7, 38.7, 67.7] }).joins;
  assert.equal(joins[2].right, 'intersect');
  assert.equal(joins[3].right, 'bevel');
});

// #339, 17 December 2026: a side's node on its own extreme. Idea's stroke 2 (scratch measurement, 2026-12-17): a level node
// 20 units from a round end whose width falls from 70 to 64.7, so the inner side dips past the node's level and rises into
// the cap; addExtremes split the dip 3.4 units from the cap, into a piece whose handles rounded onto their nodes.
const IDEA2 = { points: [[1934.3, 3474.8], [1959.8, 3511.7, 'o'], [1987.1, 3551.8, 'o'], [1987.1, 3598.7, 'smooth'], [1987.1, 3629.6, 'o'], [1977.2, 3685.6, 'o'], [1935.3, 3685.6, 'smooth'], [1879.9, 3685.6, 'o'], [1855.5, 3637, 'o'], [1836.3, 3592.2, 'smooth'], [1792.6, 3490.2, 'o'], [1760.5, 3354.4, 'o'], [1760.5, 3242.7, 'smooth'], [1760.5, 3182.7, 'o'], [1775.1, 3062.4, 'o'], [1845.4, 3062.4, 'smooth'], [1851.5, 3062.4, 'o'], [1858, 3063.3, 'o'], [1865, 3065.2]], widths: [104.4, 130.5, 82.9, 64.7, 130.5, 70, 64.7], cap: 'round' };
// A bowl's bottom: a quarter arc down to a level node, then a short segment rising L units into a round end whose width falls
// by p, as in Idea's stroke 2. f is 1 - h/r on the arc's inner side.
const capRamp = (f, p, L, ox, oy, h = 35) => {
  const r = h / (1 - f), cx = 500 + ox, cy = 300 + oy, rise = L * 0.14;
  return { points: [[cx - r, cy + r], [cx - r, cy + r - K * r, 'o'], [cx - K * r, cy, 'o'], [cx, cy, 'smooth'], [cx + L / 3, cy, 'o'], [cx + (2 * L) / 3, cy + rise * 0.3, 'o'], [cx + L, cy + rise]], widths: [2 * h, 2 * h, 2 * h * (1 - p)], cap: 'round' };
};

/** The exact offset of a skeleton cubic on one side (+1 left), half-widths ha to hb, at t. */
const exactAt = (c, sign, ha, hb, t) => {
  const P = cubicAt(c, t), e = 1e-7, a = cubicAt(c, Math.min(1, t + e)), b = cubicAt(c, Math.max(0, t - e)), L = Math.hypot(a.x - b.x, a.y - b.y), h = ha + (hb - ha) * t;
  return { x: P.x - (sign * h * (a.y - b.y)) / L, y: P.y + (sign * h * (a.x - b.x)) / L };
};

test('stroke: a round cap\'s junction moves onto the side\'s own extreme near it, so addExtremes leaves no zero handle (#339, Idea\'s stroke 2)', async () => {
  // On main: a zero handle in each master.
  assert.deepEqual(await strokeFindings(IDEA2), []);
  // The left side now stops at its own lowest point, level, and one cubic runs on to the cap's top node.
  const { paths, extremes } = expandStroke({ points: IDEA2.points }, { widths: IDEA2.widths, cap: ['round', 'round'] });
  assert.ok(extremes.moved >= 1);
  const c = [[1845.4, 3062.4], [1851.5, 3062.4], [1858, 3063.3], [1865, 3065.2]].map(([x, y]) => ({ x, y }));
  let low = { y: Infinity };
  for (let k = 0; k <= 2000; k++) { const q = exactAt(c, 1, 35, 32.35, k / 2000); if (q.y < low.y) low = q; }
  const pts = paths[0].points, i = pts.findIndex((p) => p[2] !== 'o' && Math.abs(p[0] - low.x) < 0.05 && Math.abs(p[1] - low.y) < 0.01);
  assert.ok(i > 0, `a node at the side's lowest point (${low.x.toFixed(2)}, ${low.y.toFixed(3)})`);
  assert.ok(Math.abs(pts[i - 1][1] - pts[i][1]) < 1e-9 && Math.abs(pts[i + 1][1] - pts[i][1]) < 1e-9, 'its handles are level');
  // The cubic on to the cap's node stays within half a unit of the exact side and the cap's circle.
  const X = pts[i - 3], cubic = [pts[i - 3], pts[i - 2], pts[i - 1], pts[i]].map(([x, y]) => ({ x, y }));
  assert.equal(X[2], 'smooth');
  const exact = [];
  for (let k = 0; k <= 400; k++) exact.push(exactAt(c, 1, 35, 32.35, k / 400));
  for (let k = 0; k <= 180; k++) { const a = (Math.PI * k) / 180; exact.push({ x: 1865 + 32.35 * Math.cos(a), y: 3065.2 + 32.35 * Math.sin(a) }); }
  for (let k = 0; k <= 50; k++) {
    const q = cubicAt(cubic, k / 50), d = Math.min(...exact.map((e) => Math.hypot(e.x - q.x, e.y - q.y)));
    assert.ok(d < 0.5, `the cubic is ${d.toFixed(2)} units off at ${k / 50}`);
  }
});

test('stroke: a level node whose width falls into a round end leaves no finding, for any curve on its inner side (#339)', async () => {
  // On main 5 of these 240 had a zero handle (p 0.05, L 20). A segment of 12 units, whose inner side is 2 units long between
  // the node and the cap, is a short piece of another kind and not swept here.
  const bad = [];
  for (const f of [0.2, 0.4, 0.6, 0.8, 0.95]) for (const p of [0, 0.05, 0.1, 0.2, 0.3, 0.4]) for (const L of [20, 30]) for (const [ox, oy] of OFFSETS) {
    const found = await strokeFindings(capRamp(f, p, L, ox, oy));
    if (found.length) bad.push(`${f}/${p}/${L}/${ox}: ${found.join(' ')}`);
  }
  assert.deepEqual(bad, []);
});

test('stroke: a width that falls into a round end in Bold only keeps the masters compatible after addExtremes (#339)', async () => {
  // On main Bold's side dipped past its level node and addExtremes split it in Bold alone: incompatible, and a zero handle.
  for (const [ox, oy] of OFFSETS) {
    const light = capRamp(0.6, 0, 20, ox, oy), bold = capRamp(0.6, 0.05, 20, ox, oy);
    assert.deepEqual(await strokeFindings({ points: light.points, widths: light.widths.map((w, k) => ({ Light: w, Bold: bold.widths[k] })), cap: 'round' }), [], `offset ${ox}`);
  }
});

test('stroke: a cap node the side\'s own extreme makes room for is kept, and a plan stored without it still draws (#339, Fable\'s plan review, note 6)', async () => {
  // An arc ending 1 degree off level, 18 wide in Light and 20.3 in Bold: the eased side dipped toward the cap's level node,
  // so the plan left that node out in every master (main). Stopping at the dip gives the cubic room, so the node is kept.
  const points = [[622.7, 366.8], [605.8, 255.8, 'o'], [509.4, 174.4, 'o'], [397.1, 176.3]], sk = { points }, cap = ['round', 'round'];
  const light = [21.6, 18], bold = [23.6, 20.3];
  const plan = strokePlan(sk, { cap, widths: light, masters: [{ skeleton: sk, widths: light }, { skeleton: sk, widths: bold }] });
  assert.deepEqual(plan.capTurns[1], [0.969, 90.969]);
  assert.deepEqual(await strokeFindings({ points, widths: light.map((w, k) => ({ Light: w, Bold: bold[k] })), cap: 'round' }), []);
  // A plan stored before, without that node, draws every master with the same points and no handle on its node.
  const old = { ...plan, capTurns: [plan.capTurns[0], [90.969]] };
  const a = expandStroke(sk, { widths: light, cap, plan: old }), b = expandStroke(sk, { widths: bold, cap, plan: old });
  assert.deepEqual(a.paths[0].points.map((p) => p[2]), b.paths[0].points.map((p) => p[2]));
  assert.equal(a.paths[0].points.length, 21);
  const layer = makeLayer('x', 'm1', 600);
  for (const out of [a, b]) {
    const r = registry.apply(layer, { op: 'addPath', args: { points: out.paths[0].points.map(([x, y, t]) => [Math.round(x), Math.round(y), t]), closed: true } });
    const { checkGlyph } = await import('../src/core/checks.js');
    assert.deepEqual(checkGlyph({ name: 'x', layers: { m1: r.layer } }).filter((w) => w.code === 'zeroHandle' || w.code === 'handleTriangle'), []);
  }
});

// Two quarter arcs of radius r meeting at a level node, the width falling from 72 to 60 along the first: the outer side's
// own lowest point sits 3.7 units before the node, 0.06 below it.
const RAMP = (() => { const h = 30, r = 75, cx = 500, cy = 300; return { points: [[cx - r, cy + r], [cx - r, cy + r - K * r, 'o'], [cx - K * r, cy, 'o'], [cx, cy, 'smooth'], [cx + K * r, cy, 'o'], [cx + r, cy + r - K * r, 'o'], [cx + r, cy + r]], widths: [72, 2 * h, 2 * h] }; })();

test('stroke: a level node where the width tilts the side moves onto the side\'s own lowest point and keeps its level handles (#339)', () => {
  const { paths, extremes } = expandStroke({ points: RAMP.points }, { widths: RAMP.widths, cap: ['butt', 'butt'] });
  assert.equal(extremes.moved, 1);
  const c = RAMP.points.slice(0, 4).map(([x, y]) => ({ x, y }));
  let low = { y: Infinity };
  for (let k = 0; k <= 4000; k++) { const q = exactAt(c, -1, 36, 30, k / 4000); if (q.y < low.y) low = q; }
  // On main the node stayed at (500, 270), 3.7 units from the side's lowest point.
  const pts = paths[0].points, i = pts.findIndex((p) => p[2] === 'smooth' && p[1] < 280);
  assert.ok(Math.hypot(pts[i][0] - low.x, pts[i][1] - low.y) < 0.02, `the node is at (${pts[i][0].toFixed(2)}, ${pts[i][1].toFixed(3)}), the side's lowest point at (${low.x.toFixed(2)}, ${low.y.toFixed(3)})`);
  assert.ok(Math.abs(pts[i - 1][1] - pts[i][1]) < 1e-9 && Math.abs(pts[i + 1][1] - pts[i][1]) < 1e-9, 'its handles are level');
  assert.equal(pts.length, expandStroke({ points: RAMP.points }, { widths: [60, 60, 60], cap: ['butt', 'butt'] }).paths[0].points.length);
});

test('stroke: Happy\'s stroke 27 folds before its level node, and the fold is trimmed where the two sides cross (#339)', async () => {
  // The inner side of the curve before the node folds (1 - h·κ under 0) until 1.8 units of arc before it, so its offset runs
  // back past the next curve's. Moving the node onto that cusp would turn a smooth node back on itself (#482, a guard then);
  // now both pieces are cut where their exact offsets cross, at one corner node. On main addExtremes left a zero handle there.
  const HAPPY27 = { points: [[2811.9, 1890], [2747.7, 1843.8, 'o'], [2737.3, 1776.1, 'o'], [2693.3, 1713.2, 'smooth'], [2612.6, 1598, 'o'], [2460.2, 1471.7, 'o'], [2309.4, 1471.7, 'smooth'], [2300.8, 1471.7, 'o'], [2292, 1471.6, 'o'], [2283.1, 1471.6, 'smooth'], [2217.5, 1471.6, 'o'], [2150.9, 1476.7, 'o'], [2150.9, 1562.3, 'smooth'], [2150.9, 1707.2, 'o'], [2408.6, 1588.5, 'o'], [2408.6, 1773.6, 'smooth'], [2408.6, 1816.2, 'o'], [2398.6, 1857.7, 'o'], [2347.2, 1857.7, 'smooth'], [2223.3, 1857.7, 'o'], [2195, 1745.1, 'o'], [2181.1, 1644.2]], widths: [85.4, 139.2, 139.2, 139.2, 139.2, 139.2, 139.2, 178], cap: 'round' };
  const { paths, plan } = expandStroke({ points: HAPPY27.points }, { widths: HAPPY27.widths, cap: ['round', 'round'] });
  assert.equal(plan.joins[5].left, 'trim');
  assert.ok(!paths[0].points.some((p) => p[2] === 'smooth' && Math.abs(p[0] - 2347.2) < 1e-6 && Math.abs(p[1] - 1788.1) < 1e-6));
  const corner = paths[0].points.find((p) => p[2] === 'corner' && Math.hypot(p[0] - 2338.43, p[1] - 1787.05) < 0.05);
  assert.ok(corner, 'one corner node where the two exact offsets cross');
  assert.ok(onOffset(HAPPY27.points, HAPPY27.widths, 5, corner) < 0.01 && onOffset(HAPPY27.points, HAPPY27.widths, 6, corner) < 0.01);
  assert.deepEqual((await strokeFindings(HAPPY27)).filter((c) => c !== 'missingExtremum'), []);
});

// Fable's review of #482: two strokes from a two-curve, two-master fuzz that were clean on main and gained a zero handle.
test('stroke: a round cap\'s junction stays put where the piece of side left behind it would keep a handle on its node (#339, Fable\'s review of #482)', async () => {
  // The inner side's own extreme lay 1.7 units of arc from the start of its piece: the stub kept a handle on its node.
  const stub = { points: [[380.47, 378.53], [391.66, 379.63, 'o'], [400.18, 389.04, 'o'], [400.18, 400.27, 'smooth'], [400.18, 473.12, 'o'], [428.4, 543.14, 'o'], [478.91, 595.63]], widths: [35.38, 41.03, 37.67], cap: 'round' };
  assert.deepEqual(await strokeFindings(stub, { extremes: false }), []);
  // A tight last curve: its inner side folds between the extreme and the merge node, so the piece left there kept a handle on
  // its node (fuzz seed 1, stroke 243; the fold test and the handle test each refuse it).
  const fold = { points: [[335.09, 347.06], [375.12, 363.11, 'smooth'], [390.41, 369.24, 'o'], [400.43, 384.06, 'o'], [400.43, 400.53, 'smooth'], [400.43, 410.33, 'o'], [393.63, 418.81, 'o'], [384.07, 420.95]], widths: [65.21, 53.99, 52.25, 21.62], cap: 'round' };
  assert.equal((await strokeFindings(fold, { extremes: false })).filter((c) => c === 'zeroHandle').length, 0);
  // A stub of 3.2 units whose handle, once drawn, rounds onto its node (seed 2, stroke 3083; main: a handle past its triangle).
  const handle = { points: [[408.48, 423.93], [403.21, 417.28, 'o'], [400.34, 409.04, 'o'], [400.34, 400.55, 'smooth'], [400.34, 390.85, 'o'], [393.38, 382.54, 'o'], [383.82, 380.85]], widths: [{ Light: 62.38, Bold: 173.91 }, { Light: 36.95, Bold: 104.17 }, { Light: 26.98, Bold: 80.56 }], cap: 'round' };
  assert.ok(!(await strokeFindings(handle, { extremes: false })).includes('zeroHandle'));
  // A last curve whose inner side folds between the extreme and its other end: moved in Light only, addExtremes left a zero
  // handle there (seed 1, stroke 2260; clean on main).
  const folded = { points: [[255.28, 154.05], [344.83, 203.86, 'o'], [400.36, 298.29, 'o'], [400.36, 400.77, 'smooth'], [400.36, 408.59, 'o'], [395.84, 415.71, 'o'], [388.76, 419.04]], widths: [{ Light: 75.72, Bold: 100.72 }, { Light: 68.94, Bold: 113.13 }, { Light: 16.49, Bold: 24.62 }], cap: 'round' };
  assert.deepEqual(await strokeFindings(folded), []);
});

test('stroke: a level node does not move where the refit, once rounded, has an extremum the piece it replaces lacked (#339, Fable\'s review of #482)', async () => {
  // The refit across the level node bulged past the other axis once rounded, and addExtremes split it into a piece whose
  // handles rounded onto their nodes.
  const bulge = { points: [[447.02, 284.22], [429.49, 376.45, 'smooth'], [426.88, 390.18, 'o'], [414.87, 400.12, 'o'], [400.89, 400.12, 'smooth'], [388.82, 400.12, 'o'], [376.94, 397.19, 'o'], [366.26, 391.57]], widths: [117.98, 35.43, 51.29, 100.55], cap: 'butt' };
  assert.deepEqual(await strokeFindings(bulge), []);
});

test('stroke: each gate on a moved node decides a stroke of the two-curve fuzz (#339, Fable\'s review of #482, note 3)', async () => {
  const zero = (codes) => codes.filter((c) => c === 'zeroHandle').length;
  // A cap junction is not moved where its cubic's handle rounds onto its node (seed 1, stroke 3615; main: a missing extreme).
  const capHandle = { points: [[392.66, 379.65], [397.72, 385.49, 'o'], [400.5, 392.96, 'o'], [400.5, 400.68, 'smooth'], [400.5, 411.47, 'o'], [398.34, 422.15, 'o'], [394.14, 432.09]], widths: [{ Light: 13.56, Bold: 17.05 }, { Light: 34.75, Bold: 46.09 }, { Light: 77.23, Bold: 114.41 }], cap: 'round' };
  assert.deepEqual(await strokeFindings(capHandle, { extremes: false }), []);
  // A refit that would stray more than half a unit is refused: at a whole unit this one is kept and leaves a handle past its
  // triangle once rounded (stroke 2973).
  const stray = { points: [[401.54, 407.88], [400.64, 405.46, 'o'], [400.19, 402.9, 'o'], [400.19, 400.32, 'smooth'], [400.19, 378.81, 'o'], [415.21, 360.23, 'o'], [436.23, 355.71]], widths: [{ Light: 21.23, Bold: 24.9 }, { Light: 25.38, Bold: 31.74 }, { Light: 13.46, Bold: 16.18 }], cap: 'round' };
  assert.ok(!(await strokeFindings(stray, { extremes: false })).includes('handleTriangle'));
  // A merge whose spanning piece folds is not moved: moved, addExtremes leaves a zero handle (stroke 185; incompatible on main too).
  const fold = { points: [[280.39, 606.94], [357.12, 428.94, 'smooth'], [364.65, 411.48, 'o'], [381.84, 400.17, 'o'], [400.84, 400.17, 'smooth'], [419.04, 400.17, 'o'], [435.75, 410.21, 'o'], [444.29, 426.27]], widths: [{ Light: 33.95, Bold: 72.42 }, { Light: 35.07, Bold: 83.67 }, { Light: 38.56, Bold: 84.27 }, { Light: 54.27, Bold: 108.24 }], cap: 'butt' };
  assert.equal(zero(await strokeFindings(fold)), 0);
  // A guard (stroke 644): moved in Light onto the side's extreme 2.6 units before the node, the rest of the segment was a stub
  // of 2.7 units and the masters parted after addExtremes. At 4b70abf a 3-unit floor refused that; now the node moves onto the
  // extreme 0.5 units past it first, and the floor, which decided nothing else, is gone (Fable's second review of #482).
  const short = { points: [[398.86, 387.25], [400.18, 391.59, 'o'], [400.85, 396.1, 'o'], [400.85, 400.63, 'smooth'], [400.85, 413.93, 'o'], [403.62, 427.07, 'o'], [408.96, 439.24]], widths: [{ Light: 55.42, Bold: 134.18 }, { Light: 56.97, Bold: 126.47 }, { Light: 57.42, Bold: 123.3 }], cap: 'butt' };
  assert.ok(!(await strokeFindings(short)).includes('incompatible'));
});

test('stroke: a level node does not move where the rest of its segment, once rounded, would keep a handle on its node or past its triangle (#339, Fable\'s second review of #482)', async () => {
  // A free-form two-curve fuzz (seed 11): both clean on main. Moved, the rest of the segment from the moved node was a short
  // piece whose handle rounded onto its node in Light.
  const zero = { points: [[581.2, 412.09], [410.38, 405.06, 'smooth'], [409.18, 405.01, 'o'], [406.83, 408.93, 'o'], [406.83, 416.42, 'smooth'], [406.83, 435.12, 'o'], [417.48, 438.83, 'o'], [433.73, 439.1]], widths: [{ Light: 28.45, Bold: 52.24 }, { Light: 23.39, Bold: 46.15 }, { Light: 18.44, Bold: 41.43 }, { Light: 22.15, Bold: 43.75 }], cap: 'round' };
  assert.ok(!(await strokeFindings(zero, { extremes: false })).includes('zeroHandle'));
  // Here the rest's handle, once rounded, reached past its triangle in Light.
  const triangle = { points: [[392.73, 433.13], [387.45, 417.95, 'o'], [390.68, 404.26, 'o'], [384.48, 404.26, 'smooth'], [239.84, 404.26, 'o'], [186.43, 439.24, 'o'], [207.15, 522.11, 'smooth'], [239.37, 650.98]], widths: [{ Light: 19.41, Bold: 73.05 }, { Light: 16.59, Bold: 57.11 }, { Light: 19.03, Bold: 71.05 }, { Light: 18.51, Bold: 68.06 }], cap: 'round' };
  assert.ok(!(await strokeFindings(triangle, { extremes: false })).includes('handleTriangle'));
});

test('stroke: a level node does not move where the refit across it, once rounded, would leave a handle past its triangle (#339, Fable\'s third review of #482)', async () => {
  // A free-form two-curve fuzz (seed 31, stroke 3013): clean on main. Moved in Bold, the refit that spans the node kept a
  // handle past its triangle once rounded, where the piece it replaced had none.
  const tri = { points: [[195.04, 311.15], [350.96, 382.3, 'smooth'], [365.58, 388.97, 'o'], [389.61, 384.48, 'o'], [389.61, 390.92, 'smooth'], [389.61, 399.21, 'o'], [367.34, 398.94, 'o'], [332.26, 411.85]], widths: [{ Light: 22.61, Bold: 27.85 }, { Light: 20.5, Bold: 23.59 }, { Light: 18.29, Bold: 23.56 }, { Light: 24.6, Bold: 36.02 }], cap: 'square' };
  assert.ok(!(await strokeFindings(tri, { extremes: false })).includes('handleTriangle'));
});

// Happy's stroke 10 (the reader's, 2026-12-16): a slanted line into a bowl whose inner side folds (1 - h·κ to -0.52) and then
// a slanted line out. The bowl's inner offset crosses the line out's 1.5 units of arc from its start; the rest of it lies
// inside the stroke.
const HAPPY10 = { points: [[1678.7, 3103], [1617.8, 3019.6, 'o'], [1622.8, 2956, 'o'], [1591.4, 2860.4, 'smooth'], [1549.3, 2709.4], [1549.3, 2678.4, 'o'], [1569.7, 2635, 'o'], [1607.6, 2635, 'smooth'], [1758.5, 2663.1], [1849.1, 2643.1], [2159.6, 2643.1]], width: 139.2, cap: 'round' };
// What main drew from it, to a thousandth of a unit: a plan with no trim and no drop draws this still (Fable's plan review, finding 3).
const HAPPY10_MAIN = [[1622.491,3144.045,"corner"],[1606.502,3122.148,"o"],[1548.662,2953.32,"o"],[1525.275,2882.119,"corner"],[1524.782,2880.616,"corner"],[1524.357,2879.092,"corner"],[1482.257,2728.092,"corner"],[1479.7,2718.921,"corner"],[1479.7,2709.4,"corner"],[1479.7,2668.097,"o"],[1508.172,2565.4,"o"],[1607.6,2565.4,"corner"],[1614.025,2565.4,"corner"],[1620.342,2566.576,"corner"],[1757.322,2592.084,"corner"],[1841.509,2573.5,"corner"],[2159.6,2573.5,"corner"],[2198.039,2573.5,"o"],[2229.2,2604.661,"o"],[2229.2,2643.1,"smooth"],[2229.2,2681.539,"o"],[2198.039,2712.7,"o"],[2159.6,2712.7,"corner"],[1856.691,2712.7,"corner"],[1759.678,2734.116,"corner"],[1594.858,2703.424,"corner"],[1607.6,2635,"corner"],[1607.6,2704.6,"corner"],[1603.508,2704.6,"o"],[1618.9,2693.942,"o"],[1618.9,2709.4,"corner"],[1549.3,2709.4,"corner"],[1616.343,2690.708,"corner"],[1658.443,2841.708,"corner"],[1591.4,2860.4,"corner"],[1657.525,2838.681,"corner"],[1696.938,2958.68,"o"],[1728.138,3052.682,"o"],[1734.909,3061.955,"corner"],[1743.611,3073.872,"o"],[1748.3,3088.245,"o"],[1748.3,3103.001,"smooth"],[1748.3,3141.44,"o"],[1717.138,3172.6,"o"],[1678.699,3172.6,"smooth"],[1656.479,3172.6,"o"],[1635.595,3161.99,"o"]];

test('stroke: a piece a fold swallows is dropped, and its neighbours meet where their sides cross: Happy\'s stroke 10 (#339)', async () => {
  const widths = HAPPY10.points.filter((p) => p[2] !== 'o').map(() => HAPPY10.width);
  const { paths, plan, folds } = expandStroke({ points: HAPPY10.points }, { widths, cap: ['round', 'round'] });
  assert.deepEqual(plan.drop, { left: [2], right: [] });
  assert.deepEqual(plan.joins.map((j) => j.left), ['pivot', 'trim', 'trim', 'intersect', 'intersect']);
  assert.deepEqual(folds, { trimmed: 1, dropped: 1, missed: 0, short: 0 });
  // The two lines' inner sides meet at their crossing, which lies inside both, as two lines' inner join does (#464).
  const corner = paths[0].points.find((p) => p[2] === 'corner' && Math.hypot(p[0] - 1621.26, p[1] - 2708.34) < 0.05);
  assert.ok(corner && onOffset(HAPPY10.points, widths, 1, corner) < 0.01 && onOffset(HAPPY10.points, widths, 3, corner) < 0.01);
  assert.deepEqual((await strokeFindings(HAPPY10)).filter((c) => c !== 'missingExtremum'), []);
  // A plan with no trim and no drop (a stored one) draws as main did, point for point.
  const old = { ...plan, joins: plan.joins.map((j) => (j.left === 'trim' ? { ...j, left: 'pivot' } : j)) };
  delete old.drop;
  const before = expandStroke({ points: HAPPY10.points }, { widths, cap: ['round', 'round'], plan: old });
  assert.deepEqual(before.paths[0].points.map(([x, y, t]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, t]), HAPPY10_MAIN);
});

test('stroke: a swallowed piece between a line and a curve is dropped too; one at an open end is left as it was (#339, Fable\'s plan review, finding 3)', async () => {
  // Happy 10 with a curve, not a line, after the bowl: the dropped piece's neighbours are a line and a curve, cut where their
  // own sides cross. On main addExtremes left a zero handle on the bowl's loop.
  const curveAfter = { points: [...HAPPY10.points.slice(0, 8), [1658, 2644.4, 'o'], [1708, 2660, 'o'], [1758.5, 2663.1], [1849.1, 2643.1]], width: 139.2, cap: 'round' };
  const widths = curveAfter.points.filter((p) => p[2] !== 'o').map(() => 139.2);
  const r = expandStroke({ points: curveAfter.points }, { widths, cap: ['round', 'round'] });
  assert.deepEqual(r.plan.drop, { left: [2], right: [] });
  assert.deepEqual((await strokeFindings(curveAfter)).filter((c) => c !== 'missingExtremum'), []);
});

test('stroke: the first piece of an open stroke is never dropped, since its cap starts from the side\'s end (#339, Fable\'s review of #485, finding 4)', async () => {
  // A hook fuzz (Fable's, 17 December 2026): the first curve's inner side is swallowed in both masters. Offered for a drop,
  // it has no piece before it, and the plan threw (36 of 1,500 hook strokes did, with the guard removed).
  const st = { points: [[412.93, 410.39], [396.07, 421.69, 'o'], [391.09, 436.11, 'o'], [396.92, 455.29, 'smooth'], [424.31, 545.34, 'o'], [400.82, 585.22, 'o'], [336.62, 630.26], [384.12, 776.68]], widths: [{ Light: 96.73, Bold: 84.11 }, { Light: 86.67, Bold: 79.22 }, { Light: 108.18, Bold: 90.27 }, { Light: 75.35, Bold: 53.59 }], cap: 'butt' };
  const masters = ['Light', 'Bold'].map((m) => ({ skeleton: { points: st.points }, widths: st.widths.map((w) => w[m]) }));
  const plan = strokePlan({ points: st.points }, { cap: ['butt', 'butt'], masters });
  assert.ok(!plan.drop?.left.includes(0) && !plan.drop?.right.includes(0));
  assert.deepEqual((await strokeFindings(st, { extremes: false })).filter((c) => c !== 'missingExtremum'), []);
});

test('stroke: a fold at a level or plumb node between two curves is trimmed in every direction and width (#339)', async () => {
  // Happy 27's last two curves, turned four ways (the node level or plumb), widths 100 to 150 rising 28% to the end. On main
  // 12 of these 44 had a zero handle after addExtremes. At 155 the fold swallows all but 2 units of the first piece, whose
  // cap needs its end: it is left as it was (a known limit).
  const base = [[2408.6, 1773.6], [2408.6, 1816.2, 'o'], [2398.6, 1857.7, 'o'], [2347.2, 1857.7, 'smooth'], [2223.3, 1857.7, 'o'], [2195, 1745.1, 'o'], [2181.1, 1644.2]];
  const turn = (q, [x, y, t]) => { const dx = x - 2347.2, dy = y - 1857.7, [X, Y] = [[dx, dy], [-dy, dx], [-dx, -dy], [dy, -dx]][q], p = [Math.round((500 + X) * 100) / 100, Math.round((500 + Y) * 100) / 100]; return t ? [...p, t] : p; };
  const bad = [];
  for (let q = 0; q < 4; q++) for (let w = 100; w <= 150; w += 5) {
    const st = { points: base.map((p) => turn(q, p)), widths: [w, w, w * 1.28].map((v) => Math.round(v * 100) / 100), cap: 'butt' };
    const found = (await strokeFindings(st)).filter((c) => c !== 'missingExtremum');
    if (found.length) bad.push(`${q}/${w}: ${found.join(' ')}`);
  }
  assert.deepEqual(bad, []);
});

test('stroke: a sharp join where one master folds is trimmed in both, each at its own crossing, never at the midpoint of its ends (#339, Fable\'s plan review, finding 2)', async () => {
  // A fold fuzz (17 December 2026, seed 1, stroke 73): the inner side of the second curve folds in Light only. At a sharp
  // join the two ends are 2h·sin(turn/2) apart, so Bold, which does not fold, is cut where its own sides cross. On main the
  // stroke had two zero handles in Light and its masters parted after addExtremes.
  const st = { points: [[401.46, 400.83], [478.44, 447.86, 'smooth'], [507.93, 502.48, 'o'], [460.68, 545.32, 'o'], [440.72, 553.53, 'smooth'], [362.81, 559.61, 'o'], [291.86, 600.66, 'o'], [247.77, 665.18]], widths: [{ Light: 104.27, Bold: 42.23 }, { Light: 83.76, Bold: 33.92 }, { Light: 95.31, Bold: 38.6 }, { Light: 96.46, Bold: 39.07 }], cap: 'round' };
  const masters = ['Light', 'Bold'].map((m) => ({ skeleton: { points: st.points }, widths: st.widths.map((w) => w[m]) }));
  const plan = strokePlan({ points: st.points }, { cap: ['round', 'round'], masters });
  assert.equal(plan.joins[1].left, 'trim');
  // Bold alone does not fold there, so its own plan keeps the pivot.
  assert.equal(strokePlan({ points: st.points }, { cap: ['round', 'round'], masters: [masters[1]] }).joins[1].left, 'pivot');
  for (const m of masters) {
    const { paths } = expandStroke({ points: st.points }, { widths: m.widths, cap: ['round', 'round'], plan });
    const near = paths[0].points.filter((p) => p[2] === 'corner' && Math.hypot(p[0] - 440.72, p[1] - 553.53) < m.widths[2]);
    const node = near.find((p) => onOffset(st.points, m.widths, 1, p) < 0.01 && onOffset(st.points, m.widths, 2, p) < 0.01);
    assert.ok(node, `the trimmed node lies on both sides in ${m.widths[0]}`);
  }
  assert.deepEqual((await strokeFindings(st)).filter((c) => c !== 'missingExtremum'), []);
});

test('stroke: a smooth node where only one master folds is not trimmed, so addExtremes splits both masters alike (#339)', () => {
  // Happy 27's last two curves at 130 in Light, where the side folds, and 60 in Bold, where it does not. Trimmed in Light
  // alone, the masters' pieces had different extremes and parted after addExtremes in a fold fuzz. Main trims nothing, so
  // the first assertion fails there; the second fails with the every-master rule removed.
  const pts = [[561.4, 415.9], [561.4, 458.5, 'o'], [551.4, 500, 'o'], [500, 500, 'smooth'], [376.1, 500, 'o'], [347.8, 387.4, 'o'], [333.9, 286.5]];
  const masters = [130, 60].map((w) => ({ skeleton: { points: pts }, widths: [w, w, w * 1.28] }));
  assert.equal(strokePlan({ points: pts }, { masters: [masters[0]] }).joins[0].left, 'trim');
  assert.equal(strokePlan({ points: pts }, { masters }).joins[0].left, 'merge');
});

test('stroke: a curve whose side folds whole is dropped when its neighbours cross, in two masters: Happy\'s stroke 10 with a wider Bold (#339)', async () => {
  // At 160 units the bottom curve's inner side folds along all of it, so no join of its own has a crossing where both sides
  // run forward; it is dropped because its neighbours, two lines, cross in both masters. On main, and with only a join's
  // crossing able to start a drop, the side kept its loop and addExtremes left a zero handle in each master.
  const n = HAPPY10.points.filter((p) => p[2] !== 'o').length;
  const masters = [139.2, 160].map((w) => ({ skeleton: { points: HAPPY10.points }, widths: Array(n).fill(w) }));
  assert.deepEqual(strokePlan({ points: HAPPY10.points }, { cap: ['round', 'round'], masters: [masters[1]] }).drop, { left: [2], right: [] });
  const plan = strokePlan({ points: HAPPY10.points }, { cap: ['round', 'round'], masters });
  assert.deepEqual(plan.drop, { left: [2], right: [] });
  assert.deepEqual((await strokeFindings({ points: HAPPY10.points, width: { Light: 139.2, Bold: 160 }, cap: 'round' })).filter((c) => c !== 'missingExtremum'), []);
});

test('stroke: a drop the grid refuses leaves the side as it was (#339)', async () => {
  // A guard from the fold fuzz (seed 2, strokes 1768 and 3782; main draws both with no zero handle): dropping the folded
  // middle curve would leave the first piece 2 units long, or trimmed with a handle that rounds onto its node, and the grid
  // test refuses it. A drop whose joins have no crossing of their own has no cut to undo, so it was kept once refused; a
  // refused drop is now remembered (the test fails with that removed).
  const a = { points: [[408.03, 408.17], [408.03, 375.42, 'o'], [412.81, 342.84, 'o'], [422.2, 311.47, 'smooth'], [498.11, 252.38, 'o'], [524.38, 265.14, 'o'], [531.5, 359.91, 'smooth'], [374.45, 513.17]], widths: [{ Light: 94.27, Bold: 59.27 }, { Light: 86.41, Bold: 54.33 }, { Light: 106.17, Bold: 66.76 }, { Light: 103.09, Bold: 64.82 }], cap: 'square' };
  const b = { points: [[403.09, 403.73], [403.09, 378.26, 'o'], [407.85, 353.01, 'o'], [417.14, 329.3, 'smooth'], [433.8, 315.71, 'o'], [455.69, 310.32, 'o'], [476.76, 314.61, 'smooth'], [481.91, 315.66, 'o'], [487.19, 316, 'o'], [492.44, 315.6]], widths: [{ Light: 140.33, Bold: 150.77 }, { Light: 175.99, Bold: 189.08 }, { Light: 143.79, Bold: 154.49 }, { Light: 162.78, Bold: 174.89 }], cap: 'square' };
  for (const st of [a, b]) {
    const masters = ['Light', 'Bold'].map((m) => ({ skeleton: { points: st.points }, widths: st.widths.map((w) => w[m]) }));
    assert.equal(strokePlan({ points: st.points }, { cap: ['square', 'square'], masters }).drop, undefined);
    assert.deepEqual((await strokeFindings({ points: st.points, widths: st.widths, cap: 'square' }, { extremes: false })).filter((c) => c !== 'missingExtremum'), []);
  }
});

test('stroke: a drop never cuts round the eye of a tight loop: the outline stays on the region the skeleton sweeps (#339, Fable\'s review of #485, finding 1)', () => {
  // A script loop at 12 units. The small curve at its turn is swallowed, and its neighbours' inner sides cross twice: just
  // by it, and at the loop's own crossing, the whole eye away. Cut at the second, the outline filled about 1,300 square
  // units of the eye, ink 12.3 units from the stroke (main 1.1 by this measure). A cut that is not a fold's own now takes at
  // most three half-widths of arc off either piece, and only what lies inside the stroke.
  const points = [[403.61, 409], [404.7, 319.39, 'o'], [261.14, 250.03, 'o'], [199.7, 280.15, 'smooth'], [195.49, 282.21, 'o'], [194.7, 290.98, 'o'], [198.07, 293.79, 'smooth'], [240.83, 329.36, 'o'], [284.09, 299.46, 'o'], [293.82, 263.52]];
  const widths = [12, 12.06, 12.94, 9.42];
  const { paths } = expandStroke({ points }, { widths, cap: ['round', 'round'] });
  assert.ok(sweptError(points, widths, paths) < 2);
});

/** The winding number of a closed outline's contours, flattened, at (x, y). */
function windingAt(paths, x, y) {
  const bez = (c, t) => { const u = 1 - t; return [0, 1].map((k) => u * u * u * c[0][k] + 3 * u * u * t * c[1][k] + 3 * u * t * t * c[2][k] + t * t * t * c[3][k]); };
  let w = 0;
  for (const { points: P } of paths) {
    const poly = [], n = P.length;
    let j = P.findIndex((q) => q[2] !== 'o');
    for (let c = 0; c < n;) {
      if (P[(j + 1) % n][2] === 'o') { const cb = [0, 1, 2, 3].map((k) => P[(j + k) % n]); for (let s = 0; s < 24; s++) poly.push(bez(cb, s / 24)); j += 3; c += 3; } else { poly.push(P[j % n]); j++; c++; }
    }
    poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; if ((a[1] <= y) !== (b[1] <= y) && a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) > x) w += b[1] > a[1] ? 1 : -1; });
  }
  return w;
}

test('stroke: a closed stroke runs right side forward and left side back, so the closed D\'s counter stays ink (#488, Fable\'s plan review, finding 1)', () => {
  // A D-shaped bowl whose Bold width closes its counter: the inner side's offsets cross and its contour inverts. Turned by its
  // node polygon's area (orient), that contour ran clockwise and cut a hole of about 5,510 square units out of solid ink:
  // winding 0 at (385, 400), 31.5 units from the skeleton where the half-width is over 33. By construction it is ink.
  const points = [[400, 486.73], [371.42, 486.73, 'o'], [353.52, 454.85, 'o'], [353.52, 400, 'smooth'], [353.52, 342.47, 'o'], [368.8, 313.27, 'o'], [400, 313.27]];
  const { paths } = expandStroke({ points, closed: true }, { widths: [65.95, 74.83, 80.35], join: 'round' });
  assert.notEqual(windingAt(paths, 385, 400), 0);
  // A counter that stays open keeps its hole, and the ink around it is filled.
  const open = expandStroke({ points: circle(200), closed: true }, { widths: [40, 40, 40, 40] }).paths;
  assert.equal(windingAt(open, 0, 0), 0);
  assert.notEqual(windingAt(open, 200, 0), 0);
  // Outer counterclockwise and counter clockwise, which a winding test alone cannot tell from both reversed (Fable's review of #493, note 4).
  const sign = (P) => Math.sign(P.reduce((a, q, i) => { const r = P[(i + 1) % P.length]; return a + q[0] * r[1] - r[0] * q[1]; }, 0)); // control polygon, y up
  assert.deepEqual(open.map((p) => sign(p.points)), [-1, 1], 'the counter (the left side) clockwise, the outer contour counterclockwise');
});

/** An ellipse as a closed skeleton, to two decimals. */
const oval = (cx, cy, rx, ry) => circle(1).map(([x, y, t]) => [Math.round((cx + x * rx) * 100) / 100, Math.round((cy + y * ry) * 100) / 100, ...(t ? [t] : [])]);

test('stroke: a round whose width closes its counter keeps its ink at the fold, and check says the counter closed (#538)', async () => {
  // The half-width is just over the short radius, so the inner side folds at the ends. Fitted along the skeleton's level or plumb
  // tangent it was a lobe of the wrong sign, which cut 4 to 16 % of the ink away with no finding. Every point on the skeleton's
  // own long axis, inside the ends, is ink. At 50.4 the counter's contour is 0.4 units wide and rounds flat.
  for (const [rx, ry, widths] of [[150, 25, [50, 50.4, 51, 52, 55, 60, 67.5, 75]], [32.55, 151.88, [65.4, 66.4, 71.6, 78.1, 87.9, 130]]]) {
    const points = oval(400, 400, rx, ry);
    for (const w of widths) {
      const { paths, plan } = expandStroke({ points, closed: true }, { widths: [w, w, w, w] });
      assert.ok(plan.free, `${rx} by ${ry} at ${w}: freed`);
      for (let k = -19; k <= 19; k++) {
        const x = rx > ry ? 400 + (rx * k) / 20 : 400.3, y = rx > ry ? 400.3 : 400 + (ry * k) / 20;
        assert.notEqual(windingAt(paths, x, y), 0, `${rx} by ${ry} at ${w}: ink at ${x}, ${y}`);
      }
      const codes = await strokeFindings({ points, closed: true, width: w });
      assert.ok(codes.length && codes.every((c) => c === 'wrongDirection' || c === 'zeroArea'), `${rx} by ${ry} at ${w}: ${codes}`);
    }
  }
  // A width that leaves the counter open is drawn as before.
  assert.equal(strokePlan({ points: oval(400, 400, 150, 25), closed: true }, { widths: [40, 40, 40, 40] }).free, undefined);
});

/** Strokes of the closed fuzz on which one rule of the freed plan decides: [points, widths in Light and Bold, join]. */
const FREED = {
  round13: [oval(349.345, 392.905, 242.355, 56.575), [[72.34, 178.71], [129.63, 320.26], [54, 133.41], [91.63, 226.39]], 'bevel'],
  round38: [oval(344.37, 365.085, 46.38, 103.695), [[60.95, 83.58], [97.29, 133.4], [48.85, 66.98], [84.94, 116.47]], 'miter'],
  round46: [oval(421.375, 433.785, 109.065, 254.665), [[120.83, 353.5], [116.13, 339.76], [72.45, 211.96], [57.22, 167.41]], 'miter'],
  round49: [oval(448.99, 333.465, 160.26, 271.175), [[139.39, 405.29], [146.3, 425.4], [138.98, 404.09], [134.43, 390.88]], 'miter'],
  round167: [oval(335.77, 479.98, 264.64, 80.38), [[146.39, 229.03], [47.51, 74.33], [55.28, 86.5], [80.94, 126.63]], 'round'],
  constant194: [oval(327.76, 423.11, 202.54, 76.58), [[143.15, 401.45], [143.15, 401.45], [143.15, 401.45], [143.15, 401.45]], 'bevel'],
  d2: [[[333.66, 382.89], [385.28, 382.89, 'o'], [441.08, 358.98, 'o'], [441.08, 336.52, 'smooth'], [441.08, 314.05, 'o'], [385.28, 290.14, 'o'], [333.66, 290.14]], [[57.32, 120.65], [21.82, 45.94], [47.7, 100.42]], 'round'],
  d233: [[[421.22, 444.12], [464.12, 444.12, 'o'], [486.87, 441.42, 'o'], [486.87, 433.07, 'smooth'], [486.87, 424.72, 'o'], [464.12, 422.01, 'o'], [421.22, 422.01]], [[16.22, 29.73], [24.39, 44.7], [6.5, 11.91]], 'round'],
  round276: [[[347.45, 202.97, 'smooth'], [436.44, 202.97, 'o'], [508.59, 280.05, 'o'], [508.59, 375.14, 'smooth'], [508.59, 470.23, 'o'], [436.44, 547.31, 'o'], [347.45, 547.31, 'smooth'], [258.45, 547.31, 'o'], [186.31, 470.23, 'o'], [186.31, 375.14, 'smooth'], [186.31, 280.05, 'o'], [258.45, 202.97, 'o']], [[29.09, 85.34], [153.72, 451], [149.59, 438.87], [149.25, 437.9]], 'round'],
  d58: [[[447.28, 582.39], [381.91, 582.39, 'o'], [290.37, 511.44, 'o'], [290.37, 471.15, 'smooth'], [290.37, 430.85, 'o'], [381.91, 359.9, 'o'], [447.28, 359.9]], [[114.94, 203.06], [30.7, 54.24], [76.42, 135.01]], 'miter'],
  bowl62: [[[402.27, 336.49], [469.41, 313.51, 'o'], [508.44, 342.39, 'o'], [518.83, 372.75, 'smooth'], [529.22, 403.1, 'o'], [516.09, 449.85, 'o'], [448.96, 472.83]], [[94.99, 240.54], [88.99, 225.35], [65.73, 166.45]], 'round'],
};
const freedPlan = ([points, widths, join], order = [0, 1]) => {
  const skeleton = { points, closed: true };
  return strokePlan(skeleton, { join, masters: order.map((m) => ({ skeleton, widths: widths.map((w) => w[m]) })) });
};

test('stroke: a closed stroke\'s folded ends are freed only where that wins ink back and every master holds (#538)', async () => {
  const findings = ([points, widths, join], extremes) => strokeFindings({ points, widths: widths.map(([Light, Bold]) => ({ Light, Bold })), join, closed: true }, { extremes });
  // Freed: no handle rounds onto its node, whether the end folds in one master only (d2), or the handles aim at the tip (round38).
  for (const name of ['round38', 'round167', 'd2']) {
    assert.ok(freedPlan(FREED[name]).free, `${name}: freed`);
    for (const extremes of [false, true]) assert.deepEqual((await findings(FREED[name], extremes)).filter((c) => c !== 'wrongDirection'), [], `${name}, addExtremes ${extremes}`);
  }
  // Not freed, each for one rule: a handle would round onto its node (constant194), a counter would pair in reverse across the
  // masters (round13), no ink is won (round49), more of it goes wrong (d233), or some goes deeper wrong than a trim may (round46).
  for (const name of ['constant194', 'round13', 'round49', 'd233', 'round46']) assert.equal(freedPlan(FREED[name]).free, undefined, name);
});

test('stroke: a folded end is aimed at a tip only where it is level or plumb, between two curves, with its segment\'s other end kept (#538)', async () => {
  const tips = (name) => Object.values(freedPlan(FREED[name]).free ?? {}).flat().filter((key) => key.endsWith(':tip'));
  // A D: its line runs from node 2 to node 0, so only the ends at node 1 lie between two curves.
  const d = tips('d58');
  assert.ok(d.length && d.every((key) => key === '0:1:tip' || key === '1:0:tip'), `beside a line: ${d}`);
  assert.deepEqual(tips('bowl62'), [], 'the folded end is at a slant');
  // Bold's half-width is past both radii, so both ends of two segments fold. Freed, the masters were compatible as drawn and
  // paired in reverse once addExtremes split the sides (the review of #656).
  assert.deepEqual(tips('round276'), [], 'both ends of a segment fold');
  const [points, widths, join] = FREED.round276;
  const found = await strokeFindings({ points, widths: widths.map(([Light, Bold]) => ({ Light, Bold })), join, closed: true });
  assert.ok(!found.includes('incompatible'), String(found));
  // A plan given by hand may name both ends; it is drawn, not read in a circle.
  const given = { ...strokePlan({ points: circle(60), closed: true }, { widths: [240, 240, 240, 240] }), free: { left: ['0:0:tip', '0:1:tip'], right: [] } };
  assert.ok(expandStroke({ points: circle(60), closed: true }, { widths: [240, 240, 240, 240], plan: given }).paths.length);
});

test('stroke: a width refused in one master of a closed round names that master (#538)', async () => {
  const points = oval(400, 400, 150, 25);
  for (const [width, master] of [[{ Light: 52, Bold: 0 }, 'Bold'], [{ Light: 0, Bold: 52 }, 'Light']]) {
    await assert.rejects(strokeFindings({ points, width, closed: true }), new RegExp(`every stroke width must be above 0[^]*in master ${master}`));
  }
});

test('stroke: a freed plan does not depend on the master named first or the node the skeleton starts at (#538)', () => {
  for (const name of ['round38', 'round167']) {
    const [points, widths, join] = FREED[name];
    const draw = (pts, ws, order) => {
      const plan = freedPlan([pts, ws, join], order);
      return [0, 1].map((m) => expandStroke({ points: pts, closed: true }, { widths: ws.map((w) => w[m]), plan }).paths.map((p) => p.points.map((q) => `${Math.round(q[0])},${Math.round(q[1])}`).sort()));
    };
    const first = draw(points, widths, [0, 1]);
    assert.deepEqual(draw(points, widths, [1, 0]), first, `${name}: Bold first`);
    for (let k = 1; k < 4; k++) assert.deepEqual(draw([...points.slice(3 * k), ...points.slice(0, 3 * k)], [...widths.slice(k), ...widths.slice(0, k)], [0, 1]), first, `${name}: from node ${k}`);
  }
});

test('stroke: a closed stroke\'s contours run the same way in every master, so its nodes pair in order (#488, Fable\'s plan review, finding 1)', () => {
  // Fable's bowl fuzz, seed 1, stroke 26. Light's counter had a node-polygon area of +729 and Bold's -551, so orient turned
  // one master's counter and not the other's: paired by index its nodes sat 82.4 units apart, against 8.1 reversed, and
  // check saw nothing, since the node types read the same either way.
  const points = [[416.08, 382.95, 'smooth'], [455.71, 420.33, 'o'], [478.51, 455.1, 'o'], [469.05, 465.13, 'smooth'], [458.16, 476.67, 'o'], [416, 447.32, 'o'], [383.92, 417.05, 'smooth'], [341.21, 376.77, 'o'], [321.88, 344.49, 'o'], [330.95, 334.87, 'smooth'], [342.02, 323.13, 'o'], [366.54, 336.22, 'o']];
  const skeleton = { points, closed: true };
  const widths = { Light: [24.99, 25.02, 50.92, 27.72], Bold: [39.49, 40.31, 69.11, 42.61] };
  const plan = strokePlan(skeleton, { join: 'round', masters: Object.values(widths).map((w) => ({ skeleton, widths: w })) });
  const [light, bold] = Object.values(widths).map((w) => expandStroke(skeleton, { widths: w, join: 'round', plan }).paths.map((p) => p.points.filter((q) => q[2] !== 'o')));
  for (const k of [0, 1]) {
    const a = light[k], b = bold[k];
    assert.equal(a.length, b.length);
    const apart = (bb) => a.reduce((s, q, j) => s + Math.hypot(q[0] - bb[j][0], q[1] - bb[j][1]), 0) / a.length;
    assert.ok(apart(b) < apart([b[0], ...b.slice(1).reverse()]), `contour ${k}: paired in order ${apart(b).toFixed(1)} units apart`);
  }
});

test('stroke: a D whose counter inverts in one master only stays compatible (#488)', async () => {
  // Fable's bowl fuzz, seed 1, stroke 106: a D at one width per master. orient turned Bold's counter but not Light's, and
  // check reported incompatible, structureDiffers and wrongDirection; by construction it reports none.
  const st = { points: [[400, 430.75], [355.48, 430.75, 'o'], [324.3, 418.94, 'o'], [324.3, 400, 'smooth'], [324.3, 380.93, 'o'], [364.25, 369.25, 'o'], [400, 369.25]], widths: [{ Light: 27.39, Bold: 34.5 }, { Light: 27.39, Bold: 34.5 }, { Light: 27.39, Bold: 34.5 }], join: 'bevel', closed: true };
  assert.deepEqual((await strokeFindings(st, { extremes: false })).filter((c) => c !== 'missingExtremum'), []);
});

test('stroke: a closed bowl is trimmed where its side folds, in both masters, and loses main\'s zero handles (#488)', async () => {
  // The issue's bowl. Untrimmed, its inner side made a loop at the first join, which addExtremes split into pieces whose
  // handles rounded onto their nodes in Bold (two zeroHandle on main). Trimmed there in Light and Bold alike, the masters
  // keep one structure and check finds nothing after addExtremes.
  const bowl = { points: [[378.62, 400.46], [377.76, 360.43, 'o'], [386.38, 315.57, 'o'], [398.18, 315.32, 'smooth'], [408.91, 315.09, 'o'], [420.46, 356.73, 'o'], [421.38, 399.54]], closed: true, join: 'bevel', widths: [{ Light: 23.43, Bold: 36.77 }, { Light: 15.36, Bold: 20.96 }, { Light: 12.19, Bold: 16.58 }] };
  const skeleton = { points: bowl.points, closed: true };
  const masters = ['Light', 'Bold'].map((m) => ({ skeleton, widths: bowl.widths.map((w) => w[m]) }));
  const plan = strokePlan(skeleton, { join: 'bevel', masters });
  assert.equal(plan.joins[0].left, 'trim');
  const counts = masters.map(({ widths }) => expandStroke(skeleton, { widths, join: 'bevel', plan }).paths.map((p) => p.points.filter((q) => q[2] !== 'o').length));
  assert.deepEqual(counts, [[7, 5], [7, 5]]);
  assert.deepEqual((await strokeFindings(bowl, { extremes: false })).filter((c) => c !== 'missingExtremum'), []);
  assert.deepEqual(await strokeFindings(bowl), []);
});

test('stroke: a D whose width closes its counter is left untrimmed, and is ink where it reads as wrongDirection (#339, #488, Fable\'s review of #485, finding 2)', async () => {
  // A D 55 units across at a width of 57.45 has no counter left: by construction its inner contour runs with the outer
  // one, so the ink is whole and check reports wrongDirection, where orient turned it clockwise and cut 13 % of the stroke
  // out of the ink with no finding (#488). No crossing of its folded side passes the trims' tests, so it keeps its joins.
  const d = { points: [[401.72, 418.79], [377.6, 450.54], [353.51, 440.11, 'o'], [346.84, 416.32, 'o'], [371.14, 397.76]], closed: true, width: 57.45 };
  const plan = strokePlan({ points: d.points, closed: true }, { widths: [57.45, 57.45, 57.45] });
  assert.ok(plan.joins.every((j) => j.left !== 'trim' && j.right !== 'trim') && !plan.drop);
  assert.deepEqual((await strokeFindings(d, { extremes: false })).filter((c) => c !== 'missingExtremum'), ['wrongDirection', 'wrongDirection']); // one in each master
  const { paths } = expandStroke({ points: d.points, closed: true }, { widths: [57.45, 57.45, 57.45] });
  assert.notEqual(windingAt(paths, 375, 422), 0, 'the middle of the D, 20 units from its skeleton at a half-width of 28.7');
});

/** A closed skeleton started at its k-th node, with its widths turned alike. */
function startAt(points, widths, k) {
  const at = points.map((p, i) => (p[2] !== 'o' ? i : -1)).filter((i) => i >= 0)[k];
  return { points: [...points.slice(at), ...points.slice(0, at)], widths: [...widths.slice(k), ...widths.slice(0, k)] };
}
/** An outline's nodes as a sorted list, to compare outlines drawn from different start nodes. */
const nodeSet = (paths) => JSON.stringify(paths.map((p) => p.points.filter((q) => q[2] !== 'o').map((q) => `${q[0].toFixed(3)},${q[1].toFixed(3)}`).sort()).sort());

test('stroke: a closed stroke is trimmed across its closing join, and draws the same outline from every start node (#488)', async () => {
  // #485's hook closed by two lines: its right side's middle curve is swallowed and dropped. From the six start nodes the
  // dropped piece is 1, 0, 5, 4, 3 and 2, so a drop at piece 0 and the trims either side of the closing join are drawn.
  // With the trim before a dropped piece read as p - 1 instead of round the side, start node 1 differs.
  const points = [[409.87, 412.99], [531.47, 244.9, 'smooth'], [546.58, 224.02, 'o'], [523.2, 200.68, 'o'], [508.21, 201.18, 'smooth'], [491.03, 201.76, 'o'], [481.14, 206.07, 'o'], [472, 211.03], [250, 150], [250, 420]];
  const outlines = new Set(), drops = [];
  for (let k = 0; k < 6; k++) {
    const st = startAt(points, Array(6).fill(67.93), k), skeleton = { points: st.points, closed: true };
    const plan = strokePlan(skeleton, { masters: [{ skeleton, widths: st.widths }] });
    drops.push(plan.drop?.right[0]);
    outlines.add(nodeSet(expandStroke(skeleton, { widths: st.widths, plan }).paths));
  }
  assert.deepEqual(drops, [1, 0, 5, 4, 3, 2]);
  assert.equal(outlines.size, 1);
  assert.ok(!(await strokeFindings({ points, closed: true, width: 67.93 })).includes('zeroHandle'), 'main has two after addExtremes');
});

test('stroke: a narrow O is trimmed at the folds by its ends and fills ink there (#488)', () => {
  // 65.1 by 303.76 at 56: the inner side folds near the top and bottom. Main drew the fold as a loop that left a hole in
  // ink 3 units from the skeleton's axis (3.2 % of the stroke missing); trimmed, the point is ink.
  const points = circle(1).map(([x, y, t]) => (t ? [400 + x * 32.55, 400 + y * 151.88, t] : [400 + x * 32.55, 400 + y * 151.88]));
  const plan = strokePlan({ points, closed: true }, { widths: [56, 56, 56, 56] });
  assert.deepEqual(plan.joins.map((j) => j.left), ['merge', 'trim', 'merge', 'trim']);
  assert.notEqual(windingAt(expandStroke({ points, closed: true }, { widths: [56, 56, 56, 56], plan }).paths, 402, 289), 0);
});

test('stroke: a closed trim is refused where a kept line would run backwards between its cuts in one master (#488, Fable\'s review of the redesign, blocking 2)', () => {
  // A rounded triangle whose width closes its counter in Bold only. Every arc dropped, Bold's lines ran from 0.8 back to 0.2,
  // so Bold drew two corners with no crossing, the instance between the masters lost ink and the outline moved with the start
  // node. Every master drawn here meets at a crossing, and every start node draws the same outline.
  const points = [[479.63, 470.64, 'smooth'], [482.45, 484.5, 'o'], [473.78, 492.16, 'o'], [460.37, 487.67, 'smooth'], [299.01, 433.65, 'smooth'], [285.6, 429.16, 'o'], [283.29, 417.82, 'o'], [293.89, 408.45, 'smooth'], [421.36, 295.71, 'smooth'], [431.95, 286.35, 'o'], [442.92, 290.02, 'o'], [445.74, 303.88, 'smooth']];
  const outlines = new Set();
  for (let k = 0; k < 6; k++) {
    const st = startAt(points, Array(6).fill(0), k), skeleton = { points: st.points, closed: true };
    const masters = [68.93, 186.88].map((w) => ({ skeleton, widths: Array(6).fill(w) }));
    const plan = strokePlan(skeleton, { join: 'miter', masters });
    for (const { widths } of masters) assert.equal(expandStroke(skeleton, { widths, join: 'miter', plan }).folds.missed, 0, `start ${k}`);
    outlines.add(masters.map(({ widths }) => nodeSet(expandStroke(skeleton, { widths, join: 'miter', plan }).paths)).join());
  }
  assert.equal(outlines.size, 1);
});

test('stroke: a trim is refused where it would leave a contour with no area once rounded (#488, areasHold)', async () => {
  // An oval 315 by 156.58 at 156: the half-width is just under the short radius, so the trimmed counter is a sliver that
  // rounding flattens (zeroArea in both masters). It keeps main's outline.
  const points = circle(1).map(([x, y, t]) => (t ? [400 + x * 157.5, 400 + y * 78.29, t] : [400 + x * 157.5, 400 + y * 78.29]));
  const plan = strokePlan({ points, closed: true }, { widths: [156, 156, 156, 156] });
  assert.ok(plan.joins.every((j) => j.left !== 'trim' && j.right !== 'trim'));
  assert.ok(!(await strokeFindings({ points, closed: true, width: 156 })).includes('zeroArea'));
});

test('stroke: a trim is refused where a curve it draws would round a handle onto its node (#488, curvesHold)', async () => {
  // A closed figure-eight (closed fuzz, seed 2, figure-eight 123). planTrims tests the trimmed piece as partCubic draws it,
  // but expandStroke moves the merge node and refits the piece onto its plumb extreme, and Bold's handle rounded onto its
  // node. Tested as drawn, the trim is refused.
  const st = { points: [[324.11, 430.18, 'smooth'], [349.1, 584.46, 'o'], [365.77, 584.46, 'o'], [365.77, 430.18, 'smooth'], [365.77, 275.9, 'o'], [349.1, 275.9, 'o'], [324.11, 430.18, 'smooth'], [299.11, 584.46, 'o'], [282.45, 584.46, 'o'], [282.45, 430.18, 'smooth'], [282.45, 275.9, 'o'], [299.11, 275.9, 'o']], widths: [{ Light: 83.23, Bold: 163.23 }, { Light: 67.59, Bold: 132.56 }, { Light: 80.72, Bold: 158.31 }, { Light: 106.84, Bold: 209.54 }], join: 'miter', closed: true };
  assert.ok(!(await strokeFindings(st, { extremes: false })).includes('zeroHandle'));
});

/** A closed figure-eight that trimsHold alone refuses (closed fuzz, seed 1, figure-eight 20): trimmed, both outlines stray. */
const CLOSED_STRAY = { points: [[488.82, 468.2, 'smooth'], [572.55, 601.7, 'o'], [628.38, 601.7, 'o'], [628.38, 468.2, 'smooth'], [628.38, 334.7, 'o'], [572.55, 334.7, 'o'], [488.82, 468.2, 'smooth'], [405.08, 601.7, 'o'], [349.25, 601.7, 'o'], [349.25, 468.2, 'smooth'], [349.25, 334.7, 'o'], [405.08, 334.7, 'o']], widths: [{ Light: 91.18, Bold: 144.95 }, { Light: 32.37, Bold: 51.45 }, { Light: 64.6, Bold: 102.69 }, { Light: 85.83, Bold: 136.45 }], join: 'miter' };

test('stroke: a trim is refused where its outline strays further from the stroke than the untrimmed one (trimsHold)', async () => {
  // Fable's two-curve fixtures, open strokes refused by trimsHold alone: with it passing every plan, both trim. And a closed
  // figure-eight it refuses (CLOSED_STRAY below).
  const { fuzzStrokes } = await import('../scripts/stroke-fuzz.mjs');
  for (const [seed, i] of [[1, 2152], [2, 783]]) {
    const args = fuzzStrokes('twocurve', seed, i + 1)[i], skeleton = { points: args.points };
    const plan = strokePlan(skeleton, { cap: [args.cap, args.cap], masters: ['Light', 'Bold'].map((m) => ({ skeleton, widths: args.widths.map((w) => w[m]) })) });
    assert.ok(plan.joins.every((j) => j.left !== 'trim' && j.right !== 'trim'), `twocurve ${seed}/${i}`);
  }
  const skeleton = { points: CLOSED_STRAY.points, closed: true };
  const plan = strokePlan(skeleton, { join: CLOSED_STRAY.join, masters: ['Light', 'Bold'].map((m) => ({ skeleton, widths: CLOSED_STRAY.widths.map((w) => w[m]) })) });
  assert.ok(plan.joins.every((j) => j.left !== 'trim' && j.right !== 'trim'), 'the closed figure-eight');
});

/** Closed fuzz seed 1, star 8: a 12-node star whose untrimmed outline is wrong deep in the loops at every inner node. */
const STAR_8 = { points: [[504.81, 204.12, 'smooth'], [536.03, 210.48, 'o'], [506.34, 270.43, 'o'], [530.2, 291.55, 'smooth'], [554.06, 312.66, 'o'], [609.95, 275.91, 'o'], [620.06, 306.13, 'smooth'], [630.16, 336.35, 'o'], [563.4, 340.6, 'o'], [557.04, 371.83, 'smooth'], [550.68, 403.05, 'o'], [610.46, 433.08, 'o'], [589.34, 456.94, 'smooth'], [568.22, 480.8, 'o'], [531.15, 425.11, 'o'], [500.93, 435.21, 'smooth'], [470.72, 445.31, 'o'], [474.6, 512.1, 'o'], [443.37, 505.74, 'smooth'], [412.15, 499.38, 'o'], [441.85, 439.43, 'o'], [417.99, 418.32, 'smooth'], [394.13, 397.2, 'o'], [338.23, 433.95, 'o'], [328.13, 403.73, 'smooth'], [318.02, 373.52, 'o'], [384.79, 369.26, 'o'], [391.15, 338.04, 'smooth'], [397.51, 306.82, 'o'], [337.73, 276.78, 'o'], [358.85, 252.92, 'smooth'], [379.96, 229.07, 'o'], [417.03, 284.75, 'o'], [447.25, 274.65, 'smooth'], [477.47, 264.55, 'o'], [473.59, 197.76, 'o']], widths: [{ Light: 97.16, Bold: 116.43 }, { Light: 105.06, Bold: 125.9 }, { Light: 97.27, Bold: 116.56 }, { Light: 63.08, Bold: 75.59 }, { Light: 67.55, Bold: 80.95 }, { Light: 111.3, Bold: 133.37 }, { Light: 89.57, Bold: 107.33 }, { Light: 85.43, Bold: 102.38 }, { Light: 75.77, Bold: 90.8 }, { Light: 61.73, Bold: 73.98 }, { Light: 105.21, Bold: 126.07 }, { Light: 121.87, Bold: 146.04 }], join: 'round' };

test('stroke: a trim on a closed stroke gets no cell wrong deeper than its cut depth (#488, the 12-node star)', () => {
  // Closed fuzz seed 1, star 8. Its untrimmed outline is wrong deep in the loops at every inner node, so measured worst
  // against worst a trim was let cut the outer side of a lobe 8 units into real ink in Light; (618, 432) lies 7 units
  // inside the swept stroke and was paper.
  const st = STAR_8;
  const skeleton = { points: st.points, closed: true };
  const plan = strokePlan(skeleton, { join: st.join, masters: ['Light', 'Bold'].map((m) => ({ skeleton, widths: st.widths.map((w) => w[m]) })) });
  assert.ok(plan.joins.some((j) => j.left === 'trim' || j.right === 'trim'), 'still trimmed where the cut is shallow');
  const { paths } = expandStroke(skeleton, { widths: st.widths.map((w) => w.Light), plan });
  assert.notEqual(windingAt(paths, 618, 432), 0);
});

/** A fuzz stroke with its points and widths scaled about the origin. */
function scaledStroke(st, k) {
  return { ...st, points: st.points.map(([x, y, t]) => (t ? [x * k, y * k, t] : [x * k, y * k])), widths: st.widths.map((w) => ({ Light: w.Light * k, Bold: w.Bold * k })) };
}
/** A closed fuzz stroke's plan, made from both masters. */
function closedPlan(st) {
  const skeleton = { points: st.points, closed: true };
  return strokePlan(skeleton, { join: st.join, masters: ['Light', 'Bold'].map((m) => ({ skeleton, widths: st.widths.map((w) => w[m]) })) });
}
/** Which side of each join is trimmed, as one string to compare. */
const trimsOf = (plan) => plan.joins.map((j) => (j.left === 'trim' ? 'L' : '') + (j.right === 'trim' ? 'R' : '')).join('|');

test('stroke: a closed shape is trimmed at the same joins at 1×, 2× and 4× (#543)', () => {
  // Closed fuzz seed 1, rounds 72 and 77. With a cut depth of 2 units at any size, both were trimmed at 1× and refused at
  // 4×, where the measure's own error grows with the shape; a depth that grows with the half-width keeps them trimmed.
  const rounds = {
    72: { points: [[335.82, 80.58, 'smooth'], [367.31, 80.58, 'o'], [392.83, 211.71, 'o'], [392.83, 373.47, 'smooth'], [392.83, 535.24, 'o'], [367.31, 666.37, 'o'], [335.82, 666.37, 'smooth'], [304.34, 666.37, 'o'], [278.82, 535.24, 'o'], [278.82, 373.47, 'smooth'], [278.82, 211.71, 'o'], [304.34, 80.58, 'o']], widths: [{ Light: 147.51, Bold: 375.36 }, { Light: 7.17, Bold: 18.25 }, { Light: 131.12, Bold: 333.64 }, { Light: 30.02, Bold: 76.39 }], join: 'miter' },
    77: { points: [[544.3, 279.55, 'smooth'], [552.29, 299.87, 'o'], [503.79, 337.95, 'o'], [435.96, 364.61, 'smooth'], [368.14, 391.27, 'o'], [306.69, 396.41, 'o'], [298.7, 376.09, 'smooth'], [290.71, 355.77, 'o'], [339.22, 317.68, 'o'], [407.04, 291.03, 'smooth'], [474.86, 264.37, 'o'], [536.31, 259.23, 'o']], widths: [{ Light: 75.68, Bold: 113.22 }, { Light: 80.27, Bold: 120.1 }, { Light: 121.83, Bold: 182.27 }, { Light: 6.57, Bold: 9.83 }], join: 'round' },
  };
  for (const [i, st] of Object.entries(rounds)) {
    const at1 = trimsOf(closedPlan(st));
    assert.match(at1, /[LR]/, `round ${i} is trimmed at 1×`);
    for (const k of [2, 4]) assert.equal(trimsOf(closedPlan(scaledStroke(st, k))), at1, `round ${i} at ${k}×`);
  }
});

test('stroke: a closed trim\'s cut depth grows with the half-width, by a twentieth of it (#543, stars 8 and 21)', () => {
  // Star 8 at 4× keeps the trims it has at 1×: at 2 units it lost them all, and at a tenth of the half-width it gained
  // trims that cut ink, leaving (2472, 1714) paper in Light, 23 units inside the stroke.
  const at4 = scaledStroke(STAR_8, 4), plan = closedPlan(at4);
  assert.equal(trimsOf(plan), trimsOf(closedPlan(STAR_8)));
  const { paths } = expandStroke({ points: at4.points, closed: true }, { widths: at4.widths.map((w) => w.Light), join: at4.join, plan });
  assert.notEqual(windingAt(paths, 2472, 1714), 0);
  // Closed fuzz seed 1, star 21: never trimmed. From 0.065 of the half-width it is trimmed at 2× and 4×, and at a tenth
  // it loses ink in Bold at 4×.
  const star21 = { points: [[286.99, 550.48, 'smooth'], [251.27, 540.71, 'o'], [290.29, 473.48, 'o'], [264.24, 447.16, 'smooth'], [238.2, 420.85, 'o'], [170.56, 459.18, 'o'], [161.16, 423.37, 'smooth'], [151.76, 387.56, 'o'], [229.5, 387.73, 'o'], [239.27, 352.02, 'smooth'], [249.03, 316.3, 'o'], [182.02, 276.9, 'o'], [208.33, 250.85, 'smooth'], [234.64, 224.8, 'o'], [273.36, 292.22, 'o'], [309.18, 282.82, 'smooth'], [344.99, 273.41, 'o'], [345.6, 195.68, 'o'], [381.32, 205.44, 'smooth'], [417.03, 215.21, 'o'], [378.01, 282.44, 'o'], [404.06, 308.76, 'smooth'], [430.11, 335.07, 'o'], [497.74, 296.74, 'o'], [507.14, 332.55, 'smooth'], [516.54, 368.36, 'o'], [438.8, 368.19, 'o'], [429.04, 403.9, 'smooth'], [419.27, 439.62, 'o'], [486.29, 479.02, 'o'], [459.97, 505.07, 'smooth'], [433.66, 531.12, 'o'], [394.94, 463.7, 'o'], [359.13, 473.1, 'smooth'], [323.32, 482.5, 'o'], [322.7, 560.24, 'o']], widths: [{ Light: 65.46, Bold: 147.15 }, { Light: 103.46, Bold: 232.59 }, { Light: 68.05, Bold: 152.98 }, { Light: 46.17, Bold: 103.79 }, { Light: 71.5, Bold: 160.74 }, { Light: 49.78, Bold: 111.92 }, { Light: 44.39, Bold: 99.79 }, { Light: 62.5, Bold: 140.49 }, { Light: 65.13, Bold: 146.43 }, { Light: 94.31, Bold: 212.02 }, { Light: 59.4, Bold: 133.54 }, { Light: 94.79, Bold: 213.1 }], join: 'miter' };
  for (const k of [1, 2, 4]) assert.doesNotMatch(trimsOf(closedPlan(scaledStroke(star21, k))), /[LR]/, `star 21 at ${k}×`);
});

test('stroke: a piece cut by the trim across the closing join counts as cut, from every start node (#543)', () => {
  // Closed fuzz figure-eights 36 (seed 1) and 126 (seed 2): no trim of theirs holds. With a piece's cuts read as p - 1 and
  // p + 1 instead of round the side, each keeps two trims when started at node 1, and none from the other three nodes.
  const eights = {
    36: { points: [[398.08, 420.32, 'smooth'], [442.53, 615.87, 'o'], [472.15, 615.87, 'o'], [472.15, 420.32, 'smooth'], [472.15, 224.78, 'o'], [442.53, 224.78, 'o'], [398.08, 420.32, 'smooth'], [353.64, 615.87, 'o'], [324.01, 615.87, 'o'], [324.01, 420.32, 'smooth'], [324.01, 224.78, 'o'], [353.64, 224.78, 'o']], widths: [{ Light: 116.2, Bold: 161.28 }, { Light: 73.6, Bold: 102.15 }, { Light: 52.74, Bold: 73.2 }, { Light: 5.96, Bold: 8.27 }], join: 'bevel' },
    126: { points: [[342.95, 367.62, 'smooth'], [365.31, 442.62, 'o'], [380.22, 442.62, 'o'], [380.22, 367.62, 'smooth'], [380.22, 292.62, 'o'], [365.31, 292.62, 'o'], [342.95, 367.62, 'smooth'], [320.59, 442.62, 'o'], [305.68, 442.62, 'o'], [305.68, 367.62, 'smooth'], [305.68, 292.62, 'o'], [320.59, 292.62, 'o']], widths: [{ Light: 6.44, Bold: 11.21 }, { Light: 67.13, Bold: 116.93 }, { Light: 24.06, Bold: 41.91 }, { Light: 42.55, Bold: 74.11 }], join: 'round' },
  };
  for (const [i, st] of Object.entries(eights)) for (let k = 0; k < 4; k++) assert.equal(trimsOf(closedPlan({ ...startAt(st.points, st.widths, k), join: st.join })), '|||', `figure-eight ${i} from node ${k}`);
});

test('stroke: a closed D refused at 2 units is trimmed, and fills the ink its fold left paper (#543, D 63 at 2×)', () => {
  // Closed fuzz seed 1, D 63 at twice its size: untrimmed, Bold leaves (836, 826) paper, 37 units inside the stroke.
  const st = scaledStroke({ points: [[336.94, 459.84], [379.66, 459.84, 'o'], [443.63, 442.95, 'o'], [443.63, 425.14, 'smooth'], [443.63, 407.33, 'o'], [379.66, 390.44, 'o'], [336.94, 390.44]], widths: [{ Light: 22.83, Bold: 29.52 }, { Light: 31.15, Bold: 40.27 }, { Light: 54.24, Bold: 70.12 }], join: 'miter' }, 2);
  const plan = closedPlan(st);
  assert.equal(trimsOf(plan), 'R||');
  const { paths } = expandStroke({ points: st.points, closed: true }, { widths: st.widths.map((w) => w.Bold), join: st.join, plan });
  assert.notEqual(windingAt(paths, 836, 826), 0);
});

test('stroke: a trimmed end piece is tested against the grid as it is drawn, from its round cap\'s stop (#339, Fable\'s review of #485, finding 3)', async () => {
  // Fable's free-form fuzz, seed 97, stroke 1718, clean on main. The last curve's inner side stops short of the round cap
  // and is drawn from there along the side's direction; tested from its segment's own end, the trimmed piece passed, and
  // drawn it had a handle past its triangle in Light. Tested as drawn, the join keeps its merge.
  const st = { points: [[569.07, 592.83], [576.21, 493.3, 'o'], [474.05, 409.58, 'o'], [406.12, 409.58, 'smooth'], [402.01, 409.58, 'o'], [390.69, 385.32, 'o'], [391.78, 299.48]], widths: [{ Light: 31.68, Bold: 64.13 }, { Light: 26.81, Bold: 41.22 }, { Light: 52.93, Bold: 83.14 }], cap: 'round' };
  assert.deepEqual((await strokeFindings(st, { extremes: false })).filter((c) => c !== 'missingExtremum'), []);
});

test('stroke: a plan made in Light alone, drawn in Bold where the pieces do not cross, meets on the line\'s own side (#339, Fable\'s review of #485, note 5)', () => {
  // A hook fuzz (seed 1, stroke 1349): the right side's middle curve is dropped in Light, whose plan is drawn in Bold, where
  // the line and the last curve do not cross. The corner then goes where the two end tangents cross behind both ends, so it
  // stays on the line's side; halfway between the two ends it sat 8 units off it.
  const points = [[409.87, 412.99], [531.47, 244.9, 'smooth'], [546.58, 224.02, 'o'], [523.2, 200.68, 'o'], [508.21, 201.18, 'smooth'], [491.03, 201.76, 'o'], [481.14, 206.07, 'o'], [472, 211.03]];
  const plan = strokePlan({ points }, { cap: ['round', 'round'], masters: [{ skeleton: { points }, widths: [67.93, 67.93, 67.93, 67.93] }] });
  assert.deepEqual(plan.drop, { left: [], right: [1] });
  const { paths, folds } = expandStroke({ points }, { widths: [73.71, 73.71, 73.71, 73.71], plan });
  assert.equal(folds.missed, 1);
  // The corner after the line's right side, at the line's half-width from the skeleton line.
  const [x, y] = paths[0].points[1], d = [531.47 - 409.87, 244.9 - 412.99], l = Math.hypot(...d);
  assert.ok(Math.abs(Math.abs(((x - 409.87) * d[1] - (y - 412.99) * d[0]) / l) - 73.71 / 2) < 0.01);
});

test('stroke: a trim is kept only where addExtremes splits every master alike, and cut where both sides still run forward (#339, Fable\'s review of #485, note 5)', async () => {
  // Fable's fold fuzz (seed 1), each clean here after addExtremes. Stroke 942, a line into a tight curve: with only the
  // grid's soundness asked of each master, Light and Bold split differently (incompatible). Stroke 774, three curves: with
  // a cut allowed inside a fold, a zero handle is left.
  const alike = { points: [[406.45, 405.37], [642.41, 405.37], [656.87, 414.08, 'o'], [669.46, 430.85, 'o'], [658.9, 455.95]], widths: [{ Light: 67.85, Bold: 31.61 }, { Light: 67.85, Bold: 31.61 }, { Light: 67.85, Bold: 31.61 }], cap: 'round', join: 'miter' };
  const forward = { points: [[408.9, 402.28], [408.9, 360.04, 'o'], [422.84, 338.96, 'o'], [438.98, 319.77, 'smooth'], [450.89, 305.62, 'o'], [453.69, 257.52, 'o'], [443.15, 241.86, 'smooth'], [438.08, 234.33, 'o'], [443.75, 213.97, 'o'], [456.66, 212.45]], widths: Array(4).fill({ Light: 48.56, Bold: 83.53 }), cap: 'square', join: 'miter' };
  for (const st of [alike, forward]) assert.deepEqual((await strokeFindings(st)).filter((c) => c !== 'missingExtremum'), []);
});

test('stroke: a sharp join is trimmed only where its pieces cross in every master (#339, Fable\'s review of #485, note 5)', async () => {
  // Fable's hook fuzz (seed 21, stroke 2442), two skeletons: the inner side folds by the sharp join in one master and its
  // pieces do not cross in the other. Cut there with the other master's crossing borrowed, addExtremes left a zero handle.
  const P = (l, b) => ({ Light: l, Bold: b });
  const st = { points: [[P(408.28, 406.85), P(419.53, 416.06)], [P(407.03, 405.81), P(503.43, 485.04), 'o'], [P(342.8, 352.68), P(518.3, 497.27), 'o'], [P(289.17, 308.31), P(477.3, 463.56)], [P(318.27, 332.39), P(412.99, 410.68)], [P(281.69, 302.13), P(359.37, 366.6), 'o'], [P(302.61, 319.43), P(294.15, 312.97), 'o'], [P(363.32, 369.65), P(271.65, 294.46)]], widths: [P(101.73, 120.39), P(130.75, 161.45), P(75.33, 79.26), P(108.26, 106.18)], cap: 'butt', join: 'round' };
  assert.ok(!(await strokeFindings(st)).includes('zeroHandle'));
});

// #483, 17 December 2026: 300 two-master strokes from scripts/stroke-fuzz.mjs (twocurve, seed 1), stroked and given their
// extremes, keep one structure in every master once rounded; main left 185 of these 300 incompatible. Zero handles stay at
// or under the 29 strokes measured on this branch (main: 60); the fuzz itself checks them stroke by stroke against main.
test('addExtremes keeps two-master strokes compatible, 300 fuzzed strokes (#483)', async () => {
  const { fuzzStrokes } = await import('../scripts/stroke-fuzz.mjs');
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { runStepsOnFont } = await import('../src/core/compose.js');
  const { roundLayer } = await import('../src/core/model.js');
  const { checkGlyph } = await import('../src/core/checks.js');
  const font = createSampleFont();
  const masters = Object.keys(font.glyphs.n.layers);
  let differ = 0, zero = 0;
  for (const args of fuzzStrokes('twocurve', 1, 300)) {
    const { font: out } = runStepsOnFont(registry, font, masters[0], [
      { op: 'createGlyph', args: { glyph: 'g' } }, { op: 'addStroke', glyph: 'g', args }, { op: 'addExtremes', glyph: 'g', args: {} },
    ]);
    const g = out.glyphs.g;
    const found = checkGlyph({ ...g, layers: Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, roundLayer(l)])) });
    if (found.some((w) => w.code === 'incompatible')) differ++;
    if (found.some((w) => w.code === 'zeroHandle')) zero++;
  }
  assert.equal(differ, 0, 'strokes whose masters differ');
  assert.ok(zero <= 29, `${zero} strokes with a zero handle, more than the 29 measured`);
});
