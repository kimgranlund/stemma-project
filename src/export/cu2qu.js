// Cubic to quadratic conversion for TrueType outlines: a port of cu2qu as it
// ships in fontTools (fontTools/cu2qu/cu2qu.py, fontTools 4.69.1, Apache
// License 2.0, read 11 December 2026). Each cubic becomes the smallest number
// of quadratic pieces (1 to 100) whose distance from the cubic stays within
// maxErr; the pieces share implied on-curve points, so the result is one
// TrueType spline: [start, off1, off2, ..., end].
//
// fontmake and ufo2ft convert with maxErr = 0.001 em by default
// (ufo2ft.constants CUBIC_TO_QUAD max error), which is 1 unit at 1000 UPM.

const MAX_N = 100;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const abs = (a) => Math.hypot(a[0], a[1]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

/** Split a cubic into n pieces of equal t. */
function splitN([p0, p1, p2, p3], n) {
  const out = [];
  let rest = [p0, p1, p2, p3];
  for (let i = 0; i < n - 1; i++) {
    const t = 1 / (n - i);
    const [a, b, c, d] = rest;
    const ab = add(a, mul(sub(b, a), t)), bc = add(b, mul(sub(c, b), t)), cd = add(c, mul(sub(d, c), t));
    const abc = add(ab, mul(sub(bc, ab), t)), bcd = add(bc, mul(sub(cd, bc), t));
    const m = add(abc, mul(sub(bcd, abc), t));
    out.push([a, ab, abc, m]);
    rest = [m, bcd, cd, d];
  }
  out.push(rest);
  return out;
}

/** Whether a cubic (given as error vectors from the approximation) stays within tolerance of 0. */
function farthestFitInside(p0, p1, p2, p3, tol) {
  if (abs(p2) <= tol && abs(p1) <= tol) return true;
  const mid = mul(add(add(p0, mul(add(p1, p2), 3)), p3), 0.125);
  if (abs(mid) > tol) return false;
  const d3 = mul(sub(sub(add(p3, p2), p1), p0), 0.125);
  return farthestFitInside(p0, mul(add(p0, p1), 0.5), sub(mid, d3), mid, tol)
    && farthestFitInside(mid, add(mid, d3), mul(add(p2, p3), 0.5), p3, tol);
}

/** The control point where the start and end tangents meet, or null when they are parallel. */
function intersect(a, b, c, d) {
  const ab = sub(b, a), cd = sub(d, c);
  const p = [-ab[1], ab[0]]; // ab * 1j
  const den = dot(p, cd);
  if (den === 0) return null;
  const h = dot(p, sub(a, c)) / den;
  return add(c, mul(cd, h));
}

function approxQuadratic(cubic, tol) {
  const q1 = intersect(cubic[0], cubic[1], cubic[2], cubic[3]);
  if (!q1 || !Number.isFinite(q1[0]) || !Number.isFinite(q1[1])) return null;
  const c0 = cubic[0], c3 = cubic[3];
  const c1 = add(c0, mul(sub(q1, c0), 2 / 3));
  const c2 = add(c3, mul(sub(q1, c3), 2 / 3));
  if (!farthestFitInside([0, 0], sub(c1, cubic[1]), sub(c2, cubic[2]), [0, 0], tol)) return null;
  return [c0, q1, c3];
}

const approxControl = (t, p0, p1, p2, p3) => {
  const a = add(p0, mul(sub(p1, p0), 1.5));
  const b = add(p3, mul(sub(p2, p3), 1.5));
  return add(a, mul(sub(b, a), t));
};

function approxSpline(cubic, n, tol) {
  if (n === 1) return approxQuadratic(cubic, tol);
  const cubics = splitN(cubic, n);
  let k = 0;
  let next = cubics[k++];
  let nextQ1 = approxControl(0, ...next);
  let q2 = cubic[0];
  let d1 = [0, 0];
  const spline = [cubic[0], nextQ1];
  for (let i = 1; i <= n; i++) {
    const [, c1, c2, c3] = next;
    const q0 = q2, q1 = nextQ1;
    if (i < n) {
      next = cubics[k++];
      nextQ1 = approxControl(i / (n - 1), ...next);
      spline.push(nextQ1);
      q2 = mul(add(q1, nextQ1), 0.5);
    } else {
      q2 = c3;
    }
    const d0 = d1;
    d1 = sub(q2, c3);
    if (abs(d1) > tol || !farthestFitInside(d0, sub(add(q0, mul(sub(q1, q0), 2 / 3)), c1), sub(add(q2, mul(sub(q1, q2), 2 / 3)), c2), d1, tol)) return null;
  }
  spline.push(cubic[3]);
  return spline;
}

/**
 * One cubic [[x,y] x4] as a quadratic spline [on, off..., on] within maxErr.
 * A degenerate cubic (all four points on a line) still converts: the n = 1
 * case fails on parallel tangents and a larger n succeeds.
 */
export function cubicToQuadratic(cubic, maxErr) {
  for (let n = 1; n <= MAX_N; n++) {
    const s = approxSpline(cubic, n, maxErr);
    if (s) return s;
  }
  throw new Error(`cu2qu: no quadratic approximation within ${maxErr} units`);
}

/**
 * Several cubics (the same segment in every master) as quadratic splines with
 * the same number of pieces, so the masters stay point-compatible: fontTools
 * curves_to_quadratic. n rises until every cubic fits within maxErr.
 */
export function curvesToQuadratic(cubics, maxErr) {
  for (let n = 1; n <= MAX_N; n++) {
    const out = [];
    for (const c of cubics) {
      const s = approxSpline(c, n, maxErr);
      if (!s) break;
      out.push(s);
    }
    if (out.length === cubics.length) return out;
  }
  throw new Error(`cu2qu: no compatible quadratic approximation within ${maxErr} units`);
}
