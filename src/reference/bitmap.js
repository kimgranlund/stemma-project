// Bitmaps of a reference image: grey levels, the ink mask, connected parts and the
// distance transform. Pure functions over typed arrays, so they run in the page, a worker or Node.
// Pixel (i, j) covers x i..i+1 and y j..j+1, with y down, as in the image.

/** @import { RGBAImage } from './png.js' */
/** Grey levels, 0 black to 255 white. @typedef {{ width: number, height: number, grey: Uint8Array }} Grey */
/** Ink darkness, 0 paper to 255 full ink, with the threshold that splits them. @typedef {{ width: number, height: number, ink: Uint8Array, threshold: number, inverted: boolean }} Ink */
/** A pixel box, x0 and y0 inclusive, x1 and y1 exclusive. @typedef {{ x0: number, y0: number, x1: number, y1: number }} PixelBox */

/**
 * Grey levels of an RGBA image, laid over white paper (a transparent pixel is paper).
 * @param {RGBAImage} img
 * @returns {Grey}
 */
export function toGrey({ width, height, rgba }) {
  const grey = new Uint8Array(width * height);
  for (let p = 0, q = 0; p < grey.length; p++, q += 4) {
    const a = rgba[q + 3] / 255;
    // Rec. 709 luma weights.
    const l = 0.2126 * rgba[q] + 0.7152 * rgba[q + 1] + 0.0722 * rgba[q + 2];
    grey[p] = Math.round(l * a + 255 * (1 - a));
  }
  return { width, height, grey };
}

/**
 * Otsu's threshold: the grey level that best splits the histogram in two (Otsu 1979).
 * @param {Uint8Array} values
 */
export function otsu(values) {
  const hist = new Float64Array(256);
  for (const v of values) hist[v]++;
  const total = values.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  // Ties (a histogram with empty levels between its peaks) take the middle of the tied levels.
  let sumB = 0, wB = 0, best = 0, from = 127, to = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best * (1 + 1e-9)) { best = between; from = to = t; } else if (between >= best * (1 - 1e-9)) to = t;
  }
  return (from + to) / 2 + 0.5;
}

/**
 * Ink darkness: dark marks on light paper, or light marks on dark paper when the border is
 * mostly dark (a logo reversed out of black). invert forces either reading.
 * @param {Grey} img
 * @param {{ invert?: boolean | null, threshold?: number | null }} [opts] threshold is in ink darkness, 0 to 255
 * @returns {Ink}
 */
export function inkOf({ width, height, grey }, { invert = null, threshold = null } = {}) {
  let inverted = invert;
  const g = otsu(grey);
  if (inverted === null) {
    let dark = 0, n = 0;
    const edge = (/** @type {number} */ p) => { n++; if (grey[p] < g) dark++; };
    for (let x = 0; x < width; x++) { edge(x); edge((height - 1) * width + x); }
    for (let y = 1; y < height - 1; y++) { edge(y * width); edge(y * width + width - 1); }
    inverted = dark > n / 2;
  }
  const ink = new Uint8Array(grey.length);
  for (let p = 0; p < ink.length; p++) ink[p] = inverted ? grey[p] : 255 - grey[p];
  return { width, height, ink, threshold: threshold ?? (inverted ? g : 255 - g), inverted };
}

/**
 * The ink mask: 1 where a pixel's darkness is over the threshold.
 * @param {Ink} ink
 */
export function maskOf({ ink, threshold }) {
  const m = new Uint8Array(ink.length);
  for (let p = 0; p < ink.length; p++) m[p] = ink[p] > threshold ? 1 : 0;
  return m;
}

/**
 * The box of the set pixels of a mask inside a box, or null when none is set.
 * @param {Uint8Array} mask @param {number} width @param {PixelBox} box
 * @returns {PixelBox | null}
 */
export function maskBounds(mask, width, box) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      if (!mask[y * width + x]) continue;
      if (x < x0) x0 = x; if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y; if (y >= y1) y1 = y + 1;
    }
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}

/**
 * Connected parts of a mask (8-connected), each with its pixel count and box, largest first.
 * Pixels connect when their mask values are equal and not 0, so a mask of colour classes keeps
 * inks of different colours apart; a mask of 0 and 1 is read as usual.
 * @param {Uint8Array} mask @param {number} width @param {number} height
 * @returns {{ labels: Int32Array, parts: { label: number, pixels: number, box: PixelBox }[] }}
 */
export function partsOf(mask, width, height) {
  const labels = new Int32Array(mask.length);
  const parts = [];
  const stack = new Int32Array(mask.length);
  let next = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || labels[start]) continue;
    const label = ++next, v = mask[start];
    let top = 0, pixels = 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    stack[top++] = start;
    labels[start] = label;
    while (top) {
      const p = stack[--top];
      pixels++;
      const x = p % width, y = (p - x) / width;
      if (x < x0) x0 = x; if (x + 1 > x1) x1 = x + 1;
      if (y < y0) y0 = y; if (y + 1 > y1) y1 = y + 1;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          const q = yy * width + xx;
          if (mask[q] === v && !labels[q]) { labels[q] = label; stack[top++] = q; }
        }
      }
    }
    parts.push({ label, pixels, box: { x0, y0, x1, y1 } });
  }
  parts.sort((a, b) => b.pixels - a.pixels);
  return { labels, parts };
}

const FAR = 1e20;

/** Squared distance transform of a 1-D sampled function (Felzenszwalb and Huttenlocher, Theory of Computing 8, 2012). */
function edt1(/** @type {Float64Array} */ f, /** @type {number} */ n, /** @type {Float64Array} */ d, /** @type {Int32Array} */ v, /** @type {Float64Array} */ z) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  const cut = (/** @type {number} */ q, /** @type {number} */ r) => ((f[q] + q * q) - (f[r] + r * r)) / (2 * q - 2 * r);
  for (let q = 1; q < n; q++) {
    let s = cut(q, v[k]);
    while (s <= z[k]) { k--; s = cut(q, v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) ** 2 + f[v[k]];
  }
}

/**
 * Euclidean distance from every pixel to the nearest pixel where seed is set, in pixels.
 * @param {Uint8Array} seed @param {number} width @param {number} height
 * @returns {Float64Array}
 */
export function distanceTo(seed, width, height) {
  const n = Math.max(width, height);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  const out = new Float64Array(width * height);
  for (let p = 0; p < out.length; p++) out[p] = seed[p] ? 0 : FAR;
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = out[y * width + x];
    edt1(f, height, d, v, z);
    for (let y = 0; y < height; y++) out[y * width + x] = d[y];
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) f[x] = out[y * width + x];
    edt1(f, width, d, v, z);
    for (let x = 0; x < width; x++) out[y * width + x] = d[x] >= FAR / 2 ? Infinity : Math.sqrt(d[x]);
  }
  return out;
}

/**
 * Edge pixels of a mask: set pixels with an unset 4-neighbour (or on the image's edge).
 * @param {Uint8Array} mask @param {number} width @param {number} height
 */
export function edgeOf(mask, width, height) {
  const e = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!mask[p]) continue;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1 || !mask[p - 1] || !mask[p + 1] || !mask[p - width] || !mask[p + width]) e[p] = 1;
    }
  }
  return e;
}
