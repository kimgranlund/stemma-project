// HarfBuzz in the tests: harfbuzzjs (dev dependency only, never shipped in src/), shaping the
// fonts Stemma exports so a test holds them to a real shaper rather than to Stemma's own reader.
// Kim approved it as a test-only dependency on 13 December 2026 (issue #70; decision in
// docs/design/stemma-project-folder.md).
//
//   const f = shaper(bytes);                     a font's bytes, a Uint8Array
//   f.shape('BC', { calt: false }, 'en')        -> [{ glyph, cluster, xAdvance, xOffset, yOffset }]
//   f.points('n')                               the points HarfBuzz draws the glyph with, [[x, y], …], in order
//   f.glyphOrder                                 every glyph name, by glyph id, as HarfBuzz reads them
//
// Features are an object of tag: true | false | number; {} is the shaper's defaults. A variable
// font takes { wght: 700 } as its second argument, in user units.

import { readFileSync } from 'node:fs';
import * as hb from 'harfbuzzjs';

export const HARFBUZZ_VERSION = hb.versionString();
export const HARFBUZZJS_VERSION = JSON.parse(readFileSync(new URL('../../node_modules/harfbuzzjs/package.json', import.meta.url), 'utf8')).version;

const featureList = (features) => Object.entries(features).map(([tag, v]) => new hb.Feature(tag, v === true ? 1 : v === false ? 0 : v));

export function shaper(bytes, variations = null) {
  const face = new hb.Face(new hb.Blob(bytes));
  const font = new hb.Font(face);
  if (variations) font.setVariations(Object.entries(variations).map(([tag, value]) => new hb.Variation(tag, value)));
  const maxp = face.referenceTable('maxp');
  const numGlyphs = (maxp[4] << 8) | maxp[5];
  const glyphOrder = Array.from({ length: numGlyphs }, (_, gid) => font.glyphName(gid));
  return {
    glyphOrder,
    /** @param {string} name @returns {number[][]} */
    points(name) {
      const numbers = (font.glyphToPath(glyphOrder.indexOf(name)).match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
      return numbers.flatMap((x, i) => (i % 2 ? [] : [[x, numbers[i + 1]]]));
    },
    shape(text, features = {}, lang = null) {
      const buf = new hb.Buffer();
      buf.addText(text);
      buf.guessSegmentProperties();
      if (lang) buf.setLanguage(lang);
      hb.shape(font, buf, featureList(features));
      const pos = buf.getGlyphPositions();
      return buf.getGlyphInfos().map((g, i) => ({ glyph: glyphOrder[g.codepoint], cluster: g.cluster, xAdvance: pos[i].xAdvance, xOffset: pos[i].xOffset, yOffset: pos[i].yOffset }));
    },
  };
}
