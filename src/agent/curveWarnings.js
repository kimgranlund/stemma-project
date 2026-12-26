// What an edit that moved points or handles did to the rounds beside them, where the result still looks valid: the top of a round slid
// off its node, or a smooth node became a corner. Said by the edit alone; a drag on the canvas shows both.

import { registry } from '../kernel/index.js';
import { segmentsOf, segmentCubic, settingsOf } from '../core/model.js';
import { cubicAt, interiorExtrema, signedTurn, sub } from '../core/geometry.js';
import { nameList } from './unseen.js';
/** @import { Path, Point, Vec } from '../core/types.js' */
/** @typedef {{ node: Point, a: Vec, b: Vec, curves: Vec[][] }} Joint a node, its tangent in and out, and the curves that meet there */

/** The steps read: ones that move single points. A slant or a scale moves every extreme on purpose. */
const MOVES = new Set(['moveNodes', 'nudgeNodes', 'moveHandle']);

/** Each node of a layer with a line or a cubic on both sides, a cubic on one of them at least, by id. @param {any} layer @returns {Map<string, Joint>} */
export function jointsOf(layer) {
  /** @type {Map<string, Joint>} */
  const joints = new Map();
  for (const path of /** @type {Path[]} */ (layer?.paths ?? [])) {
    const into = new Map(), out = new Map();
    for (const seg of segmentsOf(path)) {
      // The tangent of a quadratic is not read here, so a node beside one is not judged.
      if (seg.type !== 'cubic' && seg.type !== 'line') continue;
      const side = { c: segmentCubic(path, seg), curve: seg.type === 'cubic' };
      into.set(seg.end, side); out.set(seg.start, side);
    }
    path.points.forEach((node, i) => {
      const p = into.get(i), n = out.get(i);
      if (p && n && (p.curve || n.curve)) joints.set(node.id, { node, a: sub(node, p.c[p.curve ? 2 : 0]), b: sub(n.c[n.curve ? 1 : 3], node), curves: [p, n].filter((s) => s.curve).map((s) => s.c) });
    });
  }
  return joints;
}

/** The degrees a joint is bent by; 0 under one degree, or where the shorter handle's end is within a unit of the longer one's line, which rounding does. @param {Joint} j @param {number} unit */
export function bend({ a, b }, unit) {
  const turn = Math.abs(signedTurn(a, b)), short = Math.min(Math.hypot(a.x, a.y), Math.hypot(b.x, b.y));
  return turn >= 1 && short * Math.sin(Math.min(turn, 90) * Math.PI / 180) > unit ? turn : 0;
}

const SIDES = /** @type {const} */ ([['y', 1, 'top', 'above', 'level', 'height'], ['y', -1, 'bottom', 'below', 'level', 'height'], ['x', 1, 'right side', 'to the right of', 'upright', 'width'], ['x', -1, 'left side', 'to the left of', 'upright', 'width']]);
/** The side of a round a node between two curves is the outermost point of: no point of either curve is further out, so its handles are level (or upright). @param {Joint} j */
const sideOf = ({ node, curves }) => (curves.length < 2 ? undefined : SIDES.find(([axis, sign]) => curves.every((c) => c.every((p) => (p[axis] - node[axis]) * sign <= 0.5))));
/** How far the curves at a joint now pass its node on a side. @param {Joint} j @param {'x' | 'y'} axis @param {number} sign */
const passes = ({ node, curves }, axis, sign) => Math.max(0, ...curves.flatMap((c) => interiorExtrema(/** @type {any} */ (c)).filter((e) => e.axis === axis).map((e) => (cubicAt(/** @type {any} */ (c), e.t)[axis] - node[axis]) * sign)));

/**
 * @param {any} font the font after the edit @param {any[]} steps @param {Record<string, any>} before
 * @param {Record<string, any>} after the glyphs the edit changed @param {string} defaultGlyph
 * @param {(was: any, next: any) => any} asLands a glyph as commit rounds it
 * @returns {{ code: string, message: string, ids: string[], glyph: string }[]}
 */
export function curveWarnings(font, steps, before, after, defaultGlyph, asLands) {
  // An operation on the font can rename a glyph or change any of them, so nothing is judged beside one.
  if (!steps.some((st) => MOVES.has(st.op)) || steps.some((st) => registry.get(st.op).scope === 'font')) return [];
  // With another op among a glyph's steps, what moved its curves is not known.
  const mixed = new Set(steps.filter((st) => !MOVES.has(st.op)).map((st) => st.glyph ?? defaultGlyph));
  const { rounding } = settingsOf(font).font, unit = rounding.enabled ? Math.max(1, rounding.grid) : 1;
  /** @type {{ code: string, message: string, ids: string[], glyph: string }[]} */
  const out = [];
  for (const [glyph, g] of Object.entries(after)) {
    if (!g || !before[glyph] || mixed.has(glyph)) continue;
    for (const [mid, layer] of Object.entries(asLands(before[glyph], g).layers)) {
      const was = before[glyph].layers[mid];
      if (!was || was === layer) continue;
      const then = jointsOf(was), where = `${glyph} (${font.masters.find((/** @type {any} */ m) => m.id === mid)?.name ?? mid})`;
      /** @type {{ id: string, turn: number }[]} */
      const bent = [];
      /** @type {Map<(typeof SIDES)[number], { id: string, past: number }[]>} */
      const slid = new Map();
      for (const [id, now] of jointsOf(layer)) {
        const old = then.get(id);
        if (!old || now.node.nodeType === 'corner' || old.node.nodeType === 'corner' || bend(old, unit)) continue;
        const turn = bend(now, unit);
        if (turn) { bent.push({ id, turn }); continue; }
        const side = sideOf(old);
        if (!side) continue;
        const [axis, sign] = side;
        // A neighbour, or its handle, further out than the node is another shape and not a slip. With none, the node's own handles
        // are what takes the curve past it, and setting them level puts the curve back inside: it never leaves the hull of its points.
        const [into, from] = now.curves;
        if ([into[0], into[1], from[2], from[3]].some((p) => (p[axis] - now.node[axis]) * sign > 0.5)) continue;
        const past = passes(now, axis, sign);
        if (past >= unit) slid.set(side, [...(slid.get(side) ?? []), { id, past }]);
      }
      for (const [[, , side, beyond, straight, size], nodes] of slid) {
        const [{ id, past }, ...more] = nodes.sort((p, q) => q.past - p.past), units = Math.round(past);
        out.push({ code: 'extremeMoved', message: `${where}: ${id} was the ${side} of its curve, which now reaches ${units} unit${units === 1 ? '' : 's'} ${beyond} it, as its handles are no longer ${straight}. Set them ${straight} to keep the ${size} of the curve${more.length ? `. No further, the same is so of ${nameList(more.map((m) => m.id), 3)}` : ''}`, ids: nodes.map((m) => m.id), glyph });
      }
      if (bent.length) {
        const ids = bent.sort((p, q) => q.turn - p.turn).map((m) => m.id);
        out.push({ code: 'smoothNodeBent', message: `${where}: the curve was smooth at ${nameList(ids, 3)} and now has a corner there, of ${ids.length > 1 ? 'up to ' : ''}${Math.round(bent[0].turn)} degree${Math.round(bent[0].turn) === 1 ? '' : 's'}. Move nodes with their handles (keepHandles on, preserveCurvature off), or line them up with setNodeType smooth and check that the sides are still upright and the top level`, ids, glyph });
      }
    }
  }
  return out;
}
