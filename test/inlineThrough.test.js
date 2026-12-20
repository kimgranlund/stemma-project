// The inline run through its stroke ends (#519). Ink is judged on a grid against each fixture's own
// centre lines, written here by hand, never against the skeleton the drawing was made from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { makeLayer, flattenPath } from '../src/core/model.js';
import { checkCompatibility, checkDirection, checkOpenPaths } from '../src/core/checks.js';
import { inline } from '../src/treatments/inline.js';
import { outside } from '../src/treatments/inlineThrough.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { compileFonts } from '../src/export/compile.js';
import * as opentype from '../src/vendor/opentype/opentype.min.mjs';

/** @typedef {[number, number, number, number]} Seg a centre line, from x0 y0 to x1 y1 */
/** @typedef {{ loops: any[][][], channel: (o: number) => Seg[] | ((x: number, y: number) => number), pieces: number, slack?: number, rows?: [number, number] }} Fixture channel: its centre lines, or the distance from its centre */

const FAR = 200; // how far a centre line is carried on straight past a terminal
const K = 0.5523;
/** A round cap's quarter arcs, from one side of a stroke s wide to the other. */
const cap = (/** @type {number} */ s, /** @type {number} */ y, /** @type {1 | -1} */ up) => {
  const r = s / 2, k = r * K, x = up > 0 ? s : 0, d = up > 0 ? -1 : 1;
  return [[x, y], [x, y + up * k, 'o'], [r - d * k, y + up * r, 'o'], [r, y + up * r, 'smooth'], [r + d * k, y + up * r, 'o'], [x + d * s, y + up * k, 'o'], [x + d * s, y]];
};
/** An arc as cubics about a centre, from one angle to another (degrees). */
const arc = (/** @type {number} */ r, /** @type {number} */ from, /** @type {number} */ to, n = 4) => {
  const out = [], step = ((to - from) / n) * (Math.PI / 180), k = (4 / 3) * Math.tan(step / 4) * r;
  for (let i = 0; i <= n; i++) {
    const a = (from * Math.PI) / 180 + i * step, x = 350 + r * Math.cos(a), y = 350 + r * Math.sin(a), tx = -Math.sin(a) * k, ty = Math.cos(a) * k;
    if (i) out.push([x - tx, y - ty, 'o']);
    out.push(i && i < n ? [x, y, 'smooth'] : [x, y]);
    if (i < n) out.push([x + tx, y + ty, 'o']);
  }
  return out;
};
/** An upright bar whose top is cut at an angle: its left side top and its right side top. */
const bar = (/** @type {number} */ left, /** @type {number} */ right) => (/** @type {number} */ s) => ({ loops: [[[0, 0], [s, 0], [s, right], [0, left]]], channel: (/** @type {number} */ o) => /** @type {Seg[]} */ ([[s / 2 - o, -FAR, s / 2 - o, 700 + FAR]]), pieces: 2 });

/** Each fixture, drawn for a stem s, so an instance half way between two masters is the fixture at their mean. */
const FIXTURES = /** @type {Record<string, (s: number) => Fixture>} */ ({
  I: bar(700, 700),
  'cut 20°, left high': (s) => bar(600 + s * Math.tan(Math.PI / 9), 600)(s),
  'cut 20°, right high': (s) => bar(600, 600 + s * Math.tan(Math.PI / 9))(s),
  'cut 45°, left high': (s) => bar(600 + s, 600)(s),
  'cut 45°, right high': (s) => bar(600, 600 + s)(s),
  'short bar': bar(150, 150),
  T: (s) => ({
    loops: [[[0, 700 - s], [200 - s / 2, 700 - s], [200 - s / 2, 0], [200 + s / 2, 0], [200 + s / 2, 700 - s], [400, 700 - s], [400, 700], [0, 700]]],
    channel: (o) => [[200 - o, -FAR, 200 - o, 700 - s / 2 + o], [-FAR, 700 - s / 2 + o, 400 + FAR, 700 - s / 2 + o]], pieces: 3,
  }),
  H: (s) => ({
    loops: [[[0, 0], [s, 0], [s, 350 - s / 2], [500 - s, 350 - s / 2], [500 - s, 0], [500, 0], [500, 700], [500 - s, 700], [500 - s, 350 + s / 2], [s, 350 + s / 2], [s, 700], [0, 700]]],
    channel: (o) => [[s / 2 - o, -FAR, s / 2 - o, 700 + FAR], [500 - s / 2 - o, -FAR, 500 - s / 2 - o, 700 + FAR], [s / 2 - o, 350 + o, 500 - s / 2 - o, 350 + o]], pieces: 4,
  }),
  plus: (s) => ({
    loops: [[[200 - s / 2, 0], [200 + s / 2, 0], [200 + s / 2, 350 - s / 2], [400, 350 - s / 2], [400, 350 + s / 2], [200 + s / 2, 350 + s / 2], [200 + s / 2, 700], [200 - s / 2, 700], [200 - s / 2, 350 + s / 2], [0, 350 + s / 2], [0, 350 - s / 2], [200 - s / 2, 350 - s / 2]]],
    channel: (o) => [[200 - o, -FAR, 200 - o, 700 + FAR], [-FAR, 350 + o, 400 + FAR, 350 + o]], pieces: 4,
  }),
  'a tab on a ring': (s) => ({
    loops: [[[0, 0], [500, 0], [500, 350 - s / 2], [700, 350 - s / 2], [700, 350 + s / 2], [500, 350 + s / 2], [500, 700], [0, 700]], [[s, s], [s, 700 - s], [500 - s, 700 - s], [500 - s, s]]],
    channel: (o) => {
      const x0 = s / 2 - o, x1 = 500 - x0, y0 = x0, y1 = 700 - y0;
      return [[x0, y0, x1, y0], [x1, y0, x1, y1], [x0, y1, x1, y1], [x0, y0, x0, y1], [x1, 350 + o, 700 + FAR, 350 + o]];
    }, pieces: 3,
  }),
  'a round-ended stroke': (s) => ({ loops: [[...cap(s, s / 2, -1), ...cap(s, 600, 1)]], channel: (o) => [[s / 2 - o, -FAR, s / 2 - o, 700 + FAR]], pieces: 2, slack: 2 }),
  // Its axis is an arc of radius 200 from 30° to 150°, and runs on straight through its round caps.
  'a curved stroke with round ends': (s) => {
    const r = s / 2, k = r * K, tip = (/** @type {number} */ deg, /** @type {1 | -1} */ way) => {
      const a = (deg * Math.PI) / 180, m = [Math.cos(a) * way, Math.sin(a) * way], t = [-Math.sin(a) * way, Math.cos(a) * way];
      const at = (/** @type {number} */ u, /** @type {number} */ v) => [350 + 200 * Math.cos(a) + m[0] * u + t[0] * v, 350 + 200 * Math.sin(a) + m[1] * u + t[1] * v];
      return [[...at(r, k), 'o'], [...at(k, r), 'o'], [...at(0, r), 'smooth'], [...at(-k, r), 'o'], [...at(-r, k), 'o']];
    };
    const c = Math.cos(Math.PI / 6), h = Math.sin(Math.PI / 6);
    return {
      loops: [[...arc(200 + r, 30, 150), ...tip(150, 1), ...arc(200 - r, 150, 30), ...tip(30, -1)]],
      channel: () => (x, y) => { const u = Math.abs(x - 350), v = y - 350; return Math.abs(Math.atan2(v, u) >= Math.PI / 6 ? Math.hypot(u, v) - 200 : u * c + v * h - 200); },
      pieces: 2, slack: 2,
    };
  },
  'a c with a narrow aperture': (s) => ({
    loops: [[...arc(250 + s / 2, 12, 348), ...arc(250 - s / 2, 348, 12)]],
    // Read bottom to top, the c's left is its outside.
    channel: (o) => (x, y) => { const q = Math.atan2(Math.abs(y - 350), x - 350), a = (12 * Math.PI) / 180; if (q >= a) return Math.abs(Math.hypot(x - 350, y - 350) - 250 - o); const cx = 350 + 250 * Math.cos(a), cy = 250 * Math.sin(a), dy = Math.abs(y - 350); return Math.abs((x - cx) * Math.cos(a) + (dy - cy) * Math.sin(a) - o); },
    pieces: 2, slack: 2,
  }),
});

/** The layers a fixture's masters draw, and a plan for each. */
function drawn(/** @type {any[][][]} */ light, /** @type {any[][][]} */ bold, params = {}) {
  const of = (/** @type {string} */ id, /** @type {any[][][]} */ loops) => makeLayer('g', id, 700, loops.map((points) => ({ closed: true, points })));
  const layers = /** @type {Record<string, any>} */ ({ 'm-light': of('m-light', light), 'm-bold': of('m-bold', bold) });
  const masters = [{ id: 'm-light', name: 'Light' }, { id: 'm-bold', name: 'Bold' }], glyphs = { g: { layers } };
  const out = masters.map((master) => {
    const r = /** @type {any} */ (inline.plan(layers[master.id], 'shape:*', { end: 'through', ...params }, { unitsPerEm: 1000, glyphs, master, masters: Object.fromEntries(masters.map((m) => [m.id, m])) }));
    if (!r.ok) return { reason: r.reason };
    const layer = structuredClone(layers[master.id]), a = inline.apply(layer, 'shape:*', r);
    return a.ok ? { layer, plan: r } : { reason: a.reason };
  });
  return /** @type {{ layer?: any, plan?: any, reason?: string }[]} */ (out);
}
const halfway = (/** @type {any} */ a, /** @type {any} */ b) => ({ paths: a.paths.map((/** @type {any} */ p, /** @type {number} */ i) => ({ ...p, points: p.points.map((/** @type {any} */ q, /** @type {number} */ j) => ({ ...q, x: (q.x + b.paths[i].points[j].x) / 2, y: (q.y + b.paths[i].points[j].y) / 2 })) })) });

/** Winding number of loops at each whole unit along a row, half a unit in. */
function row(/** @type {{ x: number, y: number }[][]} */ loops, /** @type {number} */ y, /** @type {number} */ x0, /** @type {number} */ n) {
  const turn = new Int16Array(n + 1);
  for (const l of loops) for (let i = 0; i < l.length; i++) {
    const a = l[i], b = l[(i + 1) % l.length];
    if (a.y > y === b.y > y) continue;
    const x = a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
    turn[Math.max(0, Math.min(n, Math.ceil(x - x0 - 0.5)))] += b.y > a.y ? 1 : -1;
  }
  let sum = 0;
  return Array.from({ length: n }, (_, i) => (sum += turn[i]) !== 0);
}
/** Cells further than 1 unit (or slack) from every edge that are ink in the drawing and not in the fixture, or the other way. */
function wrongCells(/** @type {any} */ layer, /** @type {Fixture} */ f, /** @type {number} */ w, off = 0) {
  const flat = (/** @type {any[]} */ paths) => paths.map((p) => flattenPath(p, 24));
  const letter = flat(makeLayer('g', 'm', 700, f.loops.map((points) => ({ closed: true, points }))).paths), ink = flat(layer.paths);
  const ch = f.channel(off), slack = f.slack ?? 1;
  // A centre line's end is square, half a width on, as a mitred corner and a meeting stroke draw it.
  const from = typeof ch === 'function' ? ch : (/** @type {number} */ x, /** @type {number} */ y) => Math.min(...ch.map(([x0, y0, x1, y1]) => {
    const l = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / l, uy = (y1 - y0) / l, a = (x - x0) * ux + (y - y0) * uy;
    return Math.max(Math.abs((x - x0) * uy - (y - y0) * ux), -a, a - l);
  }));
  const x0 = -20, n = 760, rows = /** @type {[number, number]} */ (f.rows ?? [-20, 740]);
  let wrong = 0, seen = 0;
  const L = new Map();
  const letterRow = (/** @type {number} */ y) => { if (!L.has(y)) L.set(y, row(letter, y + 0.5, x0, n)); return L.get(y); };
  for (let y = rows[0]; y < rows[1]; y++) {
    const a = letterRow(y), up = letterRow(y + 1), down = letterRow(y - 1), got = row(ink, y + 0.5, x0, n);
    for (let i = 1; i + 1 < n; i++) {
      if (a[i] !== a[i - 1] || a[i] !== a[i + 1] || a[i] !== up[i] || a[i] !== down[i]) continue;
      const d = a[i] ? from(x0 + i + 0.5, y + 0.5) - w / 2 : Infinity;
      if (Math.abs(d) <= slack) continue;
      seen++;
      if (got[i] !== (a[i] && d > 0)) wrong++;
    }
  }
  assert.ok(seen > 1000, `${seen} cells judged`);
  return wrong;
}

test('#519: end through opens every end: each piece is ink exactly where the letter is and the channel is not, in both masters and half way', () => {
  for (const [name, at] of Object.entries(FIXTURES)) {
    // The offset grows with the stem, as the width does, so both masters' edges cross the same segments.
    for (const offset of name.startsWith('a curved') ? [0] : [0, 0.1]) {
      const [a, b] = drawn(at(80).loops, at(120).loops, { width: '0.15stem', offset: `${offset}stem` });
      assert.equal(a.reason ?? b.reason, undefined, `${name}, offset ${offset}`);
      for (const d of [a, b]) {
        assert.equal(d.layer.paths.length, at(80).pieces, `${name}: its contours`);
        assert.deepEqual([...checkDirection(d.layer), ...checkOpenPaths(d.layer)], [], `${name}: direction and closure`);
        const ids = d.layer.paths.flatMap((/** @type {any} */ p) => [p.id, ...p.points.map((/** @type {any} */ q) => q.id)]);
        assert.equal(new Set(ids).size, ids.length, `${name}: ids are unique`);
      }
      assert.deepEqual(checkCompatibility({ a: a.layer, b: b.layer }), [], `${name}: the masters pair`);
      const w = [a, b].map((d) => d.plan.width);
      for (const [layer, s, width] of /** @type {[any, number, number][]} */ ([[a.layer, 80, w[0]], [b.layer, 120, w[1]], [halfway(a.layer, b.layer), 100, (w[0] + w[1]) / 2]])) {
        assert.equal(wrongCells(layer, at(s), width, offset * s), 0, `${name}, offset ${offset}, stem ${s}`);
      }
    }
  }
});

test('#519: a round end opens on the stroke\'s centre line from whichever node its path starts at', () => {
  // The skeleton drifts up to 5 units near a round tip, by an amount that depends on the start node.
  const at = FIXTURES['a round-ended stroke'], starts = at(80).loops[0].flatMap((p, i) => (p[2] === 'o' ? [] : [i]));
  assert.ok(starts.length >= 6);
  for (const k of starts) for (const offset of [0, 0.1]) {
    const from = (/** @type {number} */ s) => { const l = at(s).loops[0]; return [[...l.slice(k), ...l.slice(0, k)]]; };
    const [a, b] = drawn(from(80), from(120), { width: '0.15stem', offset: `${offset}stem` });
    assert.equal(a.reason ?? b.reason, undefined, `from node ${k}`);
    assert.deepEqual(checkCompatibility({ a: a.layer, b: b.layer }), []);
    for (const [d, s] of /** @type {[any, number][]} */ ([[a, 80], [b, 120]])) assert.equal(wrongCells(d.layer, { ...at(s), slack: 1 }, d.plan.width, offset * s), 0, `from node ${k}, offset ${offset}, stem ${s}`);
  }
});

test('#670: a soft cap opens on the stroke\'s axis, whatever its shape, its stem and the node its path starts at', () => {
  /** A stroke whose caps are q of their half width deep, with handles h of each side long. */
  const soft = (/** @type {number} */ s, /** @type {number} */ q, /** @type {number} */ h) => {
    const r = s / 2, y = q * r, k = r * h, l = y * h, t = 500;
    return [[r, 0], [r, t], [r, t + l, 'o'], [k, t + y, 'o'], [0, t + y, 'smooth'], [-k, t + y, 'o'], [-r, t + l, 'o'], [-r, t], [-r, 0], [-r, -l, 'o'], [-k, -y, 'o'], [0, -y, 'smooth'], [k, -y, 'o'], [r, -l, 'o']];
  };
  for (const h of [0.35, 0.45, K, 0.75]) for (const q of [0.15, 0.3, 0.44, 0.6, 1]) {
    const starts = soft(80, q, h).flatMap((p, i) => (p[2] === 'o' ? [] : [i]));
    for (const i of starts) {
      const [light, bold] = [80, 200].map((s) => { const p = soft(s, q, h); return [[...p.slice(i), ...p.slice(0, i)]]; });
      const out = drawn(light, bold, { width: '0.1stem' }), at = `depth ${q}, handles ${h.toFixed(2)}, from node ${i}`;
      for (const d of out) {
        assert.equal(d.reason, undefined, at);
        const cut = d.plan.opened[0].contours.flat().filter((/** @type {any} */ p) => !p.keep && p.kind === 'node');
        assert.ok(cut.length >= 4, at);
        for (const p of cut) assert.ok(Math.abs(Math.abs(p.x) - d.plan.width / 2) < 0.7, `${at}: ${p.x}, ${p.y} is off the axis`);
      }
      assert.deepEqual(checkCompatibility({ a: out[0].layer, b: out[1].layer }), [], at);
    }
  }
});

test('#519: the grid test fails for a stopped channel, for contours in another order or start, and for the wrong arc', () => {
  const at = FIXTURES.H, [a, b] = drawn(at(80).loops, at(120).loops), w = a.plan.width;
  const [stopped] = drawn(at(80).loops, at(120).loops, { end: 'stop' });
  assert.ok(wrongCells(stopped.layer, at(80), w) > 500, 'an end wall is ink where the channel should be');
  const mid = (/** @type {any} */ bold) => wrongCells(halfway(a.layer, bold), at(100), (w + b.plan.width) / 2);
  assert.equal(mid(b.layer), 0);
  // The H's two outer pieces have the same number of points, so only their order tells them apart.
  const [p0, p1, p2, p3] = b.layer.paths;
  assert.equal(p0.points.length, p2.points.length);
  assert.ok(mid({ paths: [p2, p1, p0, p3] }) > 500, 'in another order');
  const turned = { ...p0, points: [...p0.points.slice(9), ...p0.points.slice(0, 9)] };
  assert.ok(mid({ paths: [turned, p1, p2, p3] }) > 500, 'from another start');
  // The arc an I's top drops, kept, and the rest dropped: the piece between the two edges.
  const I = FIXTURES.I(100), sliver = makeLayer('g', 'm', 700, [{ closed: true, points: [[42.5, 0], [57.5, 0], [57.5, 700], [42.5, 700]] }]);
  assert.ok(wrongCells(sliver, I, 15) > 500, 'the wrong arc');
});

test('#519: the outline keeps its nodes, ids and curves; only the arc between the edges goes', () => {
  const [a] = drawn(FIXTURES.I(100).loops, FIXTURES.I(100).loops);
  const source = makeLayer('g', 'm', 700, [{ closed: true, points: FIXTURES.I(100).loops[0] }]).paths[0];
  for (const q of source.points) assert.ok(a.layer.paths.some((/** @type {any} */ p) => p.points.some((/** @type {any} */ r) => r.id === q.id && r.x === q.x && r.y === q.y && r.nodeType === q.nodeType)), q.id);
  assert.equal(a.layer.paths[0].id, source.id, 'the first piece keeps the path\'s id');
  assert.deepEqual(a.layer.paths.map((/** @type {any} */ p) => p.points[0].id), [source.points[0].id, source.points[1].id], 'pieces come in the order of their first outline node, and start there');
  // A round cap is split where the channel leaves it: the piece beside a kept node keeps its handle's id.
  const round = FIXTURES['a round-ended stroke'](100).loops, [r] = drawn(round, round);
  const before = makeLayer('g', 'm', 700, [{ closed: true, points: round[0] }]).paths[0], ids = new Set(r.layer.paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)));
  assert.ok(before.points.filter((p) => p.kind === 'handle').some((p) => ids.has(p.id)));
  assert.ok(!r.layer.paths.some((/** @type {any} */ p) => p.points.some((/** @type {any} */ q) => q.x === 50 && q.y === 650)), 'the cap\'s tip is gone');
});

test('#519: a ring with no end draws as with stop, and an end wall left over is ignored and said so', () => {
  const ring = [[[0, 0], [500, 0], [500, 700], [0, 700]], [[100, 100], [100, 600], [400, 600], [400, 100]]];
  const [t] = drawn(ring, ring), [s] = drawn(ring, ring, { end: 'stop' });
  assert.deepEqual(t.layer, s.layer);
  const I = FIXTURES.I(100).loops, [w] = drawn(I, I, { endWall: 12 }), [plain] = drawn(I, I);
  assert.deepEqual([w.plan.ignored, w.plan.endWall, plain.plan.ignored], [['endWall'], null, undefined]);
  assert.deepEqual(w.layer, plain.layer);
});

test('#519: ends the channel cannot run through are refused by name, and nothing is drawn', () => {
  const refuse = (/** @type {any[][][]} */ loops, /** @type {RegExp} */ why, params = {}) => { const [a] = drawn(loops, loops, params); assert.match(a.reason ?? 'drawn', why); };
  refuse([[[0, 0], [100, 0], [50, 700]]], /no room near its end|too thin or too pointed/);
  refuse([[[0, 0], [100, 0], [54.6, 700], [45.4, 700]]], /no room near its end|too thin or too pointed/);
  refuse([[[0, 0], [100, 0], [100, 500], [0, 673]]], /bends or comes to a point at its end/, { width: 8 });
  // Steep cuts, where the stroke's centre line runs into the sharp corner; the last one's bend is read as a corner.
  const steep = (/** @type {number} */ deg) => [[[0, 0], [100, 0], [100, 700], [0, 700 + 100 * Math.tan((deg * Math.PI) / 180)]]];
  for (const deg of [60, 63, 66]) for (const offset of [0, 0.1, 0.2, -0.2]) assert.notEqual(drawn(steep(deg), steep(deg), { width: '0.15stem', offset: `${offset}stem` })[0].reason, undefined, `${deg}°, offset ${offset}`);
  for (const offset of [0, 0.1, 0.2, -0.2]) for (const deg of [45, 52]) assert.equal(drawn(steep(deg), steep(deg), { width: '0.15stem', offset: `${offset}stem` })[0].reason, undefined, `${deg}° draws`);
  refuse([[[-30.6, 24.7], [-264.4, -265.3], [-270, -397.6], [30.6, -24.7]]], /bends or comes to a point at its end/, { width: 8.5, offset: 8.5 });
  // A round-ended arm too short to read past its corner, and a taper whose centre line turns at its tip.
  refuse([[[50, 0], [50, 476.5], [-65.4, 619.3], [-86.6, 636.9, 'o'], [-118.2, 634, 'o'], [-135.8, 612.7, 'smooth'], [-153.4, 591.5, 'o'], [-150.5, 560, 'o'], [-129.3, 542.3], [-50, 523.5], [-50, 0]]], /bends or comes to a point at its end/, { width: 16.9 });
  refuse([[[0, 0], [100, 0], [93.1, 406.1], [42.6, 473.8]]], /bends or comes to a point at its end/, { width: 6.9 });
  // Room for the channel and its walls at the start, but a sliver beside it before it is out.
  refuse([[[0, 0], [100, 0], [100, 609.9], [73.4, 609.9], [73.4, 600], [17.3, 600], [17.3, 609.9], [0, 609.9]]], /too thin or too pointed at its end/, { width: 11.6 });
  // A dovetail: its two points lie outside the channel and would come loose.
  refuse([[[0, 0], [100, 0], [100, 680], [73, 689], [91, 700], [9, 700], [27, 689], [0, 629]]], /has ink beside the inline that would come loose/, { width: 23.5 });
  refuse([[[0, 0], [100, 0], [100, 560], [59, 640], [64, 700], [36, 700], [41, 640], [0, 560]]], /no room near its end/);
  // A knob on a thin neck: the channel would have to pass the neck.
  for (const offset of [0, 10]) refuse([[[0, 0], [100, 0], [100, 700], [55, 700], [55, 730], [70, 745], [70, 775], [30, 775], [30, 745], [45, 730], [45, 700], [0, 700]]], /too thin|no room near its end/, { offset });
  refuse([[[0, 700], [100, 700], [100, 0], [0, 0]]], /runs the wrong way round, so its end cannot open; correct its direction first/);
  // The right edge of a 15 wide channel on a 100 wide stem leaves at x 57.5, where this outline has a node.
  refuse([[[0, 0], [100, 0], [100, 700], [57.5, 700], [0, 700]]], /would cross the outline on its node near 58, 700/, { width: 15 });
  assert.equal(drawn([[[0, 0], [100, 0], [100, 700], [57.5, 700], [0, 700]]], [[[0, 0], [100, 0], [100, 700], [57.5, 700], [0, 700]]], { width: 18 })[0].reason, undefined, 'a little wider, and it draws');
});

test('#519: ink beside the channel that would come loose is measured from the channel\'s centre', () => {
  // A flat end between x 40 and 60 and a knob reaching 12 units further out on the right.
  const l = [{ x: 60, y: 0 }, { x: 72, y: 20 }, { x: 60, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 0 }];
  assert.equal(outside(l, 0, 3.5, { x: 50, y: -10 }, { x: 0, y: 1 }), 22);
  assert.equal(outside(l, 1.5, 3.5, { x: 50, y: -10 }, { x: 0, y: 1 }), 10);
  assert.equal(outside(l, 4.5, 0.5, { x: 50, y: -10 }, { x: 0, y: 1 }), 10, 'round the path\'s first point');
});

test('#519: each master has its own width, and one whose edges cross other segments than the first master\'s is refused', () => {
  const I = FIXTURES.I(100).loops, [a, b] = drawn(I, I, { width: { Light: 10, Bold: 30 }, offset: { Light: 0, Bold: 6 } });
  assert.equal(a.reason ?? b.reason, undefined);
  assert.deepEqual([a.plan.width, b.plan.width], [10, 30]);
  assert.deepEqual(checkCompatibility({ a: a.layer, b: b.layer }), []);
  assert.equal(wrongCells(b.layer, FIXTURES.I(100), 30, 6), 0);
  // The same node on the top, left of both edges in one master and between them in the other.
  const top = (/** @type {number} */ x) => [[[0, 0], [100, 0], [100, 700], [x, 700], [0, 700]]];
  const [c, d] = drawn(top(20), top(50));
  assert.equal(c.reason, undefined);
  assert.match(d.reason ?? '', /leaves Bold's outline by other segments than the first master's/);
  assert.equal(drawn(top(20), top(30))[1].reason, undefined);
  // The first master is read at its own width: at 10 both its edges are left of the node at 62, at 30 one is past it.
  const wide = { width: { Light: 10, Bold: 30 } };
  assert.match(drawn(top(62), top(62), wide)[1].reason ?? '', /leaves Bold's outline by other segments/);
  assert.equal(drawn(top(62), top(70), wide)[1].reason, undefined);
});

test('#519: a path another treatment changed first is not replaced', () => {
  const layer = makeLayer('g', 'm', 700, [{ closed: true, points: FIXTURES.I(100).loops[0] }]);
  const r = inline.plan(layer, 'shape:*', { end: 'through' }, { unitsPerEm: 1000, glyphs: {}, master: { id: 'm', name: 'M' } });
  const draft = structuredClone(layer);
  draft.paths[0].points[1].x += 5;
  const before = structuredClone(draft), a = /** @type {any} */ (inline.apply(draft, 'shape:*', r));
  assert.match(a.reason, /another treatment has changed p1/);
  assert.deepEqual(draft, before);
});

test('#519: the sample n and v run through live, tune, interpolate, bake and export', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const [g, pieces] of /** @type {const} */ ([['n', 3], ['v', 2]])) {
    const r = await runCommand(s, `apply inline ${g} --end through`);
    assert.equal(r.applied, true, `${g}: ${JSON.stringify(r.skipped)}`);
    const lives = s.font.masters.map((m) => liveLayer(s.font.glyphs[g].layers[m.id], treatmentEnv(s.font, m.id)));
    for (const l of lives) { assert.deepEqual(l.skipped, []); assert.equal(l.layer.paths.length, pieces); assert.deepEqual(checkDirection(l.layer), []); }
    assert.deepEqual(checkCompatibility(Object.fromEntries(s.font.masters.map((m, i) => [m.id, lives[i].layer]))), []);
    const mid = await s.tools.interpolate(g, { at: ['wght=500'] });
    assert.equal(mid.places[0].paths.length, pieces);
    assert.ok(!mid.places[0].problem);
    // The n's two legs, against centre lines read off the sample's own coordinates.
    if (g === 'n') for (const [i, l] of lives.entries()) {
      const channel = () => /** @type {Seg[]} */ ((i ? [105, 455] : [100, 460]).map((x) => [x, -FAR, x, 300]));
      const loops = s.font.glyphs.n.layers[s.font.masters[i].id].paths.map((p) => p.points.map((q) => (q.kind === 'handle' ? [q.x, q.y, 'o'] : [q.x, q.y])));
      assert.equal(wrongCells(l.layer, { loops, channel, pieces, rows: [-20, 280] }, l.applied[0].width), 0, `the n's legs in master ${i}`);
    }
    if (g === 'n') {
      const { Light } = (await runCommand(s, 'tune t1 --endWall 10')).placements[0].perMaster;
      assert.deepEqual([Light.end, Light.drawn], ['through', true]);
    }
    s.tools.edit([{ op: 'bakeTreatments', glyph: g, args: {} }], { why: 'Bake' });
    for (const m of s.font.masters) assert.equal(s.font.glyphs[g].layers[m.id].paths.length, pieces, 'bake keeps the pieces');
    assert.deepEqual([...checkCompatibility(s.font.glyphs[g].layers), ...s.font.masters.flatMap((m) => [...checkDirection(s.font.glyphs[g].layers[m.id]), ...checkOpenPaths(s.font.glyphs[g].layers[m.id])])], []);
  }
  const otf = await compileFonts(s.font, { format: 'otf' });
  assert.deepEqual(otf.failed, []);
  const f = /** @type {any} */ (opentype).parse(/** @type {any} */ (otf.fonts[0].bytes).slice().buffer);
  for (const [g, pieces] of /** @type {const} */ ([['n', 3], ['v', 2]])) assert.equal(f.charToGlyph(g).path.commands.filter((/** @type {any} */ c) => c.type === 'M').length, pieces, `${g} in the OTF`);
});

test('#519: tune and the Cuts pane say that an end wall has no effect once the ends are open', async () => {
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const { createSession } = await import('../src/agent/session.js');
  const { treatmentsModel } = await import('../src/ui/panels/treatments.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await s.tools.apply('inline', 'n / all', { endWall: 12 });
  const cuts = () => s.tools.cuts('n', { master: 'Light' });
  const id = cuts().targets.flatMap((/** @type {any} */ t) => t.placed)[0].id;
  const facts = (/** @type {any} */ report) => treatmentsModel(cuts(), report, {}).masters.map((m) => m.facts);
  const stopped = s.tools.tune([id], { glyph: 'n' });
  assert.equal(stopped.placements[0].perMaster.Light.ignored, undefined);
  assert.ok(facts(stopped).every((f) => /endWall 12/.test(f) && !/ignored/.test(f)), facts(stopped).join(' | '));
  s.tools.tune([id], { glyph: 'n', set: { end: 'through' } });
  const opened = s.tools.tune([id], { glyph: 'n' });
  assert.deepEqual(Object.values(opened.placements[0].perMaster).map((/** @type {any} */ m) => m.ignored), [['endWall'], ['endWall']]);
  assert.equal(opened.placements[0].explicit.endWall, 12, 'kept for when the ends are stopped again');
  assert.ok(facts(opened).every((f) => /end through/.test(f) && /ignored endWall/.test(f)), facts(opened).join(' | '));
});
