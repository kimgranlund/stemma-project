// Fill with lines, the hatch pattern (GitHub #499): straight parallel lines at one angle, a step
// apart, each the shape cut by a strip weight wide. Kim chose on 18 December 2026 that every
// master is hatched on its own, so each master's lines are even and exact, and a hatched glyph is
// not meant to interpolate (docs/design/line-fill.md).
//
//     n ↑    ┌───────────────┐        Line j's strip runs along d, between the offsets
//          ──┼───────────────┼──      c ± w/2 along n, where c steps by `step` across the
//          ──┼─────┐   ┌─────┼──      shape's extent, centred on it. The outline is cut where
//            │     │   │     │        it crosses a strip edge; the chains inside are kept and
//          ──┼─────┼───┼─────┼──      joined along the strip edges, so each piece is exactly
//            └─────┘   └─────┘        the shape inside the strip: it follows the outline at
//                     d →              its ends, and a step or a counter is part of its edge.
//
// Each strip walks only the outline edges that reach it; no path boolean runs (one took 43 to 56 ms
// a frame on the sample o and n). Helpers only: fillLines.js plans and applies.

import { polygonArea, pointInPolygon, strokeWidthOf } from '../core/geometry.js';

/** @import { Vec } from '../core/types.js' */

const MAX_LINES = 120; // a 6-unit pitch on a 700-unit letter; keeps a frame on a traced letter near 3 ms
const EDGE = 1e-9; // units: closer than this to a strip edge is on it
const STRAIGHT = 0.25; // an end within this many units of its chord is drawn as the chord

/**
 * Hatch a shape's parts. Lengths are resolved by the caller against the stem this returns.
 * @param {{ outer: Vec[], counters: Vec[][], sign: number }[]} parts
 * @param {{ angle: number, step: number, weight: number, where: string }} o
 * @returns {{ ok: true, lines: Vec[][][], lineCount: number, dropped: number } | { ok: false, reason: string }}
 */
export function hatchParts(parts, { angle, step, weight, where }) {
  const t = (angle * Math.PI) / 180;
  // Exact at right angles: cos 90° is 6e-17, not 0, and that noise put a tip lying on a strip edge
  // a hair outside it, so its two crossings tied and paired wrongly, and a line was lost.
  const snap = (/** @type {number} */ v) => (Math.abs(v) < 1e-12 ? 0 : v);
  const d = { x: snap(Math.cos(t)), y: snap(Math.sin(t)) }, n = { x: -d.y, y: d.x };
  const across = (/** @type {Vec} */ p) => p.x * n.x + p.y * n.y;
  const along = (/** @type {Vec} */ p) => p.x * d.x + p.y * d.y;
  let lo = Infinity, hi = -Infinity;
  for (const part of parts) for (const p of part.outer) { const f = across(p); if (f < lo) lo = f; if (f > hi) hi = f; }
  const extent = hi - lo;
  if (!(step > weight)) return { ok: false, reason: `a step of ${round(step)} is no wider than the weight of ${round(weight)}, so the lines would touch; use a wider step or a lighter weight` };
  const count = Math.floor(extent / step);
  if (count < 1) return { ok: false, reason: `a step of ${round(step)} is wider than ${where} across the lines (${round(extent)}), so nothing would be drawn; use a step under ${round(extent)}` };
  if (count > MAX_LINES) return { ok: false, reason: `a step of ${round(step)} gives ${count} lines over ${where}, more than ${MAX_LINES}; use a step of at least ${round(extent / MAX_LINES)}` };
  const mid = (lo + hi) / 2;
  const centre = (/** @type {number} */ j) => mid + (j - (count - 1) / 2) * step;
  // Each contour's offsets across the lines, their range, and for each strip the edges that reach
  // it, in order: built once, so a strip walks only its own edges, not the whole outline.
  const measured = parts.map((part) => [part.outer, ...part.counters].map((k) => {
    const f = k.map(across);
    let min = Infinity, max = -Infinity;
    for (const v of f) { if (v < min) min = v; if (v > max) max = v; }
    /** @type {number[][]} */
    const edges = [];
    for (let i = 0; i < k.length; i++) {
      const p = f[i], q = f[(i + 1) % k.length];
      const first = Math.max(0, Math.ceil((Math.min(p, q) - weight / 2 - EDGE - mid) / step + (count - 1) / 2 - 1e-6));
      const last = Math.min(count - 1, Math.floor((Math.max(p, q) + weight / 2 + EDGE - mid) / step + (count - 1) / 2 + 1e-6));
      for (let j = first; j <= last; j++) (edges[j] ??= []).push(i);
    }
    return { k, f, min, max, edges };
  }));
  /** @type {{ j: number, s: number, contours: Vec[][] }[]} */
  const pieces = [];
  let dropped = 0;
  for (let j = 0; j < count; j++) {
    const c = centre(j);
    for (const [pi, part] of parts.entries()) {
      const clipped = clipStrip(measured[pi], j, c - weight / 2, c + weight / 2, along);
      dropped += clipped.lost;
      for (const contours of clipped.pieces) {
        const area = contours.reduce((sum, k) => sum + Math.abs(polygonArea(k)) * (k === contours[0] ? 1 : -1), 0);
        if (area < (weight * weight) / 4) { dropped++; continue; }
        const oriented = contours.map((k, i) => canonical(orient(k, i === 0 ? part.sign : -part.sign), across, along));
        pieces.push({ j, s: Math.min(...contours[0].map(along)), contours: oriented });
      }
    }
  }
  if (!pieces.length) return { ok: false, reason: `every line of ${where} is a sliver at a weight of ${round(weight)}; use a lighter weight or a smaller step` };
  pieces.sort((a, b) => a.j - b.j || a.s - b.s);
  return { ok: true, lines: pieces.map((p) => p.contours), lineCount: count, dropped };
}

/**
 * The stem a hatch's stem-relative lengths resolve against: the shape's stroke width by the one
 * rule the reference reader also uses (strokeWidthOf), over every part's outline and counters.
 * @param {{ outer: Vec[], counters: Vec[][] }[]} parts
 */
export function hatchStem(parts) {
  return strokeWidthOf(parts.flatMap((p) => [p.outer, ...p.counters]));
}

/**
 * The pieces of a part inside the strip a ≤ across ≤ b: each piece is its outer contour, then
 * any counter that lies wholly inside the strip and inside that piece. The part's contours are
 * cut where they cross a strip edge; the chains inside are joined along each edge by pairing the
 * crossings in order along it (even-odd: the ink between the first and second crossing, the third
 * and fourth, and so on). A point on a strip edge counts as inside.
 * @param {Measured[]} measured the part's contours, outer first, with their offsets across the lines
 * @param {number} j the strip's index @param {number} a @param {number} b
 * @param {(p: Vec) => number} along
 * @returns {{ pieces: Vec[][][], lost: number }} lost: pieces whose ends were straight enough to
 *   close as one chord, so they enclose nothing; counted with the slivers
 */
function clipStrip(measured, j, a, b, along) {
  const contours = measured.map((m) => m.k);
  /** @type {Chain[]} */
  const chains = [];
  /** @type {Vec[][]} */
  const whole = [];
  for (const m of measured) {
    const cut = cutContour(m, m.edges[j] ?? [], a, b);
    if (cut === 'inside') whole.push(m.k);
    else if (cut !== 'outside') chains.push(...cut);
  }
  /** @type {Vec[][]} */
  const outers = [];
  let lost = 0;
  if (chains.length) {
    // On each edge, the crossings in order along it pair up into the stretches of ink on that edge.
    // Each crossing carries its chain, and once paired its partner, so the walk needs no lookups.
    for (const ch of chains) { ch.start.chain = ch; ch.end.chain = ch; ch.start.s = along(ch.start.at); ch.end.s = along(ch.end.at); }
    for (const edge of [0, 1]) {
      /** @type {Crossing[]} */
      const on = [];
      for (const ch of chains) { if (ch.start.edge === edge) on.push(ch.start); if (ch.end.edge === edge) on.push(ch.end); }
      on.sort((p, q) => /** @type {number} */ (p.s) - /** @type {number} */ (q.s));
      for (let i = 0; i + 1 < on.length; i += 2) { on[i].partner = on[i + 1]; on[i + 1].partner = on[i]; }
    }
    for (const first of chains) {
      if (first.used) continue;
      /** @type {Vec[]} */
      const loop = [];
      /** @type {Chain} */
      let ch = first;
      let forward = true;
      while (!ch.used) {
        ch.used = true;
        const pts = forward ? ch.points : [...ch.points].reverse();
        for (const q of simplified(pts)) loop.push(q);
        // Leave the chain at its far crossing, run along the strip edge to that crossing's partner,
        // and take the chain that meets the edge there, in whichever direction it leaves.
        /** @type {Crossing | undefined} */
        const next = (forward ? ch.end : ch.start).partner;
        if (!next?.chain || next.chain.used) break;
        ch = next.chain;
        forward = next === ch.start;
      }
      const clean = dedupe(loop);
      if (clean.length >= 3) outers.push(clean);
      else lost++;
    }
  }
  // An outer wholly inside the strip is one piece with every counter: they lie inside it, so
  // inside the strip too, and nothing was cut. Otherwise a counter wholly inside the strip is a
  // counter of the piece round it.
  if (whole[0] === contours[0]) return { pieces: [whole], lost };
  /** @type {Vec[][][]} */
  const pieces = outers.map((o) => [o]);
  for (const k of whole) pieces.find((p) => pointInPolygon(k[0], p[0]))?.push(k);
  return { pieces, lost };
}

/** @typedef {{ edge: 0 | 1, at: Vec, s?: number, chain?: Chain, partner?: Crossing }} Crossing */
/** @typedef {{ start: Crossing, end: Crossing, points: Vec[], used?: boolean }} Chain */
/** @typedef {{ k: Vec[], f: number[], min: number, max: number, edges: number[][] }} Measured */

/**
 * A closed contour cut by the strip a ≤ across ≤ b: 'inside' or 'outside' when it never crosses
 * a strip edge, else its runs inside the strip, each from the crossing where it enters to the one
 * where it leaves. Only the edges that reach the strip are walked, in the contour's order.
 * @param {Measured} m @param {number[]} reach the edges (by first vertex) that reach the strip, ascending
 * @param {number} a @param {number} b
 * @returns {'inside' | 'outside' | Chain[]}
 */
function cutContour({ k, f, min, max }, reach, a, b) {
  // A vertex within EDGE of a strip edge counts as on it, so a tip a rounding error outside never
  // gives two crossings at one point, which could pair the wrong way and lose the line.
  const lo = a - EDGE, hi = b + EDGE;
  if (min >= lo && max <= hi) return 'inside';
  if (!reach.length) return 'outside';
  const at = (/** @type {number} */ i) => (f[i] < lo ? -1 : f[i] > hi ? 1 : 0);
  // Walk from an edge that starts outside the strip, so every run inside starts and ends at a
  // crossing. One exists: the contour is not wholly inside, and an edge into the strip from the
  // outside reaches it.
  const n = k.length, m = reach.length;
  let start = 0;
  while (start < m && at(reach[start]) === 0) start++;
  if (start === m) return 'outside'; // not reached: an edge from the outside vertex reaches the strip, EDGE included
  /** @type {Chain[]} */
  const chains = [];
  /** @type {{ start: Crossing, points: Vec[] } | null} */
  let open = null;
  const cross = (/** @type {number} */ i, /** @type {number} */ j, /** @type {number} */ level, /** @type {0 | 1} */ edge) => {
    // Clamped: a vertex inside only by EDGE puts the level a hair past the edge's end.
    const u = Math.min(1, Math.max(0, (level - f[i]) / (f[j] - f[i])));
    return { edge, at: { x: k[i].x + (k[j].x - k[i].x) * u, y: k[i].y + (k[j].y - k[i].y) * u } };
  };
  for (let s = 0; s < m; s++) {
    const i = reach[(start + s) % m], j = (i + 1) % n;
    const zi = at(i), zj = at(j);
    if (zi === 0 && open) open.points.push(k[i]);
    if (zi === zj) continue;
    // The levels this edge crosses, in the order it meets them.
    /** @type {[number, 0 | 1][]} */
    const levels = [];
    if (zi === -1 || zj === -1) levels.push([a, 0]);
    if (zi === 1 || zj === 1) levels.push([b, 1]);
    if (f[j] < f[i]) levels.reverse();
    for (const [level, edge] of levels) {
      const x = cross(i, j, level, edge);
      if (open) { open.points.push(x.at); chains.push({ start: open.start, end: x, points: open.points }); open = null; } else open = { start: x, points: [x.at] };
    }
  }
  return chains;
}

/** A chain whose middle points lie within STRAIGHT of the chord between its ends, as that chord. @param {Vec[]} pts */
function simplified(pts) {
  if (pts.length <= 2) return pts;
  const p = pts[0], q = pts[pts.length - 1];
  const dx = q.x - p.x, dy = q.y - p.y, l = Math.hypot(dx, dy);
  if (l < 1e-9) return pts;
  for (let i = 1; i < pts.length - 1; i++) if (Math.abs((pts[i].x - p.x) * dy - (pts[i].y - p.y) * dx) / l > STRAIGHT) return pts;
  return [p, q];
}

/** A loop without repeated neighbours (where a chain meets a strip edge at a vertex). @param {Vec[]} loop */
function dedupe(loop) {
  const out = loop.filter((p, i) => { const q = loop[(i + loop.length - 1) % loop.length]; return Math.abs(p.x - q.x) > 1e-9 || Math.abs(p.y - q.y) > 1e-9; });
  return out;
}

/** A contour running the way sign says (positive: counterclockwise). @param {Vec[]} k @param {number} sign */
function orient(k, sign) {
  return Math.sign(polygonArea(k)) === Math.sign(sign) ? k : [...k].reverse();
}

/**
 * A contour started at its first point along the lines, the lowest across on a tie, so every
 * piece starts at the same corner. @param {Vec[]} k @param {(p: Vec) => number} across @param {(p: Vec) => number} along
 */
function canonical(k, across, along) {
  let best = 0;
  for (let i = 1; i < k.length; i++) {
    const di = along(k[i]) - along(k[best]);
    if (di < -1e-9 || (Math.abs(di) <= 1e-9 && across(k[i]) < across(k[best]))) best = i;
  }
  return [...k.slice(best), ...k.slice(0, best)];
}

const round = (/** @type {number} */ v) => Math.round(v * 100) / 100;
