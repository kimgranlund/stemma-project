// Calibration: how a reference image's pixels map to font units. The map is the layer's
// background image placement (src/core/backgroundImage.js): its lower left corner (x, y) and its
// height in font units, with the width following from the image's proportions. So calibrating
// means choosing a placement, and the placement is the transform everything else reads.

/** @import { Ink, PixelBox } from './bitmap.js' */
/** @typedef {{ x: number, y: number, height: number }} Placement */
/** @import { Vec } from '../core/types.js' */

/**
 * The pixel-to-unit transform of a placement, for an image of width × height pixels.
 * @param {Placement} place @param {{ width: number, height: number }} img
 */
export function transformOf(place, img) {
  const s = place.height / img.height;
  return {
    /** font units per pixel */
    scale: s,
    /** @param {Vec} p pixel coordinates, y down */
    toUnits: (p) => ({ x: place.x + p.x * s, y: place.y + (img.height - p.y) * s }),
    /** @param {Vec} u font units, y up */
    toPixels: (u) => ({ x: (u.x - place.x) / s, y: img.height - (u.y - place.y) / s }),
    /** A box in font units [x0, y0, x1, y1] as a pixel box, clamped to the image. @param {number[]} b */
    boxToPixels(b) {
      const [ux0, uy0, ux1, uy1] = b;
      const x0 = Math.floor((Math.min(ux0, ux1) - place.x) / s), x1 = Math.ceil((Math.max(ux0, ux1) - place.x) / s);
      const y0 = Math.floor(img.height - (Math.max(uy0, uy1) - place.y) / s), y1 = Math.ceil(img.height - (Math.min(uy0, uy1) - place.y) / s);
      return { x0: Math.max(0, x0), y0: Math.max(0, y0), x1: Math.min(img.width, x1), y1: Math.min(img.height, y1) };
    },
    /** A pixel box as [x0, y0, x1, y1] in font units, rounded. @param {PixelBox} b */
    boxToUnits(b) {
      return [Math.round(place.x + b.x0 * s), Math.round(place.y + (img.height - b.y1) * s), Math.round(place.x + b.x1 * s), Math.round(place.y + (img.height - b.y0) * s)];
    },
  };
}

/**
 * Ink per row of a box: the profile the baseline, the top and an x-height candidate are read from.
 * @param {Uint8Array} mask @param {number} width @param {PixelBox} box
 */
function rowProfile(mask, width, box) {
  const rows = new Float64Array(box.y1 - box.y0);
  for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) rows[y - box.y0] += mask[y * width + x];
  return rows;
}

/**
 * Lines read from the ink in a box, in pixel rows (y down): top (the highest ink), bottom (the lowest
 * ink; the baseline for flat-bottomed letters, below it by the overshoot for round ones), and
 * shoulder, the row in the upper part where the ink per row grows most: the x-height in a line of
 * lowercase, null when no step stands out.
 * @param {Uint8Array} mask @param {number} width @param {PixelBox} inkBox the ink's own bounds
 */
export function detectLines(mask, width, inkBox) {
  const rows = rowProfile(mask, width, inkBox);
  const h = rows.length;
  const k = Math.max(1, Math.round(h / 60));
  const smooth = rows.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - k); j <= Math.min(h - 1, i + k); j++) { s += rows[j]; n++; } return s / n; });
  const mean = smooth.reduce((a, b) => a + b, 0) / h;
  let shoulder = null, best = 0;
  for (let i = Math.round(h * 0.15); i < Math.round(h * 0.7); i++) {
    const step = smooth[Math.min(h - 1, i + k)] - smooth[Math.max(0, i - k)];
    if (step > best) { best = step; shoulder = i; }
  }
  return { top: inkBox.y0, bottom: inkBox.y1, shoulder: best > mean * 0.6 && shoulder !== null ? inkBox.y0 + shoulder : null };
}

/**
 * The placement that puts a pixel row on the baseline and another on a height in font units, with
 * the ink's left edge at left.
 * @param {{ width: number, height: number }} img
 * @param {{ baseline: number, top: number, topUnits: number, inkLeft: number, left: number }} c
 *   baseline and top are pixel rows (y down, row edges), topUnits the font height top stands for, inkLeft a pixel column
 * @returns {Placement & { scale: number }}
 */
export function placementFor(img, { baseline, top, topUnits, inkLeft, left }) {
  if (!(baseline > top)) throw new Error(`the baseline row (${baseline}) must be below the top row (${top}); rows count down from the top of the image`);
  if (!(topUnits > 0)) throw new Error(`the height the top stands for must be above the baseline, not ${topUnits}`);
  const s = topUnits / (baseline - top);
  return { x: round2(left - inkLeft * s), y: round2(-(img.height - baseline) * s), height: round2(img.height * s), scale: s };
}

const round2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;
