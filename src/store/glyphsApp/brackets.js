// Glyphs bracket (alternate) layers -> free-standing glyphs named <glyph>.BRACKET.varAltNN plus
// designspace rules that swap them in by location, as glyphsLib 6.17.2 builds them (read and run
// 12 December 2026):
//   builder/transformations/resolve_reverse_bracket_layers.py  reverse brackets (Glyphs 3 only)
//   builder/transformations/align_alternate_layers.py          composites take their components' brackets
//   builder/bracket_layers.py                                  names, rules, implicit master layers,
//                                                              component swaps, kerning
//   classes.py GSLayer._bracket_axis_rules and _bracket_info   the axis rules and their box
// A static instance then drops the bracket glyphs it no longer uses (glyphsLib
// remove_unused_bracket_glyphs, run by fontmake on Glyphs sources); see src/export/sources.js.

import { overlayFeatureVariations } from '../../export/featureVars.js';
import { numberOrText } from './glyphs2.js';

/**
 * Glyph lib key on a bracket glyph: { glyph, name, axisRules }, or { glyph, implicit: true } when a master layer
 * stands in or the layer was made for a composite by alignAlternates (so an export leaves it out, and the next
 * import makes it again).
 */
export const BRACKET_LAYER_KEY = 'com.stemma.bracketLayer';
const GLYPHS2_BRACKET_RE = /.*([[\]])\s*(\d+)\s*\].*/;

/**
 * A layer's axis rules, [min | null, max | null] per axis in axis order, or null when it is not a
 * bracket layer. Glyphs 3 keeps them in attr.axisRules; a Glyphs 2 layer name "[100]" or "]100]"
 * bounds the first axis.
 * @param {any} layer
 * @param {number} formatVersion
 * @returns {any[][] | null} numbers and nulls, and an UnreadNumber for a bound that is none
 */
export function axisRules(layer, formatVersion) {
  if (layer._rules !== undefined) return layer._rules;
  if (formatVersion > 2) {
    const rules = layer.attr?.axisRules;
    if (!Array.isArray(rules)) return null;
    const num = (v) => (v === undefined || v === null || v === '' ? null : numberOrText(v));
    return rules.map((r) => [num(r?.min), num(r?.max)]);
  }
  const m = GLYPHS2_BRACKET_RE.exec(layer.name ?? '');
  if (!m) return null;
  const v = numberOrText(m[2]);
  return m[1] === ']' ? [[null, v]] : [[v, null]];
}

const bounded = (rules) => (rules ?? []).some(([lo, hi]) => lo != null || hi != null);
const rulesKey = (rules) => JSON.stringify(rules);

/** Glyphs 3 reverse bracket layers become ordinary ones; blank alternates lose their rules. */
function resolveReverse(glyphs, masterIds) {
  return glyphs.map((g) => {
    let layers = (g.layers ?? []).map((l) => ({ ...l, _rules: axisRules(l, 3) }));
    // Each layer -> what takes its place: a swapped pair trades places, a blank alternate loses its rules.
    const replace = new Map();
    for (const master of layers.filter((l) => masterIds.has(String(l.layerId)))) {
      const blanks = layers.filter((l) => !masterIds.has(String(l.layerId)) && String(l.associatedMasterId) === String(master.layerId)
        && Object.keys(l.attr ?? {}).join() === 'axisRules' && !l.partSelection && l._rules?.length > 0 && !bounded(l._rules));
      const masterBounded = master._rules != null && bounded(master._rules);
      if (masterBounded && blanks.length === 1) {
        const blank = blanks[0];
        // The old master keeps its axis rules and becomes the alternate; the blank becomes the master.
        const { associatedMasterId: _, ...asMaster } = blank; // a master layer names no associated master
        replace.set(master, { ...asMaster, _rules: null, layerId: master.layerId });
        replace.set(blank, { ...master, name: blank.name, layerId: blank.layerId, associatedMasterId: master.layerId, _from: master.layerId }); // _from: the layer it is in the file
        continue;
      }
      for (const b of blanks) replace.set(b, { ...b, _rules: null });
      if (master._rules != null && !masterBounded) replace.set(master, { ...master, _rules: null });
    }
    layers = layers.map((l) => replace.get(l) ?? l);
    return { ...g, layers };
  });
}

/** A composite gets a bracket layer (a copy of its master layer) for every bracket its components have. */
function alignAlternates(glyphs, masterIds, formatVersion) {
  const out = glyphs.map((g) => ({ ...g, layers: (g.layers ?? []).map((l) => ({ ...l, _rules: axisRules(l, formatVersion) })) }));
  const byName = new Map(out.map((g) => [String(g.glyphname), g]));
  /** @type {Map<string, Map<string, any>>} master -> glyph -> master layer */
  const masterLayers = new Map();
  /** @type {Map<string, Map<string, any[]>>} master -> glyph -> bracket layers */
  const alternates = new Map();
  for (const g of out) {
    for (const l of g.layers) {
      if (masterIds.has(String(l.layerId))) {
        if (!masterLayers.has(String(l.layerId))) masterLayers.set(String(l.layerId), new Map());
        masterLayers.get(String(l.layerId)).set(String(g.glyphname), l);
      } else if (masterIds.has(String(l.associatedMasterId)) && l._rules) {
        const m = String(l.associatedMasterId);
        if (!alternates.has(m)) alternates.set(m, new Map());
        const list = alternates.get(m).get(String(g.glyphname)) ?? [];
        list.push(l);
        alternates.get(m).set(String(g.glyphname), list);
      }
    }
  }
  const ruleSet = (m, name) => new Set((alternates.get(m)?.get(name) ?? []).map((l) => rulesKey(l._rules)));
  const warnings = [];
  for (;;) {
    /** @type {Map<string, { glyph: string, master: string, needed: Set<string> }>} */
    const problems = new Map();
    for (const [m, layers] of masterLayers) {
      for (const [name, layer] of layers) {
        const mine = ruleSet(m, name);
        for (const s of layer.shapes ?? []) {
          if (s.ref === undefined) continue;
          const theirs = ruleSet(m, String(s.ref));
          const needed = [...theirs].filter((k) => !mine.has(k));
          if (!needed.length) continue;
          const key = `${name}\u0000${m}`;
          if (!problems.has(key)) problems.set(key, { glyph: name, master: m, needed: new Set() });
          for (const k of needed) problems.get(key).needed.add(k);
        }
      }
    }
    if (!problems.size) break;
    for (const { glyph, master, needed } of problems.values()) {
      if (alternates.get(master)?.get(glyph)?.length) warnings.push(`${glyph} has different bracket layers from the components it uses, so some are not applied (as glyphsLib does)`);
      const sortKey = (rules) => rules.map(([lo, hi]) => [lo ?? -Infinity, hi ?? Infinity]);
      const cmp = (a, b) => { const x = sortKey(a), y = sortKey(b); for (let i = 0; i < Math.min(x.length, y.length); i++) for (let j = 0; j < 2; j++) if (x[i][j] !== y[i][j]) return x[i][j] - y[i][j]; return x.length - y.length; };
      for (const rules of [...needed].map((k) => JSON.parse(k)).sort(cmp)) {
        const base = masterLayers.get(master).get(glyph);
        const layer = { ...base, layerId: '', associatedMasterId: base.layerId, _rules: rules, _synthesized: true };
        byName.get(glyph).layers.push(layer);
        if (!alternates.has(master)) alternates.set(master, new Map());
        alternates.get(master).set(glyph, [...(alternates.get(master).get(glyph) ?? []), layer]);
      }
    }
  }
  return { glyphs: out, warnings: [...new Set(warnings)] };
}

/**
 * Run glyphsLib's preflight on the glyphs: reverse brackets resolved (Glyphs 3), then composites
 * aligned with their components' brackets. Each layer gets _rules (its axis rules, or null).
 * @param {any[]} glyphs
 * @param {Set<string>} masterIds
 * @param {number} formatVersion
 * @param {(glyph: any, layer: any, own: boolean) => boolean} sound whether a layer's range can be read. One that cannot is taken out here, before a
 *   composite copies it: with its layer when that is a bracket layer (own), and alone from a smart or background layer, which only composites take it from.
 */
export function preflightBrackets(glyphs, masterIds, formatVersion, sound) {
  const withRange = (/** @type {any} */ g, /** @type {any} */ l) => {
    if (!l._rules || masterIds.has(String(l.layerId)) || !masterIds.has(String(l.associatedMasterId ?? ''))) return [l];
    const own = !(g.partsSettings?.length && l.partSelection) && !String(l.name ?? '').includes('.background');
    return sound(g, l, own) ? [l] : own ? [] : [{ ...l, _rules: null }];
  };
  const resolved = (formatVersion > 2 ? resolveReverse(glyphs, masterIds) : glyphs.map((g) => ({ ...g, layers: (g.layers ?? []).map((/** @type {any} */ l) => ({ ...l, _rules: axisRules(l, formatVersion) })) })))
    .map((g) => ({ ...g, layers: g.layers.flatMap((/** @type {any} */ l) => withRange(g, l)) }));
  return alignAlternates(resolved, masterIds, formatVersion);
}

/** The design-space min and max of an axis: its map's design values, else its range. */
function designRange(axis) {
  if (!axis.map?.length) return [axis.min, axis.max];
  const d = axis.map.map(([, v]) => v);
  return [Math.min(...d), Math.max(...d)];
}

/**
 * The bracket glyphs and rules, as glyphsLib's to_designspace_bracket_layers makes them.
 * brackets: [{ glyph, layer, master, exported }] in the order glyphsLib collects them (glyph order,
 * then layer order). axes: the designspace axes ({ name, tag, min, max, map }). masterLayers: glyph
 * -> master id -> master layer, for the masters a bracket box has no layer of its own in.
 * Returns { glyphs: [{ name, parent, master, layer, box, implicit }], rules: [{ name, box, subs }] }:
 * one entry per bracket glyph per master, and the designspace rules (boxes by axis name, design values).
 * @param {{ glyph: string, layer: any, master: string, exported: boolean }[]} brackets
 * @param {{ name: string, tag: string, min: number, max: number, map?: number[][] }[]} axes
 * @param {string[]} masterIds
 * @param {Map<string, Map<string, any>>} masterLayers
 */
export function bracketGlyphs(brackets, axes, masterIds, masterLayers) {
  const names = new Map(); // glyph -> [box keys], in the order first seen: varAlt01, varAlt02 ...
  const nameOf = (glyph, key) => {
    if (!names.has(glyph)) names.set(glyph, []);
    const list = names.get(glyph);
    if (!list.includes(key)) list.push(key);
    return `${glyph}.BRACKET.varAlt${String(list.indexOf(key) + 1).padStart(2, '0')}`;
  };
  /** @type {Map<string, Map<string, { box: Record<string, number[]>, layers: { layer: any, master: string, implicit: boolean }[] }>>} */
  const map = new Map();
  const conditional = [];
  for (const b of brackets) {
    // The box: the rules on each axis, in design values, leaving out an axis whose range is the whole axis.
    const box = {};
    axes.forEach((a, i) => {
      const r = b.layer._rules[i];
      if (!r) return;
      const [dmin, dmax] = designRange(a);
      const lo = r[0] ?? dmin, hi = r[1] ?? dmax;
      if (lo !== dmin || hi !== dmax) box[a.tag] = [lo, hi];
    });
    const key = JSON.stringify(Object.entries(box).sort());
    if (!map.has(b.glyph)) map.set(b.glyph, new Map());
    if (!map.get(b.glyph).has(key)) map.get(b.glyph).set(key, { box, layers: [] });
    map.get(b.glyph).get(key).layers.push({ layer: b.layer, master: b.master, implicit: false });
    const name = nameOf(b.glyph, key);
    if (!b.exported) continue;
    const byName = Object.fromEntries(Object.entries(box).map(([tag, v]) => [axes.find((a) => a.tag === tag).name, v]));
    conditional.push([[byName], { [b.glyph]: name }]);
  }
  // Every master without a bracket layer for a box uses its master layer there.
  const all = new Set();
  for (const [glyph, boxes] of map) {
    for (const [key, entry] of boxes) {
      const has = new Set(entry.layers.map((l) => l.master));
      for (const m of masterIds) if (!has.has(m) && masterLayers.get(glyph)?.has(m)) entry.layers.push({ layer: masterLayers.get(glyph).get(m), master: m, implicit: true });
      all.add(nameOf(glyph, key));
    }
  }
  const out = [];
  for (const [glyph, boxes] of map) {
    for (const [key, entry] of boxes) {
      const name = nameOf(glyph, key);
      for (const { layer, master, implicit } of entry.layers) {
        // A component whose base glyph has a bracket glyph for the same box places that one instead.
        const swap = (ref) => { const k = names.get(ref)?.includes(key) ? nameOf(ref, key) : null; return k && all.has(k) ? k : ref; };
        const shapes = (layer.shapes ?? []).map((s) => (s.ref === undefined ? s : { ...s, ref: swap(String(s.ref)) }));
        out.push({ name, parent: glyph, master, layer: { ...layer, shapes }, box: entry.box, implicit });
      }
    }
  }
  const fmt = (v) => String(v);
  const rules = overlayFeatureVariations(conditional).map(([box, mappings]) => {
    const subs = Object.assign({}, ...mappings);
    return { name: `BRACKET.${Object.entries(box).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([n, [lo, hi]]) => `${n}_${fmt(lo)}_${fmt(hi)}`).join('.')}`, box, subs: Object.entries(subs) };
  });
  return { glyphs: out, rules };
}

/**
 * Bracket glyphs inherit their parent's kerning: added to its kerning groups, and each pair that
 * names the parent copied for the bracket glyph (glyphsLib _expand_kerning_to_brackets).
 * @param {string} parent
 * @param {string} bracket
 * @param {Record<string, string[]>} groups changed in place
 * @param {Record<string, Record<string, number>> | null} kerning one master's, changed in place
 */
export function expandKerning(parent, bracket, groups, kerning) {
  for (const [g, list] of Object.entries(groups)) {
    if (!/^public\.kern[12]\./.test(g)) continue;
    if (list.includes(parent) && !list.includes(bracket)) list.push(bracket);
  }
  if (!kerning) return;
  const add = [];
  for (const [a, row] of Object.entries(kerning)) {
    for (const [b, v] of Object.entries(row)) {
      if (a === parent && b === parent) add.push([bracket, bracket, v]);
      else if (a === parent) add.push([bracket, b, v]);
      else if (b === parent) add.push([a, bracket, v]);
    }
  }
  for (const [a, b, v] of add) (kerning[a] ??= {})[b] = v;
}
