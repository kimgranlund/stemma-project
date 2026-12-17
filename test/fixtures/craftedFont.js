// A crafted compiled font of any size, for the import tests (test/fontImport.test.js) and the open bench
// (scripts/bench-open-font.mjs): the sample font's Bold .otf with its glyphs replaced by `count` glyphs
// of distinct names (uni4E00, uni4E01, ..., or names(k)), each of `contours` closed contours that
// alternate a curve and a line, `segments` segments each, so a glyph draws contours * (segments * 2 + 1)
// points, its start points counted. With fractional: true, each glyph's first curve starts with a
// fixed-point (16.16) number 0.1 past a whole one, stored as 0.100006103515625, past the six decimals a
// .glif keeps, so the import meets coordinates that are not whole numbers, as real charstrings can hold.
import { compileFonts } from '../../src/export/compile.js';
import { readSfnt, writeSfnt } from '../../src/export/sfnt.js';
import { readCff, writeCff } from '../../src/export/cff.js';
import { createSampleFont } from '../../src/data/sampleFont.js';

const OPS = { rlineto: [5], endchar: [14], rmoveto: [21], rrcurveto: [8] };

/** Type 2 tokens -> bytes: integers in their shortest form, { fixed } as a 16.16 number, and operator names. */
function asm(tokens) {
  const out = [];
  for (const t of tokens) {
    if (typeof t === 'string') out.push(...OPS[t]);
    else if (typeof t === 'object') { const v = Math.round(t.fixed * 65536) | 0; out.push(255, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); }
    else if (t >= -107 && t <= 107) out.push(t + 139);
    else if (t >= 108 && t <= 1131) out.push(((t - 108) >> 8) + 247, (t - 108) & 255);
    else if (t >= -1131 && t <= -108) out.push(((-t - 108) >> 8) + 251, (-t - 108) & 255);
    else out.push(28, (t >> 8) & 255, t & 255);
  }
  return Uint8Array.from(out);
}

/** One glyph's charstring, from a seed (a linear congruential sequence, so a font is the same every time). */
function glyph(seed, contours, segments, fractional) {
  const t = [];
  let r = (seed * 2654435761) >>> 0;
  const rnd = (m) => { r = (r * 1103515245 + 12345) >>> 0; return (r >>> 8) % m; };
  for (let c = 0; c < contours; c++) {
    t.push(rnd(400) + 50, rnd(400) + 50, 'rmoveto');
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * 2 * Math.PI, d = 60;
      if (s % 2) t.push(Math.round(Math.cos(a) * d) + rnd(7) - 3, Math.round(Math.sin(a) * d) + rnd(7) - 3, 'rlineto');
      else {
        const dx1 = Math.round(Math.cos(a) * 20) + 1;
        t.push(fractional && s === 0 && c === 0 ? { fixed: dx1 + 0.1 } : dx1, Math.round(Math.sin(a) * 20), Math.round(Math.cos(a) * 20) + rnd(5), Math.round(Math.sin(a) * 20) + 2, Math.round(Math.cos(a) * 20), Math.round(Math.sin(a) * 20) - rnd(3), 'rrcurveto');
      }
    }
  }
  t.push('endchar');
  return asm(t);
}

let base = null;

/**
 * The font's bytes. It draws (count - 1) * contours * (segments * 2 + 1) points: the first glyph is the
 * sample's .notdef.
 * names(k): the name of glyph k (1 to count - 1), as bytes or text; by default uni4E00 on.
 * A name-keyed CFF font cannot name that many glyphs: a SID takes 0 to 64,999 (Adobe TN #5176, section 10, read 17 December 2026) and the String INDEX count is a uint16. Past that the SIDs and the
 * count wrap and the font reads back with glyphs named '', '.1' ... , so this throws unless the caller passes `wrapNames: true` (a test that only counts glyphs, not names).
 * @param {{ count: number, contours?: number, segments?: number, fractional?: boolean, names?: (k: number) => string | Uint8Array, wrapNames?: boolean }} opts
 * @returns {Promise<Uint8Array>}
 */
export async function craftedFont({ count, contours = 5, segments = 10, fractional = false, names = (k) => `uni${(0x4E00 + k - 1).toString(16).toUpperCase()}`, wrapNames = false }) {
  base ??= (await compileFonts(createSampleFont(), { format: 'otf' })).fonts.find((f) => f.fileName.endsWith('-Bold.otf')).bytes;
  const t = Object.fromEntries(readSfnt(base).tables);
  const cff = readCff(t['CFF ']);
  const n0 = cff.strings.length;
  if (!wrapNames && (391 + n0 + count - 2 > 64999 || n0 + count - 1 > 65535)) throw new Error(`craftedFont: ${count} glyphs need SIDs up to ${391 + n0 + count - 2} and ${n0 + count - 1} strings; a CFF font holds SIDs to 64,999 and 65,535 strings (pass wrapNames: true to count glyphs only)`);
  cff.charStrings = [cff.charStrings[0], ...Array.from({ length: count - 1 }, (_, k) => glyph(k + 1, contours, segments, fractional))];
  const bytesOf = (/** @type {string | Uint8Array} */ n) => (typeof n === 'string' ? new TextEncoder().encode(n) : n);
  cff.strings = [...cff.strings, ...Array.from({ length: count - 1 }, (_, k) => bytesOf(names(k + 1)))];
  const charset = new Uint8Array(1 + (count - 1) * 2);
  for (let k = 0; k < count - 1; k++) { const s = 391 + n0 + k; charset[1 + k * 2] = s >> 8; charset[2 + k * 2] = s & 255; }
  cff.charset = charset;
  t['CFF '] = writeCff(cff);
  const maxp = t.maxp.slice();
  maxp[4] = count >> 8; maxp[5] = count & 255;
  t.maxp = maxp;
  const nhm = (t.hhea[34] << 8) | t.hhea[35];
  const hmtx = new Uint8Array(nhm * 4 + (count - nhm) * 2);
  hmtx.set(t.hmtx.subarray(0, nhm * 4));
  t.hmtx = hmtx;
  return writeSfnt(t, 'OTTO');
}
