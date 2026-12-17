// The CFF table of a static .otf, written from the cubic outlines the export builds (issue #487).
// Until 17 December 2026 opentype.js wrote it; it overflows the stack near 56,000 glyphs and writes
// string ids past 64,999 before that, so Stemma writes the table itself.
//
//   cffFromGlyphs(glyphs, info) -> { bytes, cid, strings }
//
// Name-keyed while the names fit: byte for byte what opentype.js 2.0.1 writes (its cff.js make,
// sfnt.js fontToTable and Glyph.getMetrics, read in src/vendor/opentype on 17 December 2026; held by
// test/cffWrite.test.js), its odd FontBBox of [0, lowest y, ascender, widest advance] included. Every
// string, a glyph name that is a standard string too, takes a custom string id, as opentype.js gives it.
//
// CID-keyed when they do not: CFF names a glyph by a string id from 391 to 64,999, so a font of more
// than about 64,600 named glyphs cannot be name-keyed (Adobe Technical Note #5176, The Compact Font
// Format Specification, 4 December 2003, section 10). Such a font is written as a complete CIDFont
// (section 18): ROS (Adobe, Identity, 0) first in the Top DICT, CIDCount, one Font DICT in the FDArray
// with its Private DICT, FDSelect format 3 with one range, and a charset of one range that maps glyph
// N to CID N; no Encoding, and no glyph names. Spec read 17 December 2026.

import { writeIndex, dictEntry, encodeCharString, concat } from './cff.js';
import { STANDARD_STRINGS } from './cffStrings.js';

/** @typedef {{ name: string, advance?: number, cubic?: { type: string, pts: { x: number, y: number }[] }[][] }} CffGlyph */
/** @typedef {{ names: Record<number, string | undefined>, psName?: string, upm: number, typoAscender: number }} CffInfo */

/** The highest string id a name may take: 65,000 and above are for implementations (#5176, section 10). */
const SID_MAX = 64999;
const N_STD = STANDARD_STRINGS.length;
/** How many custom strings a name-keyed font holds: SIDs 391 to 64,999. */
const CUSTOM_STRINGS_MAX = SID_MAX - N_STD + 1;

const TOP = { version: 0, FullName: 2, FamilyName: 3, Weight: 4, FontBBox: 5, charset: 15, CharStrings: 17, Private: 18, FontMatrix: 1207, ROS: 1230, CIDCount: 1234, FDArray: 1236, FDSelect: 1237, FontName: 1238 };

/** Text as CFF string bytes: one byte per code unit, as opentype.js writes them (its CHARARRAY). @param {string} s */
const latin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);

/**
 * A real number as opentype.js 2.0.1 encodes it (encode.REAL): its decimal text, trimmed of a run of
 * five or more 9s or 0s, one nibble per character, the leading 0 of 0.x kept.
 * @param {number} v
 */
function realBytes(v) {
  let t = v.toString();
  const m = /\.(\d*?)(?:9{5,20}|0{5,20})\d{0,2}(?:e(.+)|$)/.exec(t);
  if (m) { const k = parseFloat('1e' + ((m[2] ? +m[2] : 0) + m[1].length)); t = (Math.round(v * k) / k).toString(); }
  let s = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    s += c === 'e' ? (t[++i] === '-' ? 'c' : 'b') : c === '.' ? 'a' : c === '-' ? 'e' : c;
  }
  s += s.length & 1 ? 'f' : 'ff';
  const out = [30];
  for (let i = 0; i < s.length; i += 2) out.push(parseInt(s.slice(i, i + 2), 16));
  return out;
}

/** The family, style and PostScript names opentype.js would give the font, from the export's name table. @param {CffInfo} info */
function fontNames(info) {
  const family = info.names[1] || ' ', style = info.names[2] || ' ';
  return { version: info.names[5] || 'Version 0.1', fullName: `${family} ${style}`, family, style, psName: info.psName || (family + style).replace(/\s/g, '') };
}

/**
 * The string list, as opentype.js builds it: each string is looked up among the strings already added
 * and added when new, so the Top DICT's come first, then the glyph names in glyph order.
 */
function stringTable() {
  /** @type {string[]} */
  const list = [];
  const at = new Map();
  /** @param {string} s */
  const sid = (s) => {
    let i = at.get(s);
    if (i == null) { i = list.length; list.push(s); at.set(s, i); }
    return N_STD + i;
  };
  return { list, sid };
}

/**
 * The FontBBox opentype.js writes: [0, the lowest y of any point, the ascender, the widest advance],
 * over every glyph but .notdef, an empty glyph counting as y 0. Loops, not Math.min.apply, which
 * overflows the stack at 65,535 glyphs.
 * @param {CffGlyph[]} glyphs @param {CffInfo} info
 */
function fontBBox(glyphs, info) {
  let yMin = Infinity, wMax = -Infinity, any = false;
  for (const g of glyphs) {
    if (g.name === '.notdef') continue;
    any = true;
    let low = Infinity;
    for (const c of g.cubic ?? []) for (const s of c) for (let i = s === c[0] ? 0 : 1; i < s.pts.length; i++) if (s.pts[i].y < low) low = s.pts[i].y;
    if (low === Infinity) low = 0;
    if (low < yMin) yMin = low;
    if ((g.advance ?? 0) > wMax) wMax = g.advance ?? 0;
  }
  // A font of .notdef alone: opentype.js would write Infinity here; Stemma writes zeros.
  return any ? [0, yMin, info.typoAscender, wMax] : [0, 0, info.typoAscender, 0];
}

/**
 * One glyph's Type 2 charstring: the width, then rmoveto, rlineto and rrcurveto by rounded deltas,
 * then endchar, as opentype.js writes it (no hints, no subroutines).
 * @param {CffGlyph} g
 */
function charString(g) {
  /** @type {(number | { op: number })[]} */
  const t = [g.advance ?? 0];
  let x = 0, y = 0;
  for (const c of g.cubic ?? []) {
    if (!c.length) continue;
    const p0 = c[0].pts[0];
    t.push(Math.round(p0.x - x), Math.round(p0.y - y), { op: 21 });
    x = Math.round(p0.x); y = Math.round(p0.y);
    for (const s of c) {
      if (s.type === 'line') {
        const p = s.pts[1];
        t.push(Math.round(p.x - x), Math.round(p.y - y), { op: 5 });
        x = Math.round(p.x); y = Math.round(p.y);
      } else {
        const [, a, b, p] = s.pts;
        t.push(Math.round(a.x - x), Math.round(a.y - y), Math.round(b.x - a.x), Math.round(b.y - a.y), Math.round(p.x - b.x), Math.round(p.y - b.y), { op: 8 });
        x = Math.round(p.x); y = Math.round(p.y);
      }
    }
  }
  t.push({ op: 14 });
  return encodeCharString(t);
}

/** @param {CffGlyph[]} glyphs @param {CffInfo} info */
function nameKeyedStrings(glyphs, info) {
  const n = fontNames(info);
  const st = stringTable();
  const top = { version: st.sid(n.version), fullName: st.sid(n.fullName), family: st.sid(n.family), weight: st.sid(n.style) };
  const charset = new Uint8Array(1 + 2 * (glyphs.length - 1));
  for (let i = 1; i < glyphs.length; i++) {
    const s = st.sid(glyphs[i].name);
    charset[2 * i - 1] = s >> 8; charset[2 * i] = s & 255;
  }
  return { ...st, top, charset, n };
}

/** The FontMatrix entry, written only when the em is not 1,000 units (its default), as opentype.js does. @param {CffInfo} info */
const matrix = (info) => (info.upm === 1000 ? [] : [Uint8Array.from([...[1 / info.upm, 0, 0, 1 / info.upm, 0, 0].flatMap(realBytes), 12, 7])]);

/**
 * Lay a table out: `parts(at)` gives its pieces in file order for offsets `at`; the Top DICT writes
 * offsets in the 5-byte form, so its size is known before they are, and one pass sets them.
 * @param {(at: Record<string, number>) => { head: Uint8Array[], top: Uint8Array, rest: [string, Uint8Array][] }} parts
 */
function layout(parts) {
  const zero = parts({});
  let at = zero.head.reduce((s, p) => s + p.length, 0) + writeIndex([zero.top]).length;
  /** @type {Record<string, number>} */
  const offs = {};
  for (const [key, p] of zero.rest) { offs[key] = at; at += p.length; }
  const done = parts(offs);
  const top = writeIndex([done.top]);
  if (top.length !== writeIndex([zero.top]).length) throw new Error('CFF: the Top DICT changed size while its offsets were set');
  return concat([...done.head.slice(0, 2), top, ...done.head.slice(2), ...done.rest.map(([, p]) => p)]);
}

/** @param {CffGlyph[]} glyphs @param {CffInfo} info @param {ReturnType<typeof nameKeyedStrings>} s */
function nameKeyed(glyphs, info, s) {
  const bbox = fontBBox(glyphs, info);
  const header = Uint8Array.of(1, 0, 4, 1);
  const names = writeIndex([latin(s.n.psName)]);
  const strings = writeIndex(s.list.map(latin));
  const cs = writeIndex(glyphs.map(charString));
  const priv = new Uint8Array(0);
  return layout((at) => ({
    head: [header, names, strings, writeIndex([])],
    top: concat([
      dictEntry(TOP.version, [s.top.version]), dictEntry(TOP.FullName, [s.top.fullName]), dictEntry(TOP.FamilyName, [s.top.family]), dictEntry(TOP.Weight, [s.top.weight]),
      dictEntry(TOP.FontBBox, bbox),
      dictEntry(TOP.charset, [at.charset ?? 0], { long: [true] }), dictEntry(TOP.CharStrings, [at.cs ?? 0], { long: [true] }),
      dictEntry(TOP.Private, [priv.length, at.priv ?? 0], { long: [false, true] }),
      ...matrix(info),
    ]),
    rest: [['charset', s.charset], ['cs', cs], ['priv', priv]],
  }));
}

/** @param {CffGlyph[]} glyphs @param {CffInfo} info */
function cidKeyed(glyphs, info) {
  const n = fontNames(info), st = stringTable();
  const ros = [st.sid('Adobe'), st.sid('Identity'), 0];
  const top = { version: st.sid(n.version), fullName: st.sid(n.fullName), family: st.sid(n.family), weight: st.sid(n.style), fontName: st.sid(n.psName) };
  const count = glyphs.length;
  if (count < 2 || count > 65535) throw new Error(`CFF: a CID-keyed font of ${count} glyphs; it holds 2 to 65,535`);
  const bbox = fontBBox(glyphs, info);
  const header = Uint8Array.of(1, 0, 4, 1);
  const names = writeIndex([latin(n.psName)]);
  const strings = writeIndex(st.list.map(latin));
  // charset format 2: one range from CID 1 covering glyphs 1 to count - 1 (nLeft is the count less the first).
  const charset = Uint8Array.of(2, 0, 1, (count - 2) >> 8, (count - 2) & 255);
  // FDSelect format 3: one range, every glyph in Font DICT 0, then the sentinel (the glyph count).
  const fdSelect = Uint8Array.of(3, 0, 1, 0, 0, 0, count >> 8, count & 255);
  const cs = writeIndex(glyphs.map(charString));
  const priv = new Uint8Array(0);
  const fdArray = (/** @type {number} */ privAt) => writeIndex([concat([dictEntry(TOP.FontName, [top.fontName]), dictEntry(TOP.Private, [priv.length, privAt], { long: [false, true] })])]);
  return layout((at) => ({
    head: [header, names, strings, writeIndex([])],
    top: concat([
      dictEntry(TOP.ROS, ros),
      dictEntry(TOP.version, [top.version]), dictEntry(TOP.FullName, [top.fullName]), dictEntry(TOP.FamilyName, [top.family]), dictEntry(TOP.Weight, [top.weight]),
      dictEntry(TOP.FontBBox, bbox),
      dictEntry(TOP.charset, [at.charset ?? 0], { long: [true] }), dictEntry(TOP.CharStrings, [at.cs ?? 0], { long: [true] }),
      ...matrix(info),
      dictEntry(TOP.CIDCount, [count]),
      dictEntry(TOP.FDArray, [at.fdArray ?? 0], { long: [true] }), dictEntry(TOP.FDSelect, [at.fdSelect ?? 0], { long: [true] }),
    ]),
    rest: [['charset', charset], ['fdSelect', fdSelect], ['cs', cs], ['fdArray', fdArray(at.priv ?? 0)], ['priv', priv]],
  }));
}

/**
 * The CFF table for the glyphs (glyph 0 is .notdef): name-keyed when the names fit, CID-keyed when
 * they do not. `strings` is the number of custom strings the name-keyed form needs.
 * @param {CffGlyph[]} glyphs @param {CffInfo} info
 * @returns {{ bytes: Uint8Array, cid: boolean, strings: number }}
 */
export function cffFromGlyphs(glyphs, info) {
  const s = nameKeyedStrings(glyphs, info);
  if (s.list.length <= CUSTOM_STRINGS_MAX) return { bytes: nameKeyed(glyphs, info, s), cid: false, strings: s.list.length };
  return { bytes: cidKeyed(glyphs, info), cid: true, strings: s.list.length };
}
