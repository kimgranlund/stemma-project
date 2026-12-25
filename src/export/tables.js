// The OpenType tables Stemma writes itself: head, hhea, maxp, OS/2, hmtx,
// cmap, name, post, glyf + loca and GPOS (kerning). The CFF table is written
// by src/export/cffWrite.js. Each function takes plain data and
// returns a Uint8Array.
//
// Spec: OpenType 1.9.1 (https://learn.microsoft.com/en-us/typography/opentype/spec/),
// the head, hhea, maxp, OS/2, hmtx, cmap, name, post, glyf, loca and GPOS
// chapters, read 11 December 2026. Default values follow ufo2ft 3.11.0
// (outlineCompiler.py and fontInfoData.py, read the same day), so a font built
// here and one built by fontmake from the same UFO agree.
//
// A glyph, as these writers take it:
//   { name, unicodes: [cp], advance, bounds: { xMin, yMin, xMax, yMax } | null,
//     contours: [[{ x, y, on }]]   (TrueType, integers, clockwise outer)
//     components: [{ gid, transform: [a, b, c, d, dx, dy] }]   (TrueType composites)
//     points, contourCount, depth   (filled in for maxp) }

import { MAC_ROMAN_HIGH } from '../formats/fea.js';
import { BinWriter } from './sfnt.js';
import { UNICODE_RANGES, MAC_GLYPH_NAMES } from './data.js';
import { coverageTable, assembleLayout, buildGDEF, GeneratedLookup } from './layout.js';

export const otRound = (v) => Math.floor(v + 0.5);
/** A point with both coordinates rounded as OpenType rounds. */
export const otRoundPoint = (p) => ({ x: otRound(p.x), y: otRound(p.y) });

// ---------------------------------------------------------------- head

/** info: { upm, fontRevision, created, modified (ms), macStyle, lowestRecPPEM, flags }; bbox; long: loca format. */
export function makeHead(info, bbox, longLoca = false) {
  const w = new BinWriter(54);
  w.u16(1).u16(0).fixed(info.fontRevision).u32(0).u32(0x5f0f3cf5)
    .u16(info.flags).u16(info.upm).longDateTime(info.created).longDateTime(info.modified)
    .i16(bbox.xMin).i16(bbox.yMin).i16(bbox.xMax).i16(bbox.yMax)
    .u16(info.macStyle).u16(info.lowestRecPPEM).i16(2).i16(longLoca ? 1 : 0).i16(0);
  return w.toBytes();
}

// ---------------------------------------------------------------- hhea + hmtx

/**
 * hmtx: one advance and left side bearing per glyph. The side bearing is the
 * glyph's xMin (0 for an empty glyph), which TrueType rasterisers use to place
 * the outline: a wrong one moves the glyph.
 */
export function makeHmtx(glyphs) {
  const w = new BinWriter(glyphs.length * 4);
  for (const g of glyphs) w.u16(g.advance).i16(g.bounds ? g.bounds.xMin : 0);
  return w.toBytes();
}

/** hhea; the side-bearing extremes count only glyphs with an outline, as the spec says. */
export function makeHhea(info, glyphs) {
  let advMax = 0, minL = Infinity, minR = Infinity, maxExt = -Infinity;
  for (const g of glyphs) {
    advMax = Math.max(advMax, g.advance);
    if (!g.bounds) continue;
    minL = Math.min(minL, g.bounds.xMin);
    minR = Math.min(minR, g.advance - g.bounds.xMax);
    maxExt = Math.max(maxExt, g.bounds.xMax);
  }
  if (minL === Infinity) minL = minR = maxExt = 0;
  const w = new BinWriter(36);
  w.u16(1).u16(0).i16(info.hheaAscender).i16(info.hheaDescender).i16(info.hheaLineGap)
    .u16(advMax).i16(minL).i16(minR).i16(maxExt)
    .i16(info.caretSlopeRise).i16(info.caretSlopeRun).i16(0)
    .i16(0).i16(0).i16(0).i16(0).i16(0).u16(glyphs.length);
  return w.toBytes();
}

// ---------------------------------------------------------------- maxp

export function makeMaxp(glyphs, trueType) {
  const w = new BinWriter(32);
  if (!trueType) return w.u32(0x00005000).u16(glyphs.length).toBytes();
  let maxPoints = 0, maxContours = 0, maxCPoints = 0, maxCContours = 0, maxElements = 0, maxDepth = 0;
  for (const g of glyphs) {
    if (g.components?.length) {
      maxCPoints = Math.max(maxCPoints, g.points);
      maxCContours = Math.max(maxCContours, g.contourCount);
      maxElements = Math.max(maxElements, g.components.length);
      maxDepth = Math.max(maxDepth, g.depth);
    } else {
      maxPoints = Math.max(maxPoints, g.points ?? 0);
      maxContours = Math.max(maxContours, g.contourCount ?? 0);
    }
  }
  // maxZones 1: no twilight zone is used (no hinting), as ufo2ft writes for unhinted fonts.
  return w.u32(0x00010000).u16(glyphs.length).u16(maxPoints).u16(maxContours).u16(maxCPoints).u16(maxCContours)
    .u16(1).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(maxElements).u16(maxDepth).toBytes();
}

// ---------------------------------------------------------------- OS/2

export function unicodeRangeBits(cps) {
  const bits = new Set();
  for (const cp of cps) {
    if (cp >= 0x10000 && cp < 0x110000) bits.add(57);
    let lo = 0, hi = UNICODE_RANGES.length - 1, hit = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (UNICODE_RANGES[mid][0] <= cp) { hit = mid; lo = mid + 1; } else hi = mid - 1; }
    if (hit >= 0 && cp <= UNICODE_RANGES[hit][1]) bits.add(UNICODE_RANGES[hit][2]);
  }
  return bits;
}

/** fontTools calcCodePageRanges (a translation of FontForge's), the rules for the scripts a Latin font is likely to have. */
export function codePageBits(cps) {
  const set = new Set(cps);
  const bits = new Set();
  let ascii = true;
  for (let c = 0x20; c < 0x7e; c++) if (!set.has(c)) { ascii = false; break; }
  const lineart = set.has(0x2524);
  const has = (ch) => set.has(ch.codePointAt(0));
  if (ascii && has('Þ')) bits.add(0);
  if (ascii && has('Ľ')) { bits.add(1); if (lineart) bits.add(58); }
  if (has('Б')) { bits.add(2); if (has('Ѕ') && lineart) bits.add(57); if (has('╜') && lineart) bits.add(49); }
  if (has('Ά')) { bits.add(3); if (lineart && has('½')) bits.add(48); if (lineart && has('√')) bits.add(60); }
  if (ascii && has('İ')) { bits.add(4); if (lineart) bits.add(56); }
  if (has('א')) { bits.add(5); if (lineart && has('√')) bits.add(53); }
  if (has('ر')) { bits.add(6); if (has('√')) bits.add(51); if (lineart) bits.add(61); }
  if (ascii && has('ŗ')) { bits.add(7); if (lineart) bits.add(59); }
  if (ascii && has('₫')) bits.add(8);
  if (has('ๅ')) bits.add(16);
  if (has('エ')) bits.add(17);
  if (has('ㄅ')) bits.add(18);
  if (has('ㄱ')) bits.add(19);
  if (has('央')) bits.add(20);
  if (has('곴')) bits.add(21);
  if (ascii && has('♥')) bits.add(30);
  if (ascii && lineart && has('þ')) bits.add(54);
  if (ascii && has('╚')) { bits.add(62); bits.add(63); }
  if (ascii && lineart && has('√')) { if (has('Å')) bits.add(50); if (has('é')) bits.add(52); if (has('õ')) bits.add(55); }
  if (ascii && has('‰') && has('∑')) bits.add(29);
  if (!bits.size) bits.add(0); // fontTools recalcCodePageRanges: Latin 1 when no rule matched
  return bits;
}

const bitsToWords = (bits, n) => {
  const out = new Array(n).fill(0);
  for (const b of bits) out[b >> 5] = (out[b >> 5] | (1 << (b & 31))) >>> 0;
  return out;
};

/** OS/2 version 4. */
export function makeOS2(info, glyphs, { maxContext = 0 } = {}) {
  const cps = glyphs.flatMap((g) => g.unicodes);
  // Loops, not Math.min(...cps): one argument per code point overflows a worker's stack (issue #481).
  let lowCp = 0, highCp = 0;
  if (cps.length) { lowCp = highCp = cps[0]; for (const c of cps) { if (c < lowCp) lowCp = c; if (c > highCp) highCp = c; } }
  const widths = glyphs.map((g) => g.advance).filter((a) => a > 0);
  const avg = widths.length ? otRound(widths.reduce((s, a) => s + a, 0) / widths.length) : 0;
  const ranges = bitsToWords(info.unicodeRanges ?? unicodeRangeBits(cps), 4);
  const pages = bitsToWords(info.codePageRanges ?? codePageBits(cps), 2);
  const bmp = cps.filter((c) => c <= 0xffff);
  const w = new BinWriter(96);
  w.u16(4).i16(Math.max(Math.min(avg, 0x7fff), -0x8000)).u16(info.weightClass).u16(info.widthClass).u16(info.fsType)
    .i16(info.subXSize).i16(info.subYSize).i16(info.subXOffset).i16(info.subYOffset)
    .i16(info.supXSize).i16(info.supYSize).i16(info.supXOffset).i16(info.supYOffset)
    .i16(info.strikeoutSize).i16(info.strikeoutPosition).i16(info.familyClass);
  for (const p of info.panose) w.u8(p);
  for (const r of ranges) w.u32(r);
  w.tag(info.vendorID).u16(info.fsSelection)
    .u16(Math.min(lowCp, 0xffff)).u16(Math.min(highCp, 0xffff))
    .i16(info.typoAscender).i16(info.typoDescender).i16(info.typoLineGap).u16(info.winAscent).u16(info.winDescent)
    .u32(pages[0]).u32(pages[1]).i16(info.xHeight).i16(info.capHeight)
    .u16(0).u16(bmp.includes(0x20) ? 0x20 : 0).u16(maxContext);
  return w.toBytes();
}

// ---------------------------------------------------------------- cmap

/** cmap with format 4 for the BMP and, when the font has code points beyond it, format 12. */
export function makeCmap(glyphs) {
  const map = new Map();
  glyphs.forEach((g, gid) => { for (const cp of g.unicodes) if (!map.has(cp)) map.set(cp, gid); });
  const all = [...map.keys()].sort((a, b) => a - b);
  const bmp = all.filter((c) => c <= 0xffff && c !== 0xffff);

  // Format 4: runs of code points whose glyph ids rise with them share one segment (idDelta, no glyphIdArray).
  const segs = [];
  for (const cp of bmp) {
    const gid = map.get(cp), last = segs[segs.length - 1];
    if (last && cp === last.end + 1 && gid - cp === last.delta) last.end = cp;
    else segs.push({ start: cp, end: cp, delta: gid - cp });
  }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const n = segs.length;
  let pow = 1, log = 0;
  while (pow * 2 <= n) { pow *= 2; log++; }
  const f4 = new BinWriter();
  f4.u16(4).u16(16 + n * 8).u16(0).u16(n * 2).u16(pow * 2).u16(log).u16(n * 2 - pow * 2);
  for (const s of segs) f4.u16(s.end);
  f4.u16(0);
  for (const s of segs) f4.u16(s.start);
  for (const s of segs) f4.u16(((s.delta % 65536) + 65536) % 65536);
  for (let i = 0; i < n; i++) f4.u16(0);
  const sub4 = f4.toBytes();

  let sub12 = null;
  if (all.some((c) => c > 0xffff)) {
    const groups = [];
    for (const cp of all) {
      const gid = map.get(cp), last = groups[groups.length - 1];
      if (last && cp === last.end + 1 && gid === last.gid + (cp - last.start)) last.end = cp;
      else groups.push({ start: cp, end: cp, gid });
    }
    const f12 = new BinWriter();
    f12.u16(12).u16(0).u32(16 + groups.length * 12).u32(0).u32(groups.length);
    for (const g of groups) f12.u32(g.start).u32(g.end).u32(g.gid);
    sub12 = f12.toBytes();
  }

  // Records sorted by platform then encoding: (0,3) (0,4) (3,1) (3,10).
  const records = sub12 ? [[0, 3, 4], [0, 4, 12], [3, 1, 4], [3, 10, 12]] : [[0, 3, 4], [3, 1, 4]];
  const w = new BinWriter();
  w.u16(0).u16(records.length);
  const header = 4 + records.length * 8;
  const off4 = header, off12 = header + sub4.length;
  for (const [p, e, f] of records) w.u16(p).u16(e).u32(f === 4 ? off4 : off12);
  w.bytes(sub4);
  if (sub12) w.bytes(sub12);
  return w.toBytes();
}

// ---------------------------------------------------------------- name

/** The names a UFO's font info gives as they are, by their ID. @type {Record<number, string>} */
const NAME_KEYS = {
  0: 'copyright', 3: 'openTypeNameUniqueID', 5: 'openTypeNameVersion', 7: 'trademark', 8: 'openTypeNameManufacturer', 9: 'openTypeNameDesigner', 10: 'openTypeNameDescription',
  11: 'openTypeNameManufacturerURL', 12: 'openTypeNameDesignerURL', 13: 'openTypeNameLicense', 14: 'openTypeNameLicenseURL',
};

/**
 * names: { [nameID]: string }, written for Windows, Unicode BMP, English (US); extra: more records
 * (from features.fea), which replace a name of the same IDs. Macintosh records (platform 1) are
 * written in Mac Roman, for their ASCII characters only.
 * @param {Record<number, string | null | undefined>} names
 * @param {{ nameID: number, platformID: number, encodingID: number, languageID: number, string: string }[]} [extra]
 */
export function makeName(names, extra = []) {
  const records = new Map();
  for (const id of Object.keys(names).map(Number)) {
    if (names[id] != null && names[id] !== '') records.set(`3 1 1033 ${id}`, { platformID: 3, encodingID: 1, languageID: 0x409, nameID: id, string: String(names[id]) });
  }
  for (const r of extra) records.set(`${r.platformID} ${r.encodingID} ${r.languageID} ${r.nameID}`, r);
  const list = [...records.values()].sort((a, b) => a.platformID - b.platformID || a.encodingID - b.encodingID || a.languageID - b.languageID || a.nameID - b.nameID);
  const strings = list.map(({ platformID, string: s }) => {
    const out = new BinWriter(s.length * 2);
    const mac = (c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : MAC_ROMAN_HIGH.indexOf(c) >= 0 ? 128 + MAC_ROMAN_HIGH.indexOf(c) : 0x3f);
    for (let i = 0; i < s.length; i++) platformID === 1 ? out.u8(mac(s[i])) : out.u16(s.charCodeAt(i));
    return out.toBytes();
  });
  const w = new BinWriter();
  w.u16(0).u16(list.length).u16(6 + list.length * 12);
  let off = 0;
  const ends = strings.map((s) => (off += s.length));
  if (strings.some((s, i) => s.length > 0xffff || ends[i] - s.length > 0xffff)) {
    const i = strings.reduce((most, s, k) => (s.length > strings[most].length ? k : most), 0), { nameID, string } = list[i];
    throw new Error(`the names of the font are too long for its name table, where each begins within 65535 bytes and is no longer than that: they take ${off}. The longest is ${extra.some((r) => r === list[i]) ? `name ${nameID} of features.fea` : NAME_KEYS[nameID] ?? `name ${nameID}`}, of ${string.length} letters. Shorten it in the file it comes from and open the font again`);
  }
  off = 0;
  list.forEach((r, i) => { w.u16(r.platformID).u16(r.encodingID).u16(r.languageID).u16(r.nameID).u16(strings[i].length).u16(off); off += strings[i].length; });
  for (const s of strings) w.bytes(s);
  return w.toBytes();
}

// ---------------------------------------------------------------- post

/** The most names post 2.0 can hold beyond the 258 Macintosh ones: its index is a uint16 from 258, so 258 + 65,278 - 1 = 65,535. */
export const POST_NAMES_MAX = 65278;

/**
 * How many glyphs have a name outside the 258 Macintosh standard names (each takes one string in post 2.0).
 * @param {Array<{ name: string }>} glyphs
 */
export function customNameCount(glyphs) {
  const standard = new Set(MAC_GLYPH_NAMES);
  let n = 0;
  for (const g of glyphs) if (!standard.has(g.name)) n++;
  return n;
}

/** Whether post 2.0 can name every glyph: at most POST_NAMES_MAX custom names (OpenType post, read 17 December 2026). */
export function postNamesFit(glyphs) {
  return customNameCount(glyphs) <= POST_NAMES_MAX;
}

/**
 * post 3.0 (no glyph names, for CFF, which carries its own, and for a TrueType font with more custom names than
 * post 2.0 can index) or 2.0 (glyph names, for TrueType).
 */
export function makePost(info, glyphs, withNames) {
  const w = new BinWriter();
  if (withNames && !postNamesFit(glyphs)) withNames = false;
  w.u32(withNames ? 0x00020000 : 0x00030000).fixed(info.italicAngle).i16(info.underlinePosition).i16(info.underlineThickness)
    .u32(info.isFixedPitch ? 1 : 0).u32(0).u32(0).u32(0).u32(0);
  if (!withNames) return w.toBytes();
  const standard = new Map(MAC_GLYPH_NAMES.map((n, i) => [n, i]));
  const extra = [];
  w.u16(glyphs.length);
  for (const g of glyphs) {
    if (standard.has(g.name)) { w.u16(standard.get(g.name)); continue; }
    w.u16(258 + extra.length);
    extra.push(g.name);
  }
  for (const name of extra) {
    const bytes = [...name].map((c) => c.charCodeAt(0)).filter((c) => c < 128).slice(0, 255);
    w.u8(bytes.length);
    for (const b of bytes) w.u8(b);
  }
  return w.toBytes();
}

// ---------------------------------------------------------------- glyf + loca

const ON_CURVE = 0x01, X_SHORT = 0x02, Y_SHORT = 0x04, REPEAT = 0x08, X_SAME_OR_POS = 0x10, Y_SAME_OR_POS = 0x20, OVERLAP_SIMPLE = 0x40;

function simpleGlyph(g, overlap) {
  const w = new BinWriter(64);
  const b = g.bounds;
  w.i16(g.contours.length).i16(b.xMin).i16(b.yMin).i16(b.xMax).i16(b.yMax);
  let end = -1;
  for (const c of g.contours) { end += c.length; w.u16(end); }
  w.u16(0); // no instructions
  const flags = [], xs = new BinWriter(), ys = new BinWriter();
  let px = 0, py = 0;
  for (const c of g.contours) {
    for (const p of c) {
      let f = p.on ? ON_CURVE : 0;
      const dx = p.x - px, dy = p.y - py;
      px = p.x; py = p.y;
      if (dx === 0) f |= X_SAME_OR_POS;
      else if (Math.abs(dx) < 256) { f |= X_SHORT | (dx > 0 ? X_SAME_OR_POS : 0); xs.u8(Math.abs(dx)); }
      else xs.i16(dx);
      if (dy === 0) f |= Y_SAME_OR_POS;
      else if (Math.abs(dy) < 256) { f |= Y_SHORT | (dy > 0 ? Y_SAME_OR_POS : 0); ys.u8(Math.abs(dy)); }
      else ys.i16(dy);
      flags.push(f);
    }
  }
  // OVERLAP_SIMPLE on the first flag marks a glyph whose contours overlap (kept overlaps).
  if (overlap && flags.length) flags[0] |= OVERLAP_SIMPLE;
  for (let i = 0; i < flags.length;) {
    let run = 0;
    while (i + run + 1 < flags.length && flags[i + run + 1] === flags[i] && run < 255) run++;
    if (run > 0) { w.u8(flags[i] | REPEAT).u8(run); i += run + 1; }
    else { w.u8(flags[i]); i++; }
  }
  w.bytes(xs.toBytes()).bytes(ys.toBytes());
  return w.toBytes();
}

const ARG_1_AND_2_ARE_WORDS = 0x1, ARGS_ARE_XY_VALUES = 0x2, WE_HAVE_A_SCALE = 0x8, MORE_COMPONENTS = 0x20, WE_HAVE_AN_X_AND_Y_SCALE = 0x40, WE_HAVE_A_TWO_BY_TWO = 0x80;

function compositeGlyph(g) {
  const w = new BinWriter(64);
  const b = g.bounds;
  w.i16(-1).i16(b.xMin).i16(b.yMin).i16(b.xMax).i16(b.yMax);
  g.components.forEach((c, i) => {
    const [a, bb, cc, d, dx, dy] = c.transform;
    let flags = ARGS_ARE_XY_VALUES;
    if (i < g.components.length - 1) flags |= MORE_COMPONENTS;
    const words = dx < -128 || dx > 127 || dy < -128 || dy > 127;
    if (words) flags |= ARG_1_AND_2_ARE_WORDS;
    if (bb !== 0 || cc !== 0) flags |= WE_HAVE_A_TWO_BY_TWO;
    else if (a !== d) flags |= WE_HAVE_AN_X_AND_Y_SCALE;
    else if (a !== 1) flags |= WE_HAVE_A_SCALE;
    w.u16(flags).u16(c.gid);
    if (words) w.i16(dx).i16(dy); else w.i8(dx).i8(dy);
    if (flags & WE_HAVE_A_TWO_BY_TWO) w.f2dot14(a).f2dot14(bb).f2dot14(cc).f2dot14(d);
    else if (flags & WE_HAVE_AN_X_AND_Y_SCALE) w.f2dot14(a).f2dot14(d);
    else if (flags & WE_HAVE_A_SCALE) w.f2dot14(a);
  });
  return w.toBytes();
}

/** glyf and loca. Returns { glyf, loca, long } (long: loca uses 32-bit offsets). */
export function makeGlyfLoca(glyphs, { overlaps = false } = {}) {
  const glyf = new BinWriter(1024);
  const offsets = [0];
  for (const g of glyphs) {
    if (g.components?.length) glyf.bytes(compositeGlyph(g));
    else if (g.contours?.length) glyf.bytes(simpleGlyph(g, overlaps));
    while (glyf.length % 4) glyf.u8(0);
    offsets.push(glyf.length);
  }
  const long = offsets[offsets.length - 1] > 0x1fffe;
  const loca = new BinWriter(offsets.length * 4);
  for (const o of offsets) long ? loca.u32(o) : loca.u16(o / 2);
  return { glyf: glyf.toBytes(), loca: loca.toBytes(), long };
}

// ---------------------------------------------------------------- GPOS, GSUB and GDEF Stemma generates

// Lookups for kerning (kern), anchors (mark, mkmk) and the contextual alternates rule (calt), as
// GeneratedLookups for the feature compiler (src/export/feaBuild.js), which merges them with
// features.fea. makeGPOS, makeGSUB and makeGDEF build them alone, registered for DFLT and latn.

const MAX_SUBTABLE = 0xfff0;
const DEFAULT_SYSTEMS = [['DFLT', 'dflt'], ['latn', 'dflt']];

/**
 * The kern lookup: PairPos format 1 subtables (x advance of the first glyph), split so each stays
 * under 64 KB (their PairSet offsets are 16-bit). pairs: Map(gid1 -> Map(gid2 -> value)), where a
 * value of a variable font is { value, device: { outer, inner } }: the x advance plus a
 * VariationIndex into GDEF's item variation store. Null with no pairs.
 * flag: the lookupflag (IgnoreMarks for pairs of bases, as ufo2ft writes them).
 * @param {Map<number, Map<number, number | { value: number, device?: { outer: number, inner: number } }>>} pairs
 * @param {{ flag?: number }} [opts]
 * @returns {GeneratedLookup | null}
 */
export function kernLookup(pairs, { flag = 0 } = {}) {
  const firsts = [...pairs.keys()].filter((g) => pairs.get(g).size).sort((a, b) => a - b);
  if (!firsts.length) return null;
  // Built when the table is assembled: a variable font's devices get their indices only once the GDEF store is complete.
  let subtables = null;
  const build = () => {
    if (subtables) return subtables;
    subtables = [];
    let chunk = [], size = 10;
    // A pair with a device takes 2 bytes more, and at most 6 for its VariationIndex table.
    const pairSetSize = (g) => 2 + [...pairs.get(g).values()].map((v) => (typeof v === 'object' ? 12 : 4)).reduce((a, b) => a + b, 0);
    for (const g of firsts) {
      const s = 2 + 2 + pairSetSize(g); // offset + coverage entry + pair set
      if (chunk.length && size + s > MAX_SUBTABLE) { subtables.push(pairPos(chunk, pairs)); chunk = []; size = 10; }
      chunk.push(g); size += s;
    }
    subtables.push(pairPos(chunk, pairs));
    return subtables;
  };
  return new GeneratedLookup('GPOS', 2, build, { maxContext: 2, flag });
}

/**
 * Mark attachment lookups from markAttachment's marks (src/export/marks.js): one MarkBasePos
 * lookup (feature mark) and one MarkMarkPos lookup (mkmk) per anchor name that has both marks
 * and something to attach them to. A mark-to-mark lookup filters marks to the ones it attaches
 * (UseMarkFilteringSet), as ufo2ft 3.11.0's mark feature writer does, so other marks between them
 * do not block it.
 * @param {{ base: any[], mark: any[] } | null} marks
 * @returns {{ mark: GeneratedLookup[], mkmk: GeneratedLookup[] }}
 */
export function markLookups(marks) {
  const out = { mark: [], mkmk: [] };
  for (const [tag, type, list] of /** @type {['mark' | 'mkmk', number, any[]][]} */ ([['mark', 4, marks?.base ?? []], ['mkmk', 6, marks?.mark ?? []]])) {
    for (const c of list) if (c.marks.length && c.bases.length) {
      let sub = null; // built when the table is assembled, once a variable font's devices have their indices
      const filter = type === 6 ? [...new Set([...c.marks, ...c.bases].map(([g]) => g))] : null;
      // The GDEF classes feaLib infers from this lookup: its bases 1 (3 for mark-to-mark), its marks 3.
      const classes = new Map();
      for (const [g] of c.bases) if (g) classes.set(g, type === 6 ? 3 : 1);
      for (const [g] of c.marks) if (g) classes.set(g, 3);
      out[tag].push(new GeneratedLookup('GPOS', type, () => [sub ??= markSubtable(type, c)], { maxContext: 0, filter, classes }));
    }
  }
  return out;
}

/**
 * GPOS with Stemma's kern, mark and mkmk lookups alone (no features.fea), registered for the
 * DFLT and latn scripts. Kept for callers that build these without the feature compiler.
 * @param {Map<number, Map<number, any>>} pairs
 * @param {{ base: any[], mark: any[] } | null} [marks]
 */
export function makeGPOS(pairs, marks = null) {
  const kern = kernLookup(pairs);
  const m = markLookups(marks);
  const named = (/** @type {string} */ t) => (/** @type {GeneratedLookup} */ l) => /** @type {[string, GeneratedLookup]} */ ([t, l]);
  const tagged = [...(kern ? [named('kern')(kern)] : []), ...m.mark.map(named('mark')), ...m.mkmk.map(named('mkmk'))];
  return assembleLayout(tagged.map(([, l]) => l), featureEntries(tagged));
}

function featureEntries(tagged) {
  const out = [];
  for (const [script, lang] of DEFAULT_SYSTEMS) for (const tag of new Set(tagged.map(([t]) => t))) out.push({ script, lang, tag, lookups: tagged.filter(([t]) => t === tag).map(([, l]) => l) });
  return out;
}

/**
 * One MarkBasePos (type 4) or MarkMarkPos (type 6) subtable, format 1, for one
 * anchor name: c = { marks: [[gid, x, y]] (where each mark's _top is),
 * bases: [[gid, x, y]] (where each base's, or each earlier mark's, top is) }.
 * Both lay out alike: coverage of the marks, coverage of the bases, one mark
 * class, a MarkArray and a BaseArray (Mark2Array) of format 1 anchors.
 */
function markSubtable(type, c) {
  const marks = [...c.marks].sort((a, b) => a[0] - b[0]);
  const bases = [...c.bases].sort((a, b) => a[0] - b[0]);
  const markArray = new BinWriter();
  markArray.u16(marks.length);
  const markAnchors = marks.map(rowAnchor);
  let o = 2 + marks.length * 4;
  for (const a of markAnchors) { markArray.u16(0).u16(o); o += a.length; } // class 0, anchor offset from the MarkArray
  for (const a of markAnchors) markArray.bytes(a);
  const baseArray = new BinWriter();
  baseArray.u16(bases.length);
  const baseAnchors = bases.map(rowAnchor);
  o = 2 + bases.length * 2;
  for (const a of baseAnchors) { baseArray.u16(o); o += a.length; }
  for (const a of baseAnchors) baseArray.bytes(a);
  const parts = [coverageTable(marks.map(([g]) => g)), coverageTable(bases.map(([g]) => g)), markArray.toBytes(), baseArray.toBytes()];
  // Anchor offsets are 16-bit; one subtable per chain holds about 10,000 static or 2,700 varying anchors.
  if (o > 0xffff || parts[2].length > 0xffff) throw new RangeError(`GPOS ${type === 4 ? 'mark' : 'mkmk'}: the ${c.name ?? ''} anchors (${marks.length} marks, ${bases.length} ${type === 4 ? 'bases' : 'marks under them'}) do not fit one subtable; splitting a chain is not built yet`);
  const sub = new BinWriter();
  o = 12;
  const offs = parts.map((p) => { const at = o; o += p.length; return at; });
  sub.u16(1).u16(offs[0]).u16(offs[1]).u16(1).u16(offs[2]).u16(offs[3]);
  for (const p of parts) sub.bytes(p);
  return sub.toBytes();
}

/**
 * An anchor table for a row [gid, x, y, xVar?, yVar?]: format 1, or format 3
 * when x or y varies, with VariationIndex tables (deltaFormat 0x8000) into
 * GDEF's item variation store after it; their offsets count from the anchor.
 */
function rowAnchor([, x, y, xv, yv]) {
  const w = new BinWriter();
  if (!xv?.device && !yv?.device) { w.u16(1).i16(x).i16(y); return w.toBytes(); }
  let o = 10;
  const xo = xv?.device ? o : 0; if (xo) o += 6;
  const yo = yv?.device ? o : 0;
  w.u16(3).i16(x).i16(y).u16(xo).u16(yo);
  for (const v of [xv, yv]) if (v?.device) w.u16(v.device.outer).u16(v.device.inner).u16(0x8000);
  return w.toBytes();
}

/**
 * GDEF with a glyph class definition (1 base, 3 mark, by glyph id): version 1.0,
 * or 1.3 with an item variation store when storeBytes is given (the deltas GPOS
 * kerning and anchors point into in a variable font).
 * @param {Map<number, number>} classes
 * @param {Uint8Array | null} [storeBytes]
 */
export function makeGDEF(classes, storeBytes = null) {
  return buildGDEF({ glyphClasses: classes, store: storeBytes });
}

function pairPos(firsts, pairs) {
  const n = firsts.length;
  const coverage = new BinWriter();
  coverage.u16(1).u16(n);
  for (const g of firsts) coverage.u16(g);
  const withDevice = firsts.some((g) => [...pairs.get(g).values()].some((v) => typeof v === 'object' && v.device));
  const w = new BinWriter();
  // valueFormat1: XAdvance, plus XAdvDevice in a variable font; valueFormat2: none.
  w.u16(1).u16(0).u16(withDevice ? 0x0044 : 0x0004).u16(0).u16(n);
  const offAt = w.length;
  for (let i = 0; i < n; i++) w.u16(0);
  const devices = new Map(); // "outer inner" -> [[where an offset to it is written, the PairSet it is from]]
  firsts.forEach((g, i) => {
    const pairSet = w.length;
    w.setU16(offAt + i * 2, pairSet);
    const row = [...pairs.get(g)].sort((a, b) => a[0] - b[0]);
    w.u16(row.length);
    for (const [g2, v] of row) {
      const value = typeof v === 'object' ? v.value : v;
      w.u16(g2).i16(value);
      if (!withDevice) continue;
      if (typeof v === 'object' && v.device) {
        const key = `${v.device.outer} ${v.device.inner}`;
        if (!devices.has(key)) devices.set(key, []);
        devices.get(key).push([w.length, pairSet]);
      }
      w.u16(0);
    }
  });
  w.setU16(2, w.length);
  w.bytes(coverage.toBytes());
  // VariationIndex tables (deltaFormat 0x8000), after everything else. In PairPos format 1 a
  // value record's device offset counts from the start of its PairSet table: fontTools 4.69.1
  // reads it so (otBase.readValueRecord with the PairSet's reader), and OTS rejects offsets from
  // the subtable start (checked 11 December 2026).
  for (const [key, at] of devices) {
    const [outer, inner] = key.split(' ').map(Number);
    for (const [a, pairSet] of at) w.setU16(a, w.length - pairSet);
    w.u16(outer).u16(inner).u16(0x8000);
  }
  return w.toBytes();
}

// ---------------------------------------------------------------- GSUB

/**
 * Lookups for Stemma's contextual alternates rule (src/core/alternates.js), feature calt:
 *   1. ChainContextSubst (type 6) format 3: backtrack = the defaults (class mode) or the
 *      same default (repeat mode, one subtable per pair), input = the default, then lookup 2;
 *   2. SingleSubst (type 1) format 2: each default -> its alternate, reached only from lookup 1.
 * A shaper matches the backtrack against glyphs it has already substituted, so a glyph turned
 * into its alternate no longer counts as a default for the glyph after it. Only the first goes
 * in the feature. rule: { mode: 'class' | 'repeat', pairs: [{ from: gid, to: gid }] }; [] with no pairs.
 * Spec: OpenType 1.9.1 GSUB chapter, LookupType 1 and 6, read 12 December 2026
 * (https://learn.microsoft.com/en-us/typography/opentype/spec/gsub).
 * @param {{ mode: string, pairs: { from: number, to: number }[] } | null} rule
 * @returns {GeneratedLookup[]}
 */
export function caltLookups(rule) {
  const pairs = [...(rule?.pairs ?? [])].sort((a, b) => a.from - b.from);
  if (!pairs.length) return [];
  const froms = pairs.map((p) => p.from);
  const cov = coverageTable(froms);
  const single = new BinWriter();
  single.u16(2).u16(6 + pairs.length * 2).u16(pairs.length);
  for (const p of pairs) single.u16(p.to);
  single.bytes(cov);
  const singleBytes = single.toBytes();
  const swap = new GeneratedLookup('GSUB', 1, () => [singleBytes]);
  const chain = new GeneratedLookup('GSUB', 6, (ctx) => {
    const then = ctx.index(swap);
    return rule.mode === 'repeat' ? froms.map((g) => chainOne([g], [g], then)) : [chainOne(froms, froms, then)];
  }, { maxContext: 1 });
  return [chain, swap];
}

/** ChainContextSubst format 3: one backtrack glyph and one input glyph, the input sent to lookup `then`. */
function chainOne(backtrack, input, then) {
  const back = coverageTable(backtrack), inp = coverageTable(input);
  const w = new BinWriter();
  w.u16(3).u16(1).u16(18).u16(1).u16(18 + back.length).u16(0).u16(1).u16(0).u16(then);
  w.bytes(back).bytes(inp);
  return w.toBytes();
}

/**
 * GSUB with Stemma's calt rule alone (no features.fea), registered for the DFLT and latn scripts.
 * @param {{ mode: string, pairs: { from: number, to: number }[] } | null} rule
 */
export function makeGSUB(rule) {
  const lookups = caltLookups(rule);
  if (!lookups.length) return null;
  return assembleLayout(lookups, featureEntries([['calt', lookups[0]]]));
}
