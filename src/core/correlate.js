// Comparing a ring of points with another from every start at once. Trying each start in turn costs n * n, which is
// over a frame past about 1,000 points (#525); the correlation theorem gives every start's sum in n log n, exactly
// but for rounding. No knowledge of paths or glyphs.

/** @typedef {{ re: Float64Array, im: Float64Array }} Complex */

/** The discrete Fourier transform in place, radix 2: the length is a power of two. @param {Complex} z */
function transform({ re, im }) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  const half = n >> 1, cos = new Float64Array(half), sin = new Float64Array(half);
  for (let i = 0; i < half; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  for (let size = 2; size <= n; size *= 2) {
    const h = size >> 1, step = n / size;
    for (let at = 0; at < n; at += size) {
      for (let k = 0; k < h; k++) {
        const a = at + k, b = a + h, c = cos[k * step], s = sin[k * step];
        const x = re[b] * c - im[b] * s, y = re[b] * s + im[b] * c;
        re[b] = re[a] - x; im[b] = im[a] - y;
        re[a] += x; im[a] += y;
      }
    }
  }
}

/** @param {{ x: number, y: number }[]} pts @param {number} size @returns {Complex} */
function spectrum(pts, size) {
  const z = { re: new Float64Array(size), im: new Float64Array(size) };
  pts.forEach((p, i) => { z.re[i] = p.x; z.im[i] = p.y; });
  transform(z);
  return z;
}

/**
 * For each ring b, its summed squared distance to ring a from every start k: the sum over i of |a[i] - b[(i + k) % n]|².
 * @param {{ x: number, y: number }[]} a @param {{ x: number, y: number }[][]} rings each as long as a
 * @returns {Float64Array[]}
 */
export function costFromEveryStart(a, rings) {
  const n = a.length;
  let size = 1;
  while (size < 2 * n) size *= 2;
  /** @param {{ x: number, y: number }[]} pts */
  const squares = (pts) => pts.reduce((s, p) => s + p.x * p.x + p.y * p.y, 0);
  const A = spectrum(a, size), aa = squares(a);
  return rings.map((b) => {
    const B = spectrum(b, size);
    // conj(A) * B, conjugated so that the forward transform serves as the inverse; only the real part is read.
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < size; i++) {
      re[i] = A.re[i] * B.re[i] + A.im[i] * B.im[i];
      im[i] = A.im[i] * B.re[i] - A.re[i] * B.im[i];
    }
    transform({ re, im });
    // Padded to twice the length, start k holds the points before b's end and start k - n those that wrap round it.
    const whole = aa + squares(b);
    return Float64Array.from(a, (_, k) => whole - (2 * (re[k] + (k ? re[size - n + k] : 0))) / size);
  });
}

/**
 * Whether ring b reads the same as ring a from each start k (Knuth, Morris and Pratt's search of a in b twice over).
 * @param {number[]} a @param {number[]} b as long as a @returns {boolean[]}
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
