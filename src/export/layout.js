// OpenType layout tables (GSUB, GPOS, GDEF) from lookups: the binary side of
// the feature compiler, shared by features.fea's lookups (feaBuild.js) and the
// ones Stemma generates (kerning, mark attachment, contextual alternates).
//
//   assembleLayout(lookups, features, { params, keepEmpty, variations })  -> GSUB or GPOS bytes, or null when empty
//   buildGDEF({ glyphClasses, attach, ligCarets, markAttach, markSets, store }) -> GDEF bytes or null
//   coverageTable(gids), classDefTable(Map gid -> class), valueFormat(values), writeValue(w, v, format),
//   anchorTable(anchor), maxContext(lookups)
//
// A lookup is { table: 'GSUB' | 'GPOS', type, flag, markFilterSet, extension, subtables(ctx) -> [bytes],
// maxContext() -> n }; ctx.index(lookup) gives another lookup's final index, so chained rules can
// call lookups whose place in the list is decided here. A feature entry is
// { script, lang, tag, lookups: [lookup], required }.
// Layout: OpenType 1.9.1, "OpenType Layout Common Table Formats", GSUB and GPOS chapters
// (https://learn.microsoft.com/en-us/typography/opentype/spec/chapter2, read 12 December 2026).
// Ordering (features by tag, then language, then script; scripts and languages by tag; one feature
// record per tag and set of lookups) follows fontTools feaLib 4.69.1, builder.py makeTable.

import { BinWriter } from './sfnt.js';

/** @typedef {{ table: 'GSUB' | 'GPOS', type: number, flag: number, markFilterSet: number | null, extension: boolean, subtables: (ctx: { index: (l: Lookup) => number }) => Uint8Array[], maxContext: () => number }} Lookup */
/** @typedef {{ script: string, lang: string, tag: string, lookups: Lookup[], required?: boolean }} FeatureEntry */

/**
 * A Coverage table: format 1 (a list) or 2 (ranges), whichever is smaller.
 * @param {Iterable<number>} gids
 * @returns {Uint8Array}
 */
export function coverageTable(gids) {
  const sorted = [...new Set(gids)].sort((a, b) => a - b);
  const ranges = [];
  sorted.forEach((g, i) => {
    const last = ranges.at(-1);
    if (last && last[1] === g - 1) last[1] = g;
    else ranges.push([g, g, i]);
  });
  const w = new BinWriter(4 + sorted.length * 2);
  if (4 + ranges.length * 6 < 4 + sorted.length * 2) {
    w.u16(2).u16(ranges.length);
    for (const [a, b, i] of ranges) w.u16(a).u16(b).u16(i);
  } else {
    w.u16(1).u16(sorted.length);
    for (const g of sorted) w.u16(g);
  }
  return w.toBytes();
}

/**
 * A ClassDef table from gid -> class (class 0 left out): format 1 or 2, whichever is smaller.
 * @param {Map<number, number>} classes
 * @returns {Uint8Array}
 */
export function classDefTable(classes) {
  const rows = [...classes].filter(([, c]) => c).sort((a, b) => a[0] - b[0]);
  const ranges = [];
  for (const [g, c] of rows) {
    const last = ranges.at(-1);
    if (last && last[1] === g - 1 && last[2] === c) last[1] = g;
    else ranges.push([g, g, c]);
  }
  const span = rows.length ? rows.at(-1)[0] - rows[0][0] + 1 : 0;
  const w = new BinWriter();
  if (rows.length && 6 + span * 2 < 4 + ranges.length * 6) {
    const by = new Map(rows);
    w.u16(1).u16(rows[0][0]).u16(span);
    for (let g = rows[0][0]; g < rows[0][0] + span; g++) w.u16(by.get(g) ?? 0);
  } else {
    w.u16(2).u16(ranges.length);
    for (const [a, b, c] of ranges) w.u16(a).u16(b).u16(c);
  }
  return w.toBytes();
}

/** @type {['xPlacement' | 'yPlacement' | 'xAdvance' | 'yAdvance', number, number][]} field, its ValueFormat bit and its device bit */
const VALUE_FIELDS = [['xPlacement', 1, 0x10], ['yPlacement', 2, 0x20], ['xAdvance', 4, 0x40], ['yAdvance', 8, 0x80]];

/**
 * A coordinate of a value record or anchor: a number, or a variable one from features.fea
 * ({ value, device, key }: the default value, the VariationIndex it fills once the GDEF item
 * variation store is built, and a key that is the same for equal scalars; feaScalars.js).
 * @typedef {number | { value: number, device: { outer: number, inner: number }, key?: string }} Coordinate
 */

/** The default value of a coordinate. @param {Coordinate | null | undefined} c */
export const coordinateValue = (c) => (c && typeof c === 'object' ? c.value : c ?? 0);
/** A coordinate as a comparable string. @param {Coordinate | null | undefined} c */
export const coordinateKey = (c) => (c && typeof c === 'object' ? `${c.value}|${c.key ?? ''}` : String(c ?? 0));
const deviceOf = (c) => (c && typeof c === 'object' ? c.device : null);

/**
 * The ValueFormat that holds every non-zero field of these value records (null ones skipped), and
 * the device bit of each variable field.
 * @param {Iterable<Value | null | undefined>} values
 */
export function valueFormat(values) {
  let f = 0;
  for (const v of values) if (v) for (const [k, bit, dbit] of VALUE_FIELDS) if (v[k]) { f |= bit; if (deviceOf(v[k])) f |= dbit; }
  return f;
}

/** @typedef {{ xPlacement?: Coordinate, yPlacement?: Coordinate, xAdvance?: Coordinate, yAdvance?: Coordinate }} Value */

/**
 * Offsets to VariationIndex device tables, written once the table they count from is complete:
 * note() leaves a 16-bit placeholder, flush() appends each distinct device and fills the
 * placeholders with its offset from `base` (where that table starts in the writer).
 */
export class DeviceSink {
  constructor(base = 0) { this.base = base; /** @type {[number, { outer: number, inner: number }][]} */ this.at = []; }
  /** @param {BinWriter} w @param {{ outer: number, inner: number }} device */
  note(w, device) { this.at.push([w.length, device]); w.u16(0); }
  /** @param {BinWriter} w */
  flush(w) {
    const seen = new Map();
    for (const [pos, d] of this.at) {
      const k = `${d.outer} ${d.inner}`;
      if (!seen.has(k)) { seen.set(k, w.length - this.base); w.u16(d.outer).u16(d.inner).u16(0x8000); }
      w.setU16(pos, seen.get(k));
    }
    this.at = [];
  }
}

/**
 * A ValueRecord in the given format. A device field needs a sink for its offset.
 * @param {BinWriter} w
 * @param {Value | null | undefined} v
 * @param {number} format
 * @param {DeviceSink | null} [devices]
 */
export function writeValue(w, v, format, devices = null) {
  for (const [k, bit] of VALUE_FIELDS) if (format & bit) w.i16(coordinateValue(v?.[k]));
  for (const [k, , dbit] of VALUE_FIELDS) {
    if (!(format & dbit)) continue;
    const d = deviceOf(v?.[k]);
    if (d && devices) devices.note(w, d); else w.u16(0);
  }
}

/**
 * An Anchor table: format 1, 2 with a contour point, or 3 when a coordinate is variable (its device
 * tables follow, offsets from the anchor's start).
 * @param {{ x: Coordinate, y: Coordinate, point?: number | null }} a
 */
export function anchorTable(a) {
  const w = new BinWriter(8);
  const dx = deviceOf(a.x), dy = deviceOf(a.y);
  if (dx || dy) {
    const sink = new DeviceSink(0);
    w.u16(3).i16(coordinateValue(a.x)).i16(coordinateValue(a.y));
    for (const d of [dx, dy]) if (d) sink.note(w, d); else w.u16(0);
    sink.flush(w);
  } else if (a.point != null) w.u16(2).i16(coordinateValue(a.x)).i16(coordinateValue(a.y)).u16(a.point);
  else w.u16(1).i16(coordinateValue(a.x)).i16(coordinateValue(a.y));
  return w.toBytes();
}

/** A lookup Stemma generated itself (kerning, anchors, calt), already built by glyph id. */
export class GeneratedLookup {
  /**
   * @param {'GSUB' | 'GPOS'} table
   * @param {number} type
   * @param {(ctx: { index: (l: any) => number }) => Uint8Array[]} build
   * @param {{ flag?: number, maxContext?: number, filter?: number[] | null, classes?: Map<number, number> | null }} [opts] filter: the glyph ids of a mark
   *   filtering set, which the feature compiler numbers and sets (UseMarkFilteringSet) when it places the lookup;
   *   classes: the GDEF glyph classes (gid -> 1 base, 3 mark) the lookup implies, used only when it is placed
   */
  constructor(table, type, build, { flag = 0, maxContext: mc = 1, filter = null, classes = null } = {}) {
    this.table = table; this.type = type; this.build = build; this.flag = flag; this.markFilterSet = null; this.extension = false; this.mc = mc; this.filter = filter; this.classes = classes;
  }
  /** @param {{ index: (l: any) => number }} ctx */
  subtables(ctx) { return this.build(ctx); }
  maxContext() { return this.mc; }
  alternateGlyphs() { return new Map(); }
}

const EXTENSION = { GSUB: 7, GPOS: 9 };

/**
 * One layout table (GSUB or GPOS) from its lookups, in order, and its feature entries. params:
 * Map(feature tag -> FeatureParams bytes). Lookups go through Extension lookups (type 7 or 9) when
 * one asks for it, or when the table would not fit its 16-bit offsets otherwise; then every lookup
 * is an extension and the subtables sit after all of them, reached by 32-bit offsets.
 * @param {Lookup[]} lookups
 * @param {FeatureEntry[]} features
 * variations: FeatureVariations (version 1.1 of the table), as fontTools varLib addFeatureVariationsRaw
 * writes them (featureVars.py, 4.69.1, read 12 December 2026): [{ conditions: [{ axisIndex, min, max }],
 * swaps: [{ tags, processLast, lookups }] }]; each swap replaces every feature record whose tag is in
 * its tags with one holding the swap's lookups before the record's own (after them when processLast).
 * @param {{ params?: Map<string, Uint8Array>, keepEmpty?: Set<string>, variations?: FeatureVariation[] | null }} [opts]
 * @returns {Uint8Array | null}
 */
export function assembleLayout(lookups, features, { params = new Map(), keepEmpty = new Set(), variations = null } = {}) {
  if (!lookups.length && !features.some((f) => keepEmpty.has(f.tag))) return null;
  const tableTag = lookups[0]?.table;
  const indexOf = new Map(lookups.map((l, i) => [l, i]));
  const ctx = { index: (l) => { const i = indexOf.get(l); if (i == null) throw new Error('layout: a rule calls a lookup that is not in this table'); return i; } };

  // FeatureList: one record per tag and set of lookups, sorted as feaLib sorts.
  const keyed = features.map((f) => ({ ...f, ids: [...new Set(f.lookups.map((l) => indexOf.get(l)).filter((i) => i != null))] }));
  keyed.sort((a, b) => cmp(a.tag, b.tag) || cmp(a.lang, b.lang) || cmp(a.script, b.script) || cmpList(a.ids, b.ids));
  const records = [], recordOf = new Map(), scripts = new Map();
  for (const f of keyed) {
    if (!f.ids.length && !keepEmpty.has(f.tag)) continue;
    const key = `${f.tag}|${[...f.ids].sort((a, b) => a - b).join(',')}`;
    let idx = recordOf.get(key);
    if (idx == null) { idx = records.length; records.push({ tag: f.tag, ids: f.ids }); recordOf.set(key, idx); }
    if (!scripts.has(f.script)) scripts.set(f.script, new Map());
    const langs = scripts.get(f.script);
    if (!langs.has(f.lang)) langs.set(f.lang, { features: [], required: 0xffff });
    const ls = langs.get(f.lang);
    if (f.required) ls.required = idx; else if (!ls.features.includes(idx)) ls.features.push(idx);
  }
  if (!records.length && !lookups.length) return null;

  const sl = new BinWriter();
  const scriptTags = [...scripts.keys()].sort(cmp);
  sl.u16(scriptTags.length);
  const scriptBytes = scriptTags.map((tag) => {
    const langs = scripts.get(tag);
    const def = langs.get('dflt');
    const others = [...langs.keys()].filter((l) => l !== 'dflt').sort(cmp);
    const langSys = (ls) => { const w = new BinWriter(); w.u16(0).u16(ls.required).u16(ls.features.length); for (const i of ls.features) w.u16(i); return w.toBytes(); };
    const w = new BinWriter();
    let off = 4 + others.length * 6;
    const parts = [];
    w.u16(def ? off : 0).u16(others.length);
    if (def) { const b = langSys(def); parts.push(b); off += b.length; }
    for (const l of others) { const b = langSys(langs.get(l)); w.tag(l).u16(off); parts.push(b); off += b.length; }
    for (const p of parts) w.bytes(p);
    return w.toBytes();
  });
  let off = 2 + scriptTags.length * 6;
  scriptTags.forEach((tag, i) => { sl.tag(tag).u16(off); off += scriptBytes[i].length; });
  for (const b of scriptBytes) sl.bytes(b);

  const fl = new BinWriter();
  fl.u16(records.length);
  off = 2 + records.length * 6;
  const featBytes = records.map((r) => {
    const p = params.get(r.tag);
    const w = new BinWriter();
    w.u16(p ? 4 + 2 * r.ids.length : 0).u16(r.ids.length);
    for (const i of r.ids) w.u16(i);
    if (p) w.bytes(p);
    return w.toBytes();
  });
  records.forEach((r, i) => { fl.tag(r.tag).u16(off); off += featBytes[i].length; });
  for (const b of featBytes) fl.bytes(b);

  const built = lookups.map((l) => ({ l, subs: l.subtables(ctx) }));
  const slb = sl.toBytes(), flb = fl.toBytes();
  let llb = lookupList(built, false, tableTag);
  if (!llb) llb = lookupList(built, true, tableTag);
  if (!llb) throw new RangeError(`${tableTag}: ${lookups.length} lookups do not fit 16-bit offsets even as extension lookups; split the features across fewer lookups`);
  const fvb = variations?.length ? featureVariationsTable(variations, records, (l) => ctx.index(l)) : null;
  const head = fvb ? 14 : 10;
  if (head + slb.length + flb.length > 0xffff) throw new RangeError(`${tableTag}: the script and feature lists pass 64 KB`);
  const w = new BinWriter();
  w.u16(1).u16(fvb ? 1 : 0).u16(head).u16(head + slb.length).u16(head + slb.length + flb.length);
  if (fvb) w.u32(head + slb.length + flb.length + llb.length);
  w.bytes(slb).bytes(flb).bytes(llb);
  if (fvb) w.bytes(fvb);
  return w.toBytes();
}

/** @typedef {{ conditions: { axisIndex: number, min: number, max: number }[], swaps: { tags: string[], processLast: boolean, lookups: Lookup[] }[] }} FeatureVariation */

/**
 * The FeatureVariations table, version 1.0: per record a ConditionSet of format 1 conditions
 * (axis index, F2Dot14 range) and a FeatureTableSubstitution naming, for each feature record a swap
 * covers (by increasing index), the lookups that replace its own.
 * @param {FeatureVariation[]} recs
 */
function featureVariationsTable(recs, featureRecords, index) {
  const parts = recs.map(({ conditions, swaps }) => {
    const cs = new BinWriter();
    cs.u16(conditions.length);
    let off = 2 + conditions.length * 4;
    for (let k = 0; k < conditions.length; k++) { cs.u32(off); off += 8; }
    for (const c of conditions) cs.u16(1).u16(c.axisIndex).f2dot14(c.min).f2dot14(c.max);
    const subs = new Map();
    for (const { tags, processLast, lookups } of swaps) {
      const own = lookups.map(index);
      featureRecords.forEach((r, i) => {
        if (!tags.includes(r.tag) || subs.has(i)) return;
        subs.set(i, processLast ? [...r.ids, ...own] : [...own, ...r.ids]);
      });
    }
    const varied = [...subs].sort((a, b) => a[0] - b[0]);
    const feats = varied.map(([, ids]) => {
      const f = new BinWriter();
      f.u16(0).u16(ids.length);
      for (const i of ids) f.u16(i);
      return f.toBytes();
    });
    const fts = new BinWriter();
    fts.u16(1).u16(0).u16(varied.length);
    let foff = 6 + varied.length * 6;
    varied.forEach(([i], k) => { fts.u16(i).u32(foff); foff += feats[k].length; });
    for (const f of feats) fts.bytes(f);
    return [cs.toBytes(), fts.toBytes()];
  });
  const w = new BinWriter();
  w.u16(1).u16(0).u32(recs.length);
  let off = 8 + recs.length * 8;
  // A record with no conditions matches everywhere; fontTools writes it with a null ConditionSet offset.
  const always = (r) => r.conditions.length === 0;
  parts.forEach(([cs, fts], k) => { if (always(recs[k])) w.u32(0); else { w.u32(off); off += cs.length; } w.u32(off); off += fts.length; });
  parts.forEach(([cs, fts], k) => { if (!always(recs[k])) w.bytes(cs); w.bytes(fts); });
  return w.toBytes();
}

/** The LookupList; null when it does not fit 16-bit offsets without extensions (and none was forced). */
function lookupList(built, allExtension, tableTag) {
  const ext = (l) => allExtension || l.extension;
  const heads = built.map(({ l, subs }) => {
    const n = subs.length;
    const head = 6 + n * 2 + (l.flag & 0x10 ? 2 : 0);
    const w = new BinWriter();
    w.u16(ext(l) ? EXTENSION[tableTag] : l.type).u16(l.flag).u16(n);
    if (ext(l)) {
      for (let k = 0; k < n; k++) w.u16(head + k * 8);
    } else {
      let o = head;
      for (const s of subs) { if (o > 0xffff) return null; w.u16(o); o += s.length; }
    }
    if (l.flag & 0x10) w.u16(l.markFilterSet ?? 0);
    return w;
  });
  if (heads.includes(null)) return null;
  // Sizes of each lookup as it sits in the list (an extension lookup holds only its 8-byte records).
  const sizes = built.map(({ l, subs }, i) => heads[i].length + (ext(l) ? subs.length * 8 : subs.reduce((s, t) => s + t.length, 0)));
  const listHead = 2 + built.length * 2;
  let o = listHead;
  const offs = [];
  for (const s of sizes) { if (o > 0xffff) return null; offs.push(o); o += s; }
  // Where the extension subtables' targets start: after every lookup.
  let pool = o;
  const w = new BinWriter();
  w.u16(built.length);
  for (const x of offs) w.u16(x);
  const poolParts = [];
  built.forEach(({ l, subs }, i) => {
    w.bytes(heads[i].toBytes());
    if (ext(l)) {
      subs.forEach((s, k) => {
        const at = offs[i] + heads[i].length + k * 8;
        w.u16(1).u16(l.type).u32(pool - at);
        poolParts.push(s);
        pool += s.length;
      });
    } else for (const s of subs) w.bytes(s);
  });
  for (const p of poolParts) w.bytes(p);
  return w.toBytes();
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpList = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; };

/**
 * GDEF: glyph classes (1 base, 2 ligature, 3 mark, 4 component), attachment points, ligature
 * carets, mark attachment classes, mark glyph sets and an item variation store. Version 1.0,
 * 1.2 with mark glyph sets, 1.3 with a store. Null when there is nothing to write.
 * @param {{ glyphClasses?: Map<number, number>, attach?: Map<number, number[]>, ligCarets?: Map<number, { pos?: number[], index?: number[] }>, markAttach?: Map<number, number>, markSets?: number[][], store?: Uint8Array | null }} g
 * @returns {Uint8Array | null}
 */
export function buildGDEF({ glyphClasses = new Map(), attach = new Map(), ligCarets = new Map(), markAttach = new Map(), markSets = [], store = null }) {
  const parts = [
    [...glyphClasses.values()].some(Boolean) ? classDefTable(glyphClasses) : null,
    attach.size ? attachList(attach) : null,
    ligCarets.size ? ligCaretList(ligCarets) : null,
    [...markAttach.values()].some(Boolean) ? classDefTable(markAttach) : null,
  ];
  const sets = markSets.length ? markGlyphSets(markSets) : null;
  if (!parts.some(Boolean) && !sets && !store) return null;
  const minor = store ? 3 : sets ? 2 : 0;
  const head = 12 + (minor >= 2 ? 2 : 0) + (minor >= 3 ? 4 : 0);
  const w = new BinWriter();
  w.u16(1).u16(minor);
  let off = head;
  const body = [];
  for (const p of parts) { w.u16(p ? off : 0); if (p) { body.push(p); off += p.length; } }
  if (minor >= 2) { w.u16(sets ? off : 0); if (sets) { body.push(sets); off += sets.length; } }
  if (minor >= 3) { w.u32(off); body.push(store); }
  for (const b of body) w.bytes(b);
  return w.toBytes();
}

function attachList(attach) {
  const gids = [...attach.keys()].sort((a, b) => a - b);
  const cov = coverageTable(gids);
  const w = new BinWriter();
  let off = 4 + gids.length * 2;
  const points = gids.map((g) => { const p = [...new Set(attach.get(g))].sort((a, b) => a - b); const b = new BinWriter(); b.u16(p.length); for (const x of p) b.u16(x); return b.toBytes(); });
  w.u16(off + points.reduce((s, p) => s + p.length, 0)).u16(gids.length);
  for (const p of points) { w.u16(off); off += p.length; }
  for (const p of points) w.bytes(p);
  w.bytes(cov);
  return w.toBytes();
}

function ligCaretList(carets) {
  const gids = [...carets.keys()].sort((a, b) => a - b);
  const glyphs = gids.map((g) => {
    const c = carets.get(g);
    const values = c.pos ? c.pos.map((x) => [1, x]) : c.index.map((x) => [2, x]);
    const w = new BinWriter();
    w.u16(values.length);
    let o = 2 + values.length * 2;
    for (let k = 0; k < values.length; k++) { w.u16(o); o += 4; }
    for (const [f, v] of values) f === 1 ? w.u16(1).i16(v) : w.u16(2).u16(v);
    return w.toBytes();
  });
  const cov = coverageTable(gids);
  const w = new BinWriter();
  let off = 4 + gids.length * 2;
  w.u16(off + glyphs.reduce((s, g) => s + g.length, 0)).u16(gids.length);
  for (const g of glyphs) { w.u16(off); off += g.length; }
  for (const g of glyphs) w.bytes(g);
  w.bytes(cov);
  return w.toBytes();
}

function markGlyphSets(sets) {
  const covs = sets.map(coverageTable);
  const w = new BinWriter();
  w.u16(1).u16(sets.length);
  let off = 4 + sets.length * 4;
  for (const c of covs) { w.u32(off); off += c.length; }
  for (const c of covs) w.bytes(c);
  return w.toBytes();
}

/**
 * OS/2 usMaxContext: the longest context any lookup reads, as fontTools.otlLib.maxContextCalc.
 * @param {Lookup[]} lookups
 */
export function maxContext(lookups) {
  return lookups.reduce((m, l) => Math.max(m, l.maxContext()), 0);
}
