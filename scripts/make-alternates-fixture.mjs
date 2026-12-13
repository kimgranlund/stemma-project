// Regenerates test/fixtures/alternates/expected.json: what HarfBuzz makes of the
// contextual-alternates fixture fonts (test/support/alternates.js), as Stemma exports them.
// test/alternates.test.js shapes the same fonts live and requires these results, and holds the
// editor's own evaluator (src/core/alternates.js) to the live shaper.
//
// For each font (class and repeat mode, OTF and TTF) and each text, with calt and kern turned on
// and off independently: the glyph names, clusters and x advances HarfBuzz returns, and the glyph
// order HarfBuzz reads. harfbuzzjs is a dev dependency (test/support/harfbuzz.js); no Python.
// Review the diff before committing: a changed case is a changed shaping result.
//   node scripts/make-alternates-fixture.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { buildAlternatesFonts, TEXTS } from '../test/support/alternates.js';
import { shaper, HARFBUZZ_VERSION, HARFBUZZJS_VERSION } from '../test/support/harfbuzz.js';

const built = await buildAlternatesFonts();
const out = { harfbuzz: HARFBUZZ_VERSION, harfbuzzjs: HARFBUZZJS_VERSION, fonts: {} };
for (const key of Object.keys(built).sort()) {
  for (const format of ['otf', 'ttf']) {
    const f = shaper(built[key][format]);
    const cases = {};
    for (const text of TEXTS) {
      cases[text] = {};
      for (const calt of [1, 0]) for (const kern of [1, 0]) {
        cases[text][`calt=${calt} kern=${kern}`] = f.shape(text, { calt: !!calt, kern: !!kern }).map(({ glyph, cluster, xAdvance }) => ({ glyph, cluster, xAdvance }));
      }
    }
    out.fonts[`${key}.${format}`] = { glyphOrder: f.glyphOrder, cases };
  }
}
const dir = new URL('../test/fixtures/alternates/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('expected.json', dir), JSON.stringify(out, null, 1) + '\n');
console.log('wrote test/fixtures/alternates/expected.json');
