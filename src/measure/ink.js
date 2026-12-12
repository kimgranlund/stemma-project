// L1: rays across the ink. A horizontal (or vertical) line through a layer
// crosses its outline; counting the crossings by nonzero winding gives the runs
// of ink along the line, so strokes drawn overlapping each other still read as
// one run where they merge. Components count when the font is given.
//
//   inkRuns(layer, { y: 250 }, font)  -> [[x0, x1], ...] left to right
//   inkRuns(layer, { x: 300 }, font)  -> [[y0, y1], ...] bottom to top

import { segmentsOf, segmentCubic, componentPaths } from '../core/model.js';
import { cubicAt } from '../core/geometry.js';

const PIECES = 24;

/** Crossings of one path with the line axis = at: [{ v, dir }] where v is the other coordinate. */
function crossings(path, axis, at, out) {
  const other = axis === 'y' ? 'x' : 'y';
  for (const seg of segmentsOf(path)) {
    const c = segmentCubic(path, seg);
    const n = seg.type === 'line' ? 1 : PIECES;
    let prev = c[0], tPrev = 0;
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const cur = seg.type === 'line' ? c[3] : cubicAt(c, t);
      const a = prev[axis], b = cur[axis];
      // Half-open rule, so a crossing at a shared end point counts once.
      if ((a <= at && at < b) || (b <= at && at < a)) {
        let lo = tPrev, hi = t;
        if (seg.type === 'line') {
          const u = (at - a) / (b - a);
          out.push({ v: prev[other] + (cur[other] - prev[other]) * u, dir: b > a ? 1 : -1 });
        } else {
          const up = b > a;
          for (let i = 0; i < 40; i++) {
            const mid = (lo + hi) / 2;
            if ((cubicAt(c, mid)[axis] < at) === up) lo = mid; else hi = mid;
          }
          out.push({ v: cubicAt(c, (lo + hi) / 2)[other], dir: up ? 1 : -1 });
        }
      }
      prev = cur; tPrev = t;
    }
  }
}

/** Runs of ink along a horizontal ({ y }) or vertical ({ x }) line, by nonzero winding. */
export function inkRuns(layer, line, font) {
  const axis = 'y' in line ? 'y' : 'x';
  const at = line[axis];
  const paths = [...layer.paths.filter((p) => p.closed), ...(font ? componentPaths(layer, font) : [])];
  const hits = [];
  for (const path of paths) crossings(path, axis, at, hits);
  hits.sort((p, q) => p.v - q.v);
  const runs = [];
  let w = 0, start = null;
  for (const h of hits) {
    const was = w;
    w += h.dir;
    if (was === 0 && w !== 0) start = h.v;
    else if (was !== 0 && w === 0) runs.push([start, h.v]);
  }
  return runs;
}

/** Widths of the runs. */
export const runWidths = (runs) => runs.map(([a, b]) => b - a);

/**
 * A slice across the ink for the Measure tool: the runs of ink and the gaps
 * between them along one horizontal ({ y }) or vertical ({ x }) line. Widths
 * are along the line, in font units: an oblique stroke reads wider than its
 * thickness, so callers label this a slice, never a thickness.
 * @param {any} layer
 * @param {{ x: number } | { y: number }} line
 * @param {any} [font]
 * @returns {{ axis: 'x' | 'y', at: number, runs: { from: number, to: number, width: number }[], gaps: { from: number, to: number, width: number }[] }}
 */
export function inkSlice(layer, line, font) {
  const axis = 'y' in line ? 'y' : 'x';
  const at = axis === 'y' ? /** @type {{ y: number }} */ (line).y : /** @type {{ x: number }} */ (line).x;
  const span = ([a, b]) => ({ from: a, to: b, width: b - a });
  const runs = inkRuns(layer, line, font).map(span);
  const gaps = runs.slice(1).map((r, i) => span([runs[i].to, r.from]));
  return { axis, at, runs, gaps };
}
