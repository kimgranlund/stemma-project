// The OpenType tables of a variable font that static fonts do not have: fvar,
// avar, STAT, gvar, HVAR, MVAR and the item variation store that HVAR, MVAR
// and GDEF share. Each function takes plain data and returns a Uint8Array.
//
// Sources: OpenType 1.9.1, the fvar, avar, STAT, gvar, HVAR, MVAR and GDEF
// chapters and "OpenType Font Variations Common Table Formats" (item variation
// stores, packed deltas, packed point numbers), learn.microsoft.com/typography,
// as read when writing the static export; learn.microsoft.com was not reachable
// from the build session on 11 December 2026, so the layouts here were checked
// against fontTools 4.69.1, read that day (fontTools/varLib/__init__.py, which
// fontmake uses to decide what goes in these tables, and the table readers in
// fontTools/ttLib/tables/: TupleVariation.py for packed deltas and point
// numbers, otData.py for STAT, HVAR, MVAR, GDEF and the item variation store),
// and by running every font through fontTools and OTS (scripts/check-fonts.py).
//
// A region is one [start, peak, end] per axis, in normalized coordinates, in
// fvar axis order. An axis a region does not depend on is [0, 0, 0].

import { BinWriter } from './sfnt.js';

// ---------------------------------------------------------------- fvar

/**
 * axes: [{ tag, min, default, max, nameID }] in user coordinates.
 * instances: [{ nameID, coords: [user value per axis] }].
 */
export function makeFvar(axes, instances) {
  const w = new BinWriter();
  const axisCount = axes.length;
  w.u16(1).u16(0).u16(16).u16(2).u16(axisCount).u16(20).u16(instances.length).u16(4 + axisCount * 4);
  for (const a of axes) w.tag(a.tag).fixed(a.min).fixed(a.default).fixed(a.max).u16(0).u16(a.nameID);
  for (const inst of instances) {
    w.u16(inst.nameID).u16(0);
    for (const v of inst.coords) w.fixed(v);
  }
  return w.toBytes();
}

// ---------------------------------------------------------------- avar

/**
 * segments: per fvar axis, [[from, to]] in normalized coordinates (user to
 * design). -1, 0 and 1 map to themselves and are added when missing, as
 * fontTools writes them. Null when every axis maps straight through.
 */
export function makeAvar(segments) {
  if (segments.every((s) => s.every(([a, b]) => a === b))) return null;
  const w = new BinWriter();
  w.u16(1).u16(0).u16(0).u16(segments.length);
  for (const s of segments) {
    const map = new Map([[-1, -1], [0, 0], [1, 1]]);
    for (const [a, b] of s) map.set(a, b);
    const pairs = [...map].sort((p, q) => p[0] - q[0]);
    w.u16(pairs.length);
    for (const [a, b] of pairs) w.f2dot14(a).f2dot14(b);
  }
  return w.toBytes();
}

// ---------------------------------------------------------------- STAT

/**
 * STAT 1.1 with a design axis record per axis and the given axis values: none names the axes only
 * (fontTools varLib's fallback); the italic link adds an `ital` axis with one value (issue #85).
 * @param {{ tag: string, nameID: number }[]} axes
 * @param {number} [elidedFallbackNameID]
 * @param {{ axisIndex: number, nameID: number, value: number, flags?: number, linkedValue?: number }[]} [values]
 */
export function makeSTAT(axes, elidedFallbackNameID = 2, values = []) {
  // STAT 1.1: header (20 bytes), design axis records (8 bytes each), then the axis value offsets
  // (Offset16, from the start of that array) and the axis value tables. Format 1 names one value
  // of one axis; format 3 adds linkedValue, the style it links to (ital 0 links to ital 1).
  const w = new BinWriter();
  const valuesAt = values.length ? 20 + axes.length * 8 : 0;
  w.u16(1).u16(1).u16(8).u16(axes.length).u32(20).u16(values.length).u32(valuesAt).u16(elidedFallbackNameID);
  axes.forEach((a, i) => w.tag(a.tag).u16(a.nameID).u16(i));
  let at = values.length * 2;
  for (const v of values) { w.u16(at); at += v.linkedValue === undefined ? 12 : 16; }
  for (const v of values) {
    w.u16(v.linkedValue === undefined ? 1 : 3).u16(v.axisIndex).u16(v.flags ?? 0).u16(v.nameID).fixed(v.value);
    if (v.linkedValue !== undefined) w.fixed(v.linkedValue);
  }
  return w.toBytes();
}

// ---------------------------------------------------------------- packed deltas (gvar)

/**
 * Packed deltas, as fontTools 4.69.1 compiles them (TupleVariation.compileDeltaValues_, read
 * 16 December 2026): runs of zeros, of bytes and of words, written 64 to a header. A byte run
 * keeps a single zero and ends at two; a word run ends at a zero or at two byte-sized values. A
 * run is found whole and then split into 64s, so a zero that lands on a split stays in its run.
 * @param {number[]} deltas
 * @returns {Uint8Array}
 */
export function packDeltas(deltas) {
  const w = new BinWriter(deltas.length * 2 + 8);
  const n = deltas.length;
  const isByte = (v) => v >= -128 && v <= 127;
  /** Writes deltas[i, k) under headers of at most 64, each header flag | (count - 1). */
  const chunks = (i, k, flag, put) => {
    for (let s = i; s < k; s += 64) {
      const e = Math.min(k, s + 64);
      w.u8(flag | (e - s - 1));
      for (let j = s; j < e; j++) put(deltas[j]);
    }
  };
  let i = 0;
  while (i < n) {
    let k = i;
    if (deltas[i] === 0) {
      while (k < n && deltas[k] === 0) k++;
      chunks(i, k, 0x80, () => {});
    } else if (isByte(deltas[i])) {
      while (k < n && isByte(deltas[k]) && !(deltas[k] === 0 && k + 1 < n && deltas[k + 1] === 0)) k++;
      chunks(i, k, 0, (v) => w.i8(v));
    } else {
      while (k < n && deltas[k] !== 0 && !(isByte(deltas[k]) && k + 1 < n && isByte(deltas[k + 1]))) {
        if (deltas[k] < -0x8000 || deltas[k] > 0x7fff) throw new RangeError(`gvar: a delta of ${deltas[k]} does not fit 16 bits; a variable font's outlines vary by at most 32,767 units between masters`);
        k++;
      }
      chunks(i, k, 0x40, (v) => w.i16(v));
    }
    i = k;
  }
  return w.toBytes();
}

// ---------------------------------------------------------------- gvar

const EMBEDDED_PEAK_TUPLE = 0x8000, INTERMEDIATE_REGION = 0x4000, PRIVATE_POINT_NUMBERS = 0x2000, SHARED_POINT_NUMBERS = 0x8000;
const POINTS_ARE_WORDS = 0x80;

/**
 * Packed point numbers, as fontTools 4.69.1 compiles them (TupleVariation.compilePoints, read
 * 16 December 2026): the count in one or two bytes, then runs of at most 128 point numbers, each
 * the difference from the one before, in bytes while they fit and in words once a run needs one.
 * null (every point) is the single byte 0.
 * @param {number[] | null} points sorted point indices, or null for every point
 * @returns {Uint8Array}
 */
export function packPoints(points) {
  if (!points || !points.length) return new Uint8Array([0]);
  const out = [];
  const n = points.length;
  if (n < 0x80) out.push(n); else out.push((n >> 8) | 0x80, n & 0xff);
  let pos = 0, last = 0;
  while (pos < n) {
    let run = 0, bytes = null;
    const header = out.length;
    out.push(0);
    while (pos < n && run <= 127) {
      const delta = points[pos] - last;
      if (bytes === null) bytes = delta >= 0 && delta <= 0xff;
      if (bytes && (delta > 0xff || delta < 0)) break;
      if (bytes) out.push(delta); else out.push((delta >> 8) & 0xff, delta & 0xff);
      last = points[pos];
      pos++;
      run++;
    }
    out[header] = bytes ? run - 1 : (run - 1) | POINTS_ARE_WORDS;
  }
  return new Uint8Array(out);
}

/** Whether a region needs its start and end written (they are not the ones its peak implies). */
const intermediate = (region) => region.some(([s, p, e]) => s !== Math.min(p, 0) || e !== Math.max(p, 0));

/**
 * @typedef {{ region: number[][], dx: number[], dy: number[], points?: number[] | null }} GlyphTuple
 * One region's deltas for a glyph: dx and dy hold one delta per point, phantom points included;
 * points, when given, are the sorted indices of the deltas written (the rest are inferred by IUP),
 * and null or absent means every point.
 */

/** A tuple's packed deltas: those of its points only. */
function tupleDeltas(t) {
  const pick = (d) => (t.points ? t.points.map((i) => d[i]) : d);
  const dx = packDeltas(pick(t.dx)), dy = packDeltas(pick(t.dy));
  const out = new Uint8Array(dx.length + dy.length);
  out.set(dx); out.set(dy, dx.length);
  return out;
}

/** A region's peak as gvar writes it: one F2DOT14 per axis, in hex, so keys sort as fontTools sorts bytes. */
function peakKey(region) {
  const w = new BinWriter();
  for (const [, p] of region) w.f2dot14(p);
  return Array.from(w.toBytes(), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The most shared tuples gvar can point to: a tuple index has 12 bits. */
const MAX_SHARED_TUPLES = 0x1000;

/**
 * The peaks gvar's header shares, as fontTools 4.69.1 picks them (compileSharedTuples, read
 * 16 December 2026): count every tuple's peak across all glyphs, take the 4,096 most common
 * (ties in first-seen order), order them by count, most first, then by their bytes, and keep
 * those used more than once.
 * @param {GlyphTuple[][]} glyphs
 * @returns {string[]} peak keys (see peakKey), in shared-tuple index order
 */
export function sharedTuples(glyphs) {
  const count = new Map();
  for (const tuples of glyphs) for (const t of tuples) { const k = peakKey(t.region); count.set(k, (count.get(k) ?? 0) + 1); }
  const common = [...count].sort((a, b) => b[1] - a[1]).slice(0, MAX_SHARED_TUPLES);
  common.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return common.filter(([, n]) => n > 1).map(([k]) => k);
}

/**
 * One glyph's variation data, laid out as fontTools 4.69.1 compiles it
 * (compileTupleVariationStore, read 16 December 2026): the point set that saves the most bytes is
 * shared (the first such set when several tie), and every other tuple carries its own point
 * numbers. A tuple whose peak is in shared (peak key to index, from sharedTuples) points to it by
 * index; any other embeds its peak. With no shared map, every peak is embedded.
 * @param {GlyphTuple[]} tuples
 * @param {Map<string, number>} [shared]
 */
export function glyphVariationData(tuples, shared = new Map()) {
  const keyOf = (t) => (t.points ? t.points.join(',') : '*');
  const sets = new Map();
  for (const t of tuples) {
    const k = keyOf(t);
    if (!sets.has(k)) sets.set(k, { packed: packPoints(t.points ?? null), count: 0 });
    sets.get(k).count++;
  }
  let sharedPoints = null, best = -Infinity;
  for (const [k, v] of sets) {
    const saving = v.packed.length * (v.count - 1);
    if (saving > best) { best = saving; sharedPoints = k; }
  }
  const headers = new BinWriter();
  const data = new BinWriter();
  data.bytes(sets.get(sharedPoints).packed);
  for (const t of tuples) {
    const own = keyOf(t) !== sharedPoints;
    const body = new BinWriter();
    if (own) body.bytes(sets.get(keyOf(t)).packed);
    body.bytes(tupleDeltas(t));
    const inter = intermediate(t.region);
    const index = shared.get(peakKey(t.region));
    headers.u16(body.length).u16((index ?? EMBEDDED_PEAK_TUPLE) | (inter ? INTERMEDIATE_REGION : 0) | (own ? PRIVATE_POINT_NUMBERS : 0));
    if (index === undefined) for (const [, p] of t.region) headers.f2dot14(p);
    if (inter) {
      for (const [s] of t.region) headers.f2dot14(s);
      for (const [, , e] of t.region) headers.f2dot14(e);
    }
    data.bytes(body.toBytes());
  }
  const w = new BinWriter();
  w.u16(SHARED_POINT_NUMBERS | tuples.length).u16(4 + headers.length);
  w.bytes(headers.toBytes()).bytes(data.toBytes());
  return w.toBytes();
}

/**
 * gvar: glyphs is one tuple list per glyph id (empty for a glyph that does not vary). Laid out as
 * fontTools 4.69.1 compiles the table (table__g_v_a_r.compile, read 16 December 2026): the header,
 * the glyph data offsets, the shared tuples, then each glyph's data padded to an even length.
 * Offsets are 16-bit (stored halved) when the last one is at most 0x1FFFE, else 32-bit.
 */
export function makeGvar(axisCount, glyphs) {
  const shared = sharedTuples(glyphs);
  const index = new Map(shared.map((k, i) => [k, i]));
  const bodies = glyphs.map((tuples) => (tuples.length ? glyphVariationData(tuples, index) : new Uint8Array(0)));
  const offsets = [0];
  for (const b of bodies) offsets.push(offsets.at(-1) + b.length + (b.length & 1));
  const long = offsets.at(-1) > 0xffff * 2;
  const sharedAt = 20 + (long ? 4 : 2) * offsets.length;
  const dataAt = sharedAt + 2 * axisCount * shared.length;
  const w = new BinWriter(dataAt);
  w.u16(1).u16(0).u16(axisCount).u16(shared.length).u32(sharedAt).u16(glyphs.length).u16(long ? 1 : 0).u32(dataAt);
  for (const o of offsets) { if (long) w.u32(o); else w.u16(o >> 1); }
  for (const k of shared) for (let i = 0; i < k.length; i += 2) w.u8(parseInt(k.slice(i, i + 2), 16));
  for (const b of bodies) { w.bytes(b); if (b.length & 1) w.u8(0); }
  return w.toBytes();
}

// ---------------------------------------------------------------- item variation store

/** The most items one ItemVariationData holds: its itemCount and the inner indices are 16-bit. */
export const MAX_VARDATA_ITEMS = 0xffff;

/**
 * An item variation store. rows: one delta per region for each item. With
 * direct, items keep their order in one ItemVariationData (HVAR's implicit
 * glyph id mapping); otherwise equal rows share an item, and past 65,535
 * distinct rows the items go on into further ItemVariationData tables (outer
 * 1, 2 ...), each listing only the regions its own items use. Returns the bytes
 * and each row's { outer, inner }.
 */
export function makeVarStore(regions, rows, { direct = false, maxItems = MAX_VARDATA_ITEMS } = {}) {
  if (!(maxItems >= 1 && maxItems <= MAX_VARDATA_ITEMS)) throw new RangeError(`item variation store: maxItems must be 1 to ${MAX_VARDATA_ITEMS}`);
  const axisCount = regions[0]?.length ?? 0;
  const chunks = [[]], index = [];
  const seen = new Map();
  for (const r of rows) {
    const key = r.join(',');
    if (!direct && seen.has(key)) { index.push(seen.get(key)); continue; }
    if (chunks.at(-1).length >= maxItems) {
      if (direct) throw new RangeError(`item variation store: more than ${maxItems} items in one implicitly mapped table`);
      if (chunks.length >= 0xffff) throw new RangeError('item variation store: more than 65535 ItemVariationData tables');
      chunks.push([]);
    }
    const at = { outer: chunks.length - 1, inner: chunks.at(-1).length };
    seen.set(key, at);
    index.push(at);
    chunks.at(-1).push(r);
  }
  const regionList = new BinWriter();
  regionList.u16(axisCount).u16(regions.length);
  for (const reg of regions) for (const [s, p, e] of reg) regionList.f2dot14(s).f2dot14(p).f2dot14(e);
  const vds = chunks.map((items) => varData(regions, items));
  const rl = regionList.toBytes();
  const w = new BinWriter();
  const head = 8 + 4 * vds.length;
  w.u16(1).u32(head).u16(vds.length);
  let off = head + rl.length;
  for (const vd of vds) { w.u32(off); off += vd.length; }
  w.bytes(rl);
  for (const vd of vds) w.bytes(vd);
  return { bytes: w.toBytes(), index };
}

/** One ItemVariationData: only regions some item uses, the ones whose deltas need 16 bits first. */
function varData(regions, items) {
  const cols = regions.map((_, i) => i).filter((i) => items.some((r) => r[i] !== 0));
  const isWord = (i) => items.some((r) => r[i] < -128 || r[i] > 127);
  const words = cols.filter(isWord), bytes = cols.filter((i) => !isWord(i));
  const order = [...words, ...bytes];
  const w = new BinWriter();
  w.u16(items.length).u16(words.length).u16(order.length);
  for (const i of order) w.u16(i);
  for (const r of items) {
    for (const i of words) {
      if (r[i] < -0x8000 || r[i] > 0x7fff) throw new RangeError(`item variation store: a delta of ${r[i]} does not fit 16 bits`);
      w.i16(r[i]);
    }
    for (const i of bytes) w.i8(r[i]);
  }
  return w.toBytes();
}

// ---------------------------------------------------------------- HVAR, MVAR, GDEF

/** HVAR with advance width deltas only, mapped implicitly by glyph id. rows: one row per glyph id. */
export function makeHvar(regions, rows) {
  const store = makeVarStore(regions, rows, { direct: true }).bytes;
  const w = new BinWriter();
  w.u16(1).u16(0).u32(20).u32(0).u32(0).u32(0);
  w.bytes(store);
  return w.toBytes();
}

/** MVAR. records: [{ tag, row }] (a row of deltas per region); null when there are none. */
export function makeMvar(regions, records) {
  if (!records.length) return null;
  const sorted = [...records].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const store = makeVarStore(regions, sorted.map((r) => r.row));
  const head = 12 + sorted.length * 8;
  const w = new BinWriter();
  w.u16(1).u16(0).u16(0).u16(8).u16(sorted.length).u16(head);
  sorted.forEach((r, i) => w.tag(r.tag).u16(store.index[i].outer).u16(store.index[i].inner));
  w.bytes(store.bytes);
  return w.toBytes();
}
