import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as g from '../src/core/geometry.js';

const C = [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }];

test('cubicAt hits end points and the symmetric middle', () => {
  assert.deepEqual(g.cubicAt(C, 0), { x: 0, y: 0 });
  assert.deepEqual(g.cubicAt(C, 1), { x: 100, y: 0 });
  const m = g.cubicAt(C, 0.5);
  assert.equal(m.x, 50);
  assert.equal(m.y, 75);
});

test('splitCubic halves meet at the split point', () => {
  const [a, b] = g.splitCubic(C, 0.3);
  assert.deepEqual(a[3], b[0]);
  assert.ok(g.dist(a[3], g.cubicAt(C, 0.3)) < 1e-9);
});

test('cubicLength of a straight cubic equals its chord', () => {
  const line = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 30, y: 0 }];
  assert.ok(Math.abs(g.cubicLength(line) - 30) < 1e-6);
});

test('arc-length midpoint differs from t 0.5 on an uneven curve', () => {
  const c = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 100, y: 0 }];
  const t = g.cubicTAtArc(c, 0.5);
  assert.ok(Math.abs(g.cubicAt(c, t).x - 50) < 0.01);
  assert.notEqual(Math.round(t * 100), 50);
});

test('extrema of an arch are at its top', () => {
  assert.deepEqual(g.cubicExtrema(C, 'y').map((t) => Math.round(t * 100) / 100), [0.5]);
});

test('signedTurn is positive for a left turn', () => {
  assert.equal(g.signedTurn({ x: 1, y: 0 }, { x: 0, y: 1 }), 90);
  assert.equal(g.signedTurn({ x: 1, y: 0 }, { x: 0, y: -1 }), -90);
});

test('fitTwoCubics recovers a split curve exactly', () => {
  const [a, b] = g.splitCubic(C, 0.37);
  const fit = g.fitTwoCubics(a, b);
  for (let k = 0; k < 4; k++) assert.ok(g.dist(fit[k], C[k]) < 0.01, `point ${k}`);
});

test('polygonArea is positive counterclockwise', () => {
  assert.equal(g.polygonArea([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), 100);
});

// #499, PR A: the overlap test bucketed on a grid, and one stroke-width rule for hatch and the reader.

/** The pairwise overlap test the bucketed one replaced: every edge of b against every edge of a. */
function crossPairwise(/** @type {any[]} */ a, /** @type {any[]} */ b) {
  for (let j = 0; j < b.length; j++) for (let i = 0; i < a.length; i++) if (g.segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  return false;
}

/** A seeded random number from 0 to 1 (mulberry32). */
function seeded(/** @type {number} */ seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const rect = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const ring = (/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ r, /** @type {number} */ n, /** @type {number} */ wobble = 0, rnd = Math.random) =>
  Array.from({ length: n }, (_, i) => { const t = (2 * Math.PI * i) / n, rr = r + wobble * (rnd() - 0.5); return { x: cx + rr * Math.cos(t), y: cy + rr * Math.sin(t) }; });

test('polygonsCross gives the pairwise answer on shapes that cross and shapes that do not (#499)', async () => {
  const { overlapFont, teeFont } = await import('./helpers.js');
  const { flattenPath } = await import('../src/core/model.js');
  for (const font of [overlapFont(), teeFont()]) {
    for (const glyph of Object.values(font.glyphs)) {
      for (const layer of Object.values(glyph.layers)) {
        const [a, b] = layer.paths.map((p) => flattenPath(p, 12));
        assert.equal(crossPairwise(a, b), true, `${glyph.name}'s two paths overlap`);
        assert.equal(g.polygonsCross(a, b), true, `${glyph.name}: the bucketed test finds the overlap`);
      }
    }
  }
  const cases = {
    'a crossing on a cell border': [rect(0, 0, 100, 100), rect(50, -10, 10, 120)],
    'a long edge over many cells': [ring(0, 0, 100, 400), [{ x: -200, y: -150 }, { x: 200, y: 150 }, { x: 200, y: 160 }]],
    'two paths touching at a point': [rect(0, 0, 10, 10), rect(10, 10, 10, 10)],
    'nested paths': [ring(0, 0, 100, 300), ring(0, 0, 60, 200)],
    'apart': [rect(0, 0, 10, 10), rect(20, 0, 10, 10)],
    'only the closing edge crosses': [[{ x: -50, y: 45 }, { x: -50, y: 55 }, { x: 10, y: 50 }], rect(0, 0, 100, 100)],
    'a two-point line across a square': [[{ x: 5, y: -5 }, { x: 5, y: 15 }], rect(0, 0, 10, 10)],
    'long parallel diagonals that do not cross': [Array.from({ length: 200 }, (_, i) => (i % 2 ? { x: i, y: 1000 + i } : { x: i + 1000, y: i })), Array.from({ length: 200 }, (_, i) => (i % 2 ? { x: i + 3, y: 1003 + i } : { x: i + 1003, y: i + 3 }))],
  };
  for (const [name, [a, b]] of Object.entries(cases)) {
    assert.equal(g.polygonsCross(a, b), crossPairwise(a, b), name);
    assert.equal(g.polygonsCross(b, a), crossPairwise(b, a), `${name}, the other way round`);
  }
  const rnd = seeded(499);
  let yes = 0, no = 0;
  for (let k = 0; k < 500; k++) {
    const a = ring(rnd() * 250, rnd() * 250, 20 + rnd() * 60, 3 + Math.floor(rnd() * 40), rnd() * 30, rnd);
    const b = ring(rnd() * 250, rnd() * 250, 20 + rnd() * 60, 3 + Math.floor(rnd() * 40), rnd() * 30, rnd);
    const want = crossPairwise(a, b);
    assert.equal(g.polygonsCross(a, b), want, `random pair ${k}`);
    if (want) yes++; else no++;
  }
  assert.ok(yes >= 100 && no >= 100, `both answers occur: ${yes} cross, ${no} do not`);
  // The same at sizes past the pairwise cut-off (4,096 edge pairs), so the bucketed search answers:
  // each named case with every edge split into 80 pieces, and random rings of 70 to 150 points.
  const dense = (/** @type {{ x: number, y: number }[]} */ poly) => poly.flatMap((p, i) => {
    const q = poly[(i + 1) % poly.length];
    if (i === poly.length - 1 && poly.length === 2) return [p];
    return Array.from({ length: 80 }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / 80, y: p.y + ((q.y - p.y) * k) / 80 }));
  });
  for (const [name, [a, b]] of Object.entries(cases)) {
    const [da, db] = [dense(a), dense(b)];
    assert.ok(da.length * db.length > 4096, `${name}, split: ${da.length} × ${db.length} edges`);
    assert.equal(g.polygonsCross(da, db), crossPairwise(da, db), `${name}, split`);
    assert.equal(g.polygonsCross(db, da), crossPairwise(db, da), `${name}, split, the other way round`);
  }
  yes = 0; no = 0;
  for (let k = 0; k < 300; k++) {
    const a = ring(rnd() * 250, rnd() * 250, 20 + rnd() * 60, 70 + Math.floor(rnd() * 80), rnd() * 30, rnd);
    const b = ring(rnd() * 250, rnd() * 250, 20 + rnd() * 60, 70 + Math.floor(rnd() * 80), rnd() * 30, rnd);
    const want = crossPairwise(a, b);
    assert.equal(g.polygonsCross(a, b), want, `random large pair ${k}`);
    if (want) yes++; else no++;
  }
  assert.ok(yes >= 60 && no >= 60, `both answers occur at size: ${yes} cross, ${no} do not`);
});

test('polygonsCross is at least three times faster than every pair on two scalloped rings of about 800 edges each (#499)', () => {
  const rnd = seeded(7);
  const outer = ring(250, 350, 240, 828, 6, rnd), inner = ring(250, 350, 150, 750, 6, rnd);
  assert.equal(g.polygonsCross(outer, inner), false);
  // The best of five rounds of each, so a busy machine slows neither side more than the other.
  const time = (/** @type {() => void} */ f) => { for (let i = 0; i < 5; i++) f(); let best = Infinity; for (let r = 0; r < 5; r++) { const t0 = performance.now(); for (let i = 0; i < 10; i++) f(); best = Math.min(best, (performance.now() - t0) / 10); } return best; };
  const bucketed = time(() => g.polygonsCross(outer, inner)), pairwise = time(() => crossPairwise(outer, inner));
  assert.ok(bucketed * 3 < pairwise, `bucketed ${bucketed.toFixed(2)} ms against pairwise ${pairwise.toFixed(2)} ms`);
});

test('strokeWidthOf reads a stroke at any angle, a ring and a bar, within 3% (#499)', () => {
  const close = (/** @type {number} */ got, /** @type {number} */ want, /** @type {string} */ what) => assert.ok(Math.abs(got - want) / want < 0.03, `${what}: read ${got.toFixed(2)}, drawn ${want}`);
  close(g.strokeWidthOf([rect(0, 0, 80, 700)]), 80, 'an upright stroke');
  for (const deg of [0, 11, 30, 45]) {
    const t = (deg * Math.PI) / 180, d = { x: Math.cos(t), y: Math.sin(t) }, n = { x: -d.y, y: d.x };
    const at = (/** @type {number} */ s, /** @type {number} */ o) => ({ x: d.x * s + n.x * o, y: d.y * s + n.y * o });
    close(g.strokeWidthOf([[at(0, 0), at(600, 0), at(600, 60), at(0, 60)]]), 60, `a bar at ${deg}°`);
  }
  close(g.strokeWidthOf([ring(0, 0, 300, 256), ring(0, 0, 230, 256).reverse()]), 70, 'a ring');
  assert.equal(g.strokeWidthOf([]), 0);
});

test('strokeWidthOf finds a hairline that falls between the grid points (self-review of #499 PR A)', () => {
  // Two 15-unit bars across a 700 box: the 16 and 32-point grids' centres miss them, so the grid doubles to 64, which finds them.
  const plus = [rect(342, 0, 15, 700), rect(0, 342, 700, 15)];
  const w = g.strokeWidthOf(plus);
  assert.ok(Math.abs(w - 15) / 15 < 0.03, `a hairline plus reads ${w}, drawn 15`);
});

test('strokeWidthOf gives the same width by either walk: a stroke split into 320 edges reads as its four, a ring as its halved edges (review of PR 541)', () => {
  // Over 200 edges the points are sorted by offset; at 200 or fewer each row's run is found by
  // arithmetic. The same stroke both ways, upright and turned 30°, reads the same to 1e-9.
  const bar = rect(0, 0, 80, 700);
  const split = bar.flatMap((p, i) => { const q = bar[(i + 1) % 4]; return Array.from({ length: 80 }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / 80, y: p.y + ((q.y - p.y) * k) / 80 })); });
  const t = (30 * Math.PI) / 180;
  const turn = (/** @type {{ x: number, y: number }[]} */ k) => k.map((p) => ({ x: p.x * Math.cos(t) - p.y * Math.sin(t), y: p.x * Math.sin(t) + p.y * Math.cos(t) }));
  // And a scalloped ring with its counter, 180 edges (the arithmetic walk), then each edge halved
  // (360, the sorted walk).
  const scallops = ring(250, 350, 240, 90, 30, seeded(541)), inside = ring(250, 350, 120, 90, 20, seeded(542)).reverse();
  const halve = (/** @type {{ x: number, y: number }[]} */ k) => k.flatMap((p, i) => { const q = k[(i + 1) % k.length]; return [p, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }]; });
  const ringBoth = [[scallops, inside], [halve(scallops), halve(inside)]];
  const [rows, sorted] = ringBoth.map((polys) => g.strokeWidthOf(polys));
  assert.ok(Math.abs(rows - sorted) < 1e-9, `the ring: ${rows} by rows, ${sorted} sorted`);
  for (const [a, b] of [[bar, split], [turn(bar), turn(split)]]) {
    const sparse = g.strokeWidthOf([a]), dense = g.strokeWidthOf([b]);
    assert.ok(Math.abs(sparse - dense) < 1e-9, `${sparse} by rows, ${dense} sorted`);
  }
});

test('strokeWidthOf reads a ring millions of units across by the walk without packed keys (review of PR 541)', () => {
  // 512 edges would take the sorted walk, but past a 262,144-unit diagonal its packed keys lose
  // exactness, so it takes the arithmetic walk; with the keys it read 253.6 per 70.
  const s = 20000;
  const w = g.strokeWidthOf([ring(0, 0, 300 * s, 256), ring(0, 0, 230 * s, 256).reverse()]);
  assert.ok(Math.abs(w / s - 70) / 70 < 0.03, `a ring 70 wide at ×${s} reads ${w / s} per unit`);
});

test('strokeWidthOf reads the upper quartile, not the median, and caps its grid (review of PR 539)', () => {
  // An L whose long thin foot (20) has more ink points than its upright (100): the median reads 20.
  const ell = [{ x: 0, y: 0 }, { x: 3100, y: 0 }, { x: 3100, y: 20 }, { x: 100, y: 20 }, { x: 100, y: 400 }, { x: 0, y: 400 }];
  assert.equal(Math.round(g.strokeWidthOf([ell])), 100);
  // A 2-unit upright at x 3.4 in a 1,000 box holds a column of the 128 grid's centres (3.9) and
  // none of the 64 grid's (7.8) or the 32 grid's (15.6), so only the third grid finds it.
  const w = g.strokeWidthOf([rect(3.4, 0, 2, 1000), rect(0, 0, 0.5, 0.5), rect(999, 999, 1, 1)]);
  assert.ok(Math.abs(w - 2) < 0.05, `the 128 grid reads the hairline: ${w}`);
  assert.equal(g.strokeWidthOf([[{ x: 0, y: 0 }, { x: 10, y: 0 }]]), 0, 'a shape with no area');
});

test('#737: a point\'s side of a line is positive on its left, negative on its right, and nought on it', () => {
  // The fold sweep asks for a strict change of side; a shared end is on the line, so it is never a crossing.
  assert.ok(g.sideOf(0, 0, 10, 0, 3, 2) > 0);
  assert.ok(g.sideOf(0, 0, 10, 0, 3, -2) < 0);
  assert.equal(g.sideOf(0, 0, 10, 0, 10, 0), 0);
  assert.equal(g.sideOf(0, 0, 10, 0, 3, 2), -g.sideOf(10, 0, 0, 0, 3, 2));
});
