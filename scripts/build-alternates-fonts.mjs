// Writes the contextual-alternates fixture fonts (test/support/alternates.js) to a folder,
// for scripts/make-alternates-fixture.py to shape with HarfBuzz.
//   node scripts/build-alternates-fonts.mjs <folder>
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildAlternatesFonts } from '../test/support/alternates.js';

const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/build-alternates-fonts.mjs <folder>');
mkdirSync(dir, { recursive: true });
const built = await buildAlternatesFonts();
for (const [key, b] of Object.entries(built)) for (const format of ['otf', 'ttf']) writeFileSync(join(dir, `${key}.${format}`), b[format]);
