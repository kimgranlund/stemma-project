// Writes evals/images/hatched-zero.png: a 0 with contrast drawn as horizontal hairlines filling its
// shape (a line-fill, issue #299), for the eval case that traces a line-fill as its silhouette.
// Drawn from the shapes of test/fixtures/specimenPage.js, black on white, one sample per pixel.
// Run it after changing the shape, then update the case's sha256 (it prints it).
//
//   node scripts/make-hatched-zero.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { zero, hatched } from '../test/fixtures/specimenPage.js';
import { encodePalettePNG } from '../src/reference/png.js';

const HATCHED_ZERO = { width: 300, height: 360, shape: hatched(zero(150, 180, 300, 0.17, 0.06), 7, 3) };

const { width, height, shape } = HATCHED_ZERO;
const idx = new Uint8Array(width * height);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) idx[y * width + x] = shape.inside(x + 0.5, y + 0.5) ? 1 : 0;
const png = await encodePalettePNG(width, height, idx, [[255, 255, 255], [0, 0, 0]]);
writeFileSync(new URL('../evals/images/hatched-zero.png', import.meta.url), png);
console.log(`evals/images/hatched-zero.png: ${width}×${height}, sha256:${createHash('sha256').update(png).digest('hex')}`);
