// L1 anatomy detectors: counters and stems of one glyph layer, read from its geometry.
// Read-only; nothing here changes a layer.
//
//   counters(layer) -> { found: [{ path, enclosing, area }], reports: [{ path, reason }] }
//   stems(layer, { italicAngle, upm, horizontal, taper }) -> [{ a, b, direction, width, overlap, pieces, taper? }]
//
// Ported from geom.counters and geom.stems in kimgranlund/stemma-prototype (tools/svg/geom.py,
// specified in docs/guides/anatomy-detectors.md, commit 505cec7 of 11 December 2026), and
// checked against its outputs in test/anatomy.test.js. Results name paths and nodes by stable id,
// never by index. The input is a decomposed layer in font units with y up.
//
// Counters: a closed path is a counter when an odd number of other paths contain it and it
// runs opposite to the smallest of them. Open counters (c, u), crossing overlaps and
// components are not handled. Stems: pairs of straight, antiparallel sides whose gap is
// filled (nonzero rule), at least as long as they are wide. Curved stems are not found;
// tapered stems are found only with the taper option (degrees), which is off by default.

import { segmentsOf, segmentCubic, pathCubics, pathDirection, pathArea, pathProbe, layerBounds } from '../core/model.js';
import { sub, add, scale, dot, cross, len, lerp, windingNumber, rad } from '../core/geometry.js';
/** @import { Layer, Vec } from '../core/types.js' */

const unit = (v) => { const l = len(v); return l === 0 ? { x: 0, y: 0 } : { x: v.x / l, y: v.y / l }; };
const leftNormal = (v) => { const u = unit(v); return { x: -u.y, y: u.x }; };

/** Largest distance of a segment's control points from its chord (0 for a line). */
function flatness(c) {
  const ch = sub(c[3], c[0]), L = len(ch);
  if (L === 0) return Math.max(...c.map((p) => len(sub(p, c[0]))));
  return Math.max(Math.abs(cross(ch, sub(c[1], c[0]))) / L, Math.abs(cross(ch, sub(c[2], c[0]))) / L);
}

/** Total winding of point q over every closed path of a layer; nonzero means filled. */
export function glyphWinding(layer, q) {
  let w = 0;
  for (const path of layer.paths) if (path.closed) w += windingNumber(pathCubics(path), q);
  return w;
}

const boxOf = (path) => layerBounds({ paths: [path] });
const inside = (bi, bj) => bj.xMin <= bi.xMin && bj.yMin <= bi.yMin && bi.xMax <= bj.xMax && bi.yMax <= bj.yMax;

/** Closed counters of a layer, by nesting depth and direction (anatomy:counter). */
export function counters(layer) {
  const info = new Map(), reports = [];
  for (const path of layer.paths) {
    if (!path.closed) { reports.push({ path: path.id, reason: 'open path' }); continue; }
    const dir = pathDirection(path);
    if (dir === 'undefined') { reports.push({ path: path.id, reason: 'zero area' }); continue; }
    info.set(path.id, { path, dir, area: pathArea(path), box: boxOf(path), cubics: pathCubics(path) });
  }
  const found = [];
  for (const [id, me] of info) {
    const q = pathProbe(me.path);
    const outers = [];
    for (const [oid, o] of info) {
      if (oid === id || !inside(me.box, o.box)) continue;
      if (windingNumber(o.cubics, q) !== 0) outers.push(o);
    }
    if (!outers.length) continue;
    const smallest = outers.reduce((a, b) => (Math.abs(b.area) < Math.abs(a.area) ? b : a));
    const opposite = me.dir !== smallest.dir;
    if (outers.length % 2 === 1 && opposite) found.push({ path: id, enclosing: smallest.path.id, area: me.area });
    else if (outers.length % 2 === 1) reports.push({ path: id, reason: `inside ${smallest.path.id} with the same direction: overlap or wrong direction` });
    else if (!opposite) reports.push({ path: id, reason: `filled shape with the same direction as the counter ${smallest.path.id} around it` });
    // else: a filled shape inside a counter, directions alternating correctly
  }
  return { found, reports };
}

/**
 * Straight sides per closed path, collinear neighbours merged (serifs and split edges).
 * Each side is { path, from, to, a, b }: node ids and points at its two ends.
 */
function sides(layer, flatTol, mergeDeg) {
  const cosMerge = Math.cos(rad(mergeDeg));
  const joins = (s, t) => {
    const u = unit(sub(s.b, s.a)), v = unit(sub(t.b, t.a));
    return len(sub(s.b, t.a)) < 1e-6 && dot(u, v) >= cosMerge && Math.abs(cross(u, sub(t.b, s.a))) <= flatTol;
  };
  const out = [];
  for (const path of layer.paths) {
    if (!path.closed) continue;
    const merged = [];
    for (const seg of segmentsOf(path)) {
      const c = segmentCubic(path, seg);
      if (len(sub(c[3], c[0])) === 0 || flatness(c) > flatTol) continue;
      const side = { path: path.id, from: path.points[seg.start].id, to: path.points[seg.end].id, a: { x: c[0].x, y: c[0].y }, b: { x: c[3].x, y: c[3].y } };
      const last = merged.at(-1);
      if (last && joins(last, side)) { last.b = side.b; last.to = side.to; continue; }
      merged.push(side);
    }
    if (merged.length > 1 && joins(merged.at(-1), merged[0])) {
      const last = merged.pop();
      merged[0] = { ...merged[0], a: last.a, from: last.from };
    }
    out.push(...merged);
  }
  return out;
}

/**
 * Two straight sides as one tapered stem, or null: they run antiparallel within cosPair, their
 * overlap along the bisecting axis is long enough, the width across the axis at the overlap's
 * middle is in range, and the ink between them is filled.
 * @param {Layer} layer
 * @param {{ a: Vec, b: Vec }} A @param {{ a: Vec, b: Vec }} B
 * @param {Vec} u @param {Vec} v unit directions of A and B
 * @param {{ minOverlap: number, minAspect: number }} o @param {number} cosPair @param {number} lo @param {number} hi
 */
function taperedPair(layer, A, B, u, v, o, cosPair, lo, hi) {
  if (dot(u, v) > -cosPair) return null;
  const axis = unit(sub(u, v));
  const ta = [0, dot(sub(A.b, A.a), axis)].sort((x, y) => x - y);
  const tb = [dot(sub(B.a, A.a), axis), dot(sub(B.b, A.a), axis)].sort((x, y) => x - y);
  const ov = Math.min(ta[1], tb[1]) - Math.max(ta[0], tb[0]);
  if (ov <= 0 || ov < o.minOverlap * Math.min(ta[1] - ta[0], tb[1] - tb[0])) return null;
  const midT = 0.5 * (Math.max(ta[0], tb[0]) + Math.min(ta[1], tb[1]));
  const pa = add(A.a, scale(u, midT / dot(u, axis)));
  const pb = add(B.a, scale(v, (midT - dot(sub(B.a, A.a), axis)) / dot(v, axis)));
  const width = Math.abs(cross(axis, sub(pb, pa)));
  if (!(lo <= width && width <= hi) || ov < o.minAspect * width) return null;
  if (glyphWinding(layer, lerp(pa, pb, 0.5)) === 0) return null;
  const taper = Math.round((Math.acos(Math.min(1, -dot(u, v))) * 180 / Math.PI) * 10) / 10;
  return { axis, width, overlap: ov, taper };
}

const STEM_DEFAULTS = Object.freeze({ widthRange: [0.02, 0.5], angleTol: 2, minOverlap: 0.5, flatTol: 1, minAspect: 1, horizontal: false, taper: 0 });

/**
 * Stems of a layer (anatomy:stem). Options: italicAngle in UFO's sign (negative leans
 * right; default 0), upm (default 1000), horizontal (also return horizontal pairs, such as
 * crossbars), widthRange as fractions of upm, angleTol in degrees, minOverlap, flatTol in
 * font units, minAspect, and taper in degrees (default 0). Each stem: { a, b } sides
 * ({ path, from, to } node ids and points), direction ('vertical', 'horizontal' or 'diagonal'),
 * width, overlap, and pieces (more than 1 when one side pairs with several collinear parts of
 * the other, as an H stem cut by its crossbar). For each side the narrowest pair is kept.
 *
 * taper (issue #316): a calligraphic stem narrows along its length, so its sides converge. With
 * taper above 0, sides that run antiparallel within angleTol + taper pair up; the stem's axis is
 * the bisector of its sides, its width is read across the axis at the middle of their overlap,
 * its direction comes from the axis, and it reports taper, the angle between its sides. At 0
 * the detector is the prototype's geom.stems exactly.
 */
export function stems(layer, opts = {}) {
  const o = { ...STEM_DEFAULTS, upm: 1000, italicAngle: 0, ...opts };
  const all = sides(layer, o.flatTol, o.angleTol);
  const lo = o.widthRange[0] * o.upm, hi = o.widthRange[1] * o.upm;
  // geom.py measures the slant as positive leaning right; UFO's italicAngle is the opposite.
  const slant = -o.italicAngle;
  const vert = unit({ x: Math.tan(rad(slant)), y: 1 });
  const cosTol = Math.cos(rad(o.angleTol)), sinTol = Math.sin(rad(o.angleTol));
  const cosPair = Math.cos(rad(o.angleTol + o.taper));
  const cands = [];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const A = all[i], B = all[j];
      const u = unit(sub(A.b, A.a)), v = unit(sub(B.b, B.a));
      if (o.taper > 0) {
        const c = taperedPair(layer, A, B, u, v, o, cosPair, lo, hi);
        if (!c) continue;
        let direction;
        if (Math.abs(dot(c.axis, vert)) >= cosTol) direction = 'vertical';
        else if (Math.abs(c.axis.y) <= sinTol) direction = 'horizontal';
        else direction = 'diagonal';
        if (direction === 'horizontal' && !o.horizontal) continue;
        cands.push({ i, j, A, B, direction, width: c.width, overlap: c.overlap, taper: c.taper });
        continue;
      }
      if (dot(u, v) > -cosTol) continue; // antiparallel only
      const width = Math.abs(cross(u, sub(lerp(B.a, B.b, 0.5), A.a)));
      if (!(lo <= width && width <= hi)) continue;
      const ta = [0, dot(sub(A.b, A.a), u)].sort((x, y) => x - y);
      const tb = [dot(sub(B.a, A.a), u), dot(sub(B.b, A.a), u)].sort((x, y) => x - y);
      const ov = Math.min(ta[1], tb[1]) - Math.max(ta[0], tb[0]);
      if (ov < o.minOverlap * Math.min(ta[1] - ta[0], tb[1] - tb[0]) || ov <= 0) continue;
      if (ov < o.minAspect * width) continue; // wider than long: a stroke seen end-on
      const midT = 0.5 * (Math.max(ta[0], tb[0]) + Math.min(ta[1], tb[1]));
      const pa = add(A.a, scale(u, midT));
      let n = leftNormal(u);
      if (dot(n, sub(B.a, A.a)) < 0) n = scale(n, -1);
      if (glyphWinding(layer, add(pa, scale(n, width / 2))) === 0) continue;
      let direction;
      if (Math.abs(dot(u, vert)) >= cosTol) direction = 'vertical';
      else if (Math.abs(u.y) <= sinTol) direction = 'horizontal';
      else direction = 'diagonal';
      if (direction === 'horizontal' && !o.horizontal) continue;
      cands.push({ i, j, A, B, direction, width, overlap: ov });
    }
  }
  const best = new Map();
  for (const c of cands) for (const k of [c.i, c.j]) if (!best.has(k) || c.width < best.get(k).width) best.set(k, c);
  const kept = cands.filter((c) => best.get(c.i) === c || best.get(c.j) === c);
  // One stem split into pieces (an H stem cut by its crossbar) shares a side and a width.
  const groups = [];
  // A tapered stem's pieces differ in width, so with taper on they go by the line instead: one
  // side shared, and the others collinear (review of PR 317).
  const cosMerge = Math.cos(rad(o.angleTol));
  const collinear = (/** @type {any} */ s, /** @type {any} */ t) => {
    const u = unit(sub(s.b, s.a)), v = unit(sub(t.b, t.a));
    return Math.abs(dot(u, v)) >= cosMerge && Math.abs(cross(u, sub(t.a, s.a))) <= Math.max(1, o.flatTol) && Math.abs(cross(u, sub(t.b, s.a))) <= Math.max(1, o.flatTol);
  };
  const samePiece = (/** @type {any} */ x, /** @type {any} */ c) => {
    if (o.taper > 0) {
      if (x.i === c.i) return collinear(x.B, c.B);
      if (x.j === c.j) return collinear(x.A, c.A);
      if (x.i === c.j) return collinear(x.B, c.A);
      if (x.j === c.i) return collinear(x.A, c.B);
      return false;
    }
    return Math.abs(x.width - c.width) <= 1e-6 && [x.i, x.j].some((k) => k === c.i || k === c.j);
  };
  for (const c of kept) {
    const g = groups.find((gr) => gr[0].direction === c.direction && gr.some((x) => samePiece(x, c)));
    if (g) g.push(c); else groups.push([c]);
  }
  const side = (s) => ({ path: s.path, from: s.from, to: s.to, a: s.a, b: s.b });
  return groups.map((g) => {
    const c = g.reduce((x, y) => (y.overlap > x.overlap ? y : x));
    return { a: side(c.A), b: side(c.B), direction: c.direction, width: c.width, overlap: g.reduce((s, x) => s + x.overlap, 0), pieces: g.length, ...(c.taper === undefined ? {} : { taper: c.taper }) };
  });
}

const cache = new WeakMap();

/**
 * Counters and stems of a layer, cached per layer object (layers are immutable). Endings are
 * read against the stems the default taper and flatTol find, so those two options change which
 * stems are listed but never which endings are (review of PR 337).
 * @param {any} layer
 * @param {{ upm?: number, italicAngle?: number, horizontal?: boolean, taper?: number, flatTol?: number }} [opts]
 */
export function anatomyOf(layer, opts = {}) {
  const key = JSON.stringify(opts);
  let per = cache.get(layer);
  if (!per) cache.set(layer, (per = new Map()));
  if (!per.has(key)) {
    const st = stems(layer, opts);
    const { taper, flatTol, ...base } = opts;
    const plain = taper === undefined && flatTol === undefined ? st : stems(layer, base);
    per.set(key, { counters: counters(layer), stems: st, endings: endings(layer, { ...base, stems: plain }) });
  }
  return per.get(key);
}

/**
 * Stroke endings, inferred from geometry: a straight segment between two corners where the
 * outline turns back on itself (the segments before and after it run antiparallel, within
 * about 25 degrees) and that is no longer than 1.5 times the widest stem (0.15 em when no stem
 * is found). These are inferences, not the designer's confirmed ending tags, which find's
 * "ending" reads; flared, round and angled endings are not found.
 *   endings(layer, { stems, upm }) -> [{ path, segment, from, to, length, direction }]
 */
function endings(layer, { stems: st = null, upm = 1000, italicAngle = 0 } = {}) {
  const found = st ?? stems(layer, { upm, italicAngle });
  const widest = Math.max(0, ...found.map((s) => s.width));
  const limit = widest > 0 ? 1.5 * widest : 0.15 * upm;
  const out = [];
  for (const path of layer.paths) {
    if (!path.closed) continue;
    const segs = segmentsOf(path);
    if (segs.length < 3) continue;
    const P = path.points;
    for (let k = 0; k < segs.length; k++) {
      const seg = segs[k];
      if (seg.type !== 'line') continue;
      const a = P[seg.start], b = P[seg.end];
      if (a.smooth || b.smooth) continue;
      const L = len(sub(b, a));
      if (L === 0 || L > limit) continue;
      const before = segmentCubic(path, segs[(k - 1 + segs.length) % segs.length]);
      const after = segmentCubic(path, segs[(k + 1) % segs.length]);
      const tin = unit(sub(before[3], nearestDistinct(before, 3, -1)));
      const tout = unit(sub(nearestDistinct(after, 0, 1), after[0]));
      if (dot(tin, tout) > -0.9) continue;
      const d = unit(sub(b, a));
      out.push({ path: path.id, segment: seg.id, from: a.id, to: b.id, length: L, direction: Math.abs(d.x) >= Math.abs(d.y) ? 'horizontal' : 'vertical' });
    }
  }
  return out;
}

/** The first control point of a cubic, stepping from index i by step, that differs from c[i]. */
function nearestDistinct(c, i, step) {
  for (let j = i + step; j >= 0 && j < 4; j += step) if (len(sub(c[j], c[i])) > 1e-9) return c[j];
  return c[i + step * 3] ?? c[i];
}
