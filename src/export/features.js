// One font's OpenType layout: the default master's features.fea compiled (feaBuild.js) and
// merged with the features Stemma generates from the font's data: kern from kerning.plist and
// groups.plist, mark and mkmk from the anchors, calt from the alternates rule, and, when the font
// turns it on, the features written from glyph names (src/core/nameFeatures.js), compiled as an
// included file of their own so a problem in them names that file.
//
//   fontLayout({ source, gidOf, pairs, marks, calt, fromNames, unicodes, store, firstNameID, variations, axes, location, scalars }) -> { GSUB, GPOS, GDEF, names, maxContext, notes }
//   (variations: the designspace rules as feature variations, featureVars.js; variable fonts only;
//   axes, location and scalars: for features.fea's conditionsets, variation blocks and variable values, feaBuild.js)
//
// The static writer (compile.js) and the variable writer (variable.js) both call it, so a feature
// file reaches every font the same way.

import { compileFeatures } from './feaBuild.js';
import { kernLookup, markLookups, caltLookups } from './tables.js';
import { nameFeatureCode, feaDefines } from '../core/nameFeatures.js';

/** The file name the features written from glyph names are included as. */
const FROM_NAMES_FILE = 'features from glyph names';

const AUTOMATIC = 'put a line `# Automatic Code` inside that block to have both';

/**
 * features.fea and every file it includes, followed through source.include (depth 16, each file once), so a
 * feature an included file defines counts as defined.
 * @param {{ text?: string, include?: ((path: string) => ({ text: string } | null)) | null } | null | undefined} source
 * @returns {string[]}
 */
function feaTexts(source) {
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  const walk = (/** @type {string} */ text, /** @type {number} */ depth) => {
    out.push(text);
    if (depth > 16 || !source?.include) return;
    for (const m of text.replace(/#[^\n]*/g, '').matchAll(/\binclude\s*\(\s*([^)]+?)\s*\)/g)) {
      const path = m[1];
      if (seen.has(path)) continue;
      seen.add(path);
      let got = null;
      try { got = source.include(path); } catch { got = null; }
      if (got?.text != null) walk(got.text, depth + 1);
    }
  };
  if (source?.text != null) walk(source.text, 0);
  return out;
}

/**
 * @param {{ source: { text: string, file: string, include: (path: string) => { text: string, file: string } | null } | null, gidOf: Map<string, number>, pairs: Map<number, Map<number, any>>, marks: { marks: { base: any[], mark: any[] }, classes: Map<number, number> } | null, calt: { mode: string, pairs: { from: number, to: number }[] } | null, fromNames?: string[] | null, unicodes?: Map<string, number[]> | null, store?: Uint8Array | null, firstNameID?: number, variations?: any, axes?: any[] | null, location?: Record<string, number> | null, scalars?: { resolve: (scalar: any) => any, finish?: () => Uint8Array | null } | null }} opts
 * @returns {{ GSUB: Uint8Array | null, GPOS: Uint8Array | null, GDEF: Uint8Array | null, names: { nameID: number, platformID: number, encodingID: number, languageID: number, string: string }[], maxContext: number, notes: string[] }}
 */
export function fontLayout({ source, gidOf, pairs, marks, calt, fromNames = null, unicodes = null, store = null, firstNameID = 256, variations = null, axes = null, location = null, scalars = null }) {
  // Kerning as ufo2ft writes it: pairs of bases in a lookup that skips marks (IgnoreMarks), so a
  // mark between two letters does not stop their kerning; pairs with a mark in their own lookup.
  const isMark = (g) => marks?.classes.get(g) === 3;
  const split = [new Map(), new Map()];
  for (const [a, row] of pairs) for (const [b, v] of row) {
    const m = split[isMark(a) || isMark(b) ? 1 : 0];
    if (!m.has(a)) m.set(a, new Map());
    m.get(a).set(b, v);
  }
  const kern = [kernLookup(split[0], { flag: 8 }), kernLookup(split[1])].filter((l) => l != null);
  const m = markLookups(marks?.marks ?? null);
  const caltL = caltLookups(calt);
  const generated = [
    { tag: 'kern', lookups: kern, skipNote: `features.fea has a kern feature of its own, so the kerning in kerning.plist and groups.plist is not added, as ufo2ft does; ${AUTOMATIC}.` },
    { tag: 'mark', lookups: m.mark, skipNote: `features.fea has a mark feature of its own, so mark positioning is not built from the anchors, as ufo2ft does; ${AUTOMATIC}.` },
    { tag: 'mkmk', lookups: m.mkmk, skipNote: `features.fea has an mkmk feature of its own, so mark-to-mark positioning is not built from the anchors, as ufo2ft does; ${AUTOMATIC}.` },
    { tag: 'calt', lookups: caltL, inFeature: caltL.slice(0, 1), exclusive: true }, // a calt block beside the rule is refused
  ];
  const named = fromNames ? nameFeatureCode(gidOf.keys(), { tags: fromNames, unicodes, defined: (tag) => feaTexts(source).some((t) => feaDefines(t, tag)) }) : null;
  let fea = source?.text ?? null;
  let include = source?.include ?? null;
  if (named?.text) {
    const own = include;
    fea = `${fea ?? ''}\ninclude(${FROM_NAMES_FILE});\n`;
    include = (/** @type {string} */ path) => (path === FROM_NAMES_FILE ? { text: named.text, file: FROM_NAMES_FILE } : own ? own(path) : null);
  }
  const out = compileFeatures({
    fea,
    file: source?.file ?? 'features.fea',
    include,
    gidOf,
    generated,
    gdef: { store },
    firstNameID,
    variations,
    axes,
    location,
    scalars,
  });
  const notes = [...out.notes];
  if (caltL.length) notes.push('The contextual alternates (calt) from the rule set in Stemma are in the font.');
  if (named?.features.length) notes.push(`Features written from glyph names: ${named.features.map((f) => `${f.tag} (${f.rules} rule${f.rules === 1 ? '' : 's'})`).join(', ')}.`);
  for (const s of named?.skipped ?? []) notes.push(`${s.why}.`);
  if (source) notes.push('features.fea is compiled into the font, merged with the kerning, anchors and contextual alternates Stemma builds.');
  return { GSUB: out.GSUB, GPOS: out.GPOS, GDEF: out.GDEF, names: out.names, maxContext: out.maxContext, notes };
}
