// path namespace: convertPathsToShadow, Glyphs' Extrude filter as an operation.
//
// Glyphs 4 Handbook, Filters > Built-in Filters > Extrude (read 15 December 2026): a solid shadow of the glyph's
// shape, Offset font units long at an Angle counterclockwise from a horizontal line pointing right; by default
// the original shape is subtracted from the extruded shape, and Don't Subtract keeps it.
//
// The extruded shape is what the shape covers as it moves by the offset: the shape and the strip each piece of its
// outline sweeps over, the outline split where its tangent runs along the offset so every strip is a simple region.
// A point the moving shape covers and the shape does not is crossed by the outline on the way, so it lies in a strip.
// Every contour borders ink on one side, so the strips need no overlap removal first. The shape carries counters, so
// it and the strips are the two operands of one union (a counter's negative winding would cancel a strip in a
// shared operand); the shadow is that less the shape. A first try summed one swept curve per contour under nonzero
// winding: a counter's curve cancelled ink of the outer one (review of PR 453).

import { S } from '../core/schema.js';
import { makePath } from '../core/model.js';
import { pathOps } from '../pathops/index.js';
/** @import { Registry } from '../core/registry.js' */
/** @typedef {{ x: number, y: number }} P */

/**
 * The segments of a closed path as point lists: [a, b] for a line, [a, c1, c2, b] for a cubic (a quadratic's one
 * handle is raised to two). Null when a run of handles has more than two (a TrueType qcurve run).
 * @param {{ points: { x: number, y: number, kind?: string }[] }} path
 * @returns {P[][] | null}
 */
function segmentsOf(path) {
  const pts = path.points;
  const start = pts.findIndex((p) => p.kind !== 'handle');
  if (start < 0) return null;
  const n = pts.length;
  /** @type {P[][]} */
  const out = [];
  let i = start;
  do {
    const a = pts[i];
    /** @type {P[]} */
    const hs = [];
    let j = (i + 1) % n;
    while (pts[j].kind === 'handle') { hs.push(pts[j]); j = (j + 1) % n; }
    const b = pts[j];
    if (hs.length === 0) out.push([a, b]);
    else if (hs.length === 2) out.push([a, hs[0], hs[1], b]);
    else if (hs.length === 1) {
      const q = hs[0];
      out.push([a, { x: a.x + (2 / 3) * (q.x - a.x), y: a.y + (2 / 3) * (q.y - a.y) }, { x: b.x + (2 / 3) * (q.x - b.x), y: b.y + (2 / 3) * (q.y - b.y) }, b]);
    } else return null;
    i = j;
  } while (i !== start);
  return out;
}

/** Split a cubic at t (de Casteljau). @param {P[]} c @param {number} t @returns {[P[], P[]]} */
function splitCubic([p0, p1, p2, p3], t) {
  const l = (/** @type {P} */ a, /** @type {P} */ b) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const a = l(p0, p1), b = l(p1, p2), c = l(p2, p3), d = l(a, b), e = l(b, c), f = l(d, e);
  return [[p0, a, d, f], [f, e, c, p3]];
}

/** Where a cubic's tangent runs along (dx, dy), strictly inside (0, 1). @param {P[]} c @returns {number[]} */
function parallelTimes([p0, p1, p2, p3], /** @type {number} */ dx, /** @type {number} */ dy) {
  // B'(t) = 3[(1-t)^2 (p1-p0) + 2t(1-t)(p2-p1) + t^2 (p3-p2)]; cross with (dx, dy) is a quadratic in t.
  const cr = (/** @type {P} */ a, /** @type {P} */ b) => (b.x - a.x) * dy - (b.y - a.y) * dx;
  const u = cr(p0, p1), v = cr(p1, p2), w = cr(p2, p3);
  const A = u - 2 * v + w, B = 2 * (v - u), C = u;
  /** @type {number[]} */
  let roots = [];
  // The stable form (q, then q / A and C / q): where A is rounding noise, as on a symmetric quarter circle at 45
  // degrees, the textbook form cancels and loses the one real root.
  const scale = Math.max(Math.abs(u), Math.abs(v), Math.abs(w));
  if (scale === 0) return [];
  const disc = B * B - 4 * A * C;
  if (Math.abs(A) <= 1e-12 * scale) { if (Math.abs(B) > 1e-12 * scale) roots = [-C / B]; }
  else if (disc >= 0) {
    const q = -(B + Math.sign(B || 1) * Math.sqrt(disc)) / 2;
    roots = [q / A, ...(q !== 0 ? [C / q] : [])];
  }
  return roots.filter((t) => t > 1e-6 && t < 1 - 1e-6).sort((a, b) => a - b);
}

/** A cubic's point at t. @param {P[]} c @param {number} t @returns {P} */
function at([p0, p1, p2, p3], t) {
  const u = 1 - t;
  return { x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x, y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y };
}

/** A segment split where its tangent runs along (dx, dy), each piece with its direction at the middle. @param {P[]} seg */
function pieces(seg, /** @type {number} */ dx, /** @type {number} */ dy) {
  if (seg.length === 2) return [{ pts: seg, dir: { x: seg[1].x - seg[0].x, y: seg[1].y - seg[0].y } }];
  /** @type {P[][]} */
  const out = [];
  let rest = seg, done = 0;
  for (const t of parallelTimes(seg, dx, dy)) {
    const [l, r] = splitCubic(rest, (t - done) / (1 - done));
    out.push(l); rest = r; done = t;
  }
  out.push(rest);
  return out.map((c) => { const a = at(c, 0.49), b = at(c, 0.51); return { pts: c, dir: { x: b.x - a.x, y: b.y - a.y } }; });
}

/** A contour's segments flattened (cubics in 16 steps). @param {P[][]} segs */
function flatten(segs) {
  return segs.flatMap((s) => (s.length === 2 ? [s[0]] : Array.from({ length: 16 }, (_, k) => at(s, k / 16))));
}

/** Point specs for makePath from one segment's points, both ends included. @param {P[]} c */
function specOf(c) {
  return [[c[0].x, c[0].y], ...c.slice(1, -1).map((q) => [q.x, q.y, 'o']), [c[c.length - 1].x, c[c.length - 1].y]];
}

/**
 * The strips one contour's pieces sweep over, each run counterclockwise so they add under nonzero winding. A piece
 * that runs along the offset sweeps no area and gives none.
 * @param {P[][]} segs
 * @returns {any[][][]}
 */
function strips(segs, /** @type {number} */ dx, /** @type {number} */ dy) {
  /** @type {any[][][]} */
  const out = [];
  for (const seg of segs) for (const { pts, dir } of pieces(seg, dx, dy)) {
    const turn = dir.x * dy - dir.y * dx;
    if (Math.abs(turn) < 1e-9 * Math.hypot(dir.x, dir.y) * Math.hypot(dx, dy)) continue;
    const run = turn > 0 ? pts : [...pts].reverse();
    const back = [...run].reverse().map((q) => ({ x: q.x + dx, y: q.y + dy }));
    out.push([...specOf(run), ...specOf(back)]);
  }
  return out;
}

/** @param {Registry} registry */
export function register(registry) {
  registry.define({
    name: 'convertPathsToShadow',
    namespace: 'path',
    summary: "Replace closed paths with their solid shadow at offset and angle (Glyphs' Extrude).",
    args: {
      type: 'object',
      properties: {
        offset: { type: 'number', exclusiveMinimum: 0, description: 'Length of the shadow, in font units' },
        angle: { type: 'number', description: 'Direction in degrees, counterclockwise from right (default 0)' },
        subtract: { type: 'boolean', description: 'Subtract the original shape, leaving only the shadow (default true)' },
        paths: { type: 'array', items: S.pathId, minItems: 1, description: 'Only these closed paths (default all)' },
      },
      required: ['offset'],
      additionalProperties: false,
    },
    effects: { structural: true, destructive: true },
    masters: 'all',
    example: { offset: 40, angle: -45 },
    run(layer, { offset, angle = 0, subtract = true, paths }, ctx) {
      if (!(offset > 0)) return ctx.fail('offset must be more than 0 font units');
      if (paths) for (const id of paths) if (!layer.paths.some((p) => p.id === id && p.closed)) ctx.fail(`no closed path ${id} on this layer`);
      const pick = (/** @type {any} */ p) => p.closed && (!paths || paths.includes(p.id));
      const chosen = layer.paths.filter(pick);
      if (!chosen.length) return ctx.fail('this layer has no closed paths to extrude');
      const rad = (angle * Math.PI) / 180;
      const dx = offset * Math.cos(rad), dy = offset * Math.sin(rad);
      /** @type {P[][][]} */
      const contours = [];
      for (const p of chosen) {
        const segs = segmentsOf(p);
        if (!segs) return ctx.fail(`path ${p.id} has a run of more than two handles (a TrueType curve); convert it to cubic curves first`);
        contours.push(segs);
      }
      // The shape split where the strips start, so a strip's edge on the outline is the same curve as the outline's
      // (the boolean flattens both alike); a strip along a whole curve once crossed it at every flattening step.
      // It keeps its path's per-master mark, which the booleans below carry on: a baked hatch's shadow is still drawn per master (#540).
      const shape = contours.map((segs, k) => ({ ...makePath(layer, { closed: true, points: segs.flatMap((sg) => pieces(sg, dx, dy).flatMap(({ pts }) => specOf(pts).slice(0, -1))) }), ...(chosen[k].perMaster ? { perMaster: chosen[k].perMaster } : {}) }));
      const swept = contours.flatMap((segs) => strips(segs, dx, dy)).map((points) => makePath(layer, { closed: true, points }));
      const sweep = pathOps.boolean(shape, swept, 'union').paths;
      // Where the offset is far below a font unit, the difference leaves slivers with no area to speak of: drop those.
      const area = (/** @type {any} */ p) => { const sg = segmentsOf(p); if (!sg) return Infinity; const q = flatten(sg); let a = 0; for (let i = 0; i < q.length; i++) { const u = q[i], w = q[(i + 1) % q.length]; a += u.x * w.y - w.x * u.y; } return Math.abs(a / 2); };
      const result = (subtract ? pathOps.boolean(sweep, shape, 'difference').paths : sweep).filter((p) => p.points.length > 2 && area(p) > 1);
      if (!result.length) return ctx.fail(`the shadow at offset ${offset} has no area; use an offset of a font unit or more`);
      const first = layer.paths.findIndex(pick);
      const rest = layer.paths.filter((p) => !pick(p));
      rest.splice(Math.max(0, Math.min(first, rest.length)), 0, ...result);
      layer.paths = rest;
      return { paths: result.map((p) => p.id), dx: Math.round(dx * 1000) / 1000, dy: Math.round(dy * 1000) / 1000 };
    },
  });
}
