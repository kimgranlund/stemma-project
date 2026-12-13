// Shapes a base and combining marks with HarfBuzz (harfbuzzjs, test/support/harfbuzz.js) and
// prints where each mark lands relative to the base, to check the mark and mkmk features the
// static and variable writers build from anchors (issue #82) with an independent shaper.
//   node scripts/check-marks.mjs FONT [TEXT ...]        default text: U+0055 U+0308 U+0301
//   node scripts/check-marks.mjs FONT --no-mkmk         the same with mkmk turned off
//   node scripts/check-marks.mjs FONT --var wght=700    a variable font at a location (user units)
// Prints, per text, each glyph's name, origin relative to the first glyph's and advance.
import { readFileSync } from 'node:fs';
import { shaper } from '../test/support/harfbuzz.js';

const [path, ...args] = process.argv.slice(2);
if (!path) throw new Error('usage: node scripts/check-marks.mjs FONT [TEXT ...] [--no-mkmk] [--var tag=value]');
const variations = {};
const texts = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--var') { const [tag, v] = args[++i].split('='); variations[tag] = Number(v); }
  else if (!args[i].startsWith('--')) texts.push(args[i]);
}
const font = shaper(readFileSync(path), Object.keys(variations).length ? variations : null);
const features = args.includes('--no-mkmk') ? { mkmk: false } : {};
for (const text of texts.length ? texts : ['Ǘ']) {
  let pen = 0;
  const placed = font.shape(text, features).map((g) => { const at = [g.glyph, pen + g.xOffset, g.yOffset, g.xAdvance]; pen += g.xAdvance; return at; });
  const [, bx, by] = placed[0];
  const codes = [...text].map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`).join(' ');
  console.log(codes, '->', placed.map(([n, x, y, adv]) => `${n} (${x - bx},${y - by}) adv ${adv}`).join('  '));
}
