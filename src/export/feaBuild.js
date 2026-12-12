// The feature compiler: a features.fea syntax tree (src/formats/fea.js) to GSUB,
// GPOS and GDEF, merged with the features Stemma generates (kern, mark, mkmk, calt).
//
//   compileFeatures({ fea, file, include, gidOf, generated, gdef }) ->
//     { GSUB, GPOS, GDEF, names: [{ nameID, platformID, encodingID, languageID, string }], maxContext, notes }
//
// This ports the semantics of fontTools feaLib 4.69.1 (feaLib/builder.py and otlLib/builder.py):
// how statements group into lookups (a new lookup when the rule type or lookupflag changes, or at
// a script or language statement), how script and language statements register lookups, how
// mixed single, multiple and ligature rules promote, chained rules with inline substitutions and
// positions, aalt, featureNames, cvParameters, size, and the GDEF glyph classes feaLib infers.
// Generated features follow ufo2ft 3.11.0's feature writers in their default "skip" mode: a
// feature the file defines is not generated, unless its block holds an `# Automatic Code` comment,
// where the generated lookups go. Every binary layout detail is in layout.js.

import { parseFea, FeaError } from '../formats/fea.js';
import { BinWriter } from './sfnt.js';
import { coverageTable, classDefTable, valueFormat, writeValue, anchorTable, assembleLayout, buildGDEF, maxContext } from './layout.js';
/** @import { GeneratedLookup } from './layout.js' */

/** @import { Lookup, FeatureEntry, Value } from './layout.js' */

const BREAK = Symbol('subtable break');
const MAX = 0xfff0;

// ---------------------------------------------------------------- lookups by glyph name

class LookupB {
  constructor(table, type, b) {
    this.table = table; this.type0 = type; this.b = b;
    this.flag = 0; this.markFilterSet = null; this.extension = false;
  }
  get type() { return this.type0; }
  canAdd() { return true; }
  inferGlyphClasses() { return new Map(); }
  alternateGlyphs() { return new Map(); }
  gid(n) { return this.b.gidOf.get(n); }
}

/** Single, multiple and ligature substitution in one; promoted when built, as feaLib's AnySubstBuilder. */
class SubstB extends LookupB {
  constructor(b, kind = 'any') { super('GSUB', 1, b); this.kind = kind; this.mapping = new Map(); this.order = []; }
  key(from) { return from.join(' '); }
  canAdd(mapping) {
    if (!mapping) return true;
    const multi = mapping.some(([f, t]) => t.length !== 1), liga = mapping.some(([f]) => f.length > 1);
    const has = [...this.mapping.values()];
    return !(has.some((m) => m.to.length !== 1) && liga) && !(has.some((m) => m.from.length > 1) && multi);
  }
  add(from, to, loc) {
    const k = this.key(from);
    const old = this.mapping.get(k);
    if (old) {
      if (old.to.join(' ') === to.join(' ')) return;
      throw new FeaError(`Already defined substitution for "${from.join(', ')}"`, loc);
    }
    const m = { from, to };
    this.mapping.set(k, m);
    this.order.push(m);
  }
  breakHere() { this.order.push(BREAK); }
  get type() {
    const all = [...this.mapping.values()];
    if (all.some((m) => m.from.length > 1)) return 4;
    if (all.some((m) => m.to.length !== 1)) return 2;
    return 1;
  }
  alternateGlyphs() {
    return new Map([...this.mapping.values()].filter((m) => m.from.length === 1 && m.to.length === 1).map((m) => [m.from[0], [m.to[0]]]));
  }
  maxContext() { return Math.max(1, ...[...this.mapping.values()].map((m) => (m.from.length > 1 ? m.from.length : 1))); }
  subtables() {
    const type = this.type;
    return segments(this.order).filter((s) => s.length).flatMap((seg) => {
      if (type === 1) return singleSubst(seg.map((m) => [this.gid(m.from[0]), this.gid(m.to[0])]));
      if (type === 2) return multipleSubst(seg.map((m) => [this.gid(m.from[0]), m.to.map((g) => this.gid(g))]));
      return ligatureSubst(seg.map((m) => [m.from.map((g) => this.gid(g)), this.gid(m.to[0])]));
    });
  }
}

class AlternateB extends LookupB {
  constructor(b) { super('GSUB', 3, b); this.alternates = new Map(); this.order = []; }
  add(glyph, alts, loc) {
    if (this.alternates.has(glyph)) throw new FeaError(`Already defined alternates for glyph "${glyph}"`, loc);
    this.alternates.set(glyph, alts);
    this.order.push(glyph);
  }
  breakHere() { this.order.push(BREAK); }
  alternateGlyphs() { return new Map(this.alternates); }
  maxContext() { return 1; }
  subtables() {
    return segments(this.order).filter((s) => s.length).map((seg) => {
      const rows = seg.map((g) => [this.gid(g), this.alternates.get(g).map((a) => this.gid(a))]).sort((a, b) => a[0] - b[0]);
      return withSets(1, rows.map(([g]) => g), rows.map(([, alts]) => u16list(alts)));
    });
  }
}

class ChainB extends LookupB {
  constructor(table, b) { super(table, table === 'GSUB' ? 6 : 8, b); this.rules = []; }
  breakHere() { this.rules.push(BREAK); }
  addRule(prefix, glyphs, suffix, lookups) {
    const last = this.rules.at(-1);
    if (glyphs.length === 1 && last && last !== BREAK && last.glyphs.length === 1 && same(last.prefix, prefix) && same(last.suffix, suffix) && sameLookups(last.lookups, lookups)) {
      last.glyphs = [[...new Set([...last.glyphs[0], ...glyphs[0]])]];
      return;
    }
    this.rules.push({ prefix, glyphs, suffix, lookups });
  }
  /** Chained lookups since the last break, earliest first. */
  targets() {
    const out = [];
    for (let i = this.rules.length - 1; i >= 0 && this.rules[i] !== BREAK; i--) for (const l of this.rules[i].lookups) for (const x of l ?? []) if (!out.includes(x)) out.unshift(x);
    return out;
  }
  alternateGlyphs() {
    const out = new Map();
    for (const r of this.rules) if (r !== BREAK) for (const ls of r.lookups) for (const l of ls ?? []) for (const [g, alts] of l.alternateGlyphs()) {
      const list = out.get(g) ?? [];
      for (const a of alts) if (!list.includes(a)) list.push(a);
      out.set(g, list);
    }
    return out;
  }
  maxContext() { return Math.max(0, ...this.rules.filter((r) => r !== BREAK).map((r) => r.glyphs.length + r.suffix.length)); }
  subtables(ctx) {
    return this.rules.filter((r) => r !== BREAK).map((r) => {
      const records = [];
      r.lookups.forEach((ls, i) => { for (const l of ls ?? []) records.push([i, ctx.index(l)]); });
      const gl = (list) => list.map((c) => c.map((g) => this.gid(g)));
      return chainFormat3(gl([...r.prefix].reverse()), gl(r.glyphs), gl(r.suffix), records);
    });
  }
}

class ReverseB extends LookupB {
  constructor(b) { super('GSUB', 8, b); this.rules = []; }
  breakHere() {}
  maxContext() { return Math.max(1, ...this.rules.map((r) => 1 + r.suffix.length)); }
  subtables() {
    return this.rules.map((r) => {
      const rows = r.mapping.map(([f, t]) => [this.gid(f), this.gid(t)]).sort((a, b) => a[0] - b[0]);
      const back = [...r.prefix].reverse().map((c) => coverageTable(c.map((g) => this.gid(g))));
      const ahead = r.suffix.map((c) => coverageTable(c.map((g) => this.gid(g))));
      const cov = coverageTable(rows.map(([g]) => g));
      const head = 2 + 2 + 2 + back.length * 2 + 2 + ahead.length * 2 + 2 + rows.length * 2;
      const w = new BinWriter();
      let o = head;
      w.u16(1).u16(o); o += cov.length;
      w.u16(back.length); for (const c of back) { w.u16(o); o += c.length; }
      w.u16(ahead.length); for (const c of ahead) { w.u16(o); o += c.length; }
      w.u16(rows.length); for (const [, t] of rows) w.u16(t);
      w.bytes(cov); for (const c of [...back, ...ahead]) w.bytes(c);
      return w.toBytes();
    });
  }
}

class SinglePosB extends LookupB {
  constructor(b) { super('GPOS', 1, b); this.values = new Map(); this.order = []; }
  canAddPos(glyph, v) { return !this.values.has(glyph) || sameValue(this.values.get(glyph), v); }
  add(glyph, v, loc) {
    if (this.values.has(glyph)) {
      if (sameValue(this.values.get(glyph), v)) return;
      throw new FeaError(`Already defined different position for glyph "${glyph}"`, loc);
    }
    this.values.set(glyph, v);
    this.order.push(glyph);
  }
  breakHere() { this.order.push(BREAK); }
  maxContext() { return 1; }
  subtables() {
    return segments(this.order).filter((s) => s.length).flatMap((seg) => {
      // One subtable per value format, as fontTools' buildSinglePos groups them.
      const byFormat = new Map();
      for (const g of seg) { const v = this.values.get(g); const f = valueFormat([v]); if (!byFormat.has(f)) byFormat.set(f, []); byFormat.get(f).push([this.gid(g), v]); }
      return [...byFormat].sort((a, b) => a[0] - b[0]).map(([f, rows]) => {
        rows.sort((a, b) => a[0] - b[0]);
        const cov = coverageTable(rows.map(([g]) => g));
        const w = new BinWriter();
        if (rows.every(([, v]) => sameValue(v, rows[0][1]))) {
          w.u16(1).u16(0).u16(f); writeValue(w, rows[0][1], f);
        } else {
          w.u16(2).u16(0).u16(f).u16(rows.length); for (const [, v] of rows) writeValue(w, v, f);
        }
        w.setU16(2, w.length);
        w.bytes(cov);
        return w.toBytes();
      });
    });
  }
}

class PairPosB extends LookupB {
  constructor(b) { super('GPOS', 2, b); this.glyphPairs = new Map(); this.classPairs = []; }
  addGlyphPair(a, v1, b, v2) { const k = `${a} ${b}`; if (!this.glyphPairs.has(k)) this.glyphPairs.set(k, [a, b, v1, v2]); }
  addClassPair(c1, v1, c2, v2) { this.classPairs.push([c1, v1, c2, v2]); }
  breakHere() { this.classPairs.push(BREAK); }
  maxContext() { return 2; }
  subtables() {
    const out = [];
    if (this.glyphPairs.size) out.push(...pairGlyphsByFormat([...this.glyphPairs.values()].map(([a, b, v1, v2]) => [this.gid(a), this.gid(b), v1, v2])));
    for (const seg of segments(this.classPairs)) if (seg.length) out.push(...pairClassRun(seg.map(([c1, v1, c2, v2]) => [c1.map((g) => this.gid(g)), v1, c2.map((g) => this.gid(g)), v2])));
    return out;
  }
}

class CursiveB extends LookupB {
  constructor(b) { super('GPOS', 3, b); this.attach = new Map(); }
  breakHere() {}
  maxContext() { return 0; } // fontTools 4.69.1 maxCtxSubtable counts no context for cursive or mark attachment
  subtables() {
    const rows = [...this.attach].map(([g, e]) => [this.gid(g), e]).sort((a, b) => a[0] - b[0]);
    const cov = coverageTable(rows.map(([g]) => g));
    const w = new BinWriter();
    let o = 6 + rows.length * 4;
    const anchors = [];
    w.u16(1).u16(0).u16(rows.length);
    for (const [, { entry, exit }] of rows) for (const a of [entry, exit]) {
      if (!a) { w.u16(0); continue; }
      const t = anchorTable(a); w.u16(o); o += t.length; anchors.push(t);
    }
    for (const t of anchors) w.bytes(t);
    w.setU16(2, w.length);
    w.bytes(cov);
    if (w.length > 0xffff) throw new RangeError('GPOS cursive: a subtable passes 64 KB; add a "subtable;" statement');
    return [w.toBytes()];
  }
}

/** Mark-to-base (4), mark-to-ligature (5) and mark-to-mark (6): marks and their bases per subtable. */
class MarkB extends LookupB {
  constructor(type, b) { super('GPOS', type, b); this.done = []; this.marks = new Map(); this.bases = new Map(); }
  breakHere() { if (this.marks.size || this.bases.size) this.done.push([this.marks, this.bases]); this.marks = new Map(); this.bases = new Map(); }
  parts() { return [...this.done, ...(this.marks.size || this.bases.size ? [[this.marks, this.bases]] : [])]; }
  maxContext() { return 0; }
  inferGlyphClasses() {
    const out = new Map();
    for (const [marks, bases] of this.parts()) {
      for (const g of bases.keys()) out.set(g, this.type === 5 ? 2 : this.type === 6 ? 3 : 1);
      for (const g of marks.keys()) out.set(g, 3);
    }
    return out;
  }
  subtables() {
    return this.parts().map(([marks, bases]) => {
      const markRows = [...marks].map(([g, [cls, a]]) => [this.gid(g), cls, a]).sort((x, y) => x[0] - y[0]);
      // Class ids by the first mark of each class in glyph order (feaLib's buildMarkClasses_).
      const ids = new Map();
      for (const [, cls] of markRows) if (!ids.has(cls)) ids.set(cls, ids.size);
      const baseRows = [...bases].map(([g, v]) => [this.gid(g), v]).sort((x, y) => x[0] - y[0]);
      const markArray = new BinWriter();
      markArray.u16(markRows.length);
      let o = 2 + markRows.length * 4;
      const anchors = markRows.map(([, , a]) => anchorTable(a));
      markRows.forEach(([, cls], k) => { markArray.u16(ids.get(cls)).u16(o); o += anchors[k].length; });
      for (const a of anchors) markArray.bytes(a);
      const nClasses = ids.size;
      const baseArray = this.type === 5 ? ligatureArray(baseRows, ids) : anchorMatrix(baseRows.map(([, v]) => v), ids);
      const parts = [coverageTable(markRows.map(([g]) => g)), coverageTable(baseRows.map(([g]) => g)), markArray.toBytes(), baseArray];
      if (parts[2].length > 0xffff || parts[3].length > 0xffff || 12 + parts[0].length + parts[1].length + parts[2].length > 0xffff) {
        throw new RangeError(`GPOS mark attachment: a subtable passes 64 KB; add a "subtable;" statement`);
      }
      const w = new BinWriter();
      o = 12;
      const offs = parts.map((p) => { const at = o; o += p.length; return at; });
      w.u16(1).u16(offs[0]).u16(offs[1]).u16(nClasses).u16(offs[2]).u16(offs[3]);
      for (const p of parts) w.bytes(p);
      return w.toBytes();
    });
  }
}

// ---------------------------------------------------------------- subtable writers

function segments(list) {
  const out = [[]];
  for (const x of list) { if (x === BREAK) out.push([]); else out.at(-1).push(x); }
  return out;
}

const same = (a, b) => a.length === b.length && a.every((c, i) => c.join(' ') === b[i].join(' '));
const sameLookups = (a, b) => a.length === b.length && a.every((l, i) => (l ?? []).length === (b[i] ?? []).length && (l ?? []).every((x, k) => x === b[i][k]));
const sameValue = (a, b) => ['xPlacement', 'yPlacement', 'xAdvance', 'yAdvance'].every((k) => (a?.[k] ?? 0) === (b?.[k] ?? 0));

function u16list(list) { const w = new BinWriter(2 + list.length * 2); w.u16(list.length); for (const x of list) w.u16(x); return w.toBytes(); }

/** format, coverage offset, count and offsets to one set per covered glyph (multiple, alternate). */
function withSets(format, gids, sets) {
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

function singleSubst(pairs) {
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

function multipleSubst(rows) {
  rows = [...rows].sort((a, b) => a[0] - b[0]);
  return [withSets(1, rows.map(([g]) => g), rows.map(([, seq]) => u16list(seq)))];
}

function ligatureSubst(rows) {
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
function chainFormat3(back, input, ahead, records) {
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

const valueSize = (f) => 2 * [1, 2, 4, 8].filter((b) => f & b).length;

/**
 * Glyph pairs as PairPos format 1, one subtable (or more, past 64 KB) per pair of value formats,
 * in format order, as fontTools 4.69.1 buildPairPosGlyphs does. Keeping the formats apart
 * matters: a non-zero ValueFormat2 makes the shaper skip the second glyph of every pair in the
 * subtable, even a pair whose second value is zero.
 */
function pairGlyphsByFormat(pairs) {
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
      for (const [, g2, v1, v2] of row) { w.u16(g2); writeValue(w, v1, vf1); writeValue(w, v2, vf2); }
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
function pairClassRun(rules) {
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
    for (const x of chunk) {
      writeValue(w, null, vf1); writeValue(w, null, vf2);
      for (const y of a2) { const r = cell(x, y); writeValue(w, r?.[1], vf1); writeValue(w, r?.[3], vf2); }
    }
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
function anchorMatrix(rows, ids) {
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

function ligatureArray(rows, ids) {
  const attaches = rows.map(([, comps]) => anchorMatrix(comps, ids));
  const w = new BinWriter();
  w.u16(rows.length);
  let o = 2 + rows.length * 2;
  for (const a of attaches) { w.u16(o); o += a.length; }
  for (const a of attaches) w.bytes(a);
  return w.toBytes();
}

// ---------------------------------------------------------------- the builder

const keyOf = (script, lang, tag) => `${script}|${lang}|${tag}`;

class Builder {
  constructor(ast, gidOf, generated) {
    this.ast = ast; this.gidOf = gidOf; this.generated = generated;
    this.declared = [];
    this.features = new Map(); // key -> { script, lang, tag, lookups: [] }
    this.lookups = [];
    this.named = new Map();
    this.required = new Map();
    this.aaltFeatures = []; this.aaltAlternates = new Map(); this.aaltLoc = null; this.aaltExtension = false;
    this.markAttach = new Map(); this.markAttachIds = new Map();
    this.markSets = new Map();
    this.glyphClassDefs = null;
    this.attach = new Map(); this.ligCarets = new Map();
    this.nameRecords = []; this.params = new Map(); this.nextName = 256; this.featureNameIds = new Map();
    this.notes = [];
    this.inserted = new Set();
    this.reset();
  }

  reset() {
    this.feature = null; this.lookupName = null; this.cur = null; this.flag = 0; this.filterSet = null;
    this.useExtension = false; this.script = null; this.language = null; this.langSystems = null;
  }

  check(glyphs, loc) {
    for (const g of glyphs) if (!this.gidOf.has(g)) throw new FeaError(`Glyph "${g}" is not in the font (left out of the export, or never drawn)`, loc);
  }
  checkAll(classes, loc) { for (const c of classes) this.check(c, loc); }

  defaults() {
    // No languagesystem statement: DFLT and latn, the default language each. feaLib would use DFLT
    // alone, but ufo2ft's kern writer then adds `script latn` for Latin kerning, so in fontmake's
    // font Latin text finds a latn script with kern alone and loses mark, mkmk and every feature of
    // the file. Registering everything under both keeps them (a deliberate difference).
    return this.declared.length ? this.declared : [['DFLT', 'dflt'], ['latn', 'dflt']];
  }

  register(lookup, tag, systems = this.langSystems) {
    for (const [script, lang] of systems) {
      const k = keyOf(script, lang, tag);
      if (!this.features.has(k)) this.features.set(k, { script, lang, tag, lookups: [] });
      this.features.get(k).lookups.push(lookup);
    }
  }

  /** The id of a mark filtering set (glyph ids), numbered in order of first use as feaLib does. */
  markSet(gids) {
    const set = [...new Set(gids)].sort((a, b) => a - b);
    const key = set.join(' ');
    if (!this.markSets.has(key)) this.markSets.set(key, { id: this.markSets.size, gids: set });
    return this.markSets.get(key).id;
  }

  /** Generated lookups join the list here; one with a filter gets its mark filtering set numbered. */
  addGenerated(lookups) {
    for (const l of lookups) if (l.filter) { l.flag |= 0x10; l.markFilterSet = this.markSet(l.filter); }
    this.lookups.push(...lookups);
  }

  newLookup(make) {
    const l = make();
    l.flag = this.flag; l.markFilterSet = this.filterSet; l.extension = this.useExtension;
    return l;
  }

  get(cls, loc, mapping = null) {
    const c = this.cur;
    if (c && c instanceof cls && c.flag === this.flag && c.markFilterSet === this.filterSet && c.canAdd(mapping) && (!(c instanceof ChainB) || cls === ChainB)) return c;
    if (this.lookupName && c) throw new FeaError('Within a named lookup block, all rules must be of the same lookup type and flag', loc);
    this.cur = this.newLookup(() => new cls(this));
    this.lookups.push(this.cur);
    if (this.lookupName) this.named.set(this.lookupName, this.cur);
    if (this.feature) this.register(this.cur, this.feature);
    return this.cur;
  }
  getChain(table, loc) {
    const c = this.cur;
    if (c instanceof ChainB && c.table === table && c.flag === this.flag && c.markFilterSet === this.filterSet) return c;
    if (this.lookupName && c) throw new FeaError('Within a named lookup block, all rules must be of the same lookup type and flag', loc);
    this.cur = this.newLookup(() => new ChainB(table, this));
    this.lookups.push(this.cur);
    if (this.lookupName) this.named.set(this.lookupName, this.cur);
    if (this.feature) this.register(this.cur, this.feature);
    return this.cur;
  }
  chained(make) {
    const l = this.newLookup(make);
    this.lookups.push(l);
    return l;
  }

  run() {
    for (const s of this.ast.statements) this.top(s);
    this.insertGenerated();
    this.buildAalt();
  }

  top(s) {
    switch (s.type) {
      case 'languagesystem': return this.languagesystem(s);
      case 'feature': return this.featureBlock(s);
      case 'lookup': return this.lookupBlock(s);
      case 'gdef': return this.gdefTable(s);
      case 'nameTable': for (const r of s.records) this.nameRecords.push({ ...r }); return;
      case 'skippedTable': this.notes.push(`The ${s.tag} table block in features.fea (line ${s.loc.line}) is not compiled yet; the font's own ${s.tag} values are used.`); return;
      default: return; // class and mark class definitions were resolved by the parser
    }
  }

  languagesystem(s) {
    const { script, lang, loc } = s;
    if (script === 'DFLT' && lang === 'dflt' && this.declared.length) throw new FeaError('If "languagesystem DFLT dflt" is present, it must be the first of the languagesystem statements', loc);
    if (script === 'DFLT' && this.declared.some(([sc]) => sc !== 'DFLT')) throw new FeaError('languagesystems using the "DFLT" script tag must precede all other languagesystems', loc);
    if (this.declared.some(([sc, l]) => sc === script && l === lang)) return;
    this.declared.push([script, lang]);
  }

  /**
   * A feature block. Its registrations go into a map of their own and join the font's after the
   * block, so `language X` inherits (or `exclude_dflt` drops) only this block's default lookups,
   * as feaLib 4.69.1 FeatureBlock.build does. A `# Automatic Code` line for a feature Stemma
   * generates splits the block there, as ufo2ft 3.11.0 `_insert` does: the generated lookups are a
   * block of their own, and the statements after the line start a new block (script, language
   * and lookupflag back to their defaults).
   */
  featureBlock(s) {
    if (s.useExtension && s.tag !== 'aalt') throw new FeaError("'useExtension' keyword for feature blocks is allowed only for 'aalt' feature", s.loc);
    if (s.tag === 'aalt') { this.aaltLoc = s.loc; this.aaltExtension = s.useExtension; }
    const tag = s.tag.trim();
    const marker = s.statements.findIndex((x) => x.type === 'automatic');
    const g = this.generated.find((x) => x.tag === tag);
    const split = marker >= 0 && g && !g.exclusive && g.lookups.length && !this.inserted.has(tag);
    const parts = split ? [s.statements.slice(0, marker), null, s.statements.slice(marker + 1)] : [s.statements];
    for (const part of parts) this.inBlock(s, () => {
      if (part) { for (const x of part) this.statement(x); return; }
      this.inserted.add(tag);
      this.addGenerated(g.lookups);
      for (const l of g.inFeature ?? g.lookups) this.register(l, this.feature);
    });
  }

  inBlock(s, body) {
    this.feature = s.tag;
    this.langSystems = this.defaults();
    [this.script, this.language] = [...this.langSystems].sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1))[0];
    this.cur = null; this.flag = 0; this.filterSet = null; this.useExtension = s.useExtension;
    const outer = this.features;
    this.features = new Map();
    body();
    for (const [k, f] of this.features) {
      if (!outer.has(k)) outer.set(k, { ...f, lookups: [] });
      outer.get(k).lookups.push(...f.lookups);
    }
    this.features = outer;
    this.reset();
  }

  lookupBlock(s) {
    if (this.feature === 'aalt') throw new FeaError("Lookup blocks cannot be placed inside 'aalt' features; move it out, and then refer to it with a lookup statement", s.loc);
    this.lookupName = s.name; this.named.set(s.name, null); this.cur = null; this.useExtension = s.useExtension;
    if (!this.feature) { this.flag = 0; this.filterSet = null; }
    for (const x of s.statements) this.statement(x);
    this.lookupName = null; this.cur = null; this.useExtension = false;
    if (!this.feature) { this.flag = 0; this.filterSet = null; }
  }

  statement(s) {
    const loc = s.loc;
    switch (s.type) {
      case 'lookup': return this.lookupBlock(s);
      case 'lookupRef': {
        if (!this.feature) throw new FeaError('A lookup reference needs a feature block', loc);
        this.cur = null;
        const l = this.named.get(s.name);
        if (l) this.register(l, this.feature);
        return;
      }
      case 'script': return this.setScript(s.script, loc);
      case 'language': return this.setLanguage(s.lang, s.includeDefault, s.required, loc);
      case 'lookupflag': return this.setFlag(s, loc);
      case 'subtable': if (this.cur) this.cur.breakHere(); return;
      case 'featureRef':
        if (this.feature !== 'aalt') throw new FeaError('Feature references are only allowed inside "feature aalt"', loc);
        this.aaltFeatures.push(s.tag); return;
      case 'automatic': return; // handled by featureBlock, which splits the block there
      case 'featureNames': return this.featureNames(s);
      case 'cvParameters': return this.cvParameters(s);
      case 'sizeParameters': return this.sizeParameters(s);
      case 'sizemenuname': return this.sizeMenuName(s);
      case 'singleSubst': return this.singleSubst(s);
      case 'multipleSubst': return this.multipleSubst(s);
      case 'alternateSubst': return this.alternateSubst(s);
      case 'ligatureSubst': return this.ligatureSubst(s);
      case 'chainSubst': return this.chainContext('GSUB', s);
      case 'reverseSubst': return this.reverseSubst(s);
      case 'ignoreSubst': case 'ignorePos':
        for (const r of s.rules) { this.checkAll([...r.prefix, ...r.glyphs, ...r.suffix], loc); this.getChain(s.type === 'ignoreSubst' ? 'GSUB' : 'GPOS', loc).addRule(r.prefix, r.glyphs, r.suffix, r.glyphs.map(() => null)); }
        return;
      case 'singlePos': return this.singlePos(s);
      case 'pairPos': return this.pairPos(s);
      case 'cursivePos': return this.cursivePos(s);
      case 'markBasePos': return this.markPos(4, s.bases, s.marks, loc);
      case 'markMarkPos': return this.markPos(6, s.bases, s.marks, loc);
      case 'markLigPos': return this.markLigPos(s);
      case 'chainPos': return this.chainContext('GPOS', s);
      default: return;
    }
  }

  setScript(script, loc) {
    if (this.feature === 'aalt' || this.feature === 'size') throw new FeaError(`Script statements are not allowed within "feature ${this.feature}"`, loc);
    if (!this.feature) throw new FeaError('Script statements are not allowed within standalone lookup blocks', loc);
    if (script === this.script && this.language === 'dflt') return this.setLanguage(['dflt'], true, false, loc);
    this.cur = null; this.script = script; this.flag = 0; this.filterSet = null;
    this.setLanguage(['dflt'], true, false, loc);
  }

  /** @param {string[]} langs */
  setLanguage(langs, includeDefault, required, loc) {
    if (this.feature === 'aalt' || this.feature === 'size') throw new FeaError(`Language statements are not allowed within "feature ${this.feature}"`, loc);
    if (!this.feature) throw new FeaError('Language statements are not allowed within standalone lookup blocks', loc);
    this.cur = null;
    if (required) for (const lang of langs) if (this.required.has(`${this.script}|${lang}`)) throw new FeaError(`Language ${lang.trim()} (script ${this.script.trim()}) has already specified feature ${this.required.get(`${this.script}|${lang}`).trim()} as its required feature`, loc);
    for (const lang of langs) {
      const k = keyOf(this.script, lang, this.feature);
      const defaults = this.features.get(keyOf(this.script, 'dflt', this.feature))?.lookups ?? [];
      if (!this.features.has(k)) this.features.set(k, { script: this.script, lang, tag: this.feature, lookups: [] });
      const entry = this.features.get(k);
      if (lang === 'dflt' || includeDefault) { for (const x of defaults) if (!entry.lookups.includes(x)) entry.lookups.push(x); }
      else entry.lookups = entry.lookups.filter((x) => !defaults.includes(x));
      if (required) this.required.set(`${this.script}|${lang}`, this.feature);
    }
    this.langSystems = langs.map((lang) => [this.script, lang]);
    this.language = langs.length === 1 ? langs[0] : null;
  }

  setFlag(s, loc) {
    let value = s.value & 0xff;
    if (s.markAttach) {
      this.check(s.markAttach, loc);
      const key = [...new Set(s.markAttach)].sort().join(' ');
      let id = this.markAttachIds.get(key);
      if (id == null) {
        id = this.markAttachIds.size + 1;
        this.markAttachIds.set(key, id);
        for (const g of new Set(s.markAttach)) {
          if (this.markAttach.has(g)) throw new FeaError(`Glyph ${g} already has been assigned a MarkAttachmentType`, loc);
          this.markAttach.set(g, id);
        }
      }
      value |= id << 8;
    }
    if (s.markFilter) {
      this.check(s.markFilter, loc);
      value |= 0x10;
      this.filterSet = this.markSet(s.markFilter.map((g) => this.gidOf.get(g)));
    } else this.filterSet = null;
    this.flag = value;
  }

  // GSUB

  singleSubst(s) {
    this.checkAll([...s.prefix, ...s.suffix, s.mapping.flatMap((m) => m)], s.loc);
    if (this.feature === 'aalt') {
      for (const [f, t] of s.mapping) { const alts = this.aaltAlternates.get(f) ?? []; if (!alts.includes(t)) alts.push(t); this.aaltAlternates.set(f, alts); }
      return;
    }
    if (s.prefix.length || s.suffix.length || s.forceChain) {
      if (s.prefix.some((c) => !c.length) || s.suffix.some((c) => !c.length) || !s.mapping.length) throw new FeaError('Empty glyph class in contextual substitution', s.loc);
      const chain = this.getChain('GSUB', s.loc);
      const map = new Map(s.mapping);
      let sub = this.findChainable(chain, (l) => l instanceof SubstB && l.kind === 'single' && [...l.mapping.values()].every((m) => !map.has(m.from[0]) || map.get(m.from[0]) === m.to[0]));
      sub ??= this.chained(() => new SubstB(this, 'single'));
      for (const [f, t] of map) if (!sub.mapping.has(f)) sub.add([f], [t], s.loc);
      chain.addRule(s.prefix, [[...map.keys()]], s.suffix, [[sub]]);
      return;
    }
    const mapping = s.mapping.map(([f, t]) => [[f], [t]]);
    const l = this.get(SubstB, s.loc, mapping);
    for (const [f, t] of mapping) l.add(f, t, s.loc);
  }

  multipleSubst(s) {
    this.checkAll([...s.prefix, ...s.suffix, s.mapping.flatMap(([f, t]) => [f, ...t])], s.loc);
    if (s.prefix.length || s.suffix.length || s.forceChain) {
      const chain = this.getChain('GSUB', s.loc);
      const map = new Map(s.mapping.map(([f, t]) => [f, t]));
      let sub = this.findChainable(chain, (l) => l instanceof SubstB && l.kind === 'multiple' && [...l.mapping.values()].every((m) => !map.has(m.from[0]) || map.get(m.from[0]).join(' ') === m.to.join(' ')));
      sub ??= this.chained(() => new SubstB(this, 'multiple'));
      for (const [f, t] of map) if (!sub.mapping.has(f)) sub.add([f], t, s.loc);
      chain.addRule(s.prefix, [[...map.keys()]], s.suffix, [[sub]]);
      return;
    }
    const mapping = s.mapping.map(([f, t]) => [[f], t]);
    const l = this.get(SubstB, s.loc, mapping);
    for (const [f, t] of mapping) l.add(f, t, s.loc);
  }

  alternateSubst(s) {
    this.checkAll([...s.prefix, ...s.suffix, [s.glyph], s.alternates], s.loc);
    if (this.feature === 'aalt') {
      const alts = this.aaltAlternates.get(s.glyph) ?? [];
      for (const a of s.alternates) if (!alts.includes(a)) alts.push(a);
      this.aaltAlternates.set(s.glyph, alts);
      return;
    }
    let l;
    if (s.prefix.length || s.suffix.length) {
      const chain = this.getChain('GSUB', s.loc);
      l = this.findChainable(chain, (x) => x instanceof AlternateB && !x.alternates.has(s.glyph)) ?? this.chained(() => new AlternateB(this));
      chain.addRule(s.prefix, [[s.glyph]], s.suffix, [[l]]);
    } else l = this.get(AlternateB, s.loc);
    l.add(s.glyph, s.alternates, s.loc);
  }

  ligatureSubst(s) {
    this.checkAll([...s.prefix, ...s.suffix, ...s.glyphs, [s.replacement]], s.loc);
    if (s.glyphs.some((c) => !c.length)) throw new FeaError('Empty glyph class in substitution', s.loc);
    const seqs = product(s.glyphs);
    if (s.prefix.length || s.suffix.length || s.forceChain) {
      const chain = this.getChain('GSUB', s.loc);
      let sub = this.findChainable(chain, (l) => l instanceof SubstB && l.kind === 'ligature' && seqs.every((q) => (l.mapping.get(q.join(' '))?.to[0] ?? s.replacement) === s.replacement));
      sub ??= this.chained(() => new SubstB(this, 'ligature'));
      for (const q of seqs) if (!sub.mapping.has(q.join(' '))) sub.add(q, [s.replacement], s.loc);
      chain.addRule(s.prefix, s.glyphs, s.suffix, s.glyphs.map((_, i) => (i === 0 ? [sub] : null)));
      return;
    }
    const mapping = seqs.map((q) => [q, [s.replacement]]);
    const l = this.get(SubstB, s.loc, mapping);
    for (const [f, t] of mapping) l.add(f, t, s.loc);
  }

  findChainable(chain, ok) {
    for (const l of chain.targets()) if (ok(l)) return l;
    return null;
  }

  chainContext(table, s) {
    this.checkAll([...s.prefix, ...s.glyphs, ...s.suffix], s.loc);
    if ([...s.prefix, ...s.glyphs, ...s.suffix].some((c) => !c.length)) throw new FeaError('Empty glyph class in contextual rule', s.loc);
    const chain = this.getChain(table, s.loc);
    const lookups = s.lookups.map((names) => names && names.map((n) => {
      const l = this.named.get(n);
      if (!l) throw new FeaError(`Lookup "${n}" has no rules, or is not defined before this rule`, s.loc);
      if (l.table !== table) throw new FeaError(`Lookup "${n}" is a ${l.table} lookup and cannot be called from a ${table} rule`, s.loc);
      return l;
    }));
    chain.addRule(s.prefix, s.glyphs, s.suffix, lookups);
  }

  reverseSubst(s) {
    this.checkAll([...s.prefix, ...s.suffix, s.mapping.flat()], s.loc);
    const l = this.get(ReverseB, s.loc);
    l.rules.push({ prefix: s.prefix, suffix: s.suffix, mapping: s.mapping });
  }

  // GPOS

  value(v, pair) {
    if (!v) return null;
    const out = {};
    for (const k of ['xPlacement', 'yPlacement', 'xAdvance', 'yAdvance']) if (v[k]) out[k] = v[k];
    if (pair && !Object.keys(out).length) out[v.vertical ? 'yAdvance' : 'xAdvance'] = 0;
    return out;
  }

  singlePos(s) {
    this.checkAll([...s.prefix, ...s.suffix, ...s.pos.map(([g]) => g)], s.loc);
    if (s.prefix.length || s.suffix.length || s.forceChain) {
      const chain = this.getChain('GPOS', s.loc);
      const subs = s.pos.map(([glyphs, v]) => {
        if (!v) return null;
        const val = this.value(v, false) ?? {};
        let sub = this.findChainable(chain, (l) => l instanceof SinglePosB && glyphs.every((g) => l.canAddPos(g, val)));
        sub ??= this.chained(() => new SinglePosB(this));
        for (const g of glyphs) sub.add(g, val, s.loc);
        return [sub];
      });
      chain.addRule(s.prefix, s.pos.map(([g]) => g), s.suffix, subs);
      return;
    }
    const l = this.get(SinglePosB, s.loc);
    for (const [glyphs, v] of s.pos) {
      if (!glyphs.length) throw new FeaError('Empty glyph class in positioning rule', s.loc);
      for (const g of glyphs) l.add(g, this.value(v, false) ?? {}, s.loc);
    }
  }

  pairPos(s) {
    this.checkAll([s.glyphs1, s.glyphs2], s.loc);
    const l = this.get(PairPosB, s.loc);
    const v1 = this.value(s.value1, true), v2 = this.value(s.value2, true);
    if (s.enumerated || s.specific) { for (const a of s.glyphs1) for (const b of s.glyphs2) l.addGlyphPair(a, v1, b, v2); return; }
    l.addClassPair([...new Set(s.glyphs1)], v1, [...new Set(s.glyphs2)], v2);
  }

  cursivePos(s) {
    this.check(s.glyphs, s.loc);
    const l = this.get(CursiveB, s.loc);
    for (const g of s.glyphs) {
      if (l.attach.has(g)) throw new FeaError(`Glyph ${g} already has cursive attachment anchors in this lookup`, s.loc);
      l.attach.set(g, { entry: s.entry, exit: s.exit });
    }
  }

  addMarks(l, marks, loc) {
    const seen = new Set();
    for (const { markClass } of marks) {
      if (!markClass) continue;
      if (seen.has(markClass)) throw new FeaError(`Mark class @${markClass} used more than once in the same anchor list`, loc);
      seen.add(markClass);
    }
    for (const { markClass } of marks) {
      if (!markClass) continue;
      for (const d of this.ast.markClasses.get(markClass)) {
        this.check(d.glyphs, d.loc);
        for (const g of d.glyphs) {
          const old = l.marks.get(g);
          if (!old) l.marks.set(g, [markClass, d.anchor]);
          else if (old[0] !== markClass) throw new FeaError(`Glyph ${g} cannot be in both @${old[0]} and @${markClass}`, loc);
        }
      }
    }
  }

  markPos(type, bases, marks, loc) {
    this.check(bases, loc);
    const l = this.get(type === 4 ? MarkBaseB : MarkMarkB, loc);
    this.addMarks(l, marks, loc);
    for (const { anchor, markClass } of marks) {
      if (!markClass) continue;
      for (const b of bases) { if (!l.bases.has(b)) l.bases.set(b, new Map()); l.bases.get(b).set(markClass, anchor); }
    }
  }

  markLigPos(s) {
    this.check(s.ligatures, s.loc);
    const l = this.get(MarkLigB, s.loc);
    const comps = [];
    for (const marks of s.components) {
      this.addMarks(l, marks, s.loc);
      comps.push(new Map(marks.filter((m) => m.markClass).map((m) => [m.markClass, m.anchor])));
    }
    for (const g of s.ligatures) l.bases.set(g, comps);
  }

  // GDEF, names and feature parameters

  gdefTable(s) {
    if (s.classes) {
      this.glyphClassDefs ??= new Map();
      const { base, ligature, mark, component, loc } = s.classes;
      for (const [list, c] of [[base, 1], [ligature, 2], [mark, 3], [component, 4]]) {
        this.check(list, loc);
        for (const g of list) {
          const old = this.glyphClassDefs.get(g);
          if (old && old !== c) throw new FeaError(`Glyph ${g} was assigned to a different GDEF glyph class`, loc);
          this.glyphClassDefs.set(g, c);
        }
      }
    }
    for (const { glyphs, points } of s.attach) { this.check(glyphs, s.loc); for (const g of glyphs) this.attach.set(g, [...(this.attach.get(g) ?? []), ...points]); }
    for (const [list, kind] of [[s.caretsByPos, 'pos'], [s.caretsByIndex, 'index']]) {
      for (const { glyphs, carets } of list) { this.check(glyphs, s.loc); for (const g of glyphs) if (!this.ligCarets.has(g)) this.ligCarets.set(g, { [kind]: [...carets].sort((a, b) => a - b) }); }
    }
  }

  newNameId(records) {
    const id = this.nextName++;
    for (const r of records) this.nameRecords.push({ nameID: id, ...r });
    return id;
  }

  featureNames(s) {
    if (!/^ss(0[1-9]|1[0-9]|20)$/.test(this.feature ?? '')) throw new FeaError('featureNames is only allowed in the ss01 to ss20 features', s.loc);
    const id = this.newNameId(s.names);
    const w = new BinWriter(); w.u16(0).u16(id);
    this.params.set(this.feature, w.toBytes());
  }

  cvParameters(s) {
    if (!/^cv(0[1-9]|[1-9][0-9])$/.test(this.feature ?? '')) throw new FeaError('cvParameters is only allowed in the cv01 to cv99 features', s.loc);
    const id = (names) => (names.length ? this.newNameId(names) : 0);
    const label = id(s.label), tooltip = id(s.tooltip), sample = id(s.sample);
    const params = s.params.map((p) => id(p));
    const w = new BinWriter();
    w.u16(0).u16(label).u16(tooltip).u16(sample).u16(params.length).u16(params[0] ?? 0).u16(s.characters.length);
    for (const c of s.characters) { w.u8((c >> 16) & 0xff); w.u16(c & 0xffff); }
    this.params.set(this.feature, w.toBytes());
  }

  sizeParameters(s) {
    if (this.feature !== 'size') throw new FeaError(`Parameters statements are not allowed within "feature ${this.feature}"`, s.loc);
    this.size = { designSize: s.designSize, subfamily: s.subfamily, rangeStart: s.rangeStart, rangeEnd: s.rangeEnd, nameID: this.size?.nameID ?? 0 };
    for (const [script, lang] of this.langSystems) { const k = keyOf(script, lang, 'size'); if (!this.features.has(k)) this.features.set(k, { script, lang, tag: 'size', lookups: [] }); }
  }

  sizeMenuName(s) {
    if (this.feature !== 'size') throw new FeaError('sizemenuname is only allowed in the size feature', s.loc);
    this.size ??= { designSize: 0, subfamily: 0, rangeStart: 0, rangeEnd: 0, nameID: 0 };
    if (!this.size.nameID) this.size.nameID = this.newNameId([]);
    this.nameRecords.push({ nameID: this.size.nameID, platformID: s.platformID, encodingID: s.encodingID, languageID: s.languageID, string: s.string });
  }

  // Generated features and aalt

  insertGenerated() {
    const defined = new Set(this.ast.statements.filter((s) => s.type === 'feature').map((s) => s.tag.trim()));
    for (const g of this.generated) {
      if (this.inserted.has(g.tag) || !g.lookups.length) continue;
      if (defined.has(g.tag) && g.exclusive) throw new Error(`features.fea (or a file it includes) defines ${g.tag} too, beside the ${g.tag} rule set in Stemma; delete one of the two so the font has one definition`);
      if (defined.has(g.tag)) { if (g.skipNote) this.notes.push(g.skipNote); continue; }
      this.inserted.add(g.tag);
      this.addGenerated(g.lookups);
      for (const l of g.inFeature ?? g.lookups) this.register(l, g.tag.padEnd(4, ' '), this.defaults());
    }
  }

  buildAalt() {
    if (!this.aaltFeatures.length && !this.aaltAlternates.size) return;
    const alternates = new Map([...this.aaltAlternates].map(([g, a]) => [g, [...a]]));
    for (const tag of [...this.aaltFeatures, 'aalt']) {
      const entries = [...this.features.values()].filter((f) => f.tag === tag);
      if (!entries.length && tag !== 'aalt') { this.notes.push(`aalt names ${tag.trim()}, which features.fea does not define.`); continue; }
      for (const f of entries) for (const l of f.lookups) for (const [g, alts] of l.alternateGlyphs()) {
        const list = alternates.get(g) ?? [];
        for (const a of alts) if (!list.includes(a)) list.push(a);
        alternates.set(g, list);
      }
    }
    const single = [...alternates].filter(([, a]) => a.length === 1), multi = [...alternates].filter(([, a]) => a.length > 1);
    if (!single.length && !multi.length) return;
    for (const k of [...this.features.keys()]) if (this.features.get(k).tag === 'aalt') this.features.delete(k);
    const made = [];
    this.flag = 0; this.filterSet = null; this.useExtension = this.aaltExtension;
    if (single.length) { const l = this.newLookup(() => new SubstB(this, 'single')); for (const [g, [a]] of single) l.add([g], [a], this.aaltLoc); made.push(l); }
    if (multi.length) { const l = this.newLookup(() => new AlternateB(this)); for (const [g, a] of multi) l.add(g, a, this.aaltLoc); made.push(l); }
    this.useExtension = false;
    this.lookups.unshift(...made);
    for (const l of made) this.register(l, 'aalt', this.defaults());
  }

  /**
   * GDEF glyph classes by glyph id: the file's GlyphClassDef when it has one; otherwise what feaLib
   * infers from every lookup in the font, in lookup order, the generated mark lookups Stemma placed
   * included (ufo2ft writes those as feature code, so feaLib infers from them too), and then the
   * marks of every mark class, 3.
   */
  glyphClasses() {
    const gid = (g) => this.gidOf.get(g);
    if (this.glyphClassDefs) return new Map([...this.glyphClassDefs].map(([g, c]) => [gid(g), c]));
    const out = new Map(), marks = [];
    for (const l of this.lookups) {
      if (l instanceof LookupB) for (const [g, c] of l.inferGlyphClasses()) out.set(gid(g), c);
      else if (l.classes) for (const [g, c] of l.classes) { out.set(g, c); if (c === 3 && l.type !== 2) marks.push(g); }
    }
    for (const defs of this.ast.markClasses.values()) for (const d of defs) for (const g of d.glyphs) out.set(gid(g), 3);
    for (const g of marks) out.set(g, 3);
    return out;
  }
}

class MarkBaseB extends MarkB { constructor(b) { super(4, b); } }
class MarkMarkB extends MarkB { constructor(b) { super(6, b); } }
class MarkLigB extends MarkB { constructor(b) { super(5, b); } }

function product(classes) {
  return classes.reduce((acc, c) => acc.flatMap((seq) => c.map((g) => [...seq, g])), [[]]);
}

/**
 * Compile features.fea and Stemma's generated features into GSUB, GPOS and GDEF.
 * generated: [{ tag, lookups: [GeneratedLookup], inFeature (those the feature lists, default all), skipNote }] in the order ufo2ft writes them (kern,
 * mark, mkmk, then calt), each carrying the GDEF classes it implies; gdef: the item variation store Stemma derived.
 * variations: the designspace rules as GSUB feature variations (featureVars.js): their lookups go
 * first for rvrn alone and last otherwise, and each tag gets a feature, empty unless features.fea
 * defines it, in every script and language the GSUB has (DFLT alone when it has none), as fontTools
 * varLib addFeatureVariationsRaw adds it (featureVars.py, 4.69.1, read 12 December 2026).
 * @param {{ fea?: string | null, file?: string, include?: ((path: string, from: string) => { text: string, file: string } | null) | null, gidOf: Map<string, number>, generated?: { tag: string, lookups: GeneratedLookup[], inFeature?: GeneratedLookup[], skipNote?: string, exclusive?: boolean }[], gdef?: { store?: Uint8Array | null }, firstNameID?: number, variations?: { tags: string[], processLast: boolean, lookups: GeneratedLookup[], records: { conditions: { axisIndex: number, min: number, max: number }[], lookups: GeneratedLookup[] }[] } | null }} opts
 * @returns {{ GSUB: Uint8Array | null, GPOS: Uint8Array | null, GDEF: Uint8Array | null, names: { nameID: number, platformID: number, encodingID: number, languageID: number, string: string }[], maxContext: number, notes: string[], ast: any }}
 */
export function compileFeatures({ fea = null, file = 'features.fea', include = null, gidOf, generated = [], gdef = {}, firstNameID = 256, variations = null }) {
  const ast = fea ? parseFea(fea, { glyphs: new Set(gidOf.keys()), file, include }) : { statements: [], markClasses: new Map() };
  const b = new Builder(ast, gidOf, generated);
  b.nextName = firstNameID;
  b.run();
  const out = { GSUB: null, GPOS: null, GDEF: null, names: b.nameRecords, maxContext: 0, notes: b.notes, ast };
  const params = new Map(b.params);
  if (b.size) {
    const w = new BinWriter();
    w.u16(b.size.designSize).u16(b.size.subfamily).u16(b.size.nameID).u16(b.size.rangeStart).u16(b.size.rangeEnd);
    params.set('size', w.toBytes());
  }
  const entries = [...b.features.values()].map((f) => ({ ...f, required: b.required.get(`${f.script}|${f.lang}`) === f.tag }));
  for (const table of /** @type {const} */ (['GSUB', 'GPOS'])) {
    let lookups = b.lookups.filter((l) => l.table === table && (!(l instanceof SubstB) || l.mapping.size));
    const set = new Set(lookups);
    let feats = entries.map((f) => ({ ...f, lookups: f.lookups.filter((l) => set.has(l)) })).filter((f) => f.lookups.length || (table === 'GPOS' && f.tag === 'size'));
    const vars = table === 'GSUB' && variations?.records.length ? variations : null;
    if (vars) {
      lookups = vars.processLast ? [...lookups, ...vars.lookups] : [...vars.lookups, ...lookups];
      const systems = new Map(feats.map((f) => [`${f.script}|${f.lang}`, f]));
      for (const sc of new Set(feats.map((f) => f.script))) systems.set(`${sc}|dflt`, { script: sc, lang: 'dflt' });
      if (!systems.size) systems.set('DFLT|dflt', { script: 'DFLT', lang: 'dflt' });
      for (const tag of vars.tags) for (const { script, lang } of systems.values()) {
        if (!feats.some((f) => f.tag === tag && f.script === script && f.lang === lang)) feats.push({ script, lang, tag, lookups: [], required: false });
      }
    }
    out[table] = assembleLayout(lookups, feats, { params, keepEmpty: table === 'GPOS' ? new Set(['size']) : new Set(vars?.tags ?? []), variations: vars });
    out.maxContext = Math.max(out.maxContext, maxContext(lookups));
  }
  const glyphClasses = b.glyphClasses();
  const byGid = (m) => new Map([...m].map(([g, v]) => [gidOf.get(g), v]));
  out.GDEF = buildGDEF({
    glyphClasses,
    attach: byGid(b.attach),
    ligCarets: byGid(b.ligCarets),
    markAttach: byGid(b.markAttach),
    markSets: [...b.markSets.values()].sort((x, y) => x.id - y.id).map((s) => s.gids),
    store: gdef.store ?? null,
  });
  return out;
}
