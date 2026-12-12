// Designspace rules -> GSUB FeatureVariations, as fontTools varLib builds them
// (varLib/__init__.py _add_GSUB_feature_variations and varLib/featureVars.py,
// fontTools 4.69.1, read 12 December 2026):
//
//   each rule's condition sets become boxes in normalised coordinates (design
//   values against each axis's design minimum, default and maximum, as
//   internal_axis_supports), rules with the same substitutions are merged, the
//   boxes are overlaid so every overlap is its own record, more specific records
//   first, and each distinct substitution map is one SingleSubst lookup.
//
//   featureVariations(rules, axes, gidOf) -> { lookups: [[[fromGid, toGid]]], records: [{ conditions, lookups }], skipped }
//
//   variationLookups(data, featureTags)  -> what compileFeatures (feaBuild.js) places in GSUB 1.1
//
// The table bytes are written by assembleLayout (layout.js).

import { normalizeValue } from '../core/variation.js';
import { GeneratedLookup, coverageTable } from './layout.js';
import { BinWriter } from './sfnt.js';

/** @typedef {{ tag: string, min: number, default: number, max: number }} DesignAxis */
/** @typedef {Record<string, [number, number]>} Box  axis tag -> normalised [min, max]; a missing axis spans it */

const key = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** Python's order of tuple(sorted(box.items())): by tag, then min, then max, a shorter prefix first. */
function compareBoxes(a, b) {
  const ea = Object.entries(a).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)), eb = Object.entries(b).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  for (let i = 0; i < Math.min(ea.length, eb.length); i++) {
    const [ta, [la, ha]] = ea[i], [tb, [lb, hb]] = eb[i];
    if (ta !== tb) return ta < tb ? -1 : 1;
    if (la !== lb) return la - lb;
    if (ha !== hb) return ha - hb;
  }
  return ea.length - eb.length;
}

/** fontTools cleanupBox: drop axes whose range is the whole axis. */
const cleanup = (box) => Object.fromEntries(Object.entries(box).filter(([, [lo, hi]]) => !(lo === -1 && hi === 1)));

/**
 * fontTools overlayBox: the intersection of top and bot (or null), and what is left of bot (or null when
 * nothing is). The remainder may be larger than the exact one when it is not a box.
 * @param {Box} top @param {Box} bot
 * @returns {[Box | null, Box | null]}
 */
function overlayBox(top, bot) {
  const inter = { ...top, ...bot };
  for (const tag of Object.keys(top).filter((t) => t in bot)) {
    const lo = Math.max(top[tag][0], bot[tag][0]), hi = Math.min(top[tag][1], bot[tag][1]);
    if (!(lo < hi)) return [null, bot];
    inter[tag] = [lo, hi];
  }
  const rest = { ...bot };
  let extruding = false, inside = true;
  if (Object.keys(top).some((t) => !(t in bot))) { extruding = true; inside = false; }
  for (const tag of Object.keys(bot)) {
    if (!(tag in top)) continue;
    const [lo1, hi1] = inter[tag], [lo2, hi2] = bot[tag];
    if (lo1 <= lo2 && hi2 <= hi1) continue;
    if (extruding) return [inter, bot];
    extruding = true; inside = false;
    if (lo1 <= lo2) rest[tag] = [Math.max(hi1, lo2), hi2];
    else if (hi2 <= hi1) rest[tag] = [lo2, Math.min(lo1, hi2)];
    else return [inter, bot];
  }
  return inside ? [inter, null] : [inter, rest];
}

/**
 * fontTools overlayFeatureVariations: [[region (boxes), subs map]] -> [[box, [subs maps]]], overlaps listed
 * as records of their own, the records with more rules first.
 * @param {[Box[], Record<string, string>][]} conditional
 * @returns {[Box, Record<string, string>[]][]}
 */
export function overlayFeatureVariations(conditional) {
  // Rules with the same substitutions merge their regions.
  const bySubs = new Map();
  for (const [region, subs] of conditional) {
    const k = key(subs);
    if (bySubs.has(k)) bySubs.get(k)[0].push(...region);
    else bySubs.set(k, [[...region], subs]);
  }
  // Rules with the same region merge their substitutions; earlier rules win a conflict.
  const byRegion = new Map();
  // The region becomes its cleaned boxes sorted as Python sorts tuple(sorted(box.items())), which
  // fixes the order boxes are overlaid in, and so the order of records with as many rules.
  for (const [region, subs] of [...bySubs.values()].reverse()) {
    const boxes = region.map(cleanup).sort(compareBoxes);
    const k = JSON.stringify(boxes.map(key));
    if (byRegion.has(k)) Object.assign(byRegion.get(k)[1], subs);
    else byRegion.set(k, [boxes, { ...subs }]);
  }
  const merged = [...byRegion.values()].reverse();
  // Rank: the bit set of the rules that cover a box.
  let boxMap = new Map([[key({}), { box: {}, rank: 0n }]]);
  merged.forEach(([region], i) => {
    const next = new Map([[key({}), { box: {}, rank: 0n }]]);
    const bit = 1n << BigInt(i);
    const or = (box, rank) => { const k = key(box); const e = next.get(k); if (e) e.rank |= rank; else next.set(k, { box, rank }); };
    for (const { box, rank } of boxMap.values()) {
      for (const cur of region) {
        const [inter, rest] = overlayBox(cur, box);
        if (inter) or(inter, rank | bit);
        if (rest) or(rest, rank);
      }
    }
    boxMap = next;
  });
  const bits = (r) => { let n = 0; for (let x = r; x; x >>= 1n) n += Number(x & 1n); return n; };
  // A stable sort by descending rule count, as Python's sorted.
  return [...boxMap.values()].filter((e) => e.rank).map((e, i) => ({ ...e, i, n: bits(e.rank) })).sort((a, b) => b.n - a.n || a.i - b.i)
    .map(({ box, rank }) => {
      const subs = [];
      for (let i = 0, r = rank; r; i++, r >>= 1n) if (r & 1n) subs.push(merged[i][1]);
      return [box, subs];
    });
}

/**
 * The FeatureVariations data for a variable font, or null with no rules.
 * rules: readRules(font).rules. axes: the fvar axes in order, with design min, default, max.
 * gidOf: glyph name -> glyph id of the font being built. A substitution naming a glyph the font does
 * not have is left out and listed in skipped (varLib refuses the whole build instead).
 * @param {{ name: string, conditionSets: { tag: string, min: number | null, max: number | null }[][], subs: string[][] }[]} rules
 * @param {DesignAxis[]} axes
 * @param {Map<string, number>} gidOf
 * @returns {{ lookups: number[][][], records: { conditions: { axisIndex: number, min: number, max: number }[], lookups: number[] }[], skipped: string[] } | null}
 */
export function featureVariations(rules, axes, gidOf) {
  const skipped = [];
  const conditional = [];
  for (const r of rules) {
    const region = r.conditionSets.map((set) => {
      /** @type {Box} */
      const box = {};
      for (const c of set) {
        const a = axes.find((x) => x.tag === c.tag);
        if (!a) continue;
        /** @type {[number, number, number]} */
        const support = [a.min, a.default, a.max];
        box[c.tag] = [c.min == null ? -1 : normalizeValue(c.min, support), c.max == null ? 1 : normalizeValue(c.max, support)];
      }
      return box;
    });
    const subs = {};
    for (const [from, to] of r.subs) {
      if (!gidOf.has(from) || !gidOf.has(to)) { skipped.push(`${r.name}: ${from} -> ${to} (${!gidOf.has(from) ? from : to} is not in the font)`); continue; }
      subs[from] = to;
    }
    if (Object.keys(subs).length && region.length) conditional.push([region, subs]);
  }
  if (!conditional.length) return skipped.length ? { lookups: [], records: [], skipped } : null;
  const overlaid = overlayFeatureVariations(conditional);
  // One lookup per distinct substitution map, in sorted order (makeSubstitutionsHashable).
  const asTuple = (subs) => JSON.stringify(Object.entries(subs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const all = [...new Set(overlaid.flatMap(([, list]) => list.map(asTuple)))].sort();
  const index = new Map(all.map((t, i) => [t, i]));
  const lookups = all.map((t) => JSON.parse(t).map(([from, to]) => [gidOf.get(from), gidOf.get(to)]));
  const records = overlaid.map(([box, list]) => ({
    conditions: Object.entries(box).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tag, [min, max]]) => ({ axisIndex: axes.findIndex((x) => x.tag === tag), min, max })),
    lookups: list.map((s) => index.get(asTuple(s))),
  }));
  return { lookups, records, skipped };
}

/**
 * featureVariations()'s data as GSUB lookups for the feature compiler: one SingleSubst (format 2)
 * per substitution map, and records naming them. Null with no records.
 * @param {{ lookups: number[][][], records: { conditions: { axisIndex: number, min: number, max: number }[], lookups: number[] }[] } | null} data
 * @param {string[]} featureTags
 */
export function variationLookups(data, featureTags) {
  if (!data?.records.length) return null;
  const lookups = data.lookups.map((pairs) => {
    const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
    const w = new BinWriter();
    const cov = coverageTable(sorted.map((p) => p[0]));
    w.u16(2).u16(6 + sorted.length * 2).u16(sorted.length);
    for (const p of sorted) w.u16(p[1]);
    w.bytes(cov);
    const bytes = w.toBytes();
    return new GeneratedLookup('GSUB', 1, () => [bytes]);
  });
  // varLib processes the rules first only when rvrn is the one tag (addFeatureVariations).
  const processLast = !(featureTags.length === 1 && featureTags[0] === 'rvrn');
  return { tags: featureTags, processLast, lookups, records: data.records.map((r) => ({ conditions: r.conditions, lookups: r.lookups.map((i) => lookups[i]) })) };
}
