// Writes the feature-compiler fixture (test/support/features.js) to a folder for
// scripts/make-features-fixture.py: Stemma's OTF and TTF of each font, its UFO sources under
// <family>/src (with features.fea and the shared include), and the shaping cases as cases.json.
//   node scripts/build-feature-fonts.mjs <folder>
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { buildFeatureFonts, CASES } from '../test/support/features.js';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/build-feature-fonts.mjs <folder>');
mkdirSync(dir, { recursive: true });
const built = await buildFeatureFonts();
const ufos = {};
for (const [family, b] of Object.entries(built)) {
  for (const format of ['otf', 'ttf']) writeFileSync(join(dir, `${family}.${format}`), b[format]);
  for (const [path, data] of b.tree) {
    const out = join(dir, family, path);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, data);
  }
  ufos[family] = join(family, b.ufoDir);
}
writeFileSync(join(dir, 'cases.json'), JSON.stringify({ cases: CASES, ufos }));
