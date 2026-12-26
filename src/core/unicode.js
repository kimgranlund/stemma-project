// Unicode helpers for creating glyphs: a character's glyph name, category and case.
//
// Names follow the Adobe Glyph List for New Fonts (AGLFN) for ASCII and the
// Latin-1 Supplement, the names UFO and Glyphs files use for these characters;
// any other character gets uniXXXX (or uXXXXX above the BMP), though a glyph made as
// "quoteright" is given its code point (glyphNames.js). Letters A-Z and
// a-z are their own names.

import { CODE_POINTS } from './glyphNames.js';
/** @import { Font } from './types.js' */

/** @type {Record<number, string>} */
const AGL = {
  0x20: 'space', 0x21: 'exclam', 0x22: 'quotedbl', 0x23: 'numbersign', 0x24: 'dollar', 0x25: 'percent', 0x26: 'ampersand',
  0x27: 'quotesingle', 0x28: 'parenleft', 0x29: 'parenright', 0x2a: 'asterisk', 0x2b: 'plus', 0x2c: 'comma', 0x2d: 'hyphen',
  0x2e: 'period', 0x2f: 'slash', 0x30: 'zero', 0x31: 'one', 0x32: 'two', 0x33: 'three', 0x34: 'four', 0x35: 'five', 0x36: 'six',
  0x37: 'seven', 0x38: 'eight', 0x39: 'nine', 0x3a: 'colon', 0x3b: 'semicolon', 0x3c: 'less', 0x3d: 'equal', 0x3e: 'greater',
  0x3f: 'question', 0x40: 'at', 0x5b: 'bracketleft', 0x5c: 'backslash', 0x5d: 'bracketright', 0x5e: 'asciicircum',
  0x5f: 'underscore', 0x60: 'grave', 0x7b: 'braceleft', 0x7c: 'bar', 0x7d: 'braceright', 0x7e: 'asciitilde',
  0xa1: 'exclamdown', 0xa2: 'cent', 0xa3: 'sterling', 0xa4: 'currency', 0xa5: 'yen', 0xa6: 'brokenbar', 0xa7: 'section',
  0xa8: 'dieresis', 0xa9: 'copyright', 0xaa: 'ordfeminine', 0xab: 'guillemotleft', 0xac: 'logicalnot', 0xae: 'registered',
  0xaf: 'macron', 0xb0: 'degree', 0xb1: 'plusminus', 0xb4: 'acute', 0xb5: 'mu', 0xb6: 'paragraph', 0xb7: 'periodcentered',
  0xb8: 'cedilla', 0xba: 'ordmasculine', 0xbb: 'guillemotright', 0xbc: 'onequarter', 0xbd: 'onehalf', 0xbe: 'threequarters',
  0xbf: 'questiondown', 0xc0: 'Agrave', 0xc1: 'Aacute', 0xc2: 'Acircumflex', 0xc3: 'Atilde', 0xc4: 'Adieresis', 0xc5: 'Aring',
  0xc6: 'AE', 0xc7: 'Ccedilla', 0xc8: 'Egrave', 0xc9: 'Eacute', 0xca: 'Ecircumflex', 0xcb: 'Edieresis', 0xcc: 'Igrave',
  0xcd: 'Iacute', 0xce: 'Icircumflex', 0xcf: 'Idieresis', 0xd0: 'Eth', 0xd1: 'Ntilde', 0xd2: 'Ograve', 0xd3: 'Oacute',
  0xd4: 'Ocircumflex', 0xd5: 'Otilde', 0xd6: 'Odieresis', 0xd7: 'multiply', 0xd8: 'Oslash', 0xd9: 'Ugrave', 0xda: 'Uacute',
  0xdb: 'Ucircumflex', 0xdc: 'Udieresis', 0xdd: 'Yacute', 0xde: 'Thorn', 0xdf: 'germandbls', 0xe0: 'agrave', 0xe1: 'aacute',
  0xe2: 'acircumflex', 0xe3: 'atilde', 0xe4: 'adieresis', 0xe5: 'aring', 0xe6: 'ae', 0xe7: 'ccedilla', 0xe8: 'egrave',
  0xe9: 'eacute', 0xea: 'ecircumflex', 0xeb: 'edieresis', 0xec: 'igrave', 0xed: 'iacute', 0xee: 'icircumflex', 0xef: 'idieresis',
  0xf0: 'eth', 0xf1: 'ntilde', 0xf2: 'ograve', 0xf3: 'oacute', 0xf4: 'ocircumflex', 0xf5: 'otilde', 0xf6: 'odieresis',
  0xf7: 'divide', 0xf8: 'oslash', 0xf9: 'ugrave', 0xfa: 'uacute', 0xfb: 'ucircumflex', 0xfc: 'udieresis', 0xfd: 'yacute',
  0xfe: 'thorn', 0xff: 'ydieresis',
};

/**
 * The glyph name for a code point.
 * @param {number} cp
 * @returns {string}
 */
export function glyphNameFor(cp) {
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return String.fromCodePoint(cp);
  if (AGL[cp]) return AGL[cp];
  return codePointName(cp);
}

/** The AGL name a code point makes on its own (AGL specification, section 2): uniXXXX in the BMP, u plus five or six
 * hex digits past it. @param {number} cp @returns {string} */
export function codePointName(cp) {
  const hex = cp.toString(16).toUpperCase();
  return cp > 0xffff ? `u${hex.padStart(5, '0')}` : `uni${hex.padStart(4, '0')}`;
}

/** The code point a name stands for, when the name says it (K, zero, quoteright, uni004B, u1F600); else null.
 * @param {string} name
 * @returns {number | null}
 */
export function codePointForName(name) {
  if (/^[A-Za-z]$/.test(name)) return name.codePointAt(0) ?? null;
  for (const [cp, n] of Object.entries(AGL)) if (n === name) return Number(cp);
  const known = CODE_POINTS.get(name);
  if (known !== undefined) return known;
  let m = /^uni([0-9A-F]{4})$/.exec(name);
  if (m) return parseInt(m[1], 16);
  m = /^u([0-9A-F]{4,6})$/.exec(name);
  if (m) return parseInt(m[1], 16);
  return null;
}

/** Parse a unicode argument: 75, '004B', 'U+004B', '0x4B'. Returns a number or null.
 * @param {unknown} v
 * @returns {number | null}
 */
export function parseCodePoint(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= 0x10ffff ? v : null;
  const m = /^(?:U\+|u\+|0x)?([0-9A-Fa-f]{1,6})$/.exec(String(v).trim());
  if (!m) return null;
  const cp = parseInt(m[1], 16);
  return cp <= 0x10ffff ? cp : null;
}

/** Category and case from the first code point, as Glyphs groups them.
 * @param {number[] | null | undefined} unicodes
 * @returns {{ category?: string, case?: 'upper' | 'lower' }}
 */
export function guessCategory(unicodes) {
  const ch = unicodes?.length ? String.fromCodePoint(unicodes[0]) : '';
  if (/\p{Lu}/u.test(ch)) return { category: 'Letter', case: 'upper' };
  if (/\p{Ll}/u.test(ch)) return { category: 'Letter', case: 'lower' };
  if (/\p{L}/u.test(ch)) return { category: 'Letter' };
  if (/\p{M}/u.test(ch)) return { category: 'Mark' };
  if (/\p{N}/u.test(ch)) return { category: 'Number' };
  if (/\p{P}/u.test(ch)) return { category: 'Punctuation' };
  if (/\p{S}/u.test(ch)) return { category: 'Symbol' };
  if (/\p{Zs}/u.test(ch)) return { category: 'Separator' };
  return {};
}

/** A glyph name UFO accepts: at least one character, no control characters, no /; and not a
 * name every JavaScript object already has (`__proto__`, `constructor`, `toString`): a table keyed by glyph name
 * would seem to hold it, and an edit could lose the glyph without a word.
 * @param {unknown} name
 * @returns {string | null}
 */
export function glyphNameProblem(name) {
  if (typeof name !== 'string' || name.length === 0) return 'a glyph name needs at least one character';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'a glyph name cannot contain control characters';
  if (name.includes('/')) return 'a glyph name cannot contain / (Stemma addresses use it: K/Bold/p1/n4)';
  if (name in Object.prototype) return `a glyph name cannot be ${name} (it is reserved in JavaScript objects)`;
  return null;
}

/** @param {string} message @returns {never} */
const fail = (message) => { throw new Error(message); };

/**
 * The characters of a set spec ("A-Z", "a-z0-9", "ÅÄÖ"; a "-" between two characters is a
 * range, anywhere else it is the hyphen; spaces only separate) as code points, in order,
 * each once, after NFC, so a decomposed é is the one character é.
 * @param {unknown} spec
 * @returns {number[]}
 */
function parseCharSet(spec) {
  const ch = [...String(spec).normalize('NFC')];
  /** @param {string} c */
  const cpOf = (c) => /** @type {number} */ (c.codePointAt(0));
  /** @type {number[]} */
  const out = [];
  for (let i = 0; i < ch.length; i++) {
    if (/\s/.test(ch[i])) continue;
    if (ch[i] !== '-' && ch[i + 1] === '-' && i + 2 < ch.length && ch[i + 2] !== '-' && !/\s/.test(ch[i + 2])) {
      const a = cpOf(ch[i]), b = cpOf(ch[i + 2]);
      if (b < a) fail(`${ch[i]}-${ch[i + 2]} runs backwards; write ${ch[i + 2]}-${ch[i]}`);
      if (b - a > 1000) fail(`${ch[i]}-${ch[i + 2]} is ${b - a + 1} characters; give at most 1001 at a time`);
      for (let c = a; c <= b; c++) out.push(c);
      i += 2;
    } else out.push(cpOf(ch[i]));
  }
  const lone = out.find((c) => c >= 0xd800 && c <= 0xdfff);
  if (lone !== undefined) fail(`U+${lone.toString(16).toUpperCase()} is half of a surrogate pair, not a character`);
  if (!out.length) fail('give characters, such as "A-Z"');
  return [...new Set(out)];
}

/**
 * What creating a set would do, before anything is written: missing (to create), existing
 * (a glyph holds the code point, under this name or another such as A-cy, and is kept as it
 * is) and conflicts (a glyph of the name it would get holds other code points or none).
 * @param {Font} font
 * @param {string} spec
 */
export function planGlyphSet(font, spec) {
  /** @param {number} cp */
  const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  /** @type {Map<number, string>} */
  const holder = new Map();
  for (const g of Object.values(font.glyphs)) for (const cp of g.unicodes ?? []) if (!holder.has(cp)) holder.set(cp, g.name);
  /** @type {{ name: string, cp: number }[]} */
  const missing = [];
  /** @type {{ name: string, cp: number }[]} */
  const existing = [];
  /** @type {{ name: string, cp: number, message: string }[]} */
  const conflicts = [];
  for (const cp of parseCharSet(spec)) {
    const name = glyphNameFor(cp);
    const g = Object.hasOwn(font.glyphs, name) ? font.glyphs[name] : undefined;
    const held = holder.get(cp);
    if (held !== undefined) existing.push({ name: held, cp });
    else if (g) conflicts.push({ name, cp, message: `${name} exists with ${(g.unicodes ?? []).map(hex).join(', ') || 'no code point'}, not ${hex(cp)}` });
    else missing.push({ name, cp });
  }
  return { missing, existing, conflicts };
}
