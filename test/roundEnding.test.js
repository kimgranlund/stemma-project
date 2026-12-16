import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { makeLayer, segmentsOf, findPoint } from '../src/core/model.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { roundEnding, ELLIPSE_K } from '../src/treatments/roundEnding.js';
import { near } from './helpers.js';

const env = { unitsPerEm: 1000 };
const live = (layer, segId, params = {}) => liveLayer({ ...layer, treatments: [{ id: 't1', type: 'roundEnding', target: { ending: segId }, params }] }, env);
/** The id of the segment from (ax, ay) to (bx, by), in either direction. */
function segBetween(layer, a, b) {
  for (const path of layer.paths) for (const s of segmentsOf(path)) {
    const P = path.points, u = P[s.start], v = P[s.end];
    if ((near(u.x, a[0]) && near(u.y, a[1]) && near(v.x, b[0]) && near(v.y, b[1])) || (near(u.x, b[0]) && near(u.y, b[1]) && near(v.x, a[0]) && near(v.y, a[1]))) return s.id;
  }
  throw new Error(`no segment ${a} to ${b}`);
}
/** Smooth or tangent nodes whose neighbours are not in line with them (a kink), in degrees. */
function kinks(layer) {
  const out = [];
  for (const path of layer.paths) {
    const P = path.points, n = P.length;
    P.forEach((p, i) => {
      if (p.kind !== 'node' || p.nodeType === 'corner') return;
      const a = P[(i - 1 + n) % n], b = P[(i + 1) % n];
      const v1 = [p.x - a.x, p.y - a.y], v2 = [b.x - p.x, b.y - p.y];
      const deg = (Math.atan2(v1[0] * v2[1] - v1[1] * v2[0], v1[0] * v2[0] + v1[1] * v2[1]) * 180) / Math.PI;
      if (Math.abs(deg) > 0.05) out.push([p.id, Math.round(deg * 10) / 10]);
    });
  }
  return out;
}

test('plan: a foot 40 wide takes an overshoot of 4 and cuts each side back 16', () => {
  const layer = createSampleFont().glyphs.n.layers['m-light'];
  assert.deepEqual(roundEnding.plan(layer, 's3', {}, env), { ok: true, overshoot: 4, cut: 16, stem: 40 });
  assert.equal(roundEnding.plan(layer, 's3', { overshoot: 0 }, env).cut, 20);
  assert.match(roundEnding.plan(layer, 's3', { overshoot: 20 }, env).reason, /less than half the ending \(20u\)/);
  const curve = roundEnding.plan(layer, 's7', {}, env).reason;
  assert.match(curve, /is a curve; a stroke ending is a flat \(straight\) segment/);
  assert.doesNotMatch(curve, /serif/); // the shared ending checks speak for any ending treatment
});

test('the cap, worked by hand: tip 4 below the foot, quarter-ellipse handles, smooth joins, B removed', () => {
  const layer = createSampleFont().glyphs.n.layers['m-light'];
  const r = live(layer, 's3');
  assert.deepEqual(r.skipped, []);
  const P = r.layer.paths[0].points;
  const tip = findPoint(r.layer, 'n2').point;
  assert.deepEqual([tip.x, tip.y, tip.nodeType], [100, -4, 'smooth']);
  assert.equal(findPoint(r.layer, 'n3'), null);
  const i = P.findIndex((p) => p.id === 'n2');
  assert.equal(Math.round(ELLIPSE_K * 1e4) / 1e4, 0.5523); // 4(√2 − 1)/3, the quarter-circle handle share
  const k = ELLIPSE_K * 20; // the cap is a half-circle of radius 20: depth 16 + 4, half-width 20
  const around = [-3, -2, -1, 1, 2, 3].map((o) => P[(i + o + P.length) % P.length]).map((p) => [p.kind, Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]);
  assert.deepEqual(around, [
    ['node', 80, 16], ['handle', 80, Math.round((16 - k) * 100) / 100], ['handle', Math.round((100 - k) * 100) / 100, -4],
    ['handle', Math.round((100 + k) * 100) / 100, -4], ['handle', 120, Math.round((16 - k) * 100) / 100], ['node', 120, 16],
  ]);
  assert.deepEqual(kinks(r.layer), []);
  assert.equal(r.layer.width, layer.width);
});

test('a stem slanted 10°: the tip is exactly the overshoot beyond the old ending, and no join kinks', () => {
  const s = 700 * Math.tan((10 * Math.PI) / 180);
  const layer = makeLayer('slant', 'm1', 400, [{ closed: true, points: [[0, 0], [84, 0], [84 + s, 700], [s, 700]] }]);
  const r = live(layer, segBetween(layer, [0, 0], [84, 0]), { overshoot: 8.4 });
  assert.deepEqual(r.skipped, []);
  const ys = r.layer.paths[0].points.filter((p) => p.kind === 'node').map((p) => p.y);
  assert.ok(near(Math.min(...ys), -8.4, 1e-9), `lowest node at ${Math.min(...ys)}`);
  assert.deepEqual(kinks(r.layer), []);
});

test('a stem slanted 10°: each quarter is a sheared quarter circle, passing through its midpoint exactly', () => {
  const s = 700 * Math.tan((10 * Math.PI) / 180);
  const layer = makeLayer('slant', 'm1', 400, [{ closed: true, points: [[0, 0], [84, 0], [84 + s, 700], [s, 700]] }]);
  const r = live(layer, segBetween(layer, [0, 0], [84, 0]), { overshoot: 8.4 });
  const P = r.layer.paths[0].points, i = P.findIndex((p) => p.kind === 'node' && p.y < -8);
  const at = (o) => P[(i + o + P.length) % P.length];
  const tip = at(0), side = [s / 700, 1]; // the stem's direction, rising
  // Worked by hand: the cut points Q sit 33.6 above the old foot on each side, the tip at (42, -8.4).
  for (const [Q, h1, h2] of [[at(-3), at(-2), at(-1)], [at(3), at(2), at(1)]]) {
    assert.ok(near(Q.y, 33.6, 1e-9), `cut point at y ${Q.y}`);
    // The centre C: on the line through the tip along the side, level with Q.
    const t = (Q.y - tip.y) / side[1], C = { x: tip.x + side[0] * t, y: Q.y };
    const mid = { x: (Q.x + 3 * h1.x + 3 * h2.x + tip.x) / 8, y: (Q.y + 3 * h1.y + 3 * h2.y + tip.y) / 8 };
    const want = { x: C.x + (Q.x - C.x + tip.x - C.x) * Math.SQRT1_2, y: C.y + (Q.y - C.y + tip.y - C.y) * Math.SQRT1_2 };
    assert.ok(near(mid.x, want.x, 1e-6) && near(mid.y, want.y, 1e-6), `midpoint (${mid.x}, ${mid.y}), want (${want.x}, ${want.y})`);
  }
});

test('a curved side: the cut point stays on the old curve, the join is smooth, the tip is the overshoot', () => {
  // A stem 84 wide at the foot whose right side bows out: a cubic from (84, 0) up to (100, 700).
  const layer = makeLayer('bow', 'm1', 400, [{ closed: true, points: [[0, 0], [84, 0], [84, 250, 'o'], [100, 450, 'o'], [100, 700], [16, 700], [16, 450, 'o'], [0, 250, 'o']] }]);
  const r = live(layer, segBetween(layer, [0, 0], [84, 0]), { overshoot: 8.4 });
  assert.deepEqual(r.skipped, []);
  const P = r.layer.paths[0].points;
  const ys = P.filter((p) => p.kind === 'node').map((p) => p.y);
  assert.ok(near(Math.min(...ys), -8.4, 1e-9), `lowest node at ${Math.min(...ys)}`);
  assert.deepEqual(kinks(r.layer), []);
  // The right cut point lies on the original cubic (it was split there, not moved).
  const Q2 = P.find((p) => p.kind === 'node' && p.nodeType === 'smooth' && p.x > 60 && p.y > 0 && p.y < 100);
  const bez = (u) => [[84, 0], [84, 250], [100, 450], [100, 700]].reduce((acc, [x, y], k) => {
    const w = [1, 3, 3, 1][k] * (1 - u) ** (3 - k) * u ** k;
    return [acc[0] + w * x, acc[1] + w * y];
  }, [0, 0]);
  let best = Infinity;
  for (let u = 0; u <= 0.2; u += 1e-6) { const [x, y] = bez(u); best = Math.min(best, Math.hypot(x - Q2.x, y - Q2.y)); }
  assert.ok(best < 1e-3, `cut point ${best} off the curve`);
});

test('refused: a stem-wide counter, a square dot, a corner that is not square, a quadratic side', () => {
  const box = makeLayer('box', 'm1', 500, [
    { closed: true, points: [[0, 0], [400, 0], [400, 700], [0, 700]] },
    { closed: true, points: [[158, 100], [158, 600], [242, 600], [242, 100]] }, // the counter runs the other way
  ]);
  assert.match(roundEnding.plan(box, segBetween(box, [158, 100], [242, 100]), {}, env).reason, /faces into ink/);
  const dot = makeLayer('dot', 'm1', 200, [{ closed: true, points: [[0, 0], [84, 0], [84, 84], [0, 84]] }]);
  assert.match(roundEnding.plan(dot, segBetween(dot, [0, 0], [84, 0]), {}, env).reason, /a dot or a block/);
  const flare = makeLayer('flare', 'm1', 400, [{ closed: true, points: [[0, 0], [120, 0], [100, 700], [20, 700]] }]); // 88.4° at the foot, 91.6° at the top
  assert.equal(roundEnding.plan(flare, segBetween(flare, [0, 0], [120, 0]), {}, env).ok, true);
  const t = 700 * Math.tan((30 * Math.PI) / 180); // a stem slanted 30°: corners of 60° and 120°
  const lean = makeLayer('lean', 'm1', 600, [{ closed: true, points: [[0, 0], [100, 0], [100 + t, 700], [t, 700]] }]);
  assert.match(roundEnding.plan(lean, segBetween(lean, [0, 0], [100, 0]), {}, env).reason, /is not square \(within 15°\)/);
  const quad = makeLayer('quad', 'm1', 300, [{ closed: true, points: [[0, 0], [84, 0], [84, 700], [42, 760, 'o'], [0, 700]] }]);
  assert.equal(roundEnding.plan(quad, segBetween(quad, [0, 0], [84, 0]), {}, env).ok, true);
  const quadSide = makeLayer('qs', 'm1', 300, [{ closed: true, points: [[0, 0], [84, 0], [100, 350, 'o'], [84, 700], [0, 700]] }]);
  assert.match(roundEnding.plan(quadSide, segBetween(quadSide, [0, 0], [84, 0]), {}, env).reason, /is quadratic/);
});
