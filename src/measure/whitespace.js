// L1: the white space of a glyph layer, and which side of each segment faces a counter.
//
//   whitespace(layer)        -> { h, regions: [{ id, area, counter }], ... }   cached per layer
//   faces(layer, 's7')       -> 'counter' | 'outside' | null
//
// A counter here is white space the letter partly or wholly encloses: the n's
// counter between its stems and under its arch, the o's closed counter, the
// space inside a c or between the arms of a v. The outside is the rest: the white
// above the n's arch, around the o, the notch where the n's arch meets its stem.
//
// How: the layer's bounding box is cut into square cells of side h (its larger
// side / 250). A white cell is enclosed when ink lies in at least 3 of the 4 axis
// directions from it (left, right, up, down; read from rows and columns of ink
// runs). Enclosed white cells join, side to side, into regions. A region is a
// counter when its area is at least 4% of the bounding box and at least 15% of
// the largest enclosed region, so small notches stay "outside". The ascender
// triangle above an h's arch has ink in only 2 directions (stem and arch), so it
// is outside too.
//
// A segment faces the side of it that is white. faces samples the segment at
// t = 0.25, 0.5 and 0.75, steps off it on its white side, and takes the
// majority. It is null when both sides are ink (a segment inside an overlap).

import { segmentsOf, segmentCubic, segIdFor, layerBounds } from '../core/model.js';
import { cubicAt, cubicDerivative, len } from '../core/geometry.js';
import { inkRuns } from './ink.js';
import { glyphWinding } from './anatomy.js';

export const CELLS = 250;
export const MIN_BOX_SHARE = 0.04;
export const MIN_LARGEST_SHARE = 0.15;

const cache = new WeakMap();

const inside = (runs, v) => runs.some(([a, b]) => a <= v && v <= b);

/** White regions of a layer: cells, enclosure and counters. Cached per layer object. */
export function whitespace(layer) {
  const hit = cache.get(layer);
  if (hit) return hit;
  const box = layerBounds(layer);
  if (!box) { const empty = { h: 1, regions: [], at: () => null }; cache.set(layer, empty); return empty; }
  const w = box.xMax - box.xMin, ht = box.yMax - box.yMin;
  const h = Math.max(w, ht, 1) / CELLS;
  const cols = Math.max(1, Math.ceil(w / h)), rows = Math.max(1, Math.ceil(ht / h));
  const cx = (i) => box.xMin + (i + 0.5) * h, cy = (j) => box.yMin + (j + 0.5) * h;
  const rowRuns = Array.from({ length: rows }, (_, j) => inkRuns(layer, { y: cy(j) }));
  const colRuns = Array.from({ length: cols }, (_, i) => inkRuns(layer, { x: cx(i) }));

  // -1 ink, -2 white but open (fewer than 3 enclosing directions), else region id after the fill.
  const cell = new Int32Array(cols * rows).fill(-2);
  for (let j = 0; j < rows; j++) {
    const rr = rowRuns[j];
    for (let i = 0; i < cols; i++) {
      const x = cx(i), y = cy(j);
      if (inside(rr, x)) { cell[j * cols + i] = -1; continue; }
      const cr = colRuns[i];
      const dirs = (rr.some(([, b]) => b < x) ? 1 : 0) + (rr.some(([a]) => a > x) ? 1 : 0)
        + (cr.some(([, b]) => b < y) ? 1 : 0) + (cr.some(([a]) => a > y) ? 1 : 0);
      if (dirs >= 3) cell[j * cols + i] = -3; // enclosed, not yet filled
    }
  }

  const regions = [];
  const stack = [];
  for (let k = 0; k < cell.length; k++) {
    if (cell[k] !== -3) continue;
    const id = regions.length;
    let count = 0;
    cell[k] = id; stack.push(k);
    while (stack.length) {
      const c = stack.pop();
      count++;
      const i = c % cols, j = (c - i) / cols;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const nk = nj * cols + ni;
        if (cell[nk] === -3) { cell[nk] = id; stack.push(nk); }
      }
    }
    regions.push({ id, area: count * h * h });
  }
  const largest = Math.max(0, ...regions.map((r) => r.area));
  for (const r of regions) r.counter = r.area >= MIN_BOX_SHARE * w * ht && r.area >= MIN_LARGEST_SHARE * largest;

  /** The region at a point: a region, 'ink', or null for open white or outside the box. */
  const at = (p) => {
    const i = Math.floor((p.x - box.xMin) / h), j = Math.floor((p.y - box.yMin) / h);
    if (i < 0 || j < 0 || i >= cols || j >= rows) return null;
    const v = cell[j * cols + i];
    return v === -1 ? 'ink' : v >= 0 ? regions[v] : null;
  };
  const out = { h, box, regions, at };
  cache.set(layer, out);
  return out;
}

function findSegment(layer, id) {
  for (const path of layer.paths) {
    for (const seg of segmentsOf(path)) if (segIdFor(path.points[seg.end].id) === id) return { path, seg };
  }
  return null;
}

/** Which side one point of a curve faces: 'counter', 'outside' or null (ink on both sides). */
function facesAt(layer, ws, c, t) {
  const p = cubicAt(c, t);
  let d = cubicDerivative(c, t);
  if (len(d) < 1e-9) d = { x: c[3].x - c[0].x, y: c[3].y - c[0].y };
  const L = len(d);
  if (L < 1e-9) return null;
  const nrm = { x: -d.y / L, y: d.x / L };
  const probe = (s, k) => ({ x: p.x + nrm.x * s * k, y: p.y + nrm.y * s * k });
  const eps = Math.min(0.5, ws.h / 4);
  const leftWhite = glyphWinding(layer, probe(1, eps)) === 0;
  const rightWhite = glyphWinding(layer, probe(-1, eps)) === 0;
  if (leftWhite === rightWhite) return null; // ink on both sides, or a stray line in white
  const s = leftWhite ? 1 : -1;
  // Step off on the white side until a cell that is white, not the cell the outline runs through.
  for (const k of [0.75, 1.5, 2.5, 3.5]) {
    const r = ws.at(probe(s, k * ws.h));
    if (r === 'ink') continue;
    return r?.counter ? 'counter' : 'outside';
  }
  return null;
}

/** 'counter' when a segment's white side is a counter, 'outside' when it is not, null when both sides are ink. */
export function faces(layer, id) {
  const found = findSegment(layer, id);
  if (!found || !found.path.closed) return null;
  const ws = whitespace(layer);
  const c = segmentCubic(found.path, found.seg);
  const votes = [0.25, 0.5, 0.75].map((t) => facesAt(layer, ws, c, t)).filter(Boolean);
  if (!votes.length) return null;
  const counter = votes.filter((v) => v === 'counter').length;
  return counter * 2 > votes.length ? 'counter' : counter * 2 < votes.length ? 'outside' : votes[1] ?? votes[0];
}
