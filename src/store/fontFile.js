// A compiled font (.otf) -> one UFO 3, as a tree of files (Map of path -> text). The tree then opens
// like any UFO folder (store.importTree), so ids, the open check and the report are shared with the
// other imports. The reading is src/export/readFont.js; the design is docs/design/opening-compiled-fonts.md.
// readFontGlifs gives the same UFO with each glyph as readGlif would read its .glif (glifOfOutline), in
// place of the .glif text, so an import builds the model with no glif text written or parsed (decision
// of 16 December 2026); readFontFile gives the text, and the two open to the same font.
//
//   name table family and style -> fontinfo familyName, styleName; head unitsPerEm; OS/2 and hhea
//   vertical metrics; post italicAngle
//   glyph                       -> .glif with its advance, code points and outline, in glyph id order
//                                  (public.glyphOrder)
// What the font holds and this slice does not read is listed in the report: the tables not read
// (kerning, mark anchors and features are in GPOS, GSUB and GDEF), and hints, which are dropped.

import { readOpenTypeFont } from '../export/readFont.js';
import { writePlist } from '../formats/plist.js';
import { escapeAttr, formatNumber } from '../formats/xml.js';
import { safeName } from '../formats/filePaths.js';
import { glyphFileName, glifOfOutline } from './glif.js';

/** What a table not read here holds, for the report. */
const TABLE_WORDS = { GPOS: 'kerning and mark positioning', GSUB: 'glyph substitution features', GDEF: 'glyph classes', BASE: 'baselines', VORG: 'vertical origins', vhea: 'vertical metrics', vmtx: 'vertical metrics', STAT: 'style attributes', DSIG: 'a digital signature', meta: 'metadata', COLR: 'colour layers', CPAL: 'colour palettes', 'SVG ': 'SVG colour glyphs', sbix: 'bitmap glyphs', gasp: 'rasterizer hints' };

/**
 * The UFO's files as text, .glif files included: { tree, report }.
 * @param {Uint8Array} bytes
 * @param {{ fileName?: string }} [opts]
 */
export function readFontFile(bytes, { fileName = 'Font.otf' } = {}) {
  const { tree, glyphs, report } = readCompiled(bytes, fileName);
  for (const [path, g] of glyphs) tree.set(path, glif(g));
  return { tree, report };
}

/**
 * The UFO's files as text but its .glif files, and those as readGlif would read them, by path:
 * { tree, parsed, report }, for readSources' parsed. Each reader glyph is let go once it is built.
 * @param {Uint8Array} bytes
 * @param {{ fileName?: string }} [opts]
 */
export function readFontGlifs(bytes, { fileName = 'Font.otf' } = {}) {
  const { tree, glyphs, report } = readCompiled(bytes, fileName);
  const parsed = new Map();
  for (const [path, g] of glyphs) {
    parsed.set(path, glifOfOutline(g.name, g.unicodes, g.width, g.contours));
    glyphs.set(path, null);
  }
  return { tree, parsed, report };
}

/**
 * The font read, as a tree of the UFO's files other than its .glif files, and its glyphs by .glif path.
 * @param {Uint8Array} bytes @param {string} fileName
 */
function readCompiled(bytes, fileName) {
  let font;
  try { font = readOpenTypeFont(bytes); } catch (err) { throw new Error(`${fileName} could not be opened: ${err.message}`); }
  const ufo = `${safeName(`${font.familyName}-${font.styleName}`, 'Font')}.ufo`;
  const tree = new Map();
  tree.set(`${ufo}/metainfo.plist`, writePlist({ creator: 'app.stemma', formatVersion: 3 }));
  const m = font.metrics;
  tree.set(`${ufo}/fontinfo.plist`, writePlist({
    familyName: font.familyName, styleName: font.styleName, unitsPerEm: font.unitsPerEm,
    ascender: m.ascender, descender: m.descender,
    ...(m.xHeight != null ? { xHeight: m.xHeight } : {}), ...(m.capHeight != null ? { capHeight: m.capHeight } : {}),
    ...(m.italicAngle ? { italicAngle: m.italicAngle } : {}),
  }));
  tree.set(`${ufo}/lib.plist`, writePlist({ 'public.glyphOrder': font.glyphs.map((g) => g.name) }));
  tree.set(`${ufo}/layercontents.plist`, writePlist([['public.default', 'glyphs']]));
  // Glyph name -> file, in a Map, so no glyph name can collide with an object's own keys.
  const contents = new Map();
  const used = new Set();
  const glyphs = new Map();
  for (const g of font.glyphs) {
    contents.set(g.name, glyphFileName(g.name, used));
    glyphs.set(`${ufo}/glyphs/${contents.get(g.name)}`, g);
  }
  tree.set(`${ufo}/glyphs/contents.plist`, writePlist(Object.fromEntries(contents)));

  const r = font.report;
  const problems = [];
  const notRead = r.notRead.map((t) => TABLE_WORDS[t] ? `${t.trim()} (${TABLE_WORDS[t]})` : t.trim());
  if (notRead.length) problems.push({ file: fileName, problem: `not read from the font yet: ${notRead.join(', ')}`, fix: 'Keep the source files for these; Stemma reads outlines, names, code points and metrics from compiled fonts so far.' });
  problems.push({ file: fileName, problem: 'hints are not kept: Stemma hints its own exports', fix: 'Nothing to do unless the font needs its original hints.' });
  for (const p of r.problems) problems.push({ file: fileName, problem: p, fix: 'Redraw the glyph, or open the font\'s sources instead.' });
  return { tree, glyphs, report: { problems, flavor: r.flavor, names: r.names, notRead: r.notRead, glyphs: font.glyphs.length } };
}

/** One glyph as a .glif, format 2. */
function glif(g) {
  const lines = [`<?xml version="1.0" encoding="UTF-8"?>`, `<glyph name="${escapeAttr(g.name)}" format="2">`, `  <advance width="${formatNumber(g.width)}"/>`];
  for (const u of g.unicodes) lines.push(`  <unicode hex="${u.toString(16).toUpperCase().padStart(4, '0')}"/>`);
  if (g.contours.length) {
    lines.push('  <outline>');
    for (const c of g.contours) {
      lines.push('    <contour>');
      for (const p of c) lines.push(`      <point x="${formatNumber(p.x)}" y="${formatNumber(p.y)}"${p.type ? ` type="${p.type}"` : ''}/>`);
      lines.push('    </contour>');
    }
    lines.push('  </outline>');
  }
  lines.push('</glyph>', '');
  return lines.join('\n');
}
