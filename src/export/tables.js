// The OpenType tables Stemma writes itself: head, hhea, maxp, OS/2, hmtx,
// cmap, name, post, glyf + loca and GPOS (kerning). The CFF table comes from
// opentype.js (src/export/compile.js). Each function takes plain data and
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

import { BinWriter } from './sfnt.js';
import { UNICODE_RANGES, MAC_GLYPH_NAMES } from './data.js';

export const otRound = (v) => Math.floor(v + 0.5);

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
    .u16(cps.length ? Math.min(Math.min(...cps), 0xffff) : 0).u16(cps.length ? Math.min(Math.max(...cps), 0xffff) : 0)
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

/** names: { [nameID]: string }; written for Windows, Unicode BMP, English (US). */
export function makeName(names) {
  const ids = Object.keys(names).map(Number).filter((id) => names[id] != null && names[id] !== '').sort((a, b) => a - b);
  const strings = ids.map((id) => {
    const s = String(names[id]);
    const out = new BinWriter(s.length * 2);
    for (let i = 0; i < s.length; i++) out.u16(s.charCodeAt(i));
    return out.toBytes();
  });
  const w = new BinWriter();
  w.u16(0).u16(ids.length).u16(6 + ids.length * 12);
  let off = 0;
  ids.forEach((id, i) => { w.u16(3).u16(1).u16(0x409).u16(id).u16(strings[i].length).u16(off); off += strings[i].length; });
  for (const s of strings) w.bytes(s);
  return w.toBytes();
}

// ---------------------------------------------------------------- post

/** post 3.0 (no glyph names, for CFF, which carries its own) or 2.0 (glyph names, for TrueType). */
export function makePost(info, glyphs, withNames) {
  const w = new BinWriter();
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

// ---------------------------------------------------------------- GPOS

const MAX_SUBTABLE = 0xfff0;

/**
 * GPOS with a `kern` lookup of PairPos format 1 subtables (x advance of the
 * first glyph), registered for the DFLT and latn scripts. pairs: Map(gid1 ->
 * Map(gid2 -> value)), where a value of a variable font is { value, device:
 * { outer, inner } }: the x advance plus a VariationIndex into GDEF's item
 * variation store. Subtables are split so each stays under 64 KB (their
 * PairSet offsets are 16-bit); when the lookup as a whole would pass 64 KB its
 * subtables go through Extension lookups (type 9), which have 32-bit offsets.
 */
export function makeGPOS(pairs, marks = null) {
  const lookups = [], features = [];
  const kern = kernLookup(pairs);
  const markLookups = [];
  for (const [tag, type, list] of [['mark', 4, marks?.base ?? []], ['mkmk', 6, marks?.mark ?? []]]) {
    for (const c of list) if (c.marks.length && c.bases.length) markLookups.push({ tag, bytes: markLookup(type, c) });
  }
  // Kerning first, as ufo2ft orders them, unless it is so large that the lookups after it
  // would be out of reach of the LookupList's 16-bit offsets; then the mark lookups go first.
  const kernFirst = !kern || kern.length < 0xf000;
  const order = kernFirst ? [...(kern ? [{ tag: 'kern', bytes: kern }] : []), ...markLookups] : [...markLookups, { tag: 'kern', bytes: kern }];
  for (const tag of ['kern', 'mark', 'mkmk']) {
    const ids = order.map((l, i) => (l.tag === tag ? i : -1)).filter((i) => i >= 0);
    if (ids.length) features.push({ tag, lookups: ids });
  }
  lookups.push(...order.map((l) => l.bytes));
  if (!lookups.length) return null;

  // ScriptList: DFLT and latn, each a default LangSys with every feature.
  const n = features.length;
  const langSys = 6 + 2 * n;
  const scripts = new BinWriter();
  scripts.u16(2);
  scripts.tag('DFLT').u16(14).tag('latn').u16(14 + 4 + langSys);
  for (let i = 0; i < 2; i++) {
    scripts.u16(4).u16(0); // Script: default LangSys right after it, no other languages
    scripts.u16(0).u16(0xffff).u16(n);
    for (let k = 0; k < n; k++) scripts.u16(k);
  }
  // FeatureList, by tag (kern, mark, mkmk are already in order).
  const fl = new BinWriter();
  fl.u16(n);
  let off = 2 + 6 * n;
  for (const f of features) { fl.tag(f.tag).u16(off); off += 4 + 2 * f.lookups.length; }
  for (const f of features) { fl.u16(0).u16(f.lookups.length); for (const i of f.lookups) fl.u16(i); }
  const ll = new BinWriter();
  ll.u16(lookups.length);
  let loff = 2 + 2 * lookups.length;
  for (const l of lookups) { ll.u16(loff); loff += l.length; }
  for (const l of lookups) ll.bytes(l);

  const sl = scripts.toBytes(), flb = fl.toBytes(), llb = ll.toBytes();
  const w = new BinWriter();
  w.u16(1).u16(0).u16(10).u16(10 + sl.length).u16(10 + sl.length + flb.length);
  w.bytes(sl).bytes(flb).bytes(llb);
  return w.toBytes();
}

/** The kern lookup: PairPos format 1 subtables, through Extension lookups past 64 KB. */
function kernLookup(pairs) {
  const firsts = [...pairs.keys()].filter((g) => pairs.get(g).size).sort((a, b) => a - b);
  if (!firsts.length) return null;
  const subtables = [];
  let chunk = [], size = 10;
  // A pair with a device takes 2 bytes more, and at most 6 for its VariationIndex table.
  const pairSetSize = (g) => 2 + [...pairs.get(g).values()].reduce((s, v) => s + (typeof v === 'object' ? 12 : 4), 0);
  for (const g of firsts) {
    const s = 2 + 2 + pairSetSize(g); // offset + coverage entry + pair set
    if (chunk.length && size + s > MAX_SUBTABLE) { subtables.push(pairPos(chunk, pairs)); chunk = []; size = 10; }
    chunk.push(g); size += s;
  }
  subtables.push(pairPos(chunk, pairs));

  const total = 6 + subtables.length * 2 + subtables.reduce((s, t) => s + t.length, 0);
  const extension = total > 0xffff;
  const lookup = new BinWriter();
  lookup.u16(extension ? 9 : 2).u16(0).u16(subtables.length);
  const offAt = lookup.length;
  for (let i = 0; i < subtables.length; i++) lookup.u16(0);
  if (extension) {
    // Extension subtables (8 bytes each) first, then the real subtables they point to.
    const extStart = lookup.length;
    let realOff = extStart + subtables.length * 8;
    subtables.forEach((t, i) => {
      lookup.setU16(offAt + i * 2, extStart + i * 8);
      lookup.u16(1).u16(2).u32(realOff - (extStart + i * 8));
      realOff += t.length;
    });
    for (const t of subtables) lookup.bytes(t);
  } else {
    subtables.forEach((t, i) => { lookup.setU16(offAt + i * 2, lookup.length); lookup.bytes(t); });
  }
  return lookup.toBytes();

}

/**
 * One MarkBasePos (type 4) or MarkMarkPos (type 6) lookup, format 1, for one
 * anchor name: c = { marks: [[gid, x, y]] (where each mark's _top is),
 * bases: [[gid, x, y]] (where each base's, or each earlier mark's, top is) }.
 * Both lay out alike: coverage of the marks, coverage of the bases, one mark
 * class, a MarkArray and a BaseArray (Mark2Array) of format 1 anchors.
 */
function markLookup(type, c) {
  const marks = [...c.marks].sort((a, b) => a[0] - b[0]);
  const bases = [...c.bases].sort((a, b) => a[0] - b[0]);
  const coverage = (rows) => { const w = new BinWriter(); w.u16(1).u16(rows.length); for (const [g] of rows) w.u16(g); return w.toBytes(); };
  const markArray = new BinWriter();
  markArray.u16(marks.length);
  const markAnchors = marks.map(anchorTable);
  let o = 2 + marks.length * 4;
  for (const a of markAnchors) { markArray.u16(0).u16(o); o += a.length; } // class 0, anchor offset from the MarkArray
  for (const a of markAnchors) markArray.bytes(a);
  const baseArray = new BinWriter();
  baseArray.u16(bases.length);
  const baseAnchors = bases.map(anchorTable);
  o = 2 + bases.length * 2;
  for (const a of baseAnchors) { baseArray.u16(o); o += a.length; }
  for (const a of baseAnchors) baseArray.bytes(a);
  const parts = [coverage(marks), coverage(bases), markArray.toBytes(), baseArray.toBytes()];
  // Anchor offsets are 16-bit; one subtable per chain holds about 10,000 static or 2,700 varying anchors.
  if (o > 0xffff || parts[2].length > 0xffff) throw new RangeError(`GPOS ${type === 4 ? 'mark' : 'mkmk'}: the ${c.name ?? ''} anchors (${marks.length} marks, ${bases.length} ${type === 4 ? 'bases' : 'marks under them'}) do not fit one subtable; splitting a chain is not built yet`);
  const sub = new BinWriter();
  o = 12;
  const offs = parts.map((p) => { const at = o; o += p.length; return at; });
  sub.u16(1).u16(offs[0]).u16(offs[1]).u16(1).u16(offs[2]).u16(offs[3]);
  for (const p of parts) sub.bytes(p);
  const lookup = new BinWriter();
  lookup.u16(type).u16(0).u16(1).u16(8).bytes(sub.toBytes());
  return lookup.toBytes();
}

/**
 * An anchor table for a row [gid, x, y, xVar?, yVar?]: format 1, or format 3
 * when x or y varies, with VariationIndex tables (deltaFormat 0x8000) into
 * GDEF's item variation store after it; their offsets count from the anchor.
 */
function anchorTable([, x, y, xv, yv]) {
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
 */
export function makeGDEF(classes, storeBytes = null) {
  const rows = [...classes].filter(([, c]) => c).sort((a, b) => a[0] - b[0]);
  if (!rows.length && !storeBytes) return null;
  const ranges = [];
  for (const [g, c] of rows) {
    const last = ranges.at(-1);
    if (last && last[1] === g - 1 && last[2] === c) last[1] = g;
    else ranges.push([g, g, c]);
  }
  const head = storeBytes ? 18 : 12;
  const classDef = new BinWriter();
  if (ranges.length) { classDef.u16(2).u16(ranges.length); for (const [a, b, c] of ranges) classDef.u16(a).u16(b).u16(c); }
  const cd = classDef.toBytes();
  const w = new BinWriter();
  w.u16(1).u16(storeBytes ? 3 : 0).u16(cd.length ? head : 0).u16(0).u16(0).u16(0);
  if (storeBytes) w.u16(0).u32(head + cd.length);
  w.bytes(cd);
  if (storeBytes) w.bytes(storeBytes);
  return w.toBytes();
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

/** A Coverage table, format 1 (glyph list); gids are sorted here. */
function coverage(gids) {
  const sorted = [...gids].sort((a, b) => a - b);
  const w = new BinWriter(4 + sorted.length * 2);
  w.u16(1).u16(sorted.length);
  for (const g of sorted) w.u16(g);
  return w.toBytes();
}

/** ChainContextSubst format 3: one backtrack glyph and one input glyph, the input sent to lookup `then`. */
function chainOne(backtrack, input, then) {
  const back = coverage(backtrack), inp = coverage(input);
  const w = new BinWriter();
  w.u16(3).u16(1).u16(18).u16(1).u16(18 + back.length).u16(0).u16(1).u16(0).u16(then);
  w.bytes(back).bytes(inp);
  return w.toBytes();
}

/** A Lookup table of one type over its subtables (16-bit offsets from the lookup). */
function lookupOf(type, subtables) {
  const w = new BinWriter();
  w.u16(type).u16(0).u16(subtables.length);
  let off = 6 + subtables.length * 2;
  for (const t of subtables) { w.u16(off); off += t.length; }
  for (const t of subtables) w.bytes(t);
  if (w.length > 0xffff) throw new Error('GSUB: the contextual alternates rule is too large for one lookup (over 64 KB)');
  return w.toBytes();
}

/**
 * GSUB for Stemma's contextual alternates rule (src/core/alternates.js): one `calt` feature,
 * registered for the DFLT and latn scripts (default language), with
 *   lookup 0  ChainContextSubst (type 6) format 3: backtrack = the defaults (class mode) or the
 *             same default (repeat mode, one subtable per pair), input = the default, then lookup 1;
 *   lookup 1  SingleSubst (type 1) format 2: each default -> its alternate, reached only from lookup 0.
 * A shaper matches the backtrack against glyphs it has already substituted, so a glyph turned
 * into its alternate no longer counts as a default for the glyph after it.
 * rule: { mode: 'class' | 'repeat', pairs: [{ from: gid, to: gid }] }. Null with no pairs.
 * Spec: OpenType 1.9.1 GSUB chapter, LookupType 1 and 6, read 12 December 2026
 * (https://learn.microsoft.com/en-us/typography/opentype/spec/gsub).
 */
export function makeGSUB(rule) {
  const pairs = [...(rule?.pairs ?? [])].sort((a, b) => a.from - b.from);
  if (!pairs.length) return null;
  const froms = pairs.map((p) => p.from);
  const contexts = rule.mode === 'repeat' ? froms.map((g) => chainOne([g], [g], 1)) : [chainOne(froms, froms, 1)];
  const cov = coverage(froms);
  const single = new BinWriter();
  single.u16(2).u16(6 + pairs.length * 2).u16(pairs.length);
  for (const p of pairs) single.u16(p.to);
  single.bytes(cov);
  const lookups = [lookupOf(6, contexts), lookupOf(1, [single.toBytes()])];

  const scripts = new BinWriter();
  scripts.u16(2);
  scripts.tag('DFLT').u16(14).tag('latn').u16(14 + 12);
  for (let i = 0; i < 2; i++) scripts.u16(4).u16(0).u16(0).u16(0xffff).u16(1).u16(0); // Script (4 bytes) + LangSys (8)
  const features = new BinWriter();
  features.u16(1).tag('calt').u16(8).u16(0).u16(1).u16(0);
  const list = new BinWriter();
  list.u16(lookups.length);
  let off = 2 + lookups.length * 2;
  for (const l of lookups) { list.u16(off); off += l.length; }
  for (const l of lookups) list.bytes(l);

  const sl = scripts.toBytes(), fl = features.toBytes(), ll = list.toBytes();
  const w = new BinWriter();
  w.u16(1).u16(0).u16(10).u16(10 + sl.length).u16(10 + sl.length + fl.length);
  w.bytes(sl).bytes(fl).bytes(ll);
  return w.toBytes();
}
