// The stroke reader (docs/design/reference-images.md, issue #339): a reference's ink read as the
// strokes a letterer drew, not as its edge. The ink is thinned to its medial axis; the axis becomes
// a graph, split at junctions, with short spurs from corners pruned; branches that continue each
// other through a junction are joined into one stroke; each stroke's centre line is fitted with
// cubics that have nodes at its ends, corners and horizontal and vertical extremes; and its width
// is twice the distance to the paper along it. Widths that repeat across the strokes become the
// piece's rules (one stem, one thin), and each stroke takes its rule's width. Lines and handles
// within 6 degrees of level or plumb are made exactly so. The result is a skeleton per stroke in
// addStroke's form, so the drawing is built by the stroke op, in every master, as one undo step.
//
// Main export: readStrokes(mask, width, height, box, tf, options).

import { JOIN_TURN } from '../core/geometry.js';
import { distanceTo } from './bitmap.js';

/** @import { PixelBox } from './bitmap.js' */
/** @typedef {[number, number]} XY */
/** @typedef {{ toUnits: (p: { x: number, y: number }) => { x: number, y: number }, scale: number }} PixelMap */
/** @typedef {'end' | 'corner' | 'xext' | 'yext' | 'smooth'} NodeKind */
/** @typedef {{ points: (number[] | [number, number, string])[], width?: number, widths?: number[], closed?: boolean, pixels: XY[], length: number }} ReadStroke */
/** @typedef {{ width: number, count: number }} StrokeRule */

const N8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
/** A chain that comes back to where it started: one threshold for finding, smoothing and drawing loops. */
const isLoop = (/** @type {number[]} */ chain) => chain.length > 8 && chain[0] === chain[chain.length - 1];
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const STRAIGHT_BOW = 0.4; // pixels of ownLine's bow a straight bar may show: an arc about 0.8 pixels high
const SNAP = Math.tan(6 * Math.PI / 180); // level or plumb within 6 degrees is made exact
const SHIFT = 0.1; // of a stroke's width: the farthest that may move a node of a straight piece
const SAME_PLACE = 4; // pixels: thinning can leave one junction as a few pixels, with chains no longer than this between them
const PLACE_SPAN = 8; // pixels: such a junction is no wider or taller than this
const STRAIGHT = 30; // degrees: long branches turning less than this across such a junction are one straight stem
const SMOOTH_TURN = 12; // degrees: a node turning more than this is a corner
const RULE_GAP = 1.18; // widths within 18% of each other share a rule

/**
 * 4-connected parts of a mask, as lists of pixel indexes.
 * @param {Uint8Array} m @param {number} W @param {number} H
 * @returns {number[][]}
 */
function parts(m, W, H) {
  const seen = new Uint8Array(m.length);
  /** @type {number[][]} */
  const out = [];
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || seen[s]) continue;
    const stack = [s], part = [];
    seen[s] = 1;
    while (stack.length) {
      const p = /** @type {number} */ (stack.pop());
      part.push(p);
      const x = p % W, y = (p / W) | 0;
      for (const [dx, dy] of N4) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const q = Y * W + X;
        if (m[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    out.push(part);
  }
  return out;
}

/**
 * The ink with paper holes under maxHole pixels filled (brush texture, scan noise) and specks under
 * minInk pixels dropped.
 * @param {Uint8Array} mask @param {number} W @param {number} H
 * @param {{ maxHole: number, minInk: number }} opts
 */
function cleaned(mask, W, H, { maxHole, minInk }) {
  const m = Uint8Array.from(mask);
  const paper = m.map((v) => (v ? 0 : 1));
  const edge = (/** @type {number} */ p) => { const x = p % W, y = (p / W) | 0; return x === 0 || y === 0 || x === W - 1 || y === H - 1; };
  for (const part of parts(paper, W, H)) if (part.length < maxHole && !part.some(edge)) for (const p of part) m[p] = 1;
  for (const part of parts(m, W, H)) if (part.length < minInk) for (const p of part) m[p] = 0;
  return m;
}

/**
 * Zhang-Suen thinning: the mask worn down to a one-pixel medial axis.
 * @param {Uint8Array} mask @param {number} W @param {number} H
 */
function thinned(mask, W, H) {
  const m = Uint8Array.from(mask);
  const at = (/** @type {number} */ x, /** @type {number} */ y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : m[y * W + x]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of [0, 1]) {
      const drop = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!m[y * W + x]) continue;
        const P = [at(x, y - 1), at(x + 1, y - 1), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1), at(x - 1, y + 1), at(x - 1, y), at(x - 1, y - 1)];
        const B = P.reduce((a, b) => a + b, 0);
        if (B < 2 || B > 6) continue;
        let A = 0;
        for (let k = 0; k < 8; k++) if (!P[k] && P[(k + 1) % 8]) A++;
        if (A !== 1) continue;
        if (step === 0 ? (P[0] * P[2] * P[4] || P[2] * P[4] * P[6]) : (P[0] * P[2] * P[6] || P[0] * P[4] * P[6])) continue;
        drop.push(y * W + x);
      }
      for (const p of drop) m[p] = 0;
      if (drop.length) changed = true;
    }
  }
  // Staircase pixels: thinning leaves an extra pixel at some diagonal steps, which reads as a junction
  // and cuts a loop into pieces. A pixel with three or more neighbours that are all connected to one
  // another without it is not a junction, so it goes.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!m[y * W + x]) continue;
    const P = N8.map(([dx, dy]) => at(x + dx, y + dy));
    const on = P.flatMap((v, k) => (v ? [k] : []));
    if (on.length < 3) continue;
    const near = (/** @type {number} */ a, /** @type {number} */ b) => Math.max(Math.abs(N8[a][0] - N8[b][0]), Math.abs(N8[a][1] - N8[b][1])) === 1;
    const seen = new Set([on[0]]);
    for (let grew = true; grew;) { grew = false; for (const k of on) if (!seen.has(k) && [...seen].some((j) => near(j, k))) { seen.add(k); grew = true; } }
    if (seen.size === on.length) m[y * W + x] = 0;
  }
  return m;
}

/**
 * The medial axis as chains of pixels between nodes (ends and junctions), plus loops with no node.
 * @param {Uint8Array} sk @param {number} W @param {number} H
 * @returns {number[][]}
 */
function chainsOf(sk, W, H) {
  const nb = (/** @type {number} */ p) => {
    const x = p % W, y = (p / W) | 0, o = [];
    for (const [dx, dy] of N8) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H && sk[Y * W + X]) o.push(Y * W + X); }
    return o;
  };
  /** @type {Map<number, number>} */
  const deg = new Map();
  for (let p = 0; p < sk.length; p++) if (sk[p]) deg.set(p, nb(p).length);
  const isNode = (/** @type {number} */ p) => deg.get(p) !== 2;
  const used = new Set();
  const key = (/** @type {number} */ a, /** @type {number} */ b) => (a < b ? `${a},${b}` : `${b},${a}`);
  /** @type {number[][]} */
  const out = [];
  const walk = (/** @type {number} */ p, /** @type {number} */ q, /** @type {boolean} */ loop) => {
    const chain = [p, q];
    used.add(key(p, q));
    let prev = p, cur = q;
    while (loop ? cur !== p : !isNode(cur)) {
      const next = nb(cur).find((r) => r !== prev && !used.has(key(cur, r)));
      if (next === undefined) break;
      used.add(key(cur, next));
      chain.push(next);
      prev = cur; cur = next;
    }
    return chain;
  };
  for (const [p] of deg) if (isNode(p)) for (const q of nb(p)) if (!used.has(key(p, q))) out.push(walk(p, q, false));
  for (const [p] of deg) {
    if (isNode(p)) continue;
    const q = nb(p).find((r) => !used.has(key(p, r)));
    if (q === undefined) continue;
    const chain = walk(p, q, true);
    if (isLoop(chain)) out.push(chain);
  }
  return out;
}

/**
 * Chains without the spurs a corner leaves on a medial axis: a branch from a junction to a free end
 * shorter than k times the half width at the junction.
 * @param {number[][]} chains @param {Float64Array} dist @param {number} [k]
 */
function pruned(chains, dist, k = 2.2) {
  for (let round = 0; round < 4; round++) {
    /** @type {Map<number, number>} */
    const ends = new Map();
    for (const c of chains) for (const p of [c[0], c[c.length - 1]]) ends.set(p, (ends.get(p) ?? 0) + 1);
    const keep = chains.filter((c) => {
      const freeA = ends.get(c[0]) === 1, freeB = ends.get(c[c.length - 1]) === 1;
      if (freeA === freeB) return !(freeA && c.length < 6);
      return c.length > k * dist[freeA ? c[c.length - 1] : c[0]];
    });
    if (keep.length === chains.length) break;
    chains = keep;
  }
  return chains;
}

/**
 * Chains joined through junctions where two branches continue each other, longest pairs first.
 * @param {number[][]} chains @param {number} W
 * @returns {number[][]}
 */
function joined(chains, W) {
  const xy = (/** @type {number} */ p) => [p % W, (p / W) | 0];
  /** The direction leaving a junction along a chain's end. */
  const away = (/** @type {number[]} */ c, /** @type {boolean} */ atStart) => {
    const n = Math.min(c.length - 1, 12);
    const [a, b] = atStart ? [c[0], c[n]] : [c[c.length - 1], c[c.length - 1 - n]];
    const [ax, ay] = xy(a), [bx, by] = xy(b), l = Math.hypot(bx - ax, by - ay) || 1;
    return [(bx - ax) / l, (by - ay) / l];
  };
  /** @type {Map<number, { i: number, start: boolean }[]>} */
  const at = new Map();
  chains.forEach((c, i) => {
    for (const start of [true, false]) {
      const p = start ? c[0] : c[c.length - 1];
      if (!at.has(p)) at.set(p, []);
      /** @type {any} */ (at.get(p)).push({ i, start });
    }
  });
  /** @type {Map<string, { i: number, start: boolean }>} */
  const link = new Map();
  const limit = -Math.cos(JOIN_TURN * Math.PI / 180);
  // A stem that runs straight across a junction of several pixels is joined first, or it would end where
  // a bar meets it (issue #550). What turns there is left to the pass below, which follows the pixels.
  /** @type {Map<number, number>} */
  const place = new Map();
  const placeOf = (/** @type {number} */ p) => { for (let q = place.get(p); q !== undefined; q = place.get(p)) p = q; return p; };
  // A diagonal can thin to a staircase of such short chains, end to end: that is a stroke, not a place, so a place stays small.
  /** @type {Map<number, number[]>} a place's own pixel -> the pixels it takes in */
  const within = new Map();
  for (const c of chains) {
    const a = placeOf(c[0]), b = placeOf(c[c.length - 1]);
    if (c.length > SAME_PLACE || a === b) continue;
    const both = [...(within.get(a) ?? [a]), ...(within.get(b) ?? [b])], xs = both.map((p) => p % W), ys = both.map((p) => (p / W) | 0);
    if (Math.max(...xs) - Math.min(...xs) >= PLACE_SPAN || Math.max(...ys) - Math.min(...ys) >= PLACE_SPAN) continue;
    place.set(a, b);
    within.set(b, both);
  }
  /** @type {Map<number, { i: number, start: boolean }[]>} */
  const spread = new Map();
  const shared = new Set([...place.keys()].map(placeOf)); // the places of more than one pixel
  for (const [p, list] of at) {
    const q = placeOf(p);
    if (shared.has(q)) spread.set(q, [...(spread.get(q) ?? []), ...list.filter((e) => chains[e.i].length > 12)]);
  }
  const straight = -Math.cos(STRAIGHT * Math.PI / 180);
  for (const list of spread.values()) {
    const pairs = [];
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      if (list[a].i === list[b].i) continue;
      const [ux, uy] = away(chains[list[a].i], list[a].start), [vx, vy] = away(chains[list[b].i], list[b].start);
      const cos = ux * vx + uy * vy;
      if (cos <= straight) pairs.push({ a: list[a], b: list[b], cos });
    }
    for (const { a, b } of pairs.sort((p, q) => p.cos - q.cos)) {
      const ka = `${a.i}:${a.start}`, kb = `${b.i}:${b.start}`;
      if (!link.has(ka) && !link.has(kb)) { link.set(ka, b); link.set(kb, a); }
    }
  }
  for (const [, list] of at) {
    if (list.length < 2) continue;
    const pairs = [];
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      if (list[a].i === list[b].i || link.has(`${list[a].i}:${list[a].start}`) || link.has(`${list[b].i}:${list[b].start}`)) continue;
      const [ux, uy] = away(chains[list[a].i], list[a].start), [vx, vy] = away(chains[list[b].i], list[b].start);
      pairs.push({ a: list[a], b: list[b], cos: ux * vx + uy * vy });
    }
    pairs.sort((p, q) => p.cos - q.cos);
    const taken = new Set();
    for (const p of pairs) {
      if (p.cos > limit) break;
      const ka = `${p.a.i}:${p.a.start}`, kb = `${p.b.i}:${p.b.start}`;
      if (taken.has(ka) || taken.has(kb)) continue;
      taken.add(ka); taken.add(kb);
      link.set(ka, p.b); link.set(kb, p.a);
    }
  }
  const done = new Set();
  /** @type {number[][]} */
  const out = [];
  for (let i = 0; i < chains.length; i++) {
    if (done.has(i)) continue;
    let cur = { i, start: true }, guard = 0;
    while (link.has(`${cur.i}:${cur.start}`) && guard++ < chains.length) {
      const prev = /** @type {{ i: number, start: boolean }} */ (link.get(`${cur.i}:${cur.start}`));
      if (prev.i === i) break;
      cur = { i: prev.i, start: !prev.start };
    }
    const ring = link.has(`${cur.i}:${cur.start}`); // the joins go all the way round
    /** @type {number[]} */
    const chain = [];
    /** @type {{ i: number, start: boolean } | null} */
    let step = cur;
    guard = 0;
    while (step && !done.has(step.i) && guard++ <= chains.length) {
      done.add(step.i);
      const c = step.start ? chains[step.i] : [...chains[step.i]].reverse();
      chain.push(...(chain.length ? c.slice(1) : c));
      const next = link.get(`${step.i}:${!step.start}`);
      step = next ? { i: next.i, start: next.start } : null;
    }
    // A ring joined across a junction of several pixels comes back a pixel or two from where it left.
    if (ring && chain[0] !== chain[chain.length - 1]) chain.push(chain[0]);
    out.push(chain);
  }
  return out;
}

/**
 * A pixel chain as points smoothed over 2r + 1 pixels.
 * @param {number[]} chain @param {number} W @param {number} [r]
 * @returns {XY[]}
 */
function smoothed(chain, W, r = 3) {
  const P = chain.map((p) => [p % W, (p / W) | 0]);
  const loop = isLoop(chain);
  return P.map((_, i) => {
    let sx = 0, sy = 0, n = 0;
    for (let k = -r; k <= r; k++) {
      const j = loop ? (i + k + 2 * (P.length - 1)) % (P.length - 1) : Math.max(0, Math.min(P.length - 1, i + k));
      sx += P[j][0]; sy += P[j][1]; n++;
    }
    return /** @type {XY} */ ([sx / n, sy / n]);
  });
}

/**
 * A free end set back on its stroke's line, in place. The thinned line of a square-cut slanted stroke hooks into a corner
 * of the cut over its last width (#679). Where the stroke is straight before that and there is no ink outside its sides,
 * the last points are laid on the line again, up to half a width short of the ink's edge.
 * @param {XY[]} pts @param {boolean} last the end to set: the last point or the first @param {number} wide the stroke's width
 * @param {(x: number, y: number) => boolean} inInk
 * @returns {{ short: number, from: number, to: number } | null} how far the end now lies from the ink's edge, how many points were set and the last point of the straight part, or null where it was left alone
 */
function straightened(pts, last, wide, inInk) {
  const n = pts.length, at = (/** @type {number} */ k) => pts[last ? n - 1 - k : k];
  const far = (/** @type {number} */ d) => { let k = 0; while (k < n - 1 && Math.hypot(at(k)[0] - at(0)[0], at(k)[1] - at(0)[1]) < d) k++; return k; };
  const from = far(HOOK * wide);
  // The line through the steady part, through its middle and along its main direction: over as many widths as stay straight,
  // since the end lies beyond it and a short part gives a poor direction.
  /** @type {{ mx: number, my: number, u: XY, to: number } | null} */
  let line = null;
  for (let widths = STEADY; widths <= LONG; widths++) {
    const to = far((HOOK + widths) * wide), N = to - from + 1;
    if (to >= n - 1 || N < 7) break;
    let mx = 0, my = 0, xx = 0, xy = 0, yy = 0;
    for (let k = from; k <= to; k++) { mx += at(k)[0] / N; my += at(k)[1] / N; }
    for (let k = from; k <= to; k++) { const x = at(k)[0] - mx, y = at(k)[1] - my; xx += x * x; xy += x * y; yy += y * y; }
    const t = Math.atan2(2 * xy, xx - yy) / 2, u = /** @type {XY} */ ([Math.cos(t), Math.sin(t)]);
    let stray = 0;
    for (let k = from; k <= to; k++) stray = Math.max(stray, Math.abs((at(k)[1] - my) * u[0] - (at(k)[0] - mx) * u[1]));
    if (stray > STRAY) break;
    line = { mx, my, to, u: (at(0)[0] - mx) * u[0] + (at(0)[1] - my) * u[1] < 0 ? [-u[0], -u[1]] : u };
  }
  if (!line) return null;
  const { mx, my, u, to } = line, off = (/** @type {XY} */ p) => (p[1] - my) * u[0] - (p[0] - mx) * u[1], down = (/** @type {XY} */ p) => (p[0] - mx) * u[0] + (p[1] - my) * u[1];
  if (Math.abs(off(at(0))) <= STRAY) return null;
  // A gentle curve strays from the line by no more than a pixel too: where the bow of the steady part, carried on, accounts for
  // more than BOW of how far the end lies off, the end belongs to the curve.
  let s2 = 0, s3 = 0, bow = 0, size = 0;
  for (let k = from; k <= to; k++) { const s = down(at(k)); s2 += s * s; s3 += s * s * s; }
  const arch = (/** @type {number} */ s) => s * s - (s3 / s2) * s - s2 / (to - from + 1);
  for (let k = from; k <= to; k++) { const a = arch(down(at(k))); bow += a * off(at(k)); size += a * a; }
  if (((bow / size) * arch(down(at(0)))) / off(at(0)) > BOW) return null;
  // Out along the line to the ink's edge, then back half a width.
  const s0 = (at(from)[0] - mx) * u[0] + (at(from)[1] - my) * u[1];
  let edge = s0;
  while (inInk(mx + u[0] * (edge + 0.5), my + u[1] * (edge + 0.5))) edge += 0.5;
  // Ink beyond the stroke's own sides means it really bends there, or has a foot or a serif.
  for (const side of [-1, 1]) for (let s = s0, seen = 0; s <= edge + wide / 2; s++) {
    const o = side * (wide / 2 + BEYOND);
    if (inInk(mx + u[0] * s - u[1] * o, my + u[1] * s + u[0] * o) && ++seen > 1) return null;
  }
  const tip = Math.max(s0, edge - wide / 2);
  for (let k = 0; k < from; k++) { const s = s0 + ((tip - s0) * (from - k)) / from, p = at(k); p[0] = mx + u[0] * s; p[1] = my + u[1] * s; }
  return { short: edge - tip, from, to };
}

/**
 * The width a straightened end takes: the stroke's usual one, or, where the stroke tapers, the width its straight part comes
 * to at that end, on a line fitted through its widths, since a single one can be off.
 * @param {number[]} widths of the straight part, from the end in @param {number} typical
 */
function endWidth(widths, typical) {
  const n = widths.length, mid = (n - 1) / 2, mean = widths.reduce((a, b) => a + b, 0) / n;
  let sw = 0, ss = 0;
  widths.forEach((v, k) => { sw += (k - mid) * (v - mean); ss += (k - mid) ** 2; });
  const w = mean - (sw / ss) * mid;
  return Math.max(w, typical) <= RULE_GAP * Math.min(w, typical) ? typical : w;
}

/**
 * The widths a straight stroke has at its two ends, on a line with the median of the slopes between points half the
 * stroke apart and the median height, which a junction's wide places and the narrow places at a cut do not pull. Where
 * few widths were read for the points given, a slope would be a guess: both ends take the usual width.
 * @param {number[]} along the width at each point @param {number[]} given points at each end whose width was not read there
 */
function taperOf(along, given) {
  const widths = along.slice(given[0], along.length - given[1]), n = widths.length, half = n >> 1;
  const mid = (/** @type {number[]} */ v) => v.sort((a, b) => a - b)[v.length >> 1];
  if (given[0] + given[1] > GUESSED * n) { const usual = mid([...along]); return [usual, usual]; }
  const slope = mid(Array.from({ length: n - half }, (_, i) => (widths[i + half] - widths[i]) / half));
  const start = mid(widths.map((w, i) => w - slope * i));
  const most = FLARE * Math.max(...widths);
  return [start - slope * given[0], start + slope * (n - 1 + given[1])].map((w) => Math.min(most, Math.max(1, w))); // a stroke to a point still needs a width
}

/** @param {number} ax @param {number} ay @param {number} bx @param {number} by */
const turnOf = (ax, ay, bx, by) => Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180 / Math.PI;

const HOOK = 1.2; // widths from a free end within which a square cut bends the thinned line
const GUESSED = 2; // points given for each width read past which a straight stroke's taper is not known
const FLARE = 1.3; // times the largest width read that a taper may come to at an end
const WIDE_END = 1.1; // times the usual width past which an end is measured by its own width
const BEYOND = 2; // pixels outside a stroke's sides where ink means it bends
const KNOT = 6; // pixels: a chain no longer than this is not a stroke
const NEAR = 2; // pixels from an end with a knot within which another stroke's line means the end lies on it
const STEADY = 1; // widths of stroke before that which must be straight
const LONG = 4; // widths of stroke at most that its line is taken from
const BOW = 0.15; // of an end's distance off the line: what the steady part's own curve may account for
const STRAY = 1; // pixels off its line that a straight stroke may stray

/**
 * Where a centre line needs nodes: its ends, its corners, and its horizontal and vertical extremes,
 * no two closer than minGap points (the stronger kept).
 * @param {XY[]} pts @param {{ minGap: number, loop?: boolean }} opts
 * @returns {[number, NodeKind][]}
 */
function nodePlaces(pts, { minGap, loop = false }) {
  const n = pts.length, reach = 6;
  // A loop starts and ends at its leftmost point, an x extreme, so it has no end.
  // A loop's seam is a corner if the path turns sharply there, read across the seam.
  const seamTurn = loop && n > 2 * reach + 1 ? turnOf(pts[0][0] - pts[n - 1 - reach][0], pts[0][1] - pts[n - 1 - reach][1], pts[reach][0] - pts[0][0], pts[reach][1] - pts[0][1]) : 0;
  /** @type {NodeKind} */
  const edge = !loop ? 'end' : seamTurn > 55 ? 'corner' : 'xext';
  /** @type {Map<number, NodeKind>} */
  const at = new Map([[0, edge], [n - 1, edge]]);
  const turnAt = (/** @type {number} */ j) => turnOf(pts[j][0] - pts[j - reach][0], pts[j][1] - pts[j - reach][1], pts[j + reach][0] - pts[j][0], pts[j + reach][1] - pts[j][1]);
  for (let i = reach; i < n - reach; i++) {
    if (turnAt(i) <= 55) continue;
    let best = i;
    for (let j = i; j < Math.min(n - reach, i + reach); j++) if (turnAt(j) > turnAt(best)) best = j;
    at.set(best, 'corner');
    i = best + reach;
  }
  const sign = (/** @type {number} */ v) => (v > 0.15 ? 1 : v < -0.15 ? -1 : 0);
  for (const axis of [0, 1]) {
    let last = 0, lastI = 0;
    for (let i = 2; i < n - 2; i++) {
      const s = sign(pts[i + 2][axis] - pts[i - 2][axis]);
      if (!s) continue;
      if (last && s !== last) {
        let best = lastI;
        for (let j = lastI; j <= i; j++) if (last > 0 ? pts[j][axis] > pts[best][axis] : pts[j][axis] < pts[best][axis]) best = j;
        at.set(best, axis === 0 ? 'xext' : 'yext');
      }
      last = s; lastI = i;
    }
  }
  const rank = { end: 3, corner: 2, xext: 1, yext: 1, smooth: 0 };
  /** @type {[number, NodeKind][]} */
  const kept = [];
  for (const [i, k] of [...at.entries()].sort((a, b) => a[0] - b[0])) {
    const prev = kept[kept.length - 1];
    if (prev && i - prev[0] < minGap) { if (rank[k] > rank[prev[1]]) kept[kept.length - 1] = [i, k]; continue; }
    kept.push([i, k]);
  }
  kept[0] = [0, edge];
  kept[kept.length - 1] = [n - 1, edge];
  return kept;
}

/** @param {XY} v @returns {XY} */
const unit = (v) => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };

/**
 * The tangent at a node, forward: level or plumb at an extreme, one-sided at a corner or an end.
 * @param {XY[]} pts @param {number} i @param {NodeKind} kind @param {1 | -1} side
 * @returns {XY}
 */
function tangentAt(pts, i, kind, side) {
  const n = pts.length, r = 5, ahead = pts[Math.min(n - 1, i + 2)], behind = pts[Math.max(0, i - 2)];
  if (kind === 'xext') return [0, Math.sign(ahead[1] - behind[1]) || 1];
  if (kind === 'yext') return [Math.sign(ahead[0] - behind[0]) || 1, 0];
  if (kind === 'corner' || kind === 'end') {
    const j = side > 0 ? Math.min(n - 1, i + r) : Math.max(0, i - r);
    return side > 0 ? unit([pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]]) : unit([pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]]);
  }
  const a = pts[Math.max(0, i - r)], b = pts[Math.min(n - 1, i + r)];
  return unit([b[0] - a[0], b[1] - a[1]]);
}

/**
 * One cubic through points with fixed end tangents, handle lengths by least squares and kept
 * between 0.15 and 0.8 of the chord. err is the worst distance, at index at.
 * @param {XY[]} P @param {XY} t0 forward at the start @param {XY} t1 backward at the end
 */
function fitCubic(P, t0, t1) {
  const n = P.length, a = P[0], b = P[n - 1];
  const L = [0];
  for (let i = 1; i < n; i++) L.push(L[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
  const total = L[n - 1] || 1;
  const basis = (/** @type {number} */ u) => [(1 - u) ** 3, 3 * u * (1 - u) ** 2, 3 * u * u * (1 - u), u ** 3];
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < n; i++) {
    const [B0, B1, B2, B3] = basis(L[i] / total);
    const A1 = [t0[0] * B1, t0[1] * B1], A2 = [t1[0] * B2, t1[1] * B2];
    const rx = P[i][0] - (B0 + B1) * a[0] - (B2 + B3) * b[0], ry = P[i][1] - (B0 + B1) * a[1] - (B2 + B3) * b[1];
    c00 += A1[0] * A1[0] + A1[1] * A1[1]; c01 += A1[0] * A2[0] + A1[1] * A2[1]; c11 += A2[0] * A2[0] + A2[1] * A2[1];
    x0 += A1[0] * rx + A1[1] * ry; x1 += A2[0] * rx + A2[1] * ry;
  }
  const det = c00 * c11 - c01 * c01, chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const clamp = (/** @type {number} */ v) => Math.min(chord * 0.8, Math.max(chord * 0.15, v));
  const a1 = clamp(det ? (x0 * c11 - x1 * c01) / det : total / 3), a2 = clamp(det ? (c00 * x1 - c01 * x0) / det : total / 3);
  /** @type {XY} */ const h1 = [a[0] + t0[0] * a1, a[1] + t0[1] * a1];
  /** @type {XY} */ const h2 = [b[0] + t1[0] * a2, b[1] + t1[1] * a2];
  let err = 0, at = 0;
  for (let i = 0; i < n; i++) {
    const [B0, B1, B2, B3] = basis(L[i] / total);
    const e = Math.hypot(B0 * a[0] + B1 * h1[0] + B2 * h2[0] + B3 * b[0] - P[i][0], B0 * a[1] + B1 * h1[1] + B2 * h2[1] + B3 * b[1] - P[i][1]);
    if (e > err) { err = e; at = i; }
  }
  return { h1, h2, err, at };
}

/**
 * The straight line through all the points of a run (least squares), how far the points stray from it, and how far the
 * run bows: the middle half's mean distance from the line against the outer quarters'. One-pixel steps along a
 * straight bar average out of the bow; a real arc keeps about half its height.
 * @param {XY[]} P @returns {{ stray: number, bow: number, onto: (p: XY) => XY }}
 */
function ownLine(P) {
  const n = P.length;
  let mx = 0, my = 0, xx = 0, xy = 0, yy = 0;
  for (const [x, y] of P) { mx += x / n; my += y / n; }
  for (const [x, y] of P) { xx += (x - mx) ** 2; xy += (x - mx) * (y - my); yy += (y - my) ** 2; }
  const t = Math.atan2(2 * xy, xx - yy) / 2, ux = Math.cos(t), uy = Math.sin(t);
  const off = (/** @type {XY} */ p) => (p[0] - mx) * uy - (p[1] - my) * ux;
  const d = P.map(off), q = Math.round(n / 4);
  const mean = (/** @type {number[]} */ a) => a.reduce((s, v) => s + v, 0) / (a.length || 1);
  return {
    stray: Math.max(...d.map(Math.abs)),
    bow: Math.abs(mean(d.slice(q, n - q)) - mean([...d.slice(0, q), ...d.slice(n - q)])),
    onto: (p) => [p[0] - off(p) * uy, p[1] + off(p) * ux],
  };
}

/**
 * A centre line fitted between its node places: a line where the points lie near the chord, or,
 * where the run holds an end of an open stroke, near their own line without a bow (that end then moves
 * onto the line, since thinning lets an end stray by a pixel), else a cubic, split at its worst point while the error is over tol.
 * The ends it moves change in `pts`.
 * @param {XY[]} pts @param {[number, NodeKind][]} places @param {{ tol: number }} opts
 */
function fitted(pts, places, { tol }) {
  const queue = [...places];
  /** @type {[number, NodeKind][]} */
  const nodes = [queue[0]];
  /** @type {({ line: true } | { line: false, h1: XY, h2: XY })[]} */
  const segs = [];
  for (let k = 1; k < queue.length; k++) {
    const [i, ki] = nodes[nodes.length - 1], [j, kj] = queue[k];
    const P = pts.slice(i, j + 1), a = P[0], b = P[P.length - 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const dev = Math.max(...P.map((p) => Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / L));
    const own = dev > 1.2 && (ki === 'end' || kj === 'end') ? ownLine(P) : null;
    if (dev <= 1.2 || (own && own.stray <= 1.3 && own.bow <= STRAIGHT_BOW)) {
      if (own) for (const [at, kind] of [nodes[nodes.length - 1], queue[k]]) if (kind === 'end') pts[at] = own.onto(pts[at]);
      segs.push({ line: true });
      nodes.push(queue[k]);
      continue;
    }
    const back = tangentAt(pts, j, kj, -1);
    const f = fitCubic(P, tangentAt(pts, i, ki, 1), [-back[0], -back[1]]);
    if (f.err > tol && P.length > 12) { queue.splice(k, 0, [i + f.at, 'smooth']); k--; continue; }
    segs.push({ line: false, h1: f.h1, h2: f.h2 });
    nodes.push(queue[k]);
  }
  return { nodes, segs };
}

/**
 * Interior horizontal and vertical extremes of a cubic, as parameters.
 * @param {XY[]} c
 */
function extremaOf(c) {
  /** @type {number[]} */
  const out = [];
  for (const axis of [0, 1]) {
    const [p0, p1, p2, p3] = c.map((p) => p[axis]);
    const A = -p0 + 3 * p1 - 3 * p2 + p3, B = 2 * (p0 - 2 * p1 + p2), C = p1 - p0;
    /** @type {number[]} */
    let roots = [];
    if (Math.abs(A) < 1e-9) roots = Math.abs(B) < 1e-9 ? [] : [-C / B];
    else { const D = B * B - 4 * A * C; if (D >= 0) roots = [(-B + Math.sqrt(D)) / (2 * A), (-B - Math.sqrt(D)) / (2 * A)]; }
    for (const t of roots) if (t > 0.015 && t < 0.985) out.push(t);
  }
  return out.sort((a, b) => a - b).filter((t, i, a) => !i || t - a[i - 1] > 0.01);
}

/** @param {XY[]} c @param {number} t @returns {[XY[], XY[]]} */
function splitAt(c, t) {
  const l = (/** @type {XY} */ p, /** @type {XY} */ q) => /** @type {XY} */ ([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
  const a = l(c[0], c[1]), b = l(c[1], c[2]), d = l(c[2], c[3]), e = l(a, b), f = l(b, d), g = l(e, f);
  return [[c[0], a, e, g], [g, f, d, c[3]]];
}

/**
 * A fitted stroke as addStroke points in font units: lines and handles near level or plumb made
 * exact, every curve split at its interior extremes, and a node smooth only where the line through
 * it continues. Widths are per node, interpolated at the splits.
 * @param {XY[]} pts @param {ReturnType<typeof fitted>} fit @param {number[]} widths @param {(p: XY) => XY} U
 * @param {boolean} [loop] a closed stroke: the last node is the first, so it is dropped and the path closes
 * @param {number} [shift] the farthest that making a straight piece or a handle level or plumb may move a node or the handle's tip, in font units
 */
function toPoints(pts, fit, widths, U, loop = false, shift = Infinity) {
  const N = fit.nodes.map(([i, kind], k) => ({ p: U(pts[i]), kind, w: widths[k], hin: /** @type {XY | null} */ (null), hout: /** @type {XY | null} */ (null) }));
  fit.segs.forEach((seg, k) => { if (seg.line === false) { N[k].hout = U(seg.h1); N[k + 1].hin = U(seg.h2); } });
  const move = (/** @type {typeof N[0]} */ n, /** @type {number} */ x, /** @type {number} */ y) => {
    const dx = x - n.p[0], dy = y - n.p[1];
    n.p = [x, y];
    for (const h of [n.hin, n.hout]) if (h) { h[0] += dx; h[1] += dy; }
  };
  // In a loop the first and last node are one point: moving either moves both.
  const last = N.length - 1;
  const moveAt = (/** @type {number} */ k, /** @type {number} */ x, /** @type {number} */ y) => {
    move(N[k], x, y);
    if (loop && (k === 0 || k === last)) move(N[k === 0 ? last : 0], x, y);
  };
  fit.segs.forEach((seg, k) => {
    if (!seg.line) return;
    const a = N[k], b = N[k + 1], dx = Math.abs(b.p[0] - a.p[0]), dy = Math.abs(b.p[1] - a.p[1]);
    if (dx <= dy * SNAP && dx / 2 <= shift) { const m = (a.p[0] + b.p[0]) / 2; moveAt(k, m, a.p[1]); moveAt(k + 1, m, b.p[1]); }
    else if (dy <= dx * SNAP && dy / 2 <= shift) { const m = (a.p[1] + b.p[1]) / 2; moveAt(k, a.p[0], m); moveAt(k + 1, b.p[0], m); }
  });
  for (const n of N) for (const h of [n.hin, n.hout]) {
    if (!h) continue;
    const dx = Math.abs(h[0] - n.p[0]), dy = Math.abs(h[1] - n.p[1]);
    if (dy <= dx * SNAP && dy <= shift) h[1] = n.p[1]; else if (dx <= dy * SNAP && dx <= shift) h[0] = n.p[0];
  }
  /** @type {(XY | [number, number, string])[]} */
  const out = [[...N[0].p]];
  const ws = [N[0].w];
  for (let k = 1; k < N.length; k++) {
    const a = N[k - 1], b = N[k];
    if (fit.segs[k - 1].line) { out.push([...b.p]); ws.push(b.w); continue; }
    let c = [a.p, /** @type {XY} */ (a.hout), /** @type {XY} */ (b.hin), b.p], t0 = 0;
    for (const t of extremaOf(c)) {
      const [L, R] = splitAt(c, (t - t0) / (1 - t0));
      const q = L[3], h1 = L[2], h2 = R[1];
      if (Math.abs(h1[1] - q[1]) < Math.abs(h1[0] - q[0])) { h1[1] = q[1]; h2[1] = q[1]; } else { h1[0] = q[0]; h2[0] = q[0]; }
      out.push([...L[1], 'o'], [...h1, 'o'], [...q, 'smooth']);
      ws.push(a.w + (b.w - a.w) * t);
      c = R; t0 = t;
    }
    out.push([...c[1], 'o'], [...c[2], 'o'], [...b.p]);
    ws.push(b.w);
  }
  if (loop) { out.pop(); ws.pop(); }
  const m = out.length;
  for (let i = loop ? 0 : 1; i < (loop ? m : m - 1); i++) {
    if (out[i][2] === 'o') continue;
    const a = out[(i - 1 + m) % m], b = out[(i + 1) % m];
    const turn = turnOf(out[i][0] - a[0], out[i][1] - a[1], b[0] - out[i][0], b[1] - out[i][1]);
    out[i] = turn > SMOOTH_TURN ? [out[i][0], out[i][1]] : (a[2] === 'o' || b[2] === 'o') ? [out[i][0], out[i][1], 'smooth'] : [out[i][0], out[i][1]];
  }
  const r1 = (/** @type {number} */ v) => Math.round(v * 10) / 10;
  /** @type {(number[] | [number, number, string])[]} */
  const points = out.map((p) => (p.length > 2 ? /** @type {[number, number, string]} */ ([r1(p[0]), r1(p[1]), String(p[2])]) : [r1(p[0]), r1(p[1])]));
  return { points, widths: ws, closed: loop };
}

/**
 * Read the strokes of the ink in a box.
 * @param {Uint8Array} mask the reference's ink, one byte per pixel
 * @param {number} W @param {number} H the image's size in pixels
 * @param {PixelBox} box the window to read, in pixels
 * @param {PixelMap} tf pixels to font units
 * @param {{ maxHole?: number, minInk?: number, reach?: [boolean, boolean] }} [opts] paper holes filled and ink
 *   specks dropped, in pixels; reach carries a free start or end out to the ink's edge, for a cap cut at its node
 * @returns {{ strokes: ReadStroke[], rules: StrokeRule[], snapped: { count: number, meanMove: number }, varying: number }}
 */
export function readStrokes(mask, W, H, box, tf, { maxHole = 60, minInk = 80, reach = [false, false] } = {}) {
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  const crop = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) crop[y * w + x] = mask[(y + box.y0) * W + x + box.x0] ? 1 : 0;
  const ink = cleaned(crop, w, h, { maxHole, minInk });
  const dist = distanceTo(ink.map((v) => (v ? 0 : 1)), w, h);
  const sk = thinned(ink, w, h);
  const graph = joined(pruned(chainsOf(sk, w, h), dist), w);
  const chains = graph.filter((c) => c.length > KNOT);
  // A free end: an end of one chain only, and not on another. Corner spurs are pruned by now, but a cut can leave a knot
  // of chains too short to read at the end: those count only where they lead to another chain that is read (#680).
  /** @type {Map<number, number>} */
  const knot = new Map();
  const knotOf = (/** @type {number} */ p) => { for (let q = knot.get(p); q !== undefined; q = knot.get(p)) p = q; return p; };
  for (const c of graph) if (c.length <= KNOT) for (const p of c) { const a = knotOf(c[0]), b = knotOf(p); if (a !== b) knot.set(b, a); }
  /** @type {Map<number, { c: number[], i: number }[]>} */
  const visits = new Map();
  for (const c of chains) c.forEach((p, i) => { const q = knotOf(p); visits.set(q, [...(visits.get(q) ?? []), { c, i }]); });
  // A stroke joined straight across a junction of several pixels can pass a knot without sharing a pixel with it.
  const knots = new Set([...knot.keys()].map(knotOf));
  const passes = (/** @type {number[]} */ c, /** @type {number} */ p) => chains.some((o) => o !== c && o.some((q) => Math.max(Math.abs((q % w) - (p % w)), Math.abs(((q / w) | 0) - ((p / w) | 0))) <= NEAR));
  /** Whether nothing else that is read comes to a chain's end, nor the chain itself from further along. @param {number[]} c @param {number} end */
  const free = (c, end) => {
    const e = end ? c.length - 1 : 0, q = knotOf(c[e]);
    return (visits.get(q) ?? []).every((v) => v.c === c && Math.abs(v.i - e) <= KNOT) && !(knots.has(q) && passes(c, c[e]));
  };
  // A pixel's place is its centre, half a pixel in from the corner its index names (#677).
  /** @param {XY} p */
  const U = (p) => { const u = tf.toUnits({ x: p[0] + box.x0 + 0.5, y: p[1] + box.y0 + 0.5 }); return /** @type {XY} */ ([u.x, u.y]); };
  const inInk = (/** @type {number} */ x, /** @type {number} */ y) => { const i = Math.round(x), j = Math.round(y); return i >= 0 && j >= 0 && i < w && j < h && ink[j * w + i] === 1; };
  const read = [];
  for (let chain of chains) {
    const loop = isLoop(chain);
    if (loop) {
      // Start a loop in the middle of its leftmost run of pixels, so its seam is a node at an x
      // extreme and not at a corner where the run ends (the top of a D's stem).
      const n = chain.length - 1, x = (/** @type {number} */ i) => chain[((i % n) + n) % n] % w;
      let m = 0;
      for (let i = 1; i < n; i++) if (x(i) < x(m)) m = i;
      let a = m, b = m;
      while (b - a < n && x(a - 1) === x(m)) a--;
      while (b - a < n && x(b + 1) === x(m)) b++;
      const mid = ((Math.round((a + b) / 2) % n) + n) % n;
      chain = [...chain.slice(mid, -1), ...chain.slice(0, mid), chain[mid]];
    }
    let pts = smoothed(chain, w);
    let along = chain.map((p) => 2 * dist[p]);
    const typical = [...along].sort((a, b) => a - b)[along.length >> 1];
    /** The stroke's width at an end: a wide end's corner reaches further in than the usual width says. @param {number} end */
    const wideAt = (end) => { const k = Math.min(along.length - 1, Math.round(1.5 * typical)); const v = along[end ? along.length - 1 - k : k]; return v > WIDE_END * typical ? v : typical; };
    /** Points at each end whose width was not read there. */
    const given = [0, 0];
    /** How far each end lies from the ink's edge, where it was set straight. @type {(number | null)[]} */
    const short = [0, 1].map((end) => {
      const set = !loop && free(chain, end) ? straightened(pts, end === 1, wideAt(end), inInk) : null;
      if (!set) return null;
      // The width read in the hook is a corner's, not the stroke's.
      const n = along.length, w0 = endWidth(end ? along.slice(n - 1 - set.to, n - set.from).reverse() : along.slice(set.from, set.to + 1), typical);
      for (let k = 0; k < set.from; k++) along[end ? n - 1 - k : k] = w0;
      given[end] = set.from;
      return set.short;
    });
    // Thinning stops a free end about half a width short of the ink's edge; a butt cap needs it back.
    if ((reach[0] || reach[1]) && !loop) {
      const out = (/** @type {number} */ end) => {
        const n = pts.length, a = end ? pts[n - 1] : pts[0], b = end ? pts[Math.max(0, n - 7)] : pts[Math.min(n - 1, 6)];
        const u = unit([a[0] - b[0], a[1] - b[1]]), d = short[end] ?? dist[end ? chain[chain.length - 1] : chain[0]];
        return Array.from({ length: Math.round(d) }, (_, k) => /** @type {XY} */ ([a[0] + u[0] * (k + 1), a[1] + u[1] * (k + 1)]));
      };
      const head = reach[0] && free(chain, 0) ? out(0).reverse() : [], tail = reach[1] && free(chain, 1) ? out(1) : [];
      given[0] += head.length;
      given[1] += tail.length;
      pts = [...head, ...pts, ...tail];
      along = [...head.map(() => along[0]), ...along, ...tail.map(() => along[along.length - 1])];
    }
    const median = [...along].sort((a, b) => a - b)[along.length >> 1];
    let length = 0;
    for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (length < Math.max(8, 1.2 * median)) continue;
    const fit = fitted(pts, nodePlaces(pts, { minGap: Math.max(8, Math.round(median * 0.6)), loop }), { tol: Math.max(1.5, median * 0.12) });
    const near = (/** @type {number} */ i) => { const a = along.slice(Math.max(0, i - 3), i + 4).sort((x, y) => x - y); return a[a.length >> 1]; };
    // A junction widens the axis's reach, so a node's width stays within 0.6 and 1.25 of the stroke's median. A straight
    // stroke may narrow by more, and its line is fitted past such places.
    const straight = fit.segs.length === 1 && fit.segs[0].line;
    const widths = straight ? taperOf(along, given) : fit.nodes.map(([i]) => Math.min(median * 1.25, Math.max(median * 0.6, near(i))));
    read.push({ chain, pts, fit, median, widths, length, loop });
  }
  // The rules: stroke widths that repeat, clustered where neighbours differ by under 18%.
  const sorted = read.map((s) => s.median).sort((a, b) => a - b);
  /** @type {number[][]} */
  const groups = [];
  for (const m of sorted) { const g = groups[groups.length - 1]; if (g && m <= g[g.length - 1] * RULE_GAP) g.push(m); else groups.push([m]); }
  const rules = groups.filter((g) => g.length >= 2).map((g) => ({ width: g[g.length >> 1], count: g.length, low: g[0], high: g[g.length - 1] }));
  const monoline = rules.length === 1 && rules[0].count >= 0.8 * read.length;
  const moves = [];
  /** @type {ReadStroke[]} */
  const strokes = [];
  let varying = 0;
  for (const s of read) {
    // A monoline piece takes its rule for a stroke just outside the cluster too, but not for one
    // well off it (a swash at twice the stem keeps its own width).
    const rule = rules.find((r) => s.median >= r.low && s.median <= r.high)
      ?? (monoline && s.median >= rules[0].low / RULE_GAP && s.median <= rules[0].high * RULE_GAP ? rules[0] : null);
    // Each node's width goes to the nearest rule within 18%: what is left varying is contrast, not noise.
    const ruleOf = (/** @type {number} */ v) => rules.reduce((best, r) => (Math.abs(r.width - v) < Math.abs(best - v) ? r.width : best), Infinity);
    s.widths = s.widths.map((v) => { const r = ruleOf(v); return Math.abs(r - v) <= v * (RULE_GAP - 1) ? r : v; });
    // One curve cannot carry a width change cleanly (its offset sides bow past their nodes), so it keeps one width; a straight piece can.
    const varies = !(monoline && rule) && (s.widths.length > 2 || s.fit.segs[0].line) && Math.max(...s.widths) / Math.min(...s.widths) > 1.35;
    const { points, widths, closed } = toPoints(s.pts, s.fit, s.widths, U, s.loop, Math.max(1, SHIFT * s.median) * tf.scale);
    const shut = closed ? { closed: true } : {};
    const pixels = s.chain.map((p) => /** @type {XY} */ ([(p % w) + box.x0, ((p / w) | 0) + box.y0]));
    const r1 = (/** @type {number} */ v) => Math.round(v * tf.scale * 10) / 10;
    if (!varies) {
      const width = rule ? rule.width : s.median;
      if (rule) moves.push(Math.abs(rule.width - s.median) * tf.scale);
      strokes.push({ points, width: r1(width), ...shut, pixels, length: Math.round(s.length * tf.scale) });
    } else {
      varying++;
      strokes.push({ points, widths: widths.map(r1), ...shut, pixels, length: Math.round(s.length * tf.scale) });
    }
  }
  return {
    strokes,
    rules: rules.map((r) => ({ width: Math.round(r.width * tf.scale * 10) / 10, count: r.count })),
    snapped: { count: moves.length, meanMove: moves.length ? Math.round(moves.reduce((a, b) => a + b, 0) / moves.length * 10) / 10 : 0 },
    varying,
  };
}
