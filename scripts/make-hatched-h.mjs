// Writes evals/images/hatched-h.png: an H drawn as vertical lines (font angle 90°), 8 px apart and
// 3 px thick, for the eval case that rebuilds a hatched letter from its strokes with a live hatch
// (issue #499). Drawn from the shapes of test/fixtures/specimenPage.js, black on white, one sample
// per pixel, as make-hatched-zero.mjs. Run it after changing the shape, then update the case's
// sha256 (it prints it).
//
//   node scripts/make-hatched-h.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { letterH, hatchedAt } from '../test/fixtures/specimenPage.js';
import { encodePalettePNG } from '../src/reference/png.js';

const HATCHED_H = { width: 320, height: 360, shape: hatchedAt(letterH(43, 30, 300), 90, 8, 3) };

const { width, height, shape } = HATCHED_H;
const idx = new Uint8Array(width * height);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) idx[y * width + x] = shape.inside(x + 0.5, y + 0.5) ? 1 : 0;
const png = await encodePalettePNG(width, height, idx, [[255, 255, 255], [0, 0, 0]]);
writeFileSync(new URL('../evals/images/hatched-h.png', import.meta.url), png);
console.log(`evals/images/hatched-h.png: ${width}×${height}, sha256:${createHash('sha256').update(png).digest('hex')}`);
