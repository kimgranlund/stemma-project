// Compares the table of glyph names (src/core/glyphNames.js) with the two lists it was read from. Run by hand, with the
// lists downloaded; the unit test holds the digest this prints (test/glyphs.test.js).
//
//   curl -LO https://raw.githubusercontent.com/adobe-type-tools/agl-aglfn/master/aglfn.txt
//   curl -LO https://raw.githubusercontent.com/schriftgestalt/GlyphsInfo/master/GlyphData.xml
//   node scripts/glyph-names-check.mjs aglfn.txt GlyphData.xml
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CODE_POINTS } from '../src/core/glyphNames.js';

const [adobeFile, glyphsFile] = process.argv.slice(2);
if (!adobeFile || !glyphsFile) {
  console.error('Usage: node scripts/glyph-names-check.mjs aglfn.txt GlyphData.xml');
  process.exit(2);
}

/** @type {Map<string, number>} */
const adobe = new Map(readFileSync(adobeFile, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => {
  const [hex, name] = l.split(';');
  return [name, parseInt(hex, 16)];
}));
const attr = (/** @type {string} */ tag, /** @type {string} */ name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '';
/** @type {Map<string, number>} */
const glyphs = new Map([...readFileSync(glyphsFile, 'utf8').matchAll(/<glyph ([^>]*)>/g)].map((m) => [attr(m[1], 'name'), parseInt(attr(m[1], 'unicode'), 16)]));

const wrong = [];
for (const [name, cp] of CODE_POINTS) {
  const said = [adobe.get(name), glyphs.get(name)].filter(Boolean);
  if (!said.length || said.some((x) => x !== cp)) wrong.push(`${name}: ${cp.toString(16)} here, ${said.map((x) => Number(x).toString(16)).join(' and ') || 'nothing'} in the lists`);
}
const lines = [...CODE_POINTS.keys()].map((name) => `${name} ${adobe.get(name) || glyphs.get(name)}`).sort();
console.log(`${CODE_POINTS.size} names; digest of what the lists say: ${createHash('sha256').update(lines.join('\n')).digest('hex')}`);
if (wrong.length) { console.error(wrong.join('\n')); process.exitCode = 1; }
