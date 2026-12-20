// Writes evals/images/inline-h.png and inline-h-wide.png: a sans H whose strokes each carry an
// inline, a channel of paper down the middle of the stroke that stops short of its ends, the bar's
// channel meeting the stems' (issue #461, slice 3), for the eval cases that rebuild it with the
// inline treatment. The first's channel is a sixth of its stem; the wide one's is a third (issue
// #537). Black on white, one sample per pixel; the end walls are as thick as the side walls.
// Run it after changing the shape, then update the case's sha256 (it prints it).
//
//   node scripts/make-inline-h.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { encodePalettePNG } from '../src/reference/png.js';

const INLINE_H = {
  width: 300, height: 360,
  // pixel boxes [x0, y0, x1, y1], y down
  ink: [[40, 30, 100, 330], [200, 30, 260, 330], [100, 160, 200, 205]],
  channel: [[65, 55, 75, 305], [225, 55, 235, 305], [75, 177.5, 225, 187.5]],
};
const WIDE_H = {
  width: 300, height: 360,
  ink: [[40, 30, 100, 330], [200, 30, 260, 330], [100, 150, 200, 210]],
  channel: [[60, 50, 80, 310], [220, 50, 240, 310], [80, 170, 220, 190]],
};

const inBox = (/** @type {number[]} */ b, /** @type {number} */ x, /** @type {number} */ y) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3];
for (const [name, { width, height, ink, channel }] of Object.entries({ 'inline-h': INLINE_H, 'inline-h-wide': WIDE_H })) {
  const idx = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const px = x + 0.5, py = y + 0.5;
    idx[y * width + x] = ink.some((b) => inBox(b, px, py)) && !channel.some((b) => inBox(b, px, py)) ? 1 : 0;
  }
  const png = await encodePalettePNG(width, height, idx, [[255, 255, 255], [0, 0, 0]]);
  writeFileSync(new URL(`../evals/images/${name}.png`, import.meta.url), png);
  console.log(`evals/images/${name}.png: ${width}×${height}, sha256:${createHash('sha256').update(png).digest('hex')}`);
}
