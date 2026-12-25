// Whether two paths of a glyph are in step between two of its layers where their boxes cannot tell: two wedges either side
// of a diagonal cover much the same ground, and a few units then decide which box is nearer which (#727). The patterns that
// draw from the first master (src/treatments/firstMaster.js) and the landmark report (correspondence.js) both ask it, so
// that the report does not offer to swap two that the drawing takes to be in step.
//
// Exports: boxesOf, clearlyCloser, sameWay.

import { PAIRING_MARGIN } from './checks.js';
import { pointInPolygon } from './geometry.js';
import { flattenPath } from './model.js';

/** Each path's box, by its nodes. @param {any[]} paths */
export const boxesOf = (paths) => paths.map((path) => {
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

/** Whether one pairing is at least PAIRING_MARGIN times closer than another, both as squared distances, the margin `check` uses for a path's start. @param {number} than @param {number} asIs */
export const clearlyCloser = (than, asIs) => than * PAIRING_MARGIN ** 2 < asIs;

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

/** Whether a path lies wholly inside another, as a counter does. @param {any} p @param {any} q */
const inside = (p, q) => { const round = flattenPath(q); return flattenPath(p).every((x) => pointInPolygon(x, round)); };
/** Whether box a holds box b. @param {number[]} a @param {number[]} b */
const holds = (a, b) => a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];

/**
 * Whether of two paths one lies inside the other in one list, and round it in the other list: a counter and its contour that
 * have changed places, however far the counter has moved. The boxes are asked first, so most pairs cost nothing.
 * @param {any[]} ref @param {any[]} own @param {number[][]} A the boxes of ref @param {number[][]} B of own @param {number} i @param {number} j
 */
const insideOut = (ref, own, A, B, i, j) => (holds(A[i], A[j]) && holds(B[j], B[i]) && inside(ref[j], ref[i]) && inside(own[i], own[j]))
  || (holds(A[j], A[i]) && holds(B[i], B[j]) && inside(ref[i], ref[j]) && inside(own[j], own[i]));

/**
 * Whether two paths whose boxes nearly coincide in both lists, as two wedges either side of a diagonal, are in step after
 * all: a few units decide which box is nearer which, but the ink lies the same way from the one to the other in both (#727).
 * Asked only of two that are taken for swapped. A counter and the path round it that have changed places (insideOut) are not,
 * though the ink seems so where the thick side of the letter is the other one.
 * @param {any[]} ref @param {any[]} own @param {number[][]} A the boxes of ref @param {number[][]} B of own @param {number} i @param {number} j
 */
export function sameWay(ref, own, A, B, i, j) {
  if (shared(A[i], A[j]) < ONE_PLACE || shared(B[i], B[j]) < ONE_PLACE || insideOut(ref, own, A, B, i, j)) return false;
  const a = wayBetween(ref[i], ref[j], A[i]), b = wayBetween(own[i], own[j], B[i]);
  return !!a && !!b && clearlyCloser((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2, (a[0] + b[0]) ** 2 + (a[1] + b[1]) ** 2);
}
