// Binary OpenType layout subtables, by glyph id, for the feature compiler (feaBuild.js): single,
// multiple and ligature substitution, chained contexts (format 3), and pair, class and mark
// positioning, split into subtables the way fontTools otlLib 4.69.1 builder.py does. Split from
// feaBuild.js; the lookup builders in feaLookups.js call these as they build.

import { BinWriter } from './sfnt.js';
import { coverageTable, classDefTable, valueFormat, writeValue, anchorTable, coordinateKey, DeviceSink } from './layout.js';

export const BREAK = Symbol('subtable break');
const MAX = 0xfff0;

// ---------------------------------------------------------------- subtable writers

export function segments(list) {
  const out = [[]];
  for (const x of list) { if (x === BREAK) out.push([]); else out.at(-1).push(x); }
  return out;
}

export const same = (a, b) => a.length === b.length && a.every((c, i) => c.join(' ') === b[i].join(' '));
export const sameLookups = (a, b) => a.length === b.length && a.every((l, i) => (l ?? []).length === (b[i] ?? []).length && (l ?? []).every((x, k) => x === b[i][k]));
export const sameValue = (a, b) => ['xPlacement', 'yPlacement', 'xAdvance', 'yAdvance'].every((k) => coordinateKey(a?.[k]) === coordinateKey(b?.[k]));

export function u16list(list) { const w = new BinWriter(2 + list.length * 2); w.u16(list.length); for (const x of list) w.u16(x); return w.toBytes(); }

/** format, coverage offset, count and offsets to one set per covered glyph (multiple, alternate). */
export function withSets(format, gids, sets) {
  const cov = coverageTable(gids);
  const w = new BinWriter();
  let o = 6 + sets.length * 2;
  w.u16(format).u16(0).u16(sets.length);
  for (const s of sets) { w.u16(o); o += s.length; }
  for (const s of sets) w.bytes(s);
  w.setU16(2, w.length);
  w.bytes(cov);
  if (w.length > 0xffff) throw new RangeError('GSUB: a subtable passes 64 KB; add a "subtable;" statement');
  return w.toBytes();
}

export function singleSubst(pairs) {
  const rows = [...pairs].sort((a, b) => a[0] - b[0]);
  const cov = coverageTable(rows.map(([g]) => g));
  const delta = (rows[0][1] - rows[0][0] + 0x10000) % 0x10000;
  const w = new BinWriter();
  if (rows.every(([f, t]) => (t - f + 0x10000) % 0x10000 === delta)) {
    w.u16(1).u16(6).u16(delta);
  } else {
    w.u16(2).u16(6 + rows.length * 2).u16(rows.length);
    for (const [, t] of rows) w.u16(t);
  }
  w.bytes(cov);
  return [w.toBytes()];
}

export function multipleSubst(rows) {
  rows = [...rows].sort((a, b) => a[0] - b[0]);
  return [withSets(1, rows.map(([g]) => g), rows.map(([, seq]) => u16list(seq)))];
}

export function ligatureSubst(rows) {
  const byFirst = new Map();
  for (const [comps, lig] of rows) {
    if (!byFirst.has(comps[0])) byFirst.set(comps[0], []);
    byFirst.get(comps[0]).push([comps, lig]);
  }
  const firsts = [...byFirst.keys()].sort((a, b) => a - b);
  const sets = firsts.map((g) => {
    // Longer ligatures first, so f f i wins over f f (feaLib sorts the same way).
    const ligs = byFirst.get(g).sort((a, b) => b[0].length - a[0].length);
    const w = new BinWriter();
    let o = 2 + ligs.length * 2;
    w.u16(ligs.length);
    const tables = ligs.map(([comps, lig]) => { const t = new BinWriter(); t.u16(lig).u16(comps.length); for (const c of comps.slice(1)) t.u16(c); return t.toBytes(); });
    for (const t of tables) { w.u16(o); o += t.length; }
    for (const t of tables) w.bytes(t);
    return w.toBytes();
  });
  return [withSets(1, firsts, sets)];
}

/** ChainContext format 3: backtrack (closest first), input and lookahead coverages, then lookup records. */
export function chainFormat3(back, input, ahead, records) {
  const covs = [...back, ...input, ...ahead].map((c) => coverageTable(c));
  const head = 2 + 2 + back.length * 2 + 2 + input.length * 2 + 2 + ahead.length * 2 + 2 + records.length * 4;
  const w = new BinWriter();
  let o = head, k = 0;
  w.u16(3);
  for (const list of [back, input, ahead]) {
    w.u16(list.length);
    for (let i = 0; i < list.length; i++) { w.u16(o); o += covs[k++].length; }
  }
  w.u16(records.length);
  for (const [seq, idx] of records) w.u16(seq).u16(idx);
  for (const c of covs) w.bytes(c);
  return w.toBytes();
}

const valueSize = (f) => 2 * [1, 2, 4, 8, 0x10, 0x20, 0x40, 0x80].filter((b) => f & b).length;

/**
 * Glyph pairs as PairPos format 1, one subtable (or more, past 64 KB) per pair of value formats,
 * in format order, as fontTools 4.69.1 buildPairPosGlyphs does. Keeping the formats apart
 * matters: a non-zero ValueFormat2 makes the shaper skip the second glyph of every pair in the
 * subtable, even a pair whose second value is zero.
 */
export function pairGlyphsByFormat(pairs) {
  const by = new Map();
  for (const p of pairs) {
    const k = valueFormat([p[2]]) * 256 + valueFormat([p[3]]);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(p);
  }
  return [...by.keys()].sort((a, b) => a - b).flatMap((k) => pairGlyphSubtables(by.get(k), k >> 8, k & 255));
}

/** PairPos format 1 from [gid1, gid2, value1, value2] of one value format pair, split to stay under 64 KB. */
function pairGlyphSubtables(pairs, vf1, vf2) {
  const byFirst = new Map();
  for (const p of pairs) { if (!byFirst.has(p[0])) byFirst.set(p[0], []); byFirst.get(p[0]).push(p); }
  const firsts = [...byFirst.keys()].sort((a, b) => a - b);
  const rec = 2 + valueSize(vf1) + valueSize(vf2);
  const out = [];
  let chunk = [], size = 10;
  const flush = () => {
    if (!chunk.length) return;
    const sets = chunk.map((g) => {
      const row = byFirst.get(g).sort((a, b) => a[1] - b[1]);
      const w = new BinWriter(); w.u16(row.length);
      // Device offsets count from the start of the PairSet.
      const devices = new DeviceSink(0);
      for (const [, g2, v1, v2] of row) { w.u16(g2); writeValue(w, v1, vf1, devices); writeValue(w, v2, vf2, devices); }
      devices.flush(w);
      return w.toBytes();
    });
    const cov = coverageTable(chunk);
    const w = new BinWriter();
    let o = 10 + sets.length * 2;
    w.u16(1).u16(0).u16(vf1).u16(vf2).u16(sets.length);
    for (const s of sets) { w.u16(o); o += s.length; }
    for (const s of sets) w.bytes(s);
    w.setU16(2, w.length);
    w.bytes(cov);
    out.push(w.toBytes());
    chunk = []; size = 10;
  };
  for (const g of firsts) {
    const s = 2 + 2 + 2 + byFirst.get(g).length * rec;
    if (chunk.length && size + s > MAX) flush();
    chunk.push(g); size += s;
  }
  flush();
  return out;
}

/**
 * One run of class rules (between subtable breaks), as fontTools 4.69.1 ClassPairPosSubtableBuilder
 * builds it. Rules go into batches whose classes do not overlap on either side (a class written
 * again is the same class); batches whose first glyphs overlap are built together, so the first
 * rule covering a pair wins, with one-sided rules (no second value) and two-sided rules in
 * separate subtables and, where a two-sided rule reaches a pair a one-sided batch started,
 * glyph pairs ahead of them. A batch on its own is one subtable.
 * @param {[number[], any, number[], any][]} rules
 */
export function pairClassRun(rules) {
  const key = (c) => [...new Set(c)].sort((a, b) => a - b).join(',');
  const batches = [];
  let values = null, seen1 = null, seen2 = null;
  const canAdd = (seen, c) => seen.classes.has(key(c)) || !c.some((g) => seen.glyphs.has(g));
  const add = (seen, c) => { if (seen.classes.has(key(c))) return; seen.classes.add(key(c)); for (const g of c) seen.glyphs.add(g); };
  for (const r of rules) {
    if (!values || !canAdd(seen1, r[0]) || !canAdd(seen2, r[2])) {
      if (values) batches.push([...values.values()]);
      values = new Map(); seen1 = { classes: new Set(), glyphs: new Set() }; seen2 = { classes: new Set(), glyphs: new Set() };
    }
    add(seen1, r[0]); add(seen2, r[2]);
    const k = `${key(r[0])}|${key(r[2])}`;
    values.set(k, r); // the same class pair again: the later rule, as a dict assignment
  }
  if (values) batches.push([...values.values()]);
  // Batches joined by shared first glyphs (union-find, lowest index as root).
  const parent = batches.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const owner = new Map();
  batches.forEach((b, i) => { for (const r of b) for (const g of r[0]) {
    if (!owner.has(g)) owner.set(g, i);
    const x = find(i), y = find(owner.get(g));
    if (x !== y) parent[Math.max(x, y)] = Math.min(x, y);
  } });
  const groups = new Map();
  batches.forEach((b, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(b); });
  const out = [];
  for (const group of groups.values()) {
    if (group.length === 1) out.push(...pairClassSubtables(group[0]));
    else out.push(...overlappingClassSubtables(group));
  }
  return out;
}

/** fontTools 4.69.1 ClassPairPosSubtableBuilder.buildOverlappingSubtables_, on gids. */
function overlappingClassSubtables(batches) {
  const all = batches.flat();
  const atoms = (side) => {
    const sig = new Map();
    all.forEach((r, i) => { for (const g of r[side]) { if (!sig.has(g)) sig.set(g, []); const s = sig.get(g); if (s.at(-1) !== i) s.push(i); } });
    const by = new Map();
    for (const [g, s] of sig) { const k = s.join(','); if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
    const list = [...by.values()].map((gs) => gs.sort((a, b) => a - b));
    const of = new Map();
    list.forEach((gs, i) => { for (const g of gs) of.set(g, i); });
    return { list, of };
  };
  const A1 = atoms(0), A2 = atoms(2);
  const cells = new Map();
  for (const r of all) {
    const xs = new Set(r[0].map((g) => A1.of.get(g))), ys = new Set(r[2].map((g) => A2.of.get(g)));
    for (const x of xs) for (const y of ys) { const k = `${x} ${y}`; if (!cells.has(k)) cells.set(k, [x, y, r[1], r[3]]); }
  }
  const format2 = new Map();
  for (const b of batches) {
    const vf2 = valueFormat(b.map((r) => r[3]));
    for (const r of b) for (const g of r[0]) if (!format2.has(g)) format2.set(g, vf2);
  }
  const oneSided = [], twoSided = [], exceptions = new Map();
  let twoFormat = 0;
  for (const [x, y, v1, v2] of cells.values()) {
    const c1 = A1.list[x], c2 = A2.list[y];
    const vf2 = format2.get(c1[0]);
    if (vf2) { twoSided.push([c1, v1, c2, v2]); twoFormat |= vf2; }
    else {
      oneSided.push([c1, v1, c2, null]);
      if (valueFormat([v2])) for (const a of c1) for (const b of c2) exceptions.set(`${a} ${b}`, [a, b, v1, v2]);
    }
  }
  const out = pairGlyphsByFormat([...exceptions.values()]);
  if (oneSided.length) out.push(...pairClassSubtables(oneSided, 0));
  if (twoSided.length) out.push(...pairClassSubtables(twoSided, twoFormat | valueFormat(twoSided.map((r) => r[3]))));
  return out;
}

/**
 * PairPos format 2 for class rules whose classes do not overlap on either side. The first glyphs are cut
 * into disjoint classes by which rules name them, and so are the second glyphs, so a pair takes
 * the first rule that covers it even when the written classes overlap (fontTools 4.69.1 does the
 * same in ClassPairPosSubtableBuilder.buildOverlappingSubtables_). Rows are split across
 * subtables to stay under 64 KB.
 */
function pairClassSubtables(rules, format2 = undefined) {
  const atoms = (side) => {
    const sig = new Map();
    rules.forEach((r, i) => { for (const g of r[side]) { if (!sig.has(g)) sig.set(g, []); const s = sig.get(g); if (s.at(-1) !== i) s.push(i); } });
    const groups = new Map();
    for (const [g, s] of sig) { const k = s.join(','); if (!groups.has(k)) groups.set(k, { rules: s, glyphs: [] }); groups.get(k).glyphs.push(g); }
    return [...groups.values()].map((a) => ({ ...a, glyphs: a.glyphs.sort((x, y) => x - y) })).sort((a, b) => a.glyphs[0] - b.glyphs[0]);
  };
  const a1 = atoms(0), a2 = atoms(2);
  const vf1 = valueFormat(rules.map((r) => r[1])) || 4;
  const vf2 = format2 ?? valueFormat(rules.map((r) => r[3]));
  const cell = (x, y) => { const i = x.rules.find((k) => y.rules.includes(k)); return i == null ? null : rules[i]; };
  // Class 0 of ClassDef2 is every glyph not named, so the second-glyph atoms are 1..n.
  const cd2 = new Map();
  a2.forEach((a, k) => { for (const g of a.glyphs) cd2.set(g, k + 1); });
  const cd2b = classDefTable(cd2);
  const rowSize = (a2.length + 1) * (valueSize(vf1) + valueSize(vf2));
  const out = [];
  let chunk = [], size = 16 + cd2b.length;
  const flush = () => {
    if (!chunk.length) return;
    const cd1 = new Map();
    chunk.forEach((a, k) => { for (const g of a.glyphs) cd1.set(g, k); });
    const cov = coverageTable(chunk.flatMap((a) => a.glyphs));
    const cd1b = classDefTable(cd1);
    const w = new BinWriter();
    w.u16(2).u16(0).u16(vf1).u16(vf2).u16(0).u16(0).u16(chunk.length).u16(a2.length + 1);
    const devices = new DeviceSink(0);
    for (const x of chunk) {
      writeValue(w, null, vf1); writeValue(w, null, vf2);
      for (const y of a2) { const r = cell(x, y); writeValue(w, r?.[1], vf1, devices); writeValue(w, r?.[3], vf2, devices); }
    }
    devices.flush(w);
    w.setU16(2, w.length); w.bytes(cov);
    w.setU16(8, w.length); w.bytes(cd1b);
    w.setU16(10, w.length); w.bytes(cd2b);
    out.push(w.toBytes());
    chunk = []; size = 16 + cd2b.length;
  };
  for (const a of a1) {
    const s = rowSize + a.glyphs.length * 8;
    if (chunk.length && size + s > MAX) flush();
    chunk.push(a); size += s;
  }
  flush();
  return out;
}

/** BaseArray or Mark2Array: one anchor offset per class for each base, 0 where there is none. */
export function anchorMatrix(rows, ids) {
  const n = ids.size;
  const w = new BinWriter();
  w.u16(rows.length);
  let o = 2 + rows.length * n * 2;
  const tables = [];
  for (const anchors of rows) for (const cls of ids.keys()) {
    const a = anchors.get(cls);
    if (!a) { w.u16(0); continue; }
    const t = anchorTable(a); w.u16(o); o += t.length; tables.push(t);
  }
  for (const t of tables) w.bytes(t);
  return w.toBytes();
}

export function ligatureArray(rows, ids) {
  const attaches = rows.map(([, comps]) => anchorMatrix(comps, ids));
  const w = new BinWriter();
  w.u16(rows.length);
  let o = 2 + rows.length * 2;
  for (const a of attaches) { w.u16(o); o += a.length; }
  for (const a of attaches) w.bytes(a);
  return w.toBytes();
}
