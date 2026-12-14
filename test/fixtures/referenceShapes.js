// Shapes for the reference-image tests and evals, in font units (cap height 700), and a
// renderer that draws them into a PNG the way a scan or a logo export looks: anti-aliased by
// 4 × 4 supersampling, dark on light or reversed.
import { pointInPolygon } from '../../src/core/geometry.js';
import { encodePalettePNG } from '../../src/reference/png.js';

/** The lightning-bolt M of issue #270: two stems and a zigzag bolt between them, one contour. */
export const BOLT_M = [[0, 0], [100, 0], [100, 440], [210, 200], [250, 330], [330, 90], [400, 440], [400, 0], [500, 0], [500, 700],
  [400, 700], [320, 380], [270, 520], [220, 380], [100, 700], [0, 700]];

/** A ring: an O of two circles, centre (250, 350), radii 330 and 230 (overshoot not modelled). */
export function ring(cx = 250, cy = 350, outer = 330, inner = 230, n = 180) {
  const circle = (/** @type {number} */ r, /** @type {number} */ dir) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((dir * 2 * Math.PI * i) / n), cy + r * Math.sin((dir * 2 * Math.PI * i) / n)]);
  return [circle(outer, 1), circle(inner, -1)];
}

/**
 * Render contours (font units) into a PNG of width × height pixels, units mapped by
 * px = x * k + ox, py = oy - y * k.
 * @param {number[][][]} contours @param {{ width: number, height: number, k: number, ox: number, oy: number, reversed?: boolean }} o
 */
export async function renderPNG(contours, { width, height, k, ox, oy, reversed = false }) {
  const polys = contours.map((c) => c.map(([x, y]) => ({ x: x * k + ox, y: oy - y * k })));
  const inside = (/** @type {{ x: number, y: number }} */ p) => {
    // Nonzero over every contour: sum the windings by testing each polygon's own orientation.
    let w = 0;
    for (const poly of polys) {
      if (!pointInPolygon(p, poly)) continue;
      let a = 0;
      for (let i = 0; i < poly.length; i++) { const q = poly[i], r = poly[(i + 1) % poly.length]; a += q.x * r.y - r.x * q.y; }
      w += a < 0 ? 1 : -1; // y down flips the sign: a contour counterclockwise in font units has negative area here
    }
    return w !== 0;
  };
  const idx = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let c = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside({ x: x + (sx + 0.5) / 4, y: y + (sy + 0.5) / 4 })) c++;
      const ink = Math.round((c * 255) / 16);
      idx[y * width + x] = reversed ? ink : 255 - ink;
    }
  }
  return encodePalettePNG(width, height, idx, Array.from({ length: 256 }, (_, i) => [i, i, i]));
}
