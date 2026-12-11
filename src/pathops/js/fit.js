// Pure-JS curve fitting: a run of points to as few cubics as fit within a
// tolerance (Schneider's method: least squares with fixed end tangents,
// Newton reparameterisation, split at the worst point and recurse).
// Corners, where the polyline turns more than `cornerTurn` degrees, always
// become nodes.

import { sub, add, norm, dist, signedTurn, cubicNearest, fitCubic } from '../../core/geometry.js';

/**
 * Fit cubics to points.
 *   points: [{ x, y }]   at least two
 *   opts: { tolerance = 1 (font units), cornerTurn = 60 (degrees), closed = false }
 * Returns [[p0, p1, p2, p3], ...], end to end.
 */
export function fitPoints(points, { tolerance = 1, cornerTurn = 60, closed = false } = {}) {
  let pts = dedupe(points);
  if (closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) > 1e-9) pts = pts.concat([pts[0]]);
  if (pts.length < 2) return [];
  // Split at corners.
  const cuts = [0];
  for (let i = 1; i < pts.length - 1; i++) {
    if (Math.abs(signedTurn(sub(pts[i], pts[i - 1]), sub(pts[i + 1], pts[i]))) > cornerTurn) cuts.push(i);
  }
  cuts.push(pts.length - 1);
  const out = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const run = pts.slice(cuts[k], cuts[k + 1] + 1);
    const t0 = norm(sub(run[1], run[0]));
    const t1 = norm(sub(run[run.length - 2], run[run.length - 1]));
    fitRun(run, t0, t1, tolerance, out, 0);
  }
  return out;
}

function fitRun(run, t0, t1, tol, out, depth) {
  if (run.length === 2) {
    const d = dist(run[0], run[1]) / 3;
    out.push([run[0], add(run[0], scaleV(t0, d)), add(run[1], scaleV(t1, d)), run[1]]);
    return;
  }
  const c = fitCubic(run, t0, t1);
  let worst = 0, at = -1;
  for (let i = 1; i < run.length - 1; i++) {
    const e = cubicNearest(c, run[i]).distance;
    if (e > worst) { worst = e; at = i; }
  }
  if (worst <= tol || depth > 12) { out.push(c); return; }
  const mid = norm(sub(run[at + 1], run[at - 1]));
  fitRun(run.slice(0, at + 1), t0, { x: -mid.x, y: -mid.y }, tol, out, depth + 1);
  fitRun(run.slice(at), mid, t1, tol, out, depth + 1);
}

const scaleV = (v, s) => ({ x: v.x * s, y: v.y * s });

function dedupe(points) {
  const out = [];
  for (const p of points) if (!out.length || dist(out[out.length - 1], p) > 1e-9) out.push({ x: p.x, y: p.y });
  return out;
}

/** Cubics to a model-path spec for makePath: [[x, y, type], ...] with handles as 'o'. */
export function cubicsToSpec(cubics, { closed = false } = {}) {
  const points = [];
  const smooth = (i) => {
    const a = cubics[i], b = cubics[i + 1] ?? (closed ? cubics[0] : null);
    if (!b) return 'corner';
    return Math.abs(signedTurn(sub(a[3], a[2]), sub(b[1], b[0]))) < 1 ? 'smooth' : 'corner';
  };
  if (!closed && cubics.length) points.push([cubics[0][0].x, cubics[0][0].y, 'corner']);
  cubics.forEach((c, i) => {
    points.push([c[1].x, c[1].y, 'o'], [c[2].x, c[2].y, 'o'], [c[3].x, c[3].y, smooth(i)]);
  });
  if (closed && points.length) points.unshift(points.pop());
  return { closed, points };
}
