// One font's OpenType layout: the default master's features.fea compiled (feaBuild.js) and
// merged with the features Stemma generates from the font's data: kern from kerning.plist and
// groups.plist, mark and mkmk from the anchors, calt from the alternates rule.
//
//   fontLayout({ source, gidOf, pairs, marks, calt, store, firstNameID, variations, axes, location, scalars }) -> { GSUB, GPOS, GDEF, names, maxContext, notes }
//   (variations: the designspace rules as feature variations, featureVars.js; variable fonts only;
//   axes, location and scalars: for features.fea's conditionsets, variation blocks and variable values, feaBuild.js)
//
// The static writer (compile.js) and the variable writer (variable.js) both call it, so a feature
// file reaches every font the same way.

import { compileFeatures } from './feaBuild.js';
import { kernLookup, markLookups, caltLookups } from './tables.js';

const AUTOMATIC = 'put a line `# Automatic Code` inside that block to have both';

/**
 * @param {{ source: { text: string, file: string, include: (path: string) => { text: string, file: string } | null } | null, gidOf: Map<string, number>, pairs: Map<number, Map<number, any>>, marks: { marks: { base: any[], mark: any[] }, classes: Map<number, number> } | null, calt: { mode: string, pairs: { from: number, to: number }[] } | null, store?: Uint8Array | null, firstNameID?: number, variations?: any, axes?: any[] | null, location?: Record<string, number> | null, scalars?: { resolve: (scalar: any) => any, finish?: () => Uint8Array | null } | null }} opts
 * @returns {{ GSUB: Uint8Array | null, GPOS: Uint8Array | null, GDEF: Uint8Array | null, names: { nameID: number, platformID: number, encodingID: number, languageID: number, string: string }[], maxContext: number, notes: string[] }}
 */
export function fontLayout({ source, gidOf, pairs, marks, calt, store = null, firstNameID = 256, variations = null, axes = null, location = null, scalars = null }) {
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
  const out = compileFeatures({
    fea: source?.text ?? null,
    file: source?.file ?? 'features.fea',
    include: source?.include ?? null,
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
  if (source) notes.push('features.fea is compiled into the font, merged with the kerning, anchors and contextual alternates Stemma builds.');
  return { GSUB: out.GSUB, GPOS: out.GPOS, GDEF: out.GDEF, names: out.names, maxContext: out.maxContext, notes };
}
