// Writes evals/images/tight-l.png: a monoline script l whose loop has a narrow eye (14 pixels inside a 20-pixel pen), with
// entry and exit strokes. The eye is as thin, long and centred as an inline's channel, so trace reads one there unless it is
// told asDrawn (#537). For the eval cases that trace it as drawn. Black on white, one sample per pixel.
// Run it after changing the shape, then update the cases' sha256 (it prints it).
//
//   node scripts/make-tight-l.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { encodePalettePNG } from '../src/reference/png.js';

const width = 300, height = 360;
// pixel boxes [x0, y0, x1, y1], y down: the loop, its entry and its exit; then its eye
const INK = [[120, 30, 174, 300], [50, 280, 120, 300], [174, 280, 250, 300]], EYE = [140, 50, 154, 280];
const inBox = (/** @type {number[]} */ b, /** @type {number} */ x, /** @type {number} */ y) => x >= b[0] && x < b[2] && y >= b[1] && y < b[3];
const idx = new Uint8Array(width * height);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) idx[y * width + x] = INK.some((b) => inBox(b, x, y)) && !inBox(EYE, x, y) ? 1 : 0;
const png = await encodePalettePNG(width, height, idx, [[255, 255, 255], [0, 0, 0]]);
writeFileSync(new URL('../evals/images/tight-l.png', import.meta.url), png);
console.log(`evals/images/tight-l.png: ${width}×${height}, sha256:${createHash('sha256').update(png).digest('hex')}`);
