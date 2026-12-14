// Writes evals/images/specimen-page.png: the synthetic specimen page of test/fixtures/specimenPage.js
// as a palette PNG, for the read-specimen eval cases (docs/design/specimen-ingestion.md). Run it after
// changing the fixture, then update the cases' sha256 (it prints it).
//
//   node scripts/make-specimen-page.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { specimenPage } from '../test/fixtures/specimenPage.js';
import { encodePalettePNG } from '../src/reference/png.js';

const { width, height, rgba } = specimenPage();
/** @type {Map<string, number>} */
const colours = new Map();
const idx = new Uint8Array(width * height);
for (let p = 0; p < width * height; p++) {
  const key = `${rgba[p * 4]},${rgba[p * 4 + 1]},${rgba[p * 4 + 2]}`;
  if (!colours.has(key)) colours.set(key, colours.size);
  idx[p] = /** @type {number} */ (colours.get(key));
}
if (colours.size > 256) throw new Error(`the page has ${colours.size} colours; a palette PNG holds 256`);
const png = await encodePalettePNG(width, height, idx, [...colours.keys()].map((k) => k.split(',').map(Number)));
const out = new URL('../evals/images/specimen-page.png', import.meta.url);
writeFileSync(out, png);
console.log(`evals/images/specimen-page.png: ${width}×${height}, ${colours.size} colours, sha256:${createHash('sha256').update(png).digest('hex')}`);
