// The feature compiler's state and its rule statements: where a rule's lookup goes (a new one
// when the rule type or lookupflag changes), how lookups register under scripts and languages,
// script, language and lookupflag, and the GSUB and GPOS rules themselves. feaBuild.js extends
// this with the blocks, GDEF, names and aalt. Split from feaBuild.js; ports fontTools feaLib
// 4.69.1 (feaLib/builder.py).

import { FeaError } from '../formats/fea.js';
/** @import { Lookup } from './layout.js' */
import { SubstB, AlternateB, ChainB, ReverseB, SinglePosB, PairPosB, CursiveB, MarkBaseB, MarkMarkB, MarkLigB } from './feaLookups.js';
import { same } from './feaSubtables.js';

// ---------------------------------------------------------------- the builder

export const keyOf = (script, lang, tag) => `${script}|${lang}|${tag}`;

export class RuleBuilder {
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
    // Feature variations (conditionset and variation blocks): variation is { axes, location? } for a
    // font with axes (location: a static instance's user location), null without.
    /** @type {{ axes: { tag: string, min: number, max: number, default: number, inner?: string }[], location?: Record<string, number> | null } | null} */
    this.variation = null;
    /** @type {Map<string, Record<string, [number, number]>>} */
    this.conditionsets = new Map();
    /** @type {Map<string, { tag: string, sets: Map<string, any[]> }>} feature key -> conditionset name -> lookups */
    this.featureVariations = new Map();
    /** @type {Set<string>} */
    this.variationTags = new Set();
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

}

function product(classes) {
  return classes.reduce((acc, c) => acc.flatMap((seq) => c.map((g) => [...seq, g])), [[]]);
}
