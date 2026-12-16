// path namespace: convertPathsToShadow, Glyphs' Extrude filter as an operation.
//
// Glyphs 4 Handbook, Filters > Built-in Filters > Extrude (read 15 December 2026): a solid shadow of the glyph's
// shape, Offset font units long at an Angle counterclockwise from a horizontal line pointing right; by default
// the original shape is subtracted from the extruded shape, and Don't Subtract keeps it.
//
// The extruded shape is what the outline sweeps over as it moves by the offset. Each contour, run with the ink on
// its left and split where its tangent runs along the offset, becomes one closed curve: a piece whose outside faces
// away from the offset stays where it is, a piece whose outside faces along it moves by the offset, and a straight
// line joins the two where they meet. Under nonzero winding that curve fills the moved contour plus the strip each
// unmoved piece sweeps, which is the whole sweep; one union of the curves gives the outline. Straight strips laid on
// the outline (the first try) meet the curves at tangents, where the path boolean leaves slivers.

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
  if (Math.abs(A) < 1e-12) { if (Math.abs(B) > 1e-12) roots = [-C / B]; }
  else {
    const disc = B * B - 4 * A * C;
    if (disc >= 0) { const s = Math.sqrt(disc); roots = [(-B - s) / (2 * A), (-B + s) / (2 * A)]; }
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

/** Nonzero winding of (x, y) over contours flattened to polygons. @param {P[][]} polys */
function inside(polys, /** @type {number} */ x, /** @type {number} */ y) {
  let w = 0;
  for (const poly of polys) for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const side = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
    if (a.y <= y) { if (b.y > y && side > 0) w++; } else if (b.y <= y && side < 0) w--;
  }
  return w !== 0;
}

/** A contour's segments flattened (cubics in 16 steps). @param {P[][]} segs */
function flatten(segs) {
  return segs.flatMap((s) => (s.length === 2 ? [s[0]] : Array.from({ length: 16 }, (_, k) => at(s, k / 16))));
}

/**
 * One contour's swept curve, as point specs for makePath: pieces facing away from the offset where they are,
 * pieces facing along it moved, joined by straight lines.
 * @param {P[][]} segs @param {boolean} inkLeft
 */
function sweptCurve(segs, inkLeft, /** @type {number} */ dx, /** @type {number} */ dy) {
  /** @type {any[][]} */
  const spec = [];
  const same = (/** @type {P} */ a, /** @type {any[]} */ b) => Math.abs(a.x - b[0]) < 1e-9 && Math.abs(a.y - b[1]) < 1e-9;
  for (const seg of segs) for (const { pts, dir } of pieces(seg, dx, dy)) {
    // The outside is right of travel when the ink is on the left.
    const facing = (dx * dir.y - dy * dir.x) * (inkLeft ? 1 : -1);
    const use = facing > 0 ? pts.map((q) => ({ x: q.x + dx, y: q.y + dy })) : pts;
    if (!spec.length || !same(use[0], spec[spec.length - 1])) spec.push([use[0].x, use[0].y]);
    if (use.length === 4) spec.push([use[1].x, use[1].y, 'o'], [use[2].x, use[2].y, 'o']);
    spec.push([use[use.length - 1].x, use[use.length - 1].y]);
  }
  if (spec.length > 1 && same({ x: spec[0][0], y: spec[0][1] }, spec[spec.length - 1])) spec.pop();
  return spec;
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
      if (!(offset > 0)) return ctx.fail('convertPathsToShadow: offset must be more than 0 font units');
      if (paths) for (const id of paths) if (!layer.paths.some((p) => p.id === id && p.closed)) ctx.fail(`no closed path ${id} on this layer`);
      const pick = (/** @type {any} */ p) => p.closed && (!paths || paths.includes(p.id));
      const chosen = layer.paths.filter(pick);
      if (!chosen.length) return ctx.fail('convertPathsToShadow: this layer has no closed paths to extrude');
      const rad = (angle * Math.PI) / 180;
      const dx = offset * Math.cos(rad), dy = offset * Math.sin(rad);
      // The shape with overlaps removed, so each contour has the ink on one side only.
      const shape = pathOps.union(chosen).paths;
      /** @type {P[][][]} */
      const contours = [];
      for (const p of shape) {
        const segs = segmentsOf(p);
        if (!segs) return ctx.fail(`convertPathsToShadow: path ${p.id} has a run of more than two handles (a TrueType curve); convert it to cubic curves first`);
        contours.push(segs);
      }
      const polys = contours.map(flatten);
      /** @type {any[]} */
      const curves = [];
      for (const segs of contours) {
        // Which side the ink is on: test a point just left of the middle of the contour's longest segment.
        const s0 = segs.reduce((a, b) => (Math.hypot(b[b.length - 1].x - b[0].x, b[b.length - 1].y - b[0].y) > Math.hypot(a[a.length - 1].x - a[0].x, a[a.length - 1].y - a[0].y) ? b : a));
        const m = s0.length === 2 ? { x: (s0[0].x + s0[1].x) / 2, y: (s0[0].y + s0[1].y) / 2 } : at(s0, 0.5);
        const d = s0.length === 2 ? { x: s0[1].x - s0[0].x, y: s0[1].y - s0[0].y } : { x: at(s0, 0.51).x - at(s0, 0.49).x, y: at(s0, 0.51).y - at(s0, 0.49).y };
        const len = Math.hypot(d.x, d.y) || 1;
        const inkLeft = inside(polys, m.x - (d.y / len) * 0.5, m.y + (d.x / len) * 0.5);
        const spec = sweptCurve(segs, inkLeft, dx, dy);
        if (spec.length > 2) curves.push(makePath(layer, { closed: true, points: spec }));
      }
      const whole = pathOps.union(curves).paths;
      // The shape lies inside the sweep, so the shadow is the sweep with the shape's contours run backwards added
      // in one operand: winding 1 - 1 = 0 on the ink. The boolean's difference loses pieces where the two share edges.
      const reversed = shape.map((p) => ({ ...p, id: `${p.id}r`, points: [...p.points].reverse().map((q) => ({ ...q, id: `${q.id}r` })) }));
      // Where an edge of the shape cancels an edge of the sweep, the union can leave a zero-area sliver: drop those.
      const area = (/** @type {any} */ p) => { const sg = segmentsOf(p); if (!sg) return Infinity; const q = flatten(sg); let a = 0; for (let i = 0; i < q.length; i++) { const u = q[i], w = q[(i + 1) % q.length]; a += u.x * w.y - w.x * u.y; } return Math.abs(a / 2); };
      const result = (subtract ? pathOps.union([...whole, ...reversed]).paths : whole).filter((p) => p.points.length > 2 && area(p) > 1);
      const first = layer.paths.findIndex(pick);
      const rest = layer.paths.filter((p) => !pick(p));
      rest.splice(Math.max(0, Math.min(first, rest.length)), 0, ...result);
      layer.paths = rest;
      return { paths: result.map((p) => p.id), dx: Math.round(dx * 1000) / 1000, dy: Math.round(dy * 1000) / 1000 };
    },
  });
}
