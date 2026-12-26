// What a hand changed on a letter that draw drew, put on its new drawing (docs/design/glyph-creation.md, decision of
// 26 December 2026). Three outlines of one letter, in every master:
//
//   was      the letter as it was drawn, made again (redrawInPlace.js)
//   hand     the letter now, with what was changed by hand
//   next     the new drawing
//
//   samePoints(was, hand)            whether the hand's points are the drawn ones, moved: null, or why not
//   handCount(font, was, hand)       how many points the hand moved, by master name
//   withHand(font, was, hand, next)  -> { glyph, small, straight } | { cannot }
//
// A node goes where the new drawing has it, plus what the hand moved it by. A handle is kept as it stands to its node: turned and
// scaled as the hand turned and scaled it, since a handle grows and shrinks with the drawing and a plain sum can carry it past its node.

import { add, cross, dot, len, norm, scale, sub } from '../core/geometry.js';
import { layerBounds, roundLayer, settingsOf } from '../core/model.js';
import { bend, jointsOf } from './curveWarnings.js';
/** @import { Font, Glyph, Layer, Path, Vec } from '../core/types.js' */

/** Less than this is no difference: a saved font keeps fewer digits than a drawn one. */
const NOTHING = 5e-4;
/**
 * Where one of the drawn and the new handle is longer than this many times the other, turning and scaling would blow the hand's move up, or
 * shrink it to nothing, so the move is added as it is. Both ways alike: a rule for one alone gives another letter back after a redraw there and back.
 */
const LEVER = 2;

/** @param {Vec} a @param {Vec} b */
const apart = (a, b) => Math.abs(a.x - b.x) >= NOTHING || Math.abs(a.y - b.y) >= NOTHING;
/** Where a layer's outline ends on each side. @param {Layer} layer */
const bounds = (layer) => /** @type {{ xMin: number, xMax: number }} */ (layerBounds(layer));
/** @param {Path} p */
const kinds = (p) => p.points.map((n) => n.kind).join();

/** How well two rows of points fit, whatever lies between them: more is better. @param {Path} a @param {Path} b @param {(i: number) => number} to */
function fit(a, b, to) {
  const n = a.points.length, mean = (/** @type {Path} */ p) => scale(p.points.reduce((s, q) => add(s, q), { x: 0, y: 0 }), 1 / n), ma = mean(a), mb = mean(b);
  return a.points.reduce((s, q, i) => s + dot(sub(q, ma), sub(b.points[to(i)], mb)), 0);
}

/** Whether a path fits the drawn one better from another start or the other way round. @param {Path} was @param {Path} hand */
function turned(was, hand) {
  const n = was.points.length, as = fit(was, hand, (i) => i), room = 1e-9 * Math.abs(as);
  for (const way of [1, -1]) for (let r = 0; r < n; r++) {
    if (way === 1 && r === 0) continue;
    const to = (/** @type {number} */ i) => (((r + way * i) % n) + n) % n;
    if (was.points.every((p, i) => p.kind === hand.points[to(i)].kind) && fit(was, hand, to) > as + room) return true;
  }
  return false;
}

/** Whether two paths of a layer fit the drawn ones better exchanged. @param {Path[]} was @param {Path[]} hand */
function exchanged(was, hand) {
  const cost = (/** @type {Path} */ a, /** @type {Path} */ b) => a.points.reduce((s, p, i) => s + (p.x - b.points[i].x) ** 2 + (p.y - b.points[i].y) ** 2, 0);
  return was.some((a, i) => was.some((b, j) => j > i && kinds(a) === kinds(b)
    && cost(a, hand[j]) + cost(b, hand[i]) < (cost(a, hand[i]) + cost(b, hand[j])) * (1 - 1e-9)));
}

/**
 * Why a layer's points are not the drawn ones, moved, or null. A drawing numbers its paths and points as it goes, so where nothing was
 * added, taken out or put in another order, every number is the drawn one plus one constant. A file reader that gives ids anew gives them
 * in order whatever the order is, so the outline must also fit no other way round better.
 * @param {Layer} was @param {Layer} hand
 */
function samePointsIn(was, hand) {
  const added = 'points, paths or components were added, taken out or put in another order';
  if ((hand.components ?? []).length || (was.components ?? []).length || was.paths.length !== hand.paths.length) return added;
  if (was.paths.some((p, i) => !!p.closed !== !!hand.paths[i].closed || kinds(p) !== kinds(hand.paths[i]))) return added;
  const names = (/** @type {Layer} */ l) => l.paths.flatMap((p) => [p.id, ...p.points.map((n) => n.id)]).map((id) => /^(\D+)(\d+)$/.exec(id));
  const a = names(was), b = names(hand);
  const by = a[0] && b[0] ? Number(b[0][2]) - Number(a[0][2]) : NaN;
  if (!a.every((x, i) => x && b[i] && x[1] === b[i]?.[1] && Number(b[i]?.[2]) - Number(x[2]) === by)) return added;
  const level = bounds(was).xMin - bounds(hand).xMin, there = hand.paths.map((p) => ({ ...p, points: p.points.map((n) => ({ ...n, x: n.x + level })) }));
  if (was.paths.some((p, i) => turned(p, there[i])) || exchanged(was.paths, there)) return 'its points fit the drawing better in another order';
  return null;
}

/** The same for every master's layer. @param {Glyph} was @param {Glyph} hand @returns {string | null} */
export function samePoints(was, hand) {
  for (const mid of Object.keys(was.layers)) { const why = samePointsIn(was.layers[mid], hand.layers[mid]); if (why) return why; }
  return null;
}

/**
 * How many points the hand moved in each master, by its name. Read from the move most points share, so respacing counts as nothing.
 * @param {Font} font @param {Glyph} was @param {Glyph} hand @returns {Record<string, number>}
 */
export function handCount(font, was, hand) {
  return Object.fromEntries(font.masters.flatMap((m) => {
    const a = was.layers[m.id].paths.flatMap((p) => p.points), b = hand.layers[m.id].paths.flatMap((p) => p.points);
    /** @type {Map<string, number>} */
    const moves = new Map();
    for (const [i, p] of a.entries()) { const k = `${(b[i].x - p.x).toFixed(2)}`; moves.set(k, (moves.get(k) ?? 0) + 1); }
    const shared = Number([...moves].sort((x, y) => y[1] - x[1])[0][0]);
    const n = a.filter((p, i) => Math.abs(b[i].x - p.x - shared) > 0.01 || Math.abs(b[i].y - p.y) > 0.01 || b[i].nodeType !== p.nodeType).length;
    return n ? [[m.name, n]] : [];
  }));
}

/** The node a handle belongs to, by index. @param {Path} p @param {number} i */
const nodeOf = (p, i) => { const n = p.points.length, before = (i + n - 1) % n; return p.points[before].kind === 'node' ? before : (i + 1) % n; };

/** One of two vectors is more than LEVER times as long as the other, or has no length. @param {Vec} d @param {Vec} g */
const unlike = (d, g) => { const [l, n] = [len(d), len(g)]; return l < NOTHING || n < NOTHING || n > LEVER * l || l > LEVER * n; };
/** v turned as d was to c. @param {Vec} v @param {Vec} d @param {Vec} c @returns {Vec} */
function turnedAs(v, d, c) {
  const l = len(d) * len(c), re = dot(c, d) / l, im = cross(d, c) / l;
  return { x: v.x * re - v.y * im, y: v.x * im + v.y * re };
}

/**
 * How long the hand's handle is on the new drawing: scaled as the hand did where the drawn and the new are much the same length, else
 * longer or shorter by as much. Null where that is less than nothing: the hand's change would carry it past its node.
 * @param {Vec[]} of d, c and g: from the node to the handle as drawn, by hand and as drawn now @param {number} unit
 */
function longBy([d, c, g], unit) {
  const l = unlike(d, g) ? len(g) + len(c) - len(d) : (len(g) * len(c)) / len(d);
  return l < -unit ? null : Math.max(0, l);
}

/** The hand's handle on the new drawing, where nothing across its node gives it a direction. @param {Vec[]} of as in longBy @param {number} unit @returns {Vec | null} */
function handleBy([d, c, g], unit) {
  if (!apart(d, c)) return g;
  if (!apart(d, g)) return c;
  if (!unlike(d, g)) return len(c) < NOTHING ? c : scale(turnedAs(g, d, c), len(c) / len(d));
  const sum = sub(add(g, c), d);
  return dot(sum, g) < 0 && len(sum) > unit ? null : sum;
}

/**
 * A handle of a node that is smooth in all three drawings. The two sides of the node are one line, so they take one turn, the hand's:
 * read from one handle to the other, or to the far node of a line across.
 * @param {Vec[]} of as in longBy @param {Vec[]} across the same for the other side: its handle, or the far node of its line
 * @param {number} unit @returns {Vec | null}
 */
function smoothBy(of, across, unit) {
  const [d, c, g] = of;
  if (!apart(d, c) && !apart(across[0], across[1])) return g;
  if (!apart(d, g) && !apart(across[0], across[2])) return c;
  const long = longBy(of, unit), axis = of.map((v, k) => sub(v, across[k]));
  if (long === null) return null;
  if (axis.some((v) => len(v) < NOTHING)) return handleBy(of, unit);
  return scale(norm(turnedAs(len(g) < NOTHING ? axis[2] : g, axis[0], axis[1])), long);
}

/**
 * One path with the hand's changes on the new drawing.
 * @param {Path} was @param {Path} hand @param {Path} next @param {number} unit @returns {Path | string} or the handle that would fold over its node
 */
function pathWith(was, hand, next, unit) {
  const all = [was, hand, next], n = hand.points.length, joints = all.map((p) => jointsOf({ paths: [p] }));
  const smooth = (/** @type {number} */ at) => hand.points[at].nodeType !== 'corner' && all.every((p, k) => { const j = joints[k].get(p.points[at].id); return j && !bend(j, unit); });
  const points = hand.points.map((h, i) => {
    const d = was.points[i], g = next.points[i];
    if (h.kind === 'node') return { ...h, ...sub(add(g, h), d), nodeType: h.nodeType === d.nodeType ? g.nodeType : h.nodeType };
    return h;
  });
  for (const [i, h] of points.entries()) {
    if (h.kind === 'node') continue;
    const at = nodeOf(hand, i), over = (2 * at - i + 2 * n) % n;
    const by = (/** @type {number} */ k) => all.map((p) => sub(p.points[k], p.points[at]));
    const to = smooth(at) ? smoothBy(by(i), by(over), unit) : handleBy(by(i), unit);
    if (!to) return h.id;
    points[i] = { ...h, ...add(points[at], to) };
  }
  return { ...hand, points };
}

/**
 * Put the handles of the smooth nodes that the sum bent in line again, in place, as setNodeType smooth does. Returns the node one of
 * whose handles would have to turn more than a right angle, or null.
 * @param {Path} path a copy of its own @param {Path} hand @param {number} unit
 */
function straighten(path, hand, unit) {
  const then = jointsOf({ paths: [hand] }), now = jointsOf({ paths: [path] }), P = path.points, n = P.length;
  for (const [i, node] of P.entries()) {
    const old = then.get(node.id), is = now.get(node.id);
    if (node.kind !== 'node' || node.nodeType === 'corner' || !old || !is || bend(old, unit) || !bend(is, unit)) continue;
    // a comes into the node and b goes out of it, each to its handle, or to the far node of a line. A line stays, and its handle follows it.
    const { a, b } = is, into = P[(i + n - 1) % n], from = P[(i + 1) % n], both = into.kind === 'handle' && from.kind === 'handle';
    const dir = norm(both ? add(a, b) : into.kind === 'handle' ? b : a);
    if (len(dir) < NOTHING) return node.id;
    for (const [h, v, way] of /** @type {const} */ ([[into, a, -1], [from, b, 1]])) {
      if (h.kind !== 'handle') continue;
      const l = both ? len(v) : dot(v, dir);
      if (l < NOTHING || dot(v, dir) < 0) return node.id;
      Object.assign(h, add(node, scale(dir, way * l)));
    }
  }
  return null;
}

/**
 * The new drawing with the hand's changes on it, in the hand's ids. Each layer keeps the new drawing's two sidebearings, so a letter made
 * wider by hand gets a wider advance. small: the handles whose change is less than the grid shows on the new drawing, by master name.
 * straight: the smooth nodes the hand bent whose bend it does not show, so that the next redraw takes them for smooth.
 * @param {Font} font @param {Glyph} was @param {Glyph} hand @param {Glyph} next
 * @returns {{ glyph: Glyph, small: Record<string, string[]>, straight: Record<string, string[]> } | { cannot: string }}
 */
export function withHand(font, was, hand, next) {
  const { rounding } = settingsOf(font).font, unit = rounding.enabled ? Math.max(1, rounding.grid) : 1;
  const asLands = (/** @type {Layer} */ l) => (rounding.enabled ? roundLayer(l, rounding.grid) : l);
  /** @type {Record<string, Layer>} */
  const layers = {};
  /** @type {Record<string, string[]>} */
  const small = {}, /** @type {Record<string, string[]>} */ straight = {};
  for (const m of font.masters) {
    const d = was.layers[m.id], c = hand.layers[m.id], g = next.layers[m.id];
    /** @type {Path[]} */
    const paths = [];
    for (const [i, p] of c.paths.entries()) {
      const to = pathWith(d.paths[i], p, g.paths[i], unit), id = typeof to === 'string' ? to : straighten(to, p, unit);
      if (id) return { cannot: `the curve at ${id} in ${m.name} would fold over itself with the correction on it` };
      paths.push(/** @type {Path} */ (to));
    }
    // The edges are read from the outline as it lands, as setSidebearings and the anchors read them.
    const edge = bounds(g), off = edge.xMin - bounds(asLands({ ...c, paths })).xMin, by = rounding.enabled ? Math.round(off / rounding.grid) * rounding.grid : off;
    const placed = asLands({ ...c, paths: paths.map((p) => ({ ...p, points: p.points.map((n) => ({ ...n, x: n.x + by })) })) });
    layers[m.id] = { ...placed, width: bounds(placed).xMax + g.width - edge.xMax };
    const lost = placed.paths.flatMap((p, i) => p.points.filter((n, k) => {
      if (n.kind === 'node') return false;
      const at = nodeOf(p, k), from = (/** @type {Path} */ q) => sub(q.points[k], q.points[at]);
      return apart(from(d.paths[i]), from(c.paths[i])) && !apart(from(p), from(g.paths[i]));
    }).map((n) => n.id));
    if (lost.length) small[m.name] = lost;
    const [drawn, now] = [d, placed].map((l) => jointsOf(l)), names = new Map(d.paths.flatMap((p, i) => p.points.map((n, k) => [c.paths[i].points[k].id, n.id])));
    const flat = [...jointsOf(c)].filter(([id, j]) => { const [a, b] = [drawn.get(names.get(id) ?? ''), now.get(id)]; return j.node.nodeType !== 'corner' && a && b && bend(j, unit) && !bend(a, unit) && !bend(b, unit); }).map(([id]) => id);
    if (flat.length) straight[m.name] = flat;
  }
  return { glyph: { ...hand, layers: { ...hand.layers, ...layers } }, small, straight };
}
