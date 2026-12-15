// The CFF table of a static OpenType font (CFF 1, Type 2 charstrings), written by Stemma so that a
// font can carry PostScript hints: stems, hint replacement (hintmask) and the Private DICT's
// alignment zones and standard stems. Sources, read 15 December 2026: Adobe Technical Note #5176,
// "The Compact Font Format Specification" (4 December 2003), and #5177, "The Type 2 Charstring
// Format" (16 March 2000), https://adobe-type-tools.github.io/font-tech-notes/pdfs/5176.CFF.pdf and
// .../5177.Type2.pdf.
//
//   cffTable({ psName, version, fullName, familyName, weight, fontBBox, unitsPerEm, privateDict, glyphs })
//     glyphs: [{ name, advance, cubic: [[{ type: 'line' | 'cubic', pts }]], hints? }]   (.notdef first)
//     -> Uint8Array
//
// The layout follows what opentype.js 2.0.1 wrote before (#87 PR 1): every name in the String
// INDEX, charset format 0, no subroutines, an empty Private DICT unless one is given, so default
// and nominal width are 0 and every charstring starts with its advance. Outlines are written as
// they come: rmoveto, then rlineto or rrcurveto per segment, closing segment included.
//
// Hints (`glyph.hints`), in the stem form afdko's otfautohint uses (glyphData.py `stem`):
//   { h: [[a, b]], v: [[a, b]], masks?: [{ before, h: [index], v: [index] }] }
// A stem is two edges, written as `a` and `b - a`: an ordinary stem has a < b; a top ghost at edge e
// is [e, e - 20] and a bottom ghost [e + 21, e] (#5177 section 4.1, "hstem"). Stems are sorted by
// [a, b]. Without masks every stem is active for the whole glyph and none may overlap. With masks the
// stems are declared with hstemhm and vstemhm, `masks[0].before` is 0, and each mask (the stems by
// index, h first) is written as a hintmask before the path element `before` counts to (the first
// moveto is element 0, each segment after it one more, the next contour's moveto one more again).
// Stems inside one mask may not overlap; a ghost counts as its edge.

/** At most this many stems a direction: 22 stems and a width are 45 operands, under the 48 of the Type 2 stack (#5177 appendix B). */
export const STEM_LIMIT = 22;

const textBytes = (s) => [...String(s ?? '')].map((c) => { const n = c.charCodeAt(0); return n < 128 ? n : 63; });

/** A CFF INDEX: count, offset size, offsets (from 1) and the data. */
function index(items) {
  if (!items.length) return [0, 0];
  const total = items.reduce((s, x) => s + x.length, 0) + 1;
  const offSize = total < 0x100 ? 1 : total < 0x10000 ? 2 : total < 0x1000000 ? 3 : 4;
  const out = [items.length >> 8, items.length & 255, offSize];
  let at = 1;
  const offset = (v) => { for (let i = offSize - 1; i >= 0; i--) out.push((v >>> (8 * i)) & 255); };
  offset(at);
  for (const x of items) { at += x.length; offset(at); }
  for (const x of items) for (const b of x) out.push(b);
  return out;
}

/** A DICT integer operand (#5176 table 3). */
function dictInt(v) {
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) { const w = v - 108; return [(w >> 8) + 247, w & 255]; }
  if (v >= -1131 && v <= -108) { const w = -v - 108; return [(w >> 8) + 251, w & 255]; }
  if (v >= -32768 && v <= 32767) return [28, (v >> 8) & 255, v & 255];
  return dictInt32(v);
}
const dictInt32 = (v) => [29, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];

/** A DICT real operand: nibbles of its decimal form (#5176 table 5). */
function dictReal(v) {
  let s = String(v).toLowerCase();
  if (s.includes('e')) { const [m, e] = s.split('e'); s = `${m}e${Number(e)}`; }
  const nib = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c >= '0' && c <= '9') nib.push(Number(c));
    else if (c === '.') nib.push(0xa);
    else if (c === '-') nib.push(0xe);
    else if (c === 'e') { if (s[i + 1] === '-') { nib.push(0xc); i++; } else nib.push(0xb); }
  }
  nib.push(0xf);
  if (nib.length % 2) nib.push(0xf);
  const out = [30];
  for (let i = 0; i < nib.length; i += 2) out.push((nib[i] << 4) | nib[i + 1]);
  return out;
}
const dictNumber = (v) => (Number.isInteger(v) ? dictInt(v) : dictReal(v));
const op = (code) => (code >= 1200 ? [12, code - 1200] : [code]);
const deltas = (list) => list.map((v, i) => (i ? v - list[i - 1] : v));

/** Private DICT keys in the order of #5176 table 23, with their operators; arrays are written as deltas. */
const PRIVATE_KEYS = [
  ['BlueValues', 6, true], ['OtherBlues', 7, true], ['BlueScale', 1209], ['BlueShift', 1210], ['BlueFuzz', 1211],
  ['StdHW', 10], ['StdVW', 11], ['StemSnapH', 1212, true], ['StemSnapV', 1213, true],
];

/** The Private DICT for the given values; keys not given are left out (their defaults apply). */
export function privateDictBytes(values = {}) {
  const out = [];
  for (const [key, code, isDelta] of PRIVATE_KEYS) {
    const v = values[key];
    if (v == null || (Array.isArray(v) && !v.length)) continue;
    for (const x of isDelta ? deltas(v) : [v]) out.push(...dictNumber(x));
    out.push(...op(code));
  }
  return out;
}

/** A Type 2 charstring number (#5177 section 3.2): integers in 1, 2 or 3 bytes, else 16.16 fixed. */
function csNumber(v) {
  if (!Number.isInteger(v)) { const f = Math.round(v * 65536); return [255, (f >>> 24) & 255, (f >>> 16) & 255, (f >>> 8) & 255, f & 255]; }
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) { const w = v - 108; return [(w >> 8) + 247, w & 255]; }
  if (v >= -1131 && v <= -108) { const w = -v - 108; return [(w >> 8) + 251, w & 255]; }
  if (v >= -32768 && v <= 32767) return [28, (v >> 8) & 255, v & 255];
  throw new Error(`cff: ${v} does not fit a charstring number`);
}

/** The interval a stem covers, a ghost reduced to its edge. */
function stemSpan([a, b]) {
  if (b - a === -20) return [a, a];
  if (b - a === -21) return [b, b];
  return [a, b];
}
const overlaps = (s, t) => { const [a0, a1] = stemSpan(s), [b0, b1] = stemSpan(t); return a0 <= b1 && b0 <= a1; };
const cmpStem = (s, t) => s[0] - t[0] || s[1] - t[1];

/** Refuses hints a rasterizer would misread. Returns nothing; throws with the glyph's name. */
export function checkHints(name, hints) {
  const fail = (why) => { throw new Error(`cff: ${name}: ${why}`); };
  for (const dir of /** @type {const} */ (['h', 'v'])) {
    const stems = hints[dir] ?? [];
    if (stems.length > STEM_LIMIT) fail(`${stems.length} ${dir} stems, more than ${STEM_LIMIT}`);
    for (let i = 0; i < stems.length; i++) {
      const [a, b] = stems[i], w = b - a;
      if (![a, b].every(Number.isInteger)) fail(`${dir} stem ${a} ${b} is not in whole units`);
      if (w < 0 && w !== -20 && w !== -21) fail(`${dir} stem ${a} ${b} has a negative width that is not a ghost (-20 top, -21 bottom)`);
      if (i && cmpStem(stems[i - 1], stems[i]) >= 0) fail(`${dir} stems are not sorted and distinct at ${a} ${b}`);
    }
  }
  const masks = hints.masks ?? [];
  const sets = masks.length ? masks : [{ before: 0, h: (hints.h ?? []).map((_, i) => i), v: (hints.v ?? []).map((_, i) => i) }];
  if (masks.length && masks[0].before !== 0) fail('the first hint mask must come before the first moveto');
  let prev = -1;
  for (const m of sets) {
    if (m.before < prev || (masks.length && m.before === prev)) fail('hint masks are not in path order');
    prev = m.before;
    for (const dir of /** @type {const} */ (['h', 'v'])) {
      const stems = (m[dir] ?? []).map((i) => hints[dir]?.[i] ?? fail(`a mask names ${dir} stem ${i}, which does not exist`));
      const sorted = [...stems].sort(cmpStem);
      for (let i = 1; i < sorted.length; i++) if (overlaps(sorted[i - 1], sorted[i])) fail(`${dir} stems ${sorted[i - 1].join(' ')} and ${sorted[i].join(' ')} overlap ${masks.length ? 'in one hint mask' : 'and there is no hint replacement'}`);
    }
  }
}

/** The bytes of a hint mask: one bit per stem, h stems then v, first stem in the high bit. */
export function maskBytes(mask, nH, nV) {
  const bytes = new Array(Math.ceil((nH + nV) / 8)).fill(0);
  for (const i of mask.h ?? []) bytes[i >> 3] |= 0x80 >> (i & 7);
  for (const j of mask.v ?? []) { const i = nH + j; bytes[i >> 3] |= 0x80 >> (i & 7); }
  return bytes;
}

/**
 * One glyph's Type 2 charstring: the advance (nominalWidthX is 0), stems, hint masks and the outline.
 * @param {{ name: string, advance: number, cubic?: Array<Array<{ type: string, pts: Array<{ x: number, y: number }> }>>, hints?: { h?: number[][], v?: number[][], masks?: Array<{ before: number, h?: number[], v?: number[] }> } | null }} glyph
 */
export function charString(glyph) {
  const out = [];
  const nums = (...vs) => { for (const v of vs) out.push(...csNumber(v)); };
  const hints = glyph.hints && ((glyph.hints.h?.length ?? 0) + (glyph.hints.v?.length ?? 0)) ? glyph.hints : null;
  nums(glyph.advance);
  const masks = hints?.masks?.length ? hints.masks : null;
  const nH = hints?.h?.length ?? 0, nV = hints?.v?.length ?? 0;
  if (hints) {
    checkHints(glyph.name, hints);
    for (const [dir, code, hm] of /** @type {const} */ ([['h', 1, 18], ['v', 3, 23]])) {
      const stems = hints[dir] ?? [];
      if (!stems.length) continue;
      let last = 0;
      for (const [a, b] of stems) { nums(a - last, b - a); last = b; }
      out.push(masks ? hm : code);
    }
  }
  const writeMask = (m) => out.push(19, ...maskBytes(m, nH, nV));
  let element = 0, mi = 0;
  const before = () => { while (masks && mi < masks.length && masks[mi].before === element) writeMask(masks[mi++]); element++; };
  let x = 0, y = 0;
  for (const contour of glyph.cubic ?? []) {
    if (!contour.length) continue;
    const s = contour[0].pts[0];
    before();
    nums(s.x - x, s.y - y); out.push(21);
    x = s.x; y = s.y;
    for (const seg of contour) {
      before();
      if (seg.type === 'line') { const e = seg.pts[1]; nums(e.x - x, e.y - y); out.push(5); x = e.x; y = e.y; }
      else {
        const [, c1, c2, e] = seg.pts;
        nums(c1.x - x, c1.y - y, c2.x - c1.x, c2.y - c1.y, e.x - c2.x, e.y - c2.y); out.push(8);
        x = e.x; y = e.y;
      }
    }
  }
  if (masks && mi < masks.length) throw new Error(`cff: ${glyph.name}: a hint mask comes after the last path element`);
  out.push(14);
  return out;
}

/**
 * The CFF table.
 * @param {{ psName: string, version?: string, fullName?: string, familyName?: string, weight?: string, fontBBox: number[], unitsPerEm: number, privateDict?: Record<string, number | number[]>, glyphs: Array<Record<string, any> & { name: string }> }} font
 * @returns {Uint8Array}
 */
export function cffTable({ psName, version, fullName, familyName, weight, fontBBox, unitsPerEm, privateDict = {}, glyphs }) {
  const strings = [];
  const sid = (s) => { strings.push(textBytes(s)); return 390 + strings.length; };
  // Top DICT with every offset as a 5-byte integer, so its size is known before the offsets are.
  const topDict = (charset, charStrings, privSize, privOffset) => {
    const d = [];
    for (const [v, code] of [[version, 0], [fullName, 2], [familyName, 3], [weight, 4]]) if (v != null) d.push(...dictInt(sids.get(code)), ...op(code));
    for (const v of fontBBox) d.push(...dictInt(v));
    d.push(...op(5));
    if (unitsPerEm !== 1000) { for (const v of [1 / unitsPerEm, 0, 0, 1 / unitsPerEm, 0, 0]) d.push(...dictNumber(v)); d.push(...op(1207)); }
    d.push(...dictInt32(charset), ...op(15), ...dictInt32(charStrings), ...op(17), ...dictInt32(privSize), ...dictInt32(privOffset), ...op(18));
    return d;
  };
  const sids = new Map();
  for (const [v, code] of [[version, 0], [fullName, 2], [familyName, 3], [weight, 4]]) if (v != null) sids.set(code, sid(v));
  const glyphSids = glyphs.slice(1).map((g) => sid(g.name));
  const header = [1, 0, 4, 4];
  const nameIndex = index([textBytes(psName)]);
  const stringIndex = index(strings);
  const gsubrs = index([]);
  const charset = [0, ...glyphSids.flatMap((s) => [s >> 8, s & 255])];
  const charStrings = index(glyphs.map(charString));
  const priv = privateDictBytes(privateDict);
  const topSize = index([topDict(0, 0, 0, 0)]).length;
  const charsetAt = header.length + nameIndex.length + topSize + stringIndex.length + gsubrs.length;
  const charStringsAt = charsetAt + charset.length;
  const privateAt = charStringsAt + charStrings.length;
  const topIndex = index([topDict(charsetAt, charStringsAt, priv.length, privateAt)]);
  return Uint8Array.from([...header, ...nameIndex, ...topIndex, ...stringIndex, ...gsubrs, ...charset, ...charStrings, ...priv]);
}
