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
//
// The compiler is four files: this one (blocks, GDEF, names, aalt and compileFeatures), feaRules.js
// (the state, lookup grouping and registration, and the GSUB and GPOS rules), feaLookups.js (the
// lookups by glyph name) and feaSubtables.js (the binary subtables by glyph id).

import { parseFea, FeaError } from '../formats/fea.js';
import { BinWriter } from './sfnt.js';
import { assembleLayout, buildGDEF, maxContext } from './layout.js';
/** @import { GeneratedLookup } from './layout.js' */
/** @import { Lookup } from './layout.js' */
import { RuleBuilder, keyOf } from './feaRules.js';
import { normalizeValue } from '../core/variation.js';
import { mapToDesign } from '../formats/designspace.js';
import { LookupB, SubstB, AlternateB } from './feaLookups.js';

// ---------------------------------------------------------------- the builder

class Builder extends RuleBuilder {
  run() {
    for (const s of this.ast.statements) this.top(s);
    this.insertGenerated();
    this.buildAalt();
  }

  top(s) {
    switch (s.type) {
      case 'languagesystem': return this.languagesystem(s);
      case 'feature': return this.featureBlock(s);
      case 'conditionset': return this.conditionset(s);
      case 'variation': return this.variationBlock(s);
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

  /** A conditionset: feaLib refuses one in a font with no variation; a static instance tests it against its location. */
  conditionset(s) {
    if (!this.variation) throw new FeaError("Cannot add feature variations to a font without an 'fvar' table", s.loc);
    if (this.conditionsets.has(s.name)) throw new FeaError(`Condition set '${s.name}' has the same name as a previous condition set`, s.loc);
    for (const tag of Object.keys(s.conditions)) {
      if (!this.variation.axes.some((a) => a.tag === tag)) throw new FeaError(`Condition set '${s.name}' names the axis ${tag}, which the font does not vary along (its axes: ${this.variation.axes.map((a) => a.tag).join(', ') || 'none'})`, s.loc);
    }
    this.conditionsets.set(s.name, s.conditions);
  }

  /**
   * A variation block, as feaLib 4.69.1 VariationBlock.build: a feature block whose registrations go
   * under its conditionset instead of the feature (which gets a record, empty if need be). A static
   * instance builds the block as part of the feature when its location meets every condition, and
   * leaves it out otherwise.
   */
  variationBlock(s) {
    if (s.conditionset !== 'NULL' && !this.conditionsets.has(s.conditionset)) throw new FeaError(`variation block used undefined conditionset ${s.conditionset}`, s.loc);
    const conds = this.conditionsets.get(s.conditionset) ?? {};
    if (this.variation.location) {
      const at = this.variation.location;
      if (Object.entries(conds).every(([tag, [lo, hi]]) => lo <= at[tag] && at[tag] <= hi)) this.featureBlock({ ...s, type: 'feature' });
      return;
    }
    const tag = s.tag.trim();
    this.inBlock(s, () => { for (const x of s.statements) this.statement(x); }, (k, f, outer) => {
      if (!outer.has(k)) outer.set(k, { ...f, lookups: [] });
      if (!this.featureVariations.has(k)) this.featureVariations.set(k, { tag: s.tag, sets: new Map() });
      const sets = this.featureVariations.get(k).sets;
      if (!sets.has(s.conditionset)) sets.set(s.conditionset, []);
      sets.get(s.conditionset).push(...f.lookups);
    });
    this.variationTags.add(tag);
  }

  inBlock(s, body, merge = null) {
    this.feature = s.tag;
    this.langSystems = this.defaults();
    [this.script, this.language] = [...this.langSystems].sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1))[0];
    this.cur = null; this.flag = 0; this.filterSet = null; this.useExtension = s.useExtension;
    const outer = this.features;
    this.features = new Map();
    body();
    for (const [k, f] of this.features) {
      if (merge) { merge(k, f, outer); continue; }
      if (!outer.has(k)) outer.set(k, { ...f, lookups: [] });
      // A static instance's matching variation block: its lookups come after the feature's own, or
      // before them for rvrn, as varLib addFeatureVariationsRaw orders them (featureVars.py, 4.69.1).
      if (s.conditionset && f.tag === 'rvrn') outer.get(k).lookups.unshift(...f.lookups);
      else outer.get(k).lookups.push(...f.lookups);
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

/**
 * Variable scalars in the syntax tree replaced, in place, by what resolve makes of them (a number, or
 * { value, device, key } for the GDEF store). Without resolve a scalar is refused, as feaLib refuses it
 * in a font with no fvar.
 * @param {any} ast @param {((scalar: any) => any) | null} resolve
 */
function resolveScalars(ast, resolve) {
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const entries = Array.isArray(node) ? node.map((v, i) => [i, v]) : node instanceof Map ? [...node.values()].map((v) => [null, v]) : Object.entries(node);
    for (const [k, v] of entries) {
      if (v && typeof v === 'object' && v.type === 'scalar') {
        if (!resolve) throw new FeaError("Can't define a variable scalar in a non-variable font", v.loc);
        if (k != null) node[k] = resolve(v);
      } else visit(v);
    }
  };
  visit(ast.statements);
  visit(ast.markClasses);
}

/**
 * The feature variations of features.fea's variation blocks for one table, as feaLib 4.69.1
 * makeFeatureVariations and varLib addFeatureVariationsRaw build them: per feature tag (the last
 * language system's blocks, as feaLib keeps them), one record per conditionset with lookups in
 * this table, its conditions normalised (user value through the axis map, then against the design
 * range, the mapping avar holds). The rules come after the feature's own lookups, except for rvrn.
 */
function feaVariationRecords(b, table) {
  const byTag = new Map();
  for (const { tag, sets } of b.featureVariations.values()) byTag.set(tag, sets);
  const records = [];
  for (const [tag, sets] of byTag) for (const [name, lookups] of sets) {
    const own = lookups.filter((l) => l.table === table && (!(l instanceof SubstB) || l.mapping.size));
    if (!own.length) continue;
    const conds = Object.entries(b.conditionsets.get(name) ?? {}).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    const conditions = conds.map(([t, [lo, hi]]) => {
      if (lo > hi) throw new FeaError(`Condition set ${name}: the minimum of ${t} is above its maximum`, null);
      const axisIndex = b.variation.axes.findIndex((a) => a.tag === t);
      const a = b.variation.axes[axisIndex];
      const n = (v) => normalizeValue(mapToDesign(a, v), [a.min, a.default, a.max]);
      return { axisIndex, min: n(lo), max: n(hi) };
    });
    records.push({ conditions, swaps: [{ tags: [tag], processLast: tag.trim() !== 'rvrn', lookups: own }] });
  }
  return records;
}

/** Records with the same conditions share one FeatureVariationRecord, as findFeatureVariationRecord merges them. */
function mergeRecords(records) {
  const out = [], byKey = new Map();
  const key = (c) => c.map((x) => `${x.axisIndex}:${Math.round(x.min * 16384)}:${Math.round(x.max * 16384)}`).join('|');
  for (const r of records) {
    const k = key(r.conditions);
    if (byKey.has(k)) byKey.get(k).swaps.push(...r.swaps);
    else { const copy = { conditions: r.conditions, swaps: [...r.swaps] }; byKey.set(k, copy); out.push(copy); }
  }
  return out;
}

/**
 * Compile features.fea and Stemma's generated features into GSUB, GPOS and GDEF.
 * generated: [{ tag, lookups: [GeneratedLookup], inFeature (those the feature lists, default all), skipNote }] in the order ufo2ft writes them (kern,
 * mark, mkmk, then calt), each carrying the GDEF classes it implies; gdef: the item variation store Stemma derived.
 * variations: the designspace rules as GSUB feature variations (featureVars.js): their lookups go
 * first for rvrn alone and last otherwise, and each tag gets a feature, empty unless features.fea
 * defines it, in every script and language the GSUB has (DFLT alone when it has none), as fontTools
 * varLib addFeatureVariationsRaw adds it (featureVars.py, 4.69.1, read 12 December 2026).
 * axes and location: the design axes the font varies along and, for a static instance, its user
 * location; they decide conditionset and variation blocks (feaBuild variationBlock). scalars: what a
 * variable value becomes (feaScalars.js); its finish() builds the GDEF item variation store once every
 * scalar is known and returns its bytes (in place of gdef.store).
 * @param {{ fea?: string | null, file?: string, include?: ((path: string, from: string) => { text: string, file: string } | null) | null, gidOf: Map<string, number>, generated?: { tag: string, lookups: GeneratedLookup[], inFeature?: GeneratedLookup[], skipNote?: string, exclusive?: boolean }[], gdef?: { store?: Uint8Array | null }, firstNameID?: number, variations?: { tags: string[], processLast: boolean, lookups: GeneratedLookup[], records: { conditions: { axisIndex: number, min: number, max: number }[], lookups: GeneratedLookup[] }[] } | null, axes?: { tag: string, min: number, max: number, default: number, inner?: string }[] | null, location?: Record<string, number> | null, scalars?: { resolve: (scalar: any) => any, finish?: () => Uint8Array | null } | null }} opts
 * @returns {{ GSUB: Uint8Array | null, GPOS: Uint8Array | null, GDEF: Uint8Array | null, names: { nameID: number, platformID: number, encodingID: number, languageID: number, string: string }[], maxContext: number, notes: string[], ast: any }}
 */
export function compileFeatures({ fea = null, file = 'features.fea', include = null, gidOf, generated = [], gdef = {}, firstNameID = 256, variations = null, axes = null, location = null, scalars = null }) {
  const ast = fea ? parseFea(fea, { glyphs: new Set(gidOf.keys()), file, include }) : { statements: [], markClasses: new Map() };
  resolveScalars(ast, scalars?.resolve ?? null);
  const b = new Builder(ast, gidOf, generated);
  b.nextName = firstNameID;
  b.variation = axes?.length ? { axes, location } : null;
  b.run();
  const store = scalars?.finish ? scalars.finish() : gdef.store ?? null;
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
    const feaRecords = feaVariationRecords(b, table);
    const keep = new Set(feaRecords.flatMap((r) => r.swaps.flatMap((x) => x.tags)));
    let feats = entries.map((f) => ({ ...f, lookups: f.lookups.filter((l) => set.has(l)) })).filter((f) => f.lookups.length || (table === 'GPOS' && f.tag === 'size') || keep.has(f.tag));
    const vars = table === 'GSUB' && variations?.records.length ? variations : null;
    if (vars) {
      lookups = vars.processLast ? [...lookups, ...vars.lookups] : [...vars.lookups, ...lookups];
      const systems = new Map(feats.map((f) => [`${f.script}|${f.lang}`, f]));
      for (const sc of new Set(feats.map((f) => f.script))) systems.set(`${sc}|dflt`, { script: sc, lang: 'dflt' });
      if (!systems.size) systems.set('DFLT|dflt', { script: 'DFLT', lang: 'dflt' });
      for (const tag of vars.tags) for (const { script, lang } of systems.values()) {
        if (!feats.some((f) => f.tag === tag && f.script === script && f.lang === lang)) feats.push({ script, lang, tag, lookups: [], required: false });
      }
      for (const t of vars.tags) keep.add(t);
    }
    // features.fea's records first (feaLib builds them as it compiles), then the designspace rules (varLib adds them after).
    const records = mergeRecords([...feaRecords, ...(vars ? vars.records.map((r) => ({ conditions: r.conditions, swaps: [{ tags: vars.tags, processLast: vars.processLast, lookups: r.lookups }] })) : [])]);
    out[table] = assembleLayout(lookups, feats, { params, keepEmpty: table === 'GPOS' ? new Set(['size', ...keep]) : keep, variations: records.length ? records : null });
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
    store,
  });
  return out;
}
