// A proof sample compared against the exact bytes of a built font (issue #86).
//
//   readBinary(opentype, bytes)                             -> { cmap, glyph(gid), kern(a, b), italicAngle, names, named }
//   sourceRuns(font, resolved, text)                        -> [{ index, char, glyph, missing, advance, offset }]
//   binaryRuns(bin, text)                                   -> [{ index, char, gid, glyph, missing, advance, offset }]
//   compareRuns(source, binary, { active, named })          -> { runs, differences, missingInBinary, ... }
//
// No shaping engine runs here. Both sides are read as a sequence of advances:
// one glyph per character through the cmap, its advance, and a pair offset
// from the kerning between it and the next glyph. That is what the result says
// it measured (measured: 'advances'), so substitutions and contextual
// alternates are not claimed. The binary is parsed by opentype.js, a reader
// independent of Stemma's table writers, from the very bytes that were handed
// over; a character the binary's cmap lacks is missing even when a fallback
// font on the system could draw it.

import { textToGlyphs, textCharacters } from '../core/text.js';
import { resolveExportTarget, refuseUnplaced, skipExportGlyphs } from './sources.js';
import { swapLayers } from './derive.js';

let vendored = null;
/** The vendored opentype.js, loaded on first use: an export no longer loads it (src/export/cffWrite.js). */
async function loadOpentype() {
  vendored ??= await import('../vendor/opentype/opentype.min.mjs');
  return vendored;
}

/**
 * The parts of a font binary a sample comparison reads. `opentype` is the vendored module. `named` is
 * false when the binary carries no glyph names: a .ttf with post format 3.0, or a CID-keyed CFF, whose
 * glyphs opentype.js names cidNNNNN (issue #487).
 */
function readBinary(opentype, bytes) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const f = opentype.parse(ab);
  const map = f.tables.cmap?.glyphIndexMap ?? {};
  const glyph = (gid) => {
    const g = f.glyphs.get(gid);
    return { gid, name: g?.name ?? null, advance: g?.advanceWidth ?? 0 };
  };
  return {
    cmap: (cp) => (map[cp] ?? 0),
    glyph,
    kern: (a, b) => f.getKerningValue(f.glyphs.get(a), f.glyphs.get(b)) || 0,
    italicAngle: f.tables.post?.italicAngle ?? 0,
    names: { family: f.names?.fontFamily?.en ?? null, style: f.names?.fontSubfamily?.en ?? null, postscript: f.names?.postScriptName?.en ?? null },
    glyphCount: f.numGlyphs,
    named: !(f.isCIDFont || (f.outlinesFormat === 'truetype' && f.tables.post?.version === 3)),
  };
}

/** Each character of a text with the run textToGlyphs gives it. */
function characters(font, text) {
  return textCharacters(text).map((token) => {
    const name = token.length > 1 && token.startsWith('/');
    return { char: token, cp: name ? null : token.codePointAt(0), run: textToGlyphs(font, token === '/' ? '//' : token)[0] ?? {} };
  });
}

/**
 * The source side: the glyph each character maps to in the font being edited,
 * its advance and its kerning with the next glyph, from a resolved target
 * (src/export/sources.js resolveExportTarget), so it is read at the same
 * location as the binary.
 */
function sourceRuns(font, resolved, text) {
  const chars = characters(font, text);
  const runs = chars.map((c, index) => {
    const glyph = c.run.glyph ?? null;
    const layer = glyph ? resolved.layers[glyph] : null;
    return { index, char: c.char, glyph, missing: !layer, advance: layer ? Math.round(layer.width ?? 0) : null, offset: 0 };
  });
  for (let i = 0; i + 1 < runs.length; i++) {
    const a = runs[i].glyph, b = runs[i + 1].glyph;
    if (a && b) runs[i].offset = Math.round(resolved.kerning?.get(`${a} ${b}`) ?? 0);
  }
  return runs;
}

/**
 * The binary side, by code point through the binary's own cmap. A /name spelling is looked up by glyph name,
 * and is not found when the binary carries no glyph names: the names opentype.js makes up for a CID-keyed
 * font (cid00001) are glyph ids, not the source's names.
 */
function binaryRuns(bin, text, font = { glyphs: {} }) {
  const chars = characters(font, text);
  const byName = new Map();
  const nameGid = (name) => {
    if (!bin.named) return 0;
    if (!byName.size) for (let g = 0; g < bin.glyphCount; g++) byName.set(bin.glyph(g).name, g);
    return byName.get(name) ?? 0;
  };
  const runs = chars.map((c, index) => {
    const gid = c.cp != null ? bin.cmap(c.cp) : nameGid(c.char.slice(1));
    const g = bin.glyph(gid);
    return { index, char: c.char, gid, glyph: gid && bin.named ? g.name : null, missing: gid === 0, advance: gid ? g.advance : null, offset: 0 };
  });
  for (let i = 0; i + 1 < runs.length; i++) {
    if (runs[i].gid && runs[i + 1].gid) runs[i].offset = bin.kern(runs[i].gid, runs[i + 1].gid);
  }
  return runs;
}

/**
 * Source and binary side by side, character by character. `active` is the
 * sample's active occurrence (an index into the characters), marked on its run
 * and on the two gaps around it. With `named` false the binary carries no glyph
 * names, so glyph names are not compared (the cmap still picks each glyph) and
 * the result says so.
 */
function compareRuns(source, binary, { active = null, named = true } = {}) {
  const runs = source.map((s, i) => {
    const b = binary[i];
    const diff = [];
    if (s.missing !== b.missing) diff.push(b.missing ? 'missing in the binary' : 'missing in the source');
    if (!s.missing && !b.missing) {
      if (named && s.glyph !== b.glyph) diff.push(`glyph ${s.glyph} in the source, ${b.glyph} in the binary`);
      if (s.advance !== b.advance) diff.push(`advance ${s.advance} in the source, ${b.advance} in the binary`);
    }
    if (i + 1 < source.length && s.offset !== b.offset) diff.push(`offset to the next glyph ${s.offset} in the source, ${b.offset} in the binary`);
    return {
      index: i, char: s.char, ...(i === active ? { active: true } : {}),
      source: { glyph: s.glyph, advance: s.advance, offset: s.offset, missing: s.missing },
      binary: { gid: b.gid, glyph: b.glyph, advance: b.advance, offset: b.offset, missing: b.missing },
      ...(diff.length ? { differences: diff } : {}),
    };
  });
  const gaps = active == null ? [] : [active - 1, active].filter((i) => i >= 0 && i + 1 < runs.length)
    .map((i) => ({ between: [runs[i].char, runs[i + 1].char], at: [i, i + 1], source: runs[i].source.offset, binary: runs[i].binary.offset }));
  return {
    measured: 'advances',
    note: 'A sequence of advances: one glyph per character through the cmap, its advance and its kerning with the next glyph. No shaping engine ran, so substitutions and contextual alternates are not compared.'
      + (named ? '' : ' The binary carries no glyph names, so glyph names are not compared and a /name is not found in it.'),
    ...(named ? {} : { namesCompared: false }),
    runs,
    ...(active != null ? { active: { index: active, char: runs[active]?.char ?? null, gaps } } : {}),
    differences: runs.filter((r) => r.differences).length,
    missingInBinary: [...new Set(runs.filter((r) => r.binary.missing).map((r) => r.char))],
  };
}


/**
 * Compare a text in the source against the exact bytes of a built font. The
 * source side is the target the build came from, resolved at its location
 * with its kerning; the binary side is read from the bytes alone.
 */
export async function compareSample({ font, tree = null, srcDir = '', target, text, bytes, active = null }) {
  const opentype = await loadOpentype();
  let bin;
  try { bin = readBinary(opentype, bytes); } catch (err) { throw new Error(`compare: these bytes are not a font Stemma can read (${err.message})`); }
  let resolved = resolveExportTarget(font, target.kind === 'derived' ? target.source : target, { tree, srcDir });
  // A glyph that could not be placed has no advance to compare; only a text that uses it is refused.
  refuseUnplaced(resolved, `compare ${target.styleName}`, [...characters(font, text).map((c) => c.run.glyph), ...(target.recipe?.swaps ?? []).flat()]);
  // A derived italic's advances are its upright's after the swaps; the slant keeps every width.
  if (target.kind === 'derived') resolved = { ...resolved, layers: swapLayers(font, resolved.layers, target.recipe.swaps, { skip: skipExportGlyphs(font), styleName: target.styleName }) };
  const result = compareRuns(sourceRuns(font, resolved, text), binaryRuns(bin, text, font), { active, named: bin.named });
  return { target: { id: target.id, kind: target.kind, styleName: target.styleName }, binary: { names: bin.names, italicAngle: bin.italicAngle, glyphs: bin.glyphCount }, ...result };
}
