// Writes evals/images/lined-c.png: a C drawn as six even arcs that follow its form, for the eval case
// that rebuilds a letter from its lines with live flow lines (issue #549). Drawn from plain geometry,
// not by fill with lines, so the case compares the treatment with lines it did not make. Black on
// white, one sample per pixel, as make-hatched-h.mjs. Run it after changing the shape, then update the
// case's sha256 (it prints it).
//
//   node scripts/make-lined-c.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { linedC } from '../test/fixtures/referenceShapes.js';
import { encodePalettePNG } from '../src/reference/png.js';

const { width, height, mask } = linedC();
const png = await encodePalettePNG(width, height, mask, [[255, 255, 255], [0, 0, 0]]);
writeFileSync(new URL('../evals/images/lined-c.png', import.meta.url), png);
console.log(`evals/images/lined-c.png: ${width}×${height}, sha256:${createHash('sha256').update(png).digest('hex')}`);
