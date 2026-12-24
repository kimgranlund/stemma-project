// A glyph's first master, which the treatments that count from it (the inline, and the flow and
// concentric patterns of fill with lines) match every other layer to, so that the glyph's layers interpolate; whether its parts come in another order in a
// later layer (movedPaths); and whether the first master is itself the one that differs (oddFirst).

import { PAIRING_MARGIN } from '../core/checks.js';
import { flattenPath } from '../core/model.js';

/**
 * The glyph's first master's layer, when it is not this one. The layer drawn is the env's (`layer`, such as 'm1~i1'),
 * so an intermediate layer of the first master matches the first too; without it, the layer's own master.
 * @param {any} layer @param {any} env
 */
export function firstLayer(layer, env) {
  const layers = layer && env?.glyphs?.[layer.glyph]?.layers;
  const first = layers ? Object.keys(layers)[0] : null;
  return first && first !== (env?.layer ?? layer.masterId) ? layers[first] : null;
}

/** The layer drawn, by name: its master's, or an intermediate layer's ('Light~i1 ({500})'). @param {any} layer @param {any} env */
export const layerName = (layer, env) => env?.sources?.find((/** @type {any} */ s) => s.target === env.layer)?.name ?? env?.master?.name ?? layer.masterId;

/** The glyph's first master, by name. @param {any} layer @param {any} env */
export const firstName = (layer, env) => { const [id] = Object.keys(env.glyphs[layer.glyph].layers); return env.masters?.[id]?.name ?? id; };

/** Under this squared distance, a hundredth of the glyph's box, a path is where its pair is. */
const IN_PLACE = 1e-4;

/** The box round a list of boxes, each [left, bottom, right, top]. @param {number[][]} boxes */
function boxRound(boxes) {
  const all = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let k = 0; k < 4; k++) all[k] = k < 2 ? Math.min(all[k], b[k]) : Math.max(all[k], b[k]);
  return all;
}

/** Each path's box, by its nodes. @param {any[]} paths */
const boxesOf = (paths) => paths.map((path) => {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of path.points) {
    if (p.kind !== 'node') continue;
    if (p.x < b[0]) b[0] = p.x;
    if (p.y < b[1]) b[1] = p.y;
    if (p.x > b[2]) b[2] = p.x;
    if (p.y > b[3]) b[3] = p.y;
  }
  return b;
});

/** The boxes in the box of them all, which runs from 0 to 1 each way. @param {number[][]} boxes */
function inOwnBox(boxes) {
  const all = boxRound(boxes), w = all[2] - all[0] || 1, h = all[3] - all[1] || 1;
  return boxes.map((b) => [(b[0] - all[0]) / w, (b[1] - all[1]) / h, (b[2] - all[0]) / w, (b[3] - all[1]) / h]);
}

/** Two lists of boxes, each from the middle of the box of them all, at one scale for both lists and both directions: the longest side is 1. @param {number[][][]} lists */
function atOneScale(...lists) {
  const all = lists.map(boxRound), side = Math.max(...all.flatMap((b) => [b[2] - b[0], b[3] - b[1]])) || 1;
  return lists.map((boxes, n) => { const x = (all[n][0] + all[n][2]) / 2, y = (all[n][1] + all[n][3]) / 2; return boxes.map((b) => [(b[0] - x) / side, (b[1] - y) / side, (b[2] - x) / side, (b[3] - y) / side]); });
}

/** Which side of box b box a lies on, left or right (k 0) or below or above (k 1): -1, 1, or 0 where they overlap that way. @param {number[]} a @param {number[]} b @param {number} k */
const sideOn = (a, b, k) => (a[k + 2] <= b[k] ? -1 : b[k + 2] <= a[k] ? 1 : 0);

/** Whether two of these paths, paired as they are, change sides (left and right, or below and above) and keep none: so they pass each other on the way. @param {number[][]} A @param {number[][]} B @param {number[]} round */
const passing = (A, B, round) => round.some((i, n) => round.slice(n + 1).some((j) => {
  const x = sideOn(A[i], A[j], 0) * sideOn(B[i], B[j], 0), y = sideOn(A[i], A[j], 1) * sideOn(B[i], B[j], 1);
  return Math.min(x, y) < 0 && Math.max(x, y) <= 0;
}));

/** How far apart two boxes are in size, squared. @param {number[]} a @param {number[]} b */
const sizesApart = (a, b) => (a[2] - a[0] - b[2] + b[0]) ** 2 + (a[3] - a[1] - b[3] + b[1]) ** 2;

/** Whether one pairing is at least PAIRING_MARGIN times closer than another, both as squared distances, the margin `check` uses for a path's start. @param {number} than @param {number} asIs */
const clearlyCloser = (than, asIs) => than * PAIRING_MARGIN ** 2 < asIs;

/** Two boxes nearly coincide where they share at least this part of the ground they cover together; then neither their places nor their sizes tell the paths apart. */
const ONE_PLACE = 0.5;
/** And the middles of their areas do where they lie at least this part of a box's longest side from each other. */
const APART = 0.1;

/** The part two boxes share of the ground they cover together. @param {number[]} a @param {number[]} b */
function shared(a, b) {
  const both = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return both / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - both || 1);
}

/**
 * The middle of the area a path encloses: nodes crowded at one end of a side move the middle of the nodes, and not this one.
 * Null where it is not among the path's points, as where a path crosses itself and its loops cancel out.
 * @param {any} path
 */
function middleOf(path) {
  const pts = flattenPath(path), [o] = pts, box = [Infinity, Infinity, -Infinity, -Infinity];
  let x = 0, y = 0, sum = 0;
  for (const [i, p] of pts.entries()) {
    // Counted from the first point, so that a path far from 0, 0 keeps its precision.
    const q = pts[(i + 1) % pts.length], c = (p.x - o.x) * (q.y - o.y) - (q.x - o.x) * (p.y - o.y);
    sum += c;
    x += (p.x + q.x - 2 * o.x) * c;
    y += (p.y + q.y - 2 * o.y) * c;
    box[0] = Math.min(box[0], p.x); box[1] = Math.min(box[1], p.y); box[2] = Math.max(box[2], p.x); box[3] = Math.max(box[3], p.y);
  }
  const mx = o.x + x / (3 * sum), my = o.y + y / (3 * sum);
  return mx >= box[0] && mx <= box[2] && my >= box[1] && my <= box[3] ? [mx, my] : null;
}

/** The way from the middle of one path's area to another's, as a part of the longest side of the first one's box; null where that is too short to tell. @param {any} p @param {any} q @param {number[]} box */
function wayBetween(p, q, box) {
  const a = middleOf(p), b = middleOf(q);
  if (!a || !b) return null;
  const side = Math.max(box[2] - box[0], box[3] - box[1]) || 1, way = [(b[0] - a[0]) / side, (b[1] - a[1]) / side];
  return Math.hypot(way[0], way[1]) < APART ? null : way;
}

/**
 * Whether two paths whose boxes nearly coincide in both lists, as two wedges either side of a diagonal, are in step after
 * all: a few units decide which box is nearer which, but the ink lies the same way from the one to the other in both (#727).
 * Asked only of two that their boxes say are swapped.
 * @param {any[]} ref @param {any[]} own @param {number[][]} A the boxes of ref @param {number[][]} B of own @param {number} i @param {number} j
 */
function sameWay(ref, own, A, B, i, j) {
  if (shared(A[i], A[j]) < ONE_PLACE || shared(B[i], B[j]) < ONE_PLACE) return false;
  const a = wayBetween(ref[i], ref[j], A[i]), b = wayBetween(own[i], own[j], B[i]);
  return !!a && !!b && clearlyCloser((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2, (a[0] + b[0]) ** 2 + (a[1] + b[1]) ** 2);
}

/**
 * The paths, by their place in the lists, that change places among themselves between two lists paired by place, each with
 * the place of the path it lies where: each lies nearest to where another of the first list does, and following them from
 * one to the next comes back round. `check`, which pairs paths by place, says nothing of these. Paths are compared by box,
 * which tells a counter from the path round it, in two readings:
 *
 * 1. Each list in the box of its own glyph, as landmarks does, so that a wider master compares. So paired the paths must be
 *    clearly closer, so a part that a design moves or resizes is not taken for another.
 * 2. Both at one scale. In a narrow stacked glyph a part that moves far sideways widens the glyph's box, and the first
 *    reading then says little. Here two of the paths must pass each other as they are paired now, their sizes must fit no
 *    worse the other way, and either their places or their sizes must be clearly closer so. So where two parts are read,
 *    ones that keep a side are not refused by this reading, nor is a part that passes another and keeps its own size, unless
 *    the other is of that size too: then only the places tell, and it can be refused. In a round of three or more, a pair
 *    that keeps a side can be refused with one that passes.
 *
 * Two whose boxes nearly coincide are left where their ink says they are in step (sameWay).
 *
 * Many swaps are still not seen, mostly where a part moves both ways: swappedBySize finds some of those.
 *
 * Lists of one length.
 * @param {any[]} ref @param {any[]} own @returns {Map<number, number>}
 */
export function movedPaths(ref, own) {
  /** @type {Map<number, number>} */
  const moved = new Map();
  if (own.length < 2) return moved;
  const A = boxesOf(ref), B = boxesOf(own);
  for (const { round, asIs, swapped } of roundsOf(inOwnBox(A), inOwnBox(B))) if (clearlyCloser(swapped, asIs) && !(round.length === 2 && sameWay(ref, own, A, B, round[0][0], round[1][0]))) for (const [j, at] of round) moved.set(j, at);
  const [P, Q] = atOneScale(A, B);
  for (const { round, asIs, swapped } of roundsOf(P, Q)) {
    if (moved.has(round[0][0]) || !passing(A, B, round.map(([j]) => j))) continue;
    let size = 0, sizeSwapped = 0;
    for (const [j, at] of round) { size += sizesApart(A[j], B[j]); sizeSwapped += sizesApart(A[at], B[j]); }
    if (sizeSwapped <= size && (clearlyCloser(swapped, asIs) || clearlyCloser(sizeSwapped, size))) for (const [j, at] of round) moved.set(j, at);
  }
  return moved;
}

/**
 * The paths, by their place in the lists, that two layers' sizes clearly say are swapped, each with the place of its pair:
 * two whose sizes are at least PAIRING_MARGIN times closer the other way, and whose middles are nearer so too. For a swap
 * that movedPaths does not see, as where a part also moves both ways and lies nearest to neither place. Size alone is no
 * sign: a design may make the larger of two parts the smaller one where it stands. Nothing where the paths put so would be
 * refused by their places, since then no order would do. Parts of about one size are not told apart, and of three parts that
 * go round only a pair that shows so is found. Two whose boxes nearly coincide are left where their ink says they are in
 * step (sameWay). Lists of one length.
 * @param {any[]} ref @param {any[]} own @returns {Map<number, number>}
 */
export function swappedBySize(ref, own) {
  /** @type {Map<number, number>} */
  const swapped = new Map();
  const A = boxesOf(ref), B = boxesOf(own), [P, Q] = atOneScale(A, B);
  const middlesApart = (/** @type {number[]} */ a, /** @type {number[]} */ b) => (a[0] + a[2] - b[0] - b[2]) ** 2 + (a[1] + a[3] - b[1] - b[3]) ** 2;
  for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length && !swapped.has(i); j++) {
    if (swapped.has(j) || !clearlyCloser(sizesApart(A[i], B[j]) + sizesApart(A[j], B[i]), sizesApart(A[i], B[i]) + sizesApart(A[j], B[j]))) continue;
    if (middlesApart(P[i], Q[j]) + middlesApart(P[j], Q[i]) >= middlesApart(P[i], Q[i]) + middlesApart(P[j], Q[j]) || sameWay(ref, own, A, B, i, j)) continue;
    swapped.set(i, j).set(j, i);
  }
  if (swapped.size && movedPaths(ref, own.map((path, k) => own[swapped.get(k) ?? k])).size) swapped.clear();
  return swapped;
}

/**
 * The rounds of boxes that lie where others of the first list do, each box with the place of the one it lies where, and
 * how far apart the round is as it is paired and as swapped so (squared).
 * @param {number[][]} A @param {number[][]} B
 * @returns {{ round: [number, number][], asIs: number, swapped: number }[]}
 */
function roundsOf(A, B) {
  const apart = (/** @type {number} */ i, /** @type {number} */ j) => { let s = 0; for (let k = 0; k < 4; k++) s += (A[i][k] - B[j][k]) ** 2; return s; };
  /** For each box that lies nearest to where another of the first list does: which, and how near. @type {Map<number, { at: number, d: number }>} */
  const to = new Map();
  for (let j = 0; j < B.length; j++) {
    let at = j, d = apart(j, j);
    if (!(d > IN_PLACE)) continue;
    for (let i = 0; i < A.length; i++) { const e = apart(i, j); if (e < d) { d = e; at = i; } }
    if (at !== j) to.set(j, { at, d });
  }
  const rounds = [];
  const seen = new Set();
  for (const start of to.keys()) {
    if (seen.has(start)) continue;
    /** @type {[number, number][]} */
    const round = [];
    let asIs = 0, swapped = 0, j = start;
    for (let next = to.get(j); next && round.length < to.size; next = to.get(j)) {
      round.push([j, next.at]);
      asIs += apart(j, j);
      swapped += next.d;
      j = next.at;
      if (j === start) { rounds.push({ round, asIs, swapped }); for (const [k] of round) seen.add(k); break; }
    }
  }
  return rounds;
}

/**
 * The first master's name, when it is the odd one out: a later layer does not match it, and the masters that match that
 * layer, its own included when it is a master, are more than half of the glyph's. Then what to mend is the first master,
 * not each of them. An intermediate layer is no master, so it adds nothing to either side.
 * @param {any} layer @param {any} env @param {(other: any) => boolean} alike whether another master matches this layer
 * @returns {string | null}
 */
export function oddFirst(layer, env, alike) {
  const layers = env.glyphs[layer.glyph].layers, [, ...later] = Object.keys(layers), me = env.layer ?? layer.masterId;
  const same = later.filter((id) => id === me || alike(layers[id])).length;
  return same * 2 > later.length + 1 ? firstName(layer, env) : null;
}
