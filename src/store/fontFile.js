// A compiled font (.otf) -> one UFO 3, as a tree of files (Map of path -> text). The tree then opens
// like any UFO folder (store.importTree), so ids, the open check and the report are shared with the
// other imports. The reading is src/export/readFont.js; the design is docs/design/opening-compiled-fonts.md.
// fontFromBytes builds the font a compiled font opens to, with each glyph as readGlif would read its
// .glif (glifOfOutline) and its glyph order and file names as values, so no glif or plist text is
// written or parsed (decisions of 16 December 2026); readFontFile gives the text, and the two open to
// the same font. fontFromBytes is a pure function of the bytes and the ids it is given, so the store
// worker, which saves it, and the page, which shows it, each build it from their own copy of the
// bytes (src/store/client.js, importFont); the page runs it in slices (src/core/slices.js).
//
//   name table family and style -> fontinfo familyName, styleName; head unitsPerEm; OS/2 and hhea
//   vertical metrics; post italicAngle
//   glyph                       -> .glif with its advance, code points and outline, in glyph id order
//                                  (public.glyphOrder)
// What the font holds and this slice does not read is listed in the report: the tables not read
// (kerning, mark anchors and features are in GPOS, GSUB and GDEF), and hints, which are dropped.

import { readFontSteps } from '../export/readFont.js';
import { writePlist } from '../formats/plist.js';
import { escapeAttr, formatNumber } from '../formats/xml.js';
import { join, safeName } from '../formats/filePaths.js';
import { glyphFileName, glifOfOutline } from './glif.js';
import { createMemoryFS } from './fs.js';
import { loadProject, importedProject } from './project.js';
import { placesInProject, settlePlaces } from './places.js';
import { smartProblems } from '../core/smart.js';
import { exportNameProblems } from '../export/compile.js';
import { drain } from '../core/slices.js';
import { ulidRun } from '../core/ids.js';

/** What a table not read here holds, for the report. */
const TABLE_WORDS = { GPOS: 'kerning and mark positioning', GSUB: 'glyph substitution features', GDEF: 'glyph classes', BASE: 'baselines', VORG: 'vertical origins', vhea: 'vertical metrics', vmtx: 'vertical metrics', STAT: 'style attributes', DSIG: 'a digital signature', meta: 'metadata', COLR: 'colour layers', CPAL: 'colour palettes', 'SVG ': 'SVG colour glyphs', sbix: 'bitmap glyphs', gasp: 'rasterizer hints' };

/**
 * The UFO's files as text, .glif files included: { tree, report }.
 * @param {Uint8Array} bytes
 * @param {{ fileName?: string }} [opts]
 */
export function readFontFile(bytes, { fileName = 'Font.otf' } = {}) {
  const { tree, plists, glyphs, report } = drain(readCompiled(bytes, fileName));
  for (const [path, v] of plists) tree.set(path, writePlist(v));
  for (const [path, g] of glyphs) tree.set(path, glif(g));
  return { tree, report };
}

/**
 * The font a compiled font opens to as a new project, its open report and the reading's fingerprint
 * (readFontSteps): { font, report, fingerprint }. projectId, now and idSeed (a ULID; the glyph ids
 * count up from it, ulidRun) are given, so two runs on the same bytes build the same font. drive runs
 * each generator: drain by default, all at once; the page passes inSlices (src/core/slices.js).
 * A font the reader refuses throws, naming fileName.
 * @param {Uint8Array} bytes
 * @param {{ fileName?: string, projectId: string, now: number, idSeed: string, drive?: ((steps: Generator<unknown, any, unknown>) => any) | null }} opts
 */
export async function fontFromBytes(bytes, { fileName = 'Font.otf', projectId, now, idSeed, drive = null }) {
  const run = drive ?? drain;
  const { tree, plists, glyphs, report: fileReport, fingerprint } = await run(readCompiled(bytes, fileName));
  const parsed = await run(glifsOf(glyphs, plists));
  const first = await loadProject(createMemoryFS([...tree]), { parsed, mint: ulidRun(idSeed), drive });
  const font = importedProject(first.font, { projectId, now });
  // The report a new project's first open gives: the reading's, then the open check of the project as
  // saved (smart parts and export names, as loadProject runs it), then what the font file's reading found.
  placesInProject(first.report.problems, '', font.designspace.file);
  const again = [...smartProblems(font), ...exportNameProblems(font)];
  for (const p of fileReport.problems) again.push(p);
  settlePlaces(again, font, { designspace: join('sources', font.designspace.file) });
  const problems = first.report.problems;
  for (const p of again) problems.push(p); // a loop: a font of 65,535 glyphs can name 131,070 problems, past what a spread passes
  const report = { ...first.report, problems, imported: true, fontFile: { flavor: fileReport.flavor, names: fileReport.names, ...(fileReport.cid ? { cid: true } : {}), notRead: fileReport.notRead, glyphs: fileReport.glyphs } };
  return { font, report, fingerprint };
}

/**
 * The plists, and each reader glyph as readGlif would read its .glif, by path, for readSources' parsed;
 * each reader glyph is let go once it is built. Yields after each glyph.
 * @param {Map<string, any>} glyphs @param {Map<string, any>} plists
 */
function* glifsOf(glyphs, plists) {
  const parsed = new Map(plists);
  for (const [path, g] of glyphs) {
    parsed.set(path, glifOfOutline(g.name, g.unicodes, g.width, g.contours));
    glyphs.set(path, null);
    yield;
  }
  return parsed;
}

/**
 * The font read: a tree of the UFO's small files as text (its metainfo, font info and layer list),
 * its glyph order and glyph file names as plist values by path (plists), and its glyphs by .glif path.
 * Yields after each glyph.
 * @param {Uint8Array} bytes @param {string} fileName
 */
function* readCompiled(bytes, fileName) {
  let font;
  try { font = yield* readFontSteps(bytes); } catch (err) { throw new Error(`${fileName} could not be opened: ${err.message}`); }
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
  const plists = new Map();
  plists.set(`${ufo}/lib.plist`, { 'public.glyphOrder': font.glyphs.map((g) => g.name) });
  tree.set(`${ufo}/layercontents.plist`, writePlist([['public.default', 'glyphs']]));
  // Glyph name -> file, in a Map, so no glyph name can collide with an object's own keys.
  const contents = new Map();
  const used = new Set();
  const glyphs = new Map();
  for (const g of font.glyphs) {
    contents.set(g.name, glyphFileName(g.name, used));
    glyphs.set(`${ufo}/glyphs/${contents.get(g.name)}`, g);
    yield;
  }
  plists.set(`${ufo}/glyphs/contents.plist`, Object.fromEntries(contents));

  const r = font.report;
  /** @type {import('./openingReport.js').OpeningProblem[]} */
  const problems = [];
  const notRead = r.notRead.map((t) => TABLE_WORDS[t] ? `${t.trim()} (${TABLE_WORDS[t]})` : t.trim());
  if (notRead.length) problems.push({ file: fileName, problem: `not read from the font yet: ${notRead.join(', ')}`, fix: 'Keep the source files for these; Stemma reads outlines, names, code points and metrics from compiled fonts so far.', altered: true, places: r.notRead.map((t) => ({ kind: 'left-out', file: fileName, at: [t] })) });
  problems.push({ file: fileName, problem: 'hints are not kept: Stemma hints its own exports', fix: 'Nothing to do unless the font needs its original hints.', places: [{ kind: 'left-out', file: fileName, at: ['hints'] }] });
  if (r.cid) problems.push({ file: fileName, problem: 'the font carried no glyph names: it is CID-keyed, so its glyphs are named from their code points (uniXXXX) or by CID (cidNNNNN)', fix: 'Rename the glyphs if the names matter; their outlines, widths and code points are as the font has them.', places: [{ kind: 'changed', file: fileName, at: ['glyph names'] }] });
  r.problems.forEach((p, i) => {
    const at = r.about[i], glyph = at[0].startsWith('glyph') ? font.glyphs[Number(at[1])].name : undefined;
    problems.push({ file: fileName, problem: p, fix: 'Redraw the glyph, or open the font\'s sources instead.', altered: true, places: [{ kind: 'changed', file: fileName, at, ...(glyph === undefined ? {} : { glyph }) }] });
  });
  return { tree, plists, glyphs, fingerprint: font.fingerprint, report: { problems, flavor: r.flavor, names: r.names, ...(r.cid ? { cid: true } : {}), notRead: r.notRead, glyphs: font.glyphs.length } };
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
