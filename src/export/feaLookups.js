// The lookups the feature compiler builds, by glyph name: substitution (single, multiple,
// ligature and alternate, promoted as feaLib's AnySubstBuilder does), chained and reverse
// contexts, and single, pair, cursive and mark positioning. Each turns its rules into subtables
// (feaSubtables.js) when the font is built. Split from feaBuild.js; ports fontTools feaLib 4.69.1.

import { FeaError } from '../formats/fea.js';
import { BinWriter } from './sfnt.js';
import { coverageTable, valueFormat, writeValue, anchorTable, DeviceSink } from './layout.js';
import { segments, same, sameLookups, sameValue, u16list, withSets, singleSubst, multipleSubst, ligatureSubst, chainFormat3, anchorMatrix, ligatureArray, pairGlyphsByFormat, pairClassRun, BREAK } from './feaSubtables.js';

// ---------------------------------------------------------------- lookups by glyph name

export class LookupB {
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
export class SubstB extends LookupB {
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
  maxContext() { let best = 1; for (const m of this.mapping.values()) best = Math.max(best, m.from.length); return best; } // a loop: a spread overflows the stack on a long list (issue #481)
  subtables() {
    const type = this.type;
    return segments(this.order).filter((s) => s.length).flatMap((seg) => {
      if (type === 1) return singleSubst(seg.map((m) => [this.gid(m.from[0]), this.gid(m.to[0])]));
      if (type === 2) return multipleSubst(seg.map((m) => [this.gid(m.from[0]), m.to.map((g) => this.gid(g))]));
      return ligatureSubst(seg.map((m) => [m.from.map((g) => this.gid(g)), this.gid(m.to[0])]));
    });
  }
}

export class AlternateB extends LookupB {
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

export class ChainB extends LookupB {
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
  maxContext() { let best = 0; for (const r of this.rules) if (r !== BREAK) best = Math.max(best, r.glyphs.length + r.suffix.length); return best; }
  subtables(ctx) {
    return this.rules.filter((r) => r !== BREAK).map((r) => {
      const records = [];
      r.lookups.forEach((ls, i) => { for (const l of ls ?? []) records.push([i, ctx.index(l)]); });
      const gl = (list) => list.map((c) => c.map((g) => this.gid(g)));
      return chainFormat3(gl([...r.prefix].reverse()), gl(r.glyphs), gl(r.suffix), records);
    });
  }
}

export class ReverseB extends LookupB {
  constructor(b) { super('GSUB', 8, b); this.rules = []; }
  breakHere() {}
  maxContext() { let best = 1; for (const r of this.rules) best = Math.max(best, 1 + r.suffix.length); return best; }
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

export class SinglePosB extends LookupB {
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
        const devices = new DeviceSink(0);
        if (rows.every(([, v]) => sameValue(v, rows[0][1]))) {
          w.u16(1).u16(0).u16(f); writeValue(w, rows[0][1], f, devices);
        } else {
          w.u16(2).u16(0).u16(f).u16(rows.length); for (const [, v] of rows) writeValue(w, v, f, devices);
        }
        devices.flush(w);
        w.setU16(2, w.length);
        w.bytes(cov);
        return w.toBytes();
      });
    });
  }
}

export class PairPosB extends LookupB {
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

export class CursiveB extends LookupB {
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

export class MarkBaseB extends MarkB { constructor(b) { super(4, b); } }
export class MarkMarkB extends MarkB { constructor(b) { super(6, b); } }
export class MarkLigB extends MarkB { constructor(b) { super(5, b); } }
