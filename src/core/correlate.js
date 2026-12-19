// Comparing a ring of points with another from every start at once. Trying each start in turn costs n * n, which is
// over a frame past about 1,000 points (#525); the correlation theorem gives every start's sum in n log n, exactly
// but for rounding. No knowledge of paths or glyphs.

/** @typedef {{ re: Float64Array, im: Float64Array }} Complex */
/** @typedef {{ x: Float64Array, y: Float64Array }} Points */

/** The last length's transform: a check compares masters of one length, frame after frame. @type {{ n: number, run: (z: Complex) => void } | null} */
let last = null;

/**
 * A discrete Fourier transform in place, radix 2, for one length that is a power of two. Its sines are worked out once,
 * since they cost as much as a transform. @param {number} n @returns {(z: Complex) => void}
 */
function transformOf(n) {
  const half = n >> 1, cos = new Float64Array(half), sin = new Float64Array(half);
  for (let i = 0; i < half; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  return ({ re, im }) => {
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { const x = re[i], y = im[i]; re[i] = re[j]; im[i] = im[j]; re[j] = x; im[j] = y; }
    }
    for (let h = 1, step = half; h < n; h *= 2, step >>= 1) {
      // Block by block, not factor by factor: neighbours in memory, and nearly twice as fast.
      for (let at = 0; at < n; at += 2 * h) {
        for (let a = at, t = 0; a < at + h; a++, t += step) {
          const b = a + h, c = cos[t], s = sin[t], x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
          re[b] = re[a] - x; im[b] = im[a] - y;
          re[a] += x; im[a] += y;
        }
      }
    }
  };
}

/**
 * For each of two rings b, its summed squared distance to ring a from every start k: the sum over i of
 * |a[i] - b[(i + k) % n]|².
 * @param {Points} a @param {Points} b1 @param {Points} b2 each as long as a
 * @returns {[Float64Array, Float64Array]}
 */
export function costFromEveryStart(a, b1, b2) {
  const n = a.x.length;
  let size = 1;
  while (size < 2 * n) size *= 2;
  if (last?.n !== size) last = { n: size, run: transformOf(size) };
  const transform = last.run;
  /** @param {Points} p @returns {Complex} */
  const spectrum = (p) => {
    const z = { re: new Float64Array(size), im: new Float64Array(size) };
    z.re.set(p.x); z.im.set(p.y);
    transform(z);
    return z;
  };
  const A = spectrum(a), P = spectrum(b1), Q = spectrum(b2);
  // A ring's sums are the real part of the inverse transform of conj(A) * its spectrum. The part of a spectrum that comes
  // back real is its average with its own mirror, conjugated, so one transform brings both rings back: the first as its
  // real part, the second as its imaginary part. Conjugated, so that the forward transform serves as the inverse.
  const re = new Float64Array(size), im = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const m = i && size - i, ar = A.re[i], ai = A.im[i], mr = A.re[m], mi = A.im[m];
    const pr = ar * P.re[i] + ai * P.im[i] + mr * P.re[m] + mi * P.im[m], pi = ar * P.im[i] - ai * P.re[i] - mr * P.im[m] + mi * P.re[m];
    const qr = ar * Q.re[i] + ai * Q.im[i] + mr * Q.re[m] + mi * Q.im[m], qi = ar * Q.im[i] - ai * Q.re[i] - mr * Q.im[m] + mi * Q.re[m];
    re[i] = (pr - qi) / 2; im[i] = -(pi + qr) / 2;
  }
  transform({ re, im });
  // Padded to twice the length, start k holds the points before b's end and start k - n those that wrap round it.
  const c1 = new Float64Array(n), c2 = new Float64Array(n);
  let aa = 0, bb1 = 0, bb2 = 0;
  for (let i = 0; i < n; i++) {
    aa += a.x[i] ** 2 + a.y[i] ** 2; bb1 += b1.x[i] ** 2 + b1.y[i] ** 2; bb2 += b2.x[i] ** 2 + b2.y[i] ** 2;
  }
  for (let k = 0; k < n; k++) {
    c1[k] = aa + bb1 - (2 * (re[k] + (k ? re[size - n + k] : 0))) / size;
    c2[k] = aa + bb2 + (2 * (im[k] + (k ? im[size - n + k] : 0))) / size;
  }
  return [c1, c2];
}

/**
 * Whether ring b reads the same as ring a from each start k (Knuth, Morris and Pratt's search of a in b twice over).
 * @param {ArrayLike<number>} a @param {ArrayLike<number>} b as long as a @returns {boolean[]}
 */
export function matchesFromEveryStart(a, b) {
  const n = a.length, fall = new Int32Array(n + 1), out = new Array(n).fill(false);
  fall[0] = -1;
  for (let i = 0, j = -1; i < n;) {
    while (j >= 0 && a[i] !== a[j]) j = fall[j];
    fall[++i] = ++j;
  }
  for (let i = 0, j = 0; i < 2 * n - 1; i++) {
    while (j >= 0 && b[i % n] !== a[j]) j = fall[j];
    if (++j === n) { out[i - n + 1] = true; j = fall[j]; }
  }
  return out;
}
