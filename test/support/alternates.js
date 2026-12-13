// The contextual-alternates fixture fonts, built the same way by the tests (which shape them
// live with HarfBuzz) and by scripts/make-alternates-fixture.mjs (which records what it shaped).
//
//   classFont   calt in class mode over B C Ccedilla; C.ss01 is 20 units wider than C
//   repeatFont  calt in repeat mode over B C O K E
// Both have B, C, Ccedilla, O, K, E, P, R, period and space, every alternate, and one kerning
// pair (B period, -40). Each glyph is a rectangle of its own size, so a wrong glyph is visible.
// Each font goes through writeSources and readSources, so the rule is read back from the UFO libs.

import { makeLayer } from '../../src/core/model.js';
import { ensureGlyphIds } from '../../src/core/ids.js';
import { registry } from '../../src/kernel/index.js';
import { runStepsOnFont } from '../../src/core/compose.js';
import { writeSources, readSources } from '../../src/store/ufo.js';
import { writePlist } from '../../src/formats/plist.js';
import { compileFonts } from '../../src/export/compile.js';

export const NOW = Date.UTC(2026, 11, 12);

const BASE = { B: [0x42, 560], C: [0x43, 540], Ccedilla: [0xc7, 540], O: [0x4f, 620], K: [0x4b, 580], E: [0x45, 520], P: [0x50, 540], R: [0x52, 570], period: [0x2e, 240], space: [0x20, 250] };
const ALTS = { 'B.ss01': 560, 'C.ss01': 560, 'Ccedilla.ss01': 540, 'O.ss01': 620, 'K.ss01': 580, 'E.ss01': 520 };

const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });

/** The fixture font with no rule; twoMasters adds a Bold master (wght 700) drawn the same, for the variable font. */
export function baseFont(familyName, { twoMasters = false } = {}) {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const glyphs = {};
  let k = 0;
  for (const [name, [cp, width]] of Object.entries(BASE)) {
    k++;
    glyphs[name] = { name, unicodes: [cp], layers: { m1: makeLayer(name, 'm1', width, name === 'space' ? [] : [rect(40, 0, width - 80, 300 + k * 30)]) } };
  }
  for (const [name, width] of Object.entries(ALTS)) {
    k++;
    glyphs[name] = { name, unicodes: [], layers: { m1: makeLayer(name, 'm1', width, [rect(40, 0, width - 80, 300 + k * 30), rect(40, 650, width - 80, 40)]) } };
  }
  const masters = [{ id: 'm1', name: 'Regular', location: twoMasters ? { wght: 400 } : {}, metrics }];
  if (twoMasters) {
    masters.push({ id: 'm2', name: 'Bold', location: { wght: 700 }, metrics });
    for (const g of Object.values(glyphs)) g.layers.m2 = { ...structuredClone(g.layers.m1), masterId: 'm2' };
  }
  const font = { familyName, unitsPerEm: 1000, masters, glyphs, rev: 0 };
  ensureGlyphIds(font);
  return font;
}

export function withRule(font, defaults, mode) {
  const r = runStepsOnFont(registry, font, 'm1', [{ op: 'setAlternates', args: { defaults, alternates: defaults.map((d) => `${d}.ss01`), mode } }], {});
  return r.font;
}

/** Write the font as UFO sources with a kerning pair, read them back: { font, tree }. */
export function roundTrip(font) {
  const { files: tree, designspace, ufoDirs } = writeSources(font, 'src');
  tree.set(`src/${ufoDirs.get('m1')}/kerning.plist`, writePlist({ B: { period: -40 } }));
  return { font: readSources(tree, designspace).font, tree };
}

export const FIXTURES = {
  class: { family: 'AltClass', defaults: ['B', 'C', 'Ccedilla'], mode: 'class' },
  repeat: { family: 'AltRepeat', defaults: ['B', 'C', 'O', 'K', 'E'], mode: 'repeat' },
};

/** The fixture fonts: { class: { font, tree, otf, ttf }, repeat: { ... } }, otf and ttf as bytes. */
export async function buildAlternatesFonts() {
  const out = {};
  for (const [key, f] of Object.entries(FIXTURES)) {
    const { font, tree } = roundTrip(withRule(baseFont(f.family), f.defaults, f.mode));
    out[key] = { font, tree };
    for (const format of ['otf', 'ttf']) {
      const r = await compileFonts(font, { format, tree, srcDir: 'src', now: NOW });
      if (r.failed.length) throw new Error(`${f.family} ${format}: ${r.failed.map((x) => x.reason).join('; ')}`);
      out[key][format] = r.fonts[0].bytes;
    }
  }
  return out;
}

/** The texts every fixture font is shaped with. */
export const TEXTS = ['BC', 'BBB', 'B.C', 'B C', 'CC', 'BOOKKEEPER', 'BÇ', 'ÇÇÇ', 'B.'];
