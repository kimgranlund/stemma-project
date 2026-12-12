// The feature-compiler fixture fonts, built the same way by the tests and by
// scripts/make-features-fixture.py (which builds the same UFOs with fontmake and shapes both
// with HarfBuzz).
//
//   FeaA  test/fixtures/features/FeaA.fea: a rule of each kind, with Stemma's kern and mark
//         merged in through "# Automatic Code"; anchors on a, e, o, A and the marks
//   FeaB  test/fixtures/features/FeaB.fea: an include from the folder that holds the UFO, an
//         explicit GDEF, its own kern and mark (Stemma's are left out), size, a name override
//   FeaC  test/fixtures/features/FeaC.fea: the cases a review found (value formats in pair rules,
//         language inheritance per block, several language tags, a marker mid-block, a BOM)
// Each glyph is a rectangle of its own height, so a wrong glyph is visible. Both have
// kerning.plist pairs T a -70 and A V -80.

import { readFile } from 'node:fs/promises';
import { makeLayer } from '../../src/core/model.js';
import { ensureGlyphIds } from '../../src/core/ids.js';
import { writeSources, readSources } from '../../src/store/ufo.js';
import { writePlist } from '../../src/formats/plist.js';
import { compileFonts } from '../../src/export/compile.js';

export const NOW = Date.UTC(2026, 11, 12);
const DIR = new URL('../fixtures/features/', import.meta.url);

const ENCODED = {
  space: [0x20, 250], A: [0x41, 600], T: [0x54, 560], V: [0x56, 580], W: [0x57, 760], a: [0x61, 500], b: [0x62, 520],
  c: [0x63, 460], d: [0x64, 520], e: [0x65, 480], f: [0x66, 300], i: [0x69, 240], l: [0x6c, 240], o: [0x6f, 520],
  t: [0x74, 320], one: [0x31, 500], zero: [0x30, 500], period: [0x2e, 240], hyphen: [0x2d, 300], adieresis: [0xe4, 500],
  acutecomb: [0x301, 0], dieresiscomb: [0x308, 0], dotbelowcomb: [0x323, 0],
};
const UNENCODED = {
  'a.sc': 400, 'b.sc': 400, 'c.sc': 400, 'd.sc': 400, 'e.sc': 400, 'a.alt1': 500, 'a.alt2': 500, f_i: 520, f_l: 520, f_f: 580,
  f_f_i: 800, c_t: 760, 'i.TRK': 240, 'one.onum': 480, 'zero.onum': 480, 'e.fina': 500, 'e.ss01': 480, 'o.ss01': 520, 't.cv01': 320,
};
const MARKS = new Set(['acutecomb', 'dieresiscomb', 'dotbelowcomb']);

const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });

function glyphFont(familyName) {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const glyphs = {};
  let k = 0;
  const add = (name, cp, width) => {
    k++;
    const layer = MARKS.has(name) ? makeLayer(name, 'm1', 0, [rect(-200, name === 'dotbelowcomb' ? -150 : 720, 100, 100)])
      : makeLayer(name, 'm1', width, name === 'space' ? [] : [rect(30, 0, Math.max(width - 60, 20), 200 + k * 13)]);
    let a = 0;
    const anchor = (n, x, y) => (layer.anchors ??= []).push({ id: `a${++a}`, name: n, x, y });
    if (['a', 'e', 'o', 'A'].includes(name)) { anchor('top', width / 2, 700); anchor('bottom', width / 2, 0); }
    if (name === 'acutecomb' || name === 'dieresiscomb') { anchor('_top', -150, 700); anchor('top', -150, 900); }
    if (name === 'dotbelowcomb') anchor('_bottom', -150, 0);
    glyphs[name] = { name, unicodes: cp == null ? [] : [cp], layers: { m1: layer } };
  };
  for (const [name, [cp, w]] of Object.entries(ENCODED)) add(name, cp, w);
  for (const [name, w] of Object.entries(UNENCODED)) add(name, null, w);
  const font = { familyName, unitsPerEm: 1000, masters: [{ id: 'm1', name: 'Regular', location: {}, metrics }], glyphs, rev: 0 };
  ensureGlyphIds(font);
  return font;
}

export const FIXTURES = { FeaA: 'FeaA.fea', FeaB: 'FeaB.fea', FeaC: 'FeaC.fea' };

/** One fixture as UFO sources with its features.fea (and the shared include beside the UFO), read back: { font, tree, ufoDir }. */
export async function fixtureSources(family) {
  const { files: tree, designspace, ufoDirs } = writeSources(glyphFont(family), 'src');
  const ufoDir = `src/${ufoDirs.get('m1')}`;
  tree.set(`${ufoDir}/kerning.plist`, writePlist({ T: { a: -70 }, A: { V: -80 } }));
  tree.set(`${ufoDir}/features.fea`, await readFile(new URL(FIXTURES[family], DIR), 'utf8'));
  tree.set('src/shared-classes.fea', await readFile(new URL('shared-classes.fea', DIR), 'utf8'));
  return { font: readSources(tree, designspace).font, tree, ufoDir };
}

/** The fixture fonts: { FeaA: { font, tree, ufoDir, otf, ttf, notes }, FeaB: ... }, otf and ttf as bytes. */
export async function buildFeatureFonts() {
  const out = {};
  for (const family of Object.keys(FIXTURES)) {
    const src = await fixtureSources(family);
    out[family] = { ...src };
    for (const format of ['otf', 'ttf']) {
      const r = await compileFonts(src.font, { format, tree: src.tree, srcDir: 'src', now: NOW });
      if (r.failed.length) throw new Error(`${family} ${format}: ${r.failed.map((x) => x.reason).join('; ')}`);
      out[family][format] = r.fonts[0].bytes;
      out[family].notes = r.notes;
    }
  }
  return out;
}

/** What every fixture font is shaped with: [text, features, language]; features {} is the shaper's defaults. */
export const CASES = [
  ...['office', 'fit flit ffi', 'fifl', 'abcde', 'aäe', 'áëọ', 'á́', 'b́c̣d́', 'fí', 'fí́',
    'TaToVoWa AV', 'A\u0301V T\u0301a', 'Te To', 'V.A WAWT', '1. 0.', '--- -', 'e ee be', 'act ctt', 'tea', 'bead'].flatMap((t) => [[t, {}, 'en'], [t, { kern: false, liga: false }, 'en']]),
  ...['fit flit ffi', 'fifl', 'ii'].flatMap((t) => [[t, {}, 'tr'], [t, {}, 'de']]),
  ...['abcde', 'bead', 'tea'].flatMap((t) => [[t, { smcp: true }, 'en'], [t, { salt: true }, 'en'], [t, { salt: 2 }, 'en'], [t, { aalt: true }, 'en'], [t, { aalt: 2 }, 'en']]),
  ...['1. 0.10', 'boot'].flatMap((t) => [[t, { onum: true }, 'en'], [t, { aalt: true }, 'en']]),
  ['e o eo', { ss01: true }, 'en'], ['tot', { cv01: true }, 'en'],
  ['act ctt cttt', { dlig: true }, 'en'],
  ['Ta To. 1. 0. --- T.', { ss02: true }, 'en'],
  ['Te Va', { cpsp: true }, 'en'],
  ...['TaT Toa aTo', 'WWW eb ft cW aW Wb', 'f\u0323i fi', 'To Vo Ta AV A\u0308', 'fit flit ffi ii'].flatMap((t) => [[t, {}, 'en'], [t, {}, 'tr'], [t, {}, 'az']]),
];
