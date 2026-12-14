// Render and compare: the reference's ink against an outline filled on the same pixel grid.
// The score is intersection over union of the two filled areas (Kim chose IoU 0.90 as the pass,
// with the worst edge gap reported beside it; docs/design/reference-images.md). The diff image
// shows where they differ, for the model to read: shared ink dark grey, ink only the reference
// has blue (missing), ink only the outline has red (extra), and the baseline as a grey line.

import { partsOf, distanceTo, edgeOf } from './bitmap.js';
import { encodePalettePNG } from './png.js';
/** @import { PixelBox } from './bitmap.js' */

export const PASS_IOU = 0.9;

/**
 * Compare two masks of the same image over a window (a pixel box)
 * @param {Uint8Array} ref the reference's ink
 * @param {Uint8Array} drawn the outline, filled
 * @param {number} width @param {number} height
 * @param {PixelBox} win
 * @param {{ scale: number, boxToUnits: (b: PixelBox) => number[] }} tf the calibration
 * @param {{ maxDifferences?: number }} [opts]
 */
export function compareMasks(ref, drawn, width, height, win, tf, { maxDifferences = 5 } = {}) {
  let both = 0, onlyRef = 0, onlyDrawn = 0;
  const W = win.x1 - win.x0, H = win.y1 - win.y0;
  const a = new Uint8Array(W * H), b = new Uint8Array(W * H), miss = new Uint8Array(W * H), extra = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y + win.y0) * width + x + win.x0, q = y * W + x;
      a[q] = ref[p]; b[q] = drawn[p];
      if (ref[p] && drawn[p]) both++;
      else if (ref[p]) { onlyRef++; miss[q] = 1; }
      else if (drawn[p]) { onlyDrawn++; extra[q] = 1; }
    }
  }
  const union = both + onlyRef + onlyDrawn;
  const iou = union ? both / union : 1;
  const s = tf.scale, px2 = s * s;
  // Edge gap: how far each edge pixel is from the other shape's edge (the boundary Hausdorff distance).
  const ea = edgeOf(a, W, H), eb = edgeOf(b, W, H);
  // With either shape empty there is no edge to measure from: null, never a perfect 0.
  let worst = 0, sum = 0, n = 0;
  const measurable = ea.some(Boolean) && eb.some(Boolean);
  if (measurable) {
    const da = distanceTo(ea, W, H), db = distanceTo(eb, W, H);
    for (let q = 0; q < W * H; q++) {
      if (ea[q]) { worst = Math.max(worst, db[q]); sum += db[q]; n++; }
      if (eb[q]) { worst = Math.max(worst, da[q]); sum += da[q]; n++; }
    }
  }
  const shift = (/** @type {PixelBox} */ bx) => ({ x0: bx.x0 + win.x0, y0: bx.y0 + win.y0, x1: bx.x1 + win.x0, y1: bx.y1 + win.y0 });
  const regions = [
    ...partsOf(miss, W, H).parts.map((p) => ({ kind: 'missing', ...p })),
    ...partsOf(extra, W, H).parts.map((p) => ({ kind: 'extra', ...p })),
  ].sort((p, q) => q.pixels - p.pixels);
  const minPixels = Math.max(4, 0.002 * union);
  const differences = regions.filter((r) => r.pixels >= minPixels).slice(0, maxDifferences).map((r) => {
    const box = tf.boxToUnits(shift(r.box));
    return { kind: r.kind, area: Math.round(r.pixels * px2), box, centre: [Math.round((box[0] + box[2]) / 2), Math.round((box[1] + box[3]) / 2)] };
  });
  return {
    iou: Math.round(iou * 1000) / 1000,
    pass: iou >= PASS_IOU,
    edgeGap: measurable ? { worst: Math.round(worst * s), mean: Math.round((sum / n) * s * 10) / 10 } : null,
    area: { reference: Math.round((both + onlyRef) * px2), drawn: Math.round((both + onlyDrawn) * px2), shared: Math.round(both * px2), missing: Math.round(onlyRef * px2), extra: Math.round(onlyDrawn * px2) },
    differences,
    window: tf.boxToUnits(win),
  };
}

const PALETTE = /** @type {[number, number, number][]} */ ([[255, 255, 255], [64, 64, 64], [47, 111, 255], [229, 56, 59], [190, 190, 190]]);
export const DIFF_LEGEND = 'dark grey: shared ink; blue: ink only the reference has (missing from the outline); red: ink only the outline has (extra); grey line: the baseline';

/**
 * The diff image of a pixel box as PNG bytes, fitted to longEdge pixels.
 * @param {Uint8Array} ref @param {Uint8Array} drawn @param {number} width
 * @param {PixelBox} win @param {{ baselineRow?: number | null, longEdge?: number }} [opts] baselineRow: the pixel row of y = 0
 */
export async function diffImage(ref, drawn, width, win, { baselineRow = null, longEdge = 512 } = {}) {
  const W = win.x1 - win.x0, H = win.y1 - win.y0;
  const k = Math.min(longEdge / Math.max(W, H), 4);
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(H - 1, Math.floor(y / k)) + win.y0;
    for (let x = 0; x < w; x++) {
      const p = sy * width + Math.min(W - 1, Math.floor(x / k)) + win.x0;
      out[y * w + x] = ref[p] && drawn[p] ? 1 : ref[p] ? 2 : drawn[p] ? 3 : 0;
    }
  }
  if (baselineRow !== null && baselineRow >= win.y0 && baselineRow < win.y1) {
    const y = Math.min(h - 1, Math.round((baselineRow - win.y0) * k));
    for (let x = 0; x < w; x++) if (!out[y * w + x]) out[y * w + x] = 4;
  }
  return { png: await encodePalettePNG(w, h, out, PALETTE), width: w, height: h };
}
