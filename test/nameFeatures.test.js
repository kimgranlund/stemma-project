// Features written from glyph names (src/core/nameFeatures.js): off by default, turned on with
// setFeaturesFromNames, compiled into the exported fonts and shaped by HarfBuzz, so each rule is
// held to a real shaper and not to Stemma's own reader.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { compileFonts } from '../src/export/compile.js';
import { nameFeatureCode, featuresFromNamesOf, FEATURES_FROM_NAMES_KEY } from '../src/core/nameFeatures.js';
import { parseFea } from '../src/formats/fea.js';
import { registry } from '../src/kernel/index.js';
import { shaper } from './support/harfbuzz.js';

const COPIES = {
  f: 0x66, i: 0x69, l: 0x6c, N: 0x4e, one: 0x31, two: 0x32, slash: 0x2f, fraction: 0x2044, onesuperior: 0xb9,
  'n.sc': null, 'o.case': null, 'one.tf': null, 'one.osf': null, 'two.tf': null, 'two.osf': null, 'one.tosf': null,
  'one.numr': null, 'two.numr': null, 'one.dnom': null, 'two.dnom': null, 'f_i.liga': null, n_o: null, 'o.ss01': null,
};

/** The sample font (n, o, v) with copies of n under the names the features read. */
function namedFont() {
  const font = createSampleFont();
  const src = font.glyphs.n;
  for (const [name, cp] of Object.entries(COPIES)) {
    font.glyphs[name] = { ...structuredClone(src), name, unicodes: cp == null ? [] : [cp] };
    for (const l of Object.values(font.glyphs[name].layers)) l.glyph = name;
  }
  return font;
}

const turnOn = (font, tags) => registry.apply(font, { op: 'setFeaturesFromNames', args: { tags } }).font ?? font;

async function built(font) {
  const out = await compileFonts(font, { format: 'otf', masters: true, now: Date.UTC(2026, 11, 14) });
  assert.ok(out.fonts.length, `fonts built: ${JSON.stringify(out.failed ?? out)}`);
  return out.fonts[0];
}

test('off by default: the font builds without the features, so an export matches fontmake', async () => {
  const font = namedFont();
  assert.equal(featuresFromNamesOf(font), null);
  const f = shaper((await built(font)).bytes);
  assert.deepEqual(f.shape('n', { smcp: true }).map((g) => g.glyph), ['n']);
});

test('the code: small caps both ways, case, figures, fractions, superiors, ligatures and a stylistic set', () => {
  const names = Object.keys(COPIES).concat(['n', 'o', 'v']);
  const { text, features } = nameFeatureCode(names, { tags: ['all'] });
  const tags = features.map((x) => x.tag);
  assert.deepEqual(tags, ['c2sc', 'smcp', 'case', 'lnum', 'onum', 'pnum', 'tnum', 'numr', 'dnom', 'frac', 'sups', 'ss01', 'liga', 'dlig']);
  assert.match(text, /feature smcp \{\n {2}sub \\n by \\n\.sc;/);
  assert.match(text, /feature c2sc \{\n {2}sub \\N by \\n\.sc;/);
  assert.match(text, /sub \\f \\i by \\f_i\.liga;/);
  assert.match(text, /feature dlig \{\n {2}sub \\n \\o by \\n_o;/);
  assert.match(text, /sub \\one by \\onesuperior;/);
  // It parses as feature code with these glyphs.
  assert.doesNotThrow(() => parseFea(text, { glyphs: new Set(names), file: 'features from glyph names' }));
  // Only the tags asked for, and a tag features.fea defines is left to it.
  const some = nameFeatureCode(names, { tags: ['smcp', 'liga'], defined: (t) => t === 'liga' });
  assert.deepEqual(some.features.map((x) => x.tag), ['smcp']);
  assert.deepEqual(some.skipped.map((x) => x.tag), ['liga']);
});

test('HarfBuzz shapes every feature written from names in the exported font', async () => {
  const font = turnOn(namedFont(), ['all']);
  assert.deepEqual(featuresFromNamesOf(font), ['all']);
  const out = await built(font);
  assert.ok(out.notes.some((n) => /^Features written from glyph names: c2sc/.test(n)), out.notes.join('\n'));
  const f = shaper(out.bytes);
  const shape = (text, features) => f.shape(text, features).map((g) => g.glyph);
  assert.deepEqual(shape('n', { smcp: true }), ['n.sc']);
  assert.deepEqual(shape('N', { c2sc: true }), ['n.sc']);
  assert.deepEqual(shape('o', { case: true }), ['o.case']);
  assert.deepEqual(shape('12', { tnum: true }), ['one.tf', 'two.tf']);
  assert.deepEqual(shape('12', { onum: true }), ['one.osf', 'two.osf']);
  assert.deepEqual(shape('1', { onum: true, tnum: true }), ['one.tosf']);
  assert.deepEqual(shape('12/12', { frac: true }), ['one.numr', 'two.numr', 'fraction', 'one.dnom', 'two.dnom']);
  assert.deepEqual(shape('1', { sups: true }), ['onesuperior']);
  assert.deepEqual(shape('fi', {}), ['f_i.liga'], 'liga is on by default');
  assert.deepEqual(shape('fi', { liga: false }), ['f', 'i']);
  assert.deepEqual(shape('no', {}), ['n', 'o'], 'dlig is off by default');
  assert.deepEqual(shape('no', { dlig: true }), ['n_o']);
  assert.deepEqual(shape('o', { ss01: true }), ['o.ss01']);
});

test('setFeaturesFromNames: a list, all, off, and a tag it does not write is refused', () => {
  let font = turnOn(namedFont(), ['smcp', 'smcp', 'ss02']);
  assert.deepEqual(font.masters.map((m) => m.ufo.lib[FEATURES_FROM_NAMES_KEY]), [['smcp', 'ss02'], ['smcp', 'ss02']]);
  font = turnOn(font, null);
  assert.equal(featuresFromNamesOf(font), null);
  assert.ok(font.masters.every((m) => !(FEATURES_FROM_NAMES_KEY in (m.ufo?.lib ?? {}))));
  assert.throws(() => turnOn(font, ['kern']), /kern is not a feature Stemma writes from names/);
  const add = (f, tags) => registry.apply(f, { op: 'setFeaturesFromNames', args: { tags, add: true } }).font;
  font = add(add(font, ['tnum']), ['case', 'tnum']);
  assert.deepEqual(featuresFromNamesOf(font), ['tnum', 'case'], 'add keeps what is on and adds the rest once');
});

test('setLineMetrics writes every master\'s font info and the export uses it', async () => {
  const font = registry.apply(namedFont(), { op: 'setLineMetrics', args: { typoAscender: 950, typoDescender: -260, typoLineGap: 0, hheaAscender: 950, hheaDescender: -260, hheaLineGap: 0, winAscent: 990, winDescent: 280, useTypoMetrics: true } }).font;
  for (const m of font.masters) {
    assert.equal(m.ufo.fontinfo.openTypeOS2TypoAscender, 950);
    assert.equal(m.ufo.fontinfo.openTypeOS2WinDescent, 280);
    assert.deepEqual(m.ufo.fontinfo.openTypeOS2Selection, [7]);
  }
  const { bytes } = await built(font);
  const { readSfnt } = await import('../src/export/sfnt.js');
  const os2 = readSfnt(bytes).tables.get('OS/2');
  const dv = new DataView(os2.buffer, os2.byteOffset, os2.byteLength);
  assert.equal(dv.getInt16(68), 950, 'sTypoAscender');
  assert.equal(dv.getInt16(70), -260, 'sTypoDescender');
  assert.equal(dv.getUint16(74), 990, 'usWinAscent');
  assert.equal(dv.getUint16(76), 280, 'usWinDescent');
  assert.ok(dv.getUint16(62) & (1 << 7), 'fsSelection USE_TYPO_METRICS');
  assert.throws(() => registry.apply(font, { op: 'setLineMetrics', args: { winDescent: -280 } }), /never negative/);
  assert.throws(() => registry.apply(font, { op: 'setLineMetrics', args: {} }), /give at least one/);
});

test('a feature an included file defines is left to it, with a note, not written twice', async () => {
  const { fontLayout } = await import('../src/export/features.js');
  const names = ['.notdef', 'n', 'o', 'n.sc', 'o.case'];
  const gidOf = new Map(names.map((n, i) => [n, i]));
  const source = {
    text: 'languagesystem DFLT dflt;\ninclude(smallcaps.fea);\n',
    file: 'features.fea',
    include: (path) => (path === 'smallcaps.fea' ? { text: 'feature smcp { sub n by n.sc; } smcp;\n', file: 'smallcaps.fea' } : null),
  };
  const out = fontLayout({ source, gidOf, pairs: new Map(), marks: null, calt: null, fromNames: ['smcp', 'case'] });
  assert.ok(out.notes.some((n) => /smcp/.test(n) && /features\.fea|defines/.test(n) && !/^Features written/.test(n)), out.notes.join(' | '));
  assert.ok(out.notes.some((n) => /^Features written from glyph names: case/.test(n)), out.notes.join(' | '));
});

test('a proposal lists line metrics and the name-feature setting as fields, and accepting it is not a kerning change', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const { runCommand } = await import('../src/agent/cli.js');
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const p = await runCommand(s, 'edit setLineMetrics typoAscender=960 useTypoMetrics=true --propose -- Line metrics');
  assert.deepEqual(p.fields.map((f) => f.label), ['Light typo ascender', 'Light OS/2 selection flags (bit 7: Use Typo Metrics)', 'Bold typo ascender', 'Bold OS/2 selection flags (bit 7: Use Typo Metrics)']);
  const a = await runCommand(s, 'accept');
  assert.equal(a.kerningChanged, false);
  const q = await runCommand(s, 'edit setFeaturesFromNames tags=["smcp"] --propose -- Small caps');
  assert.deepEqual(q.fields.map((f) => [f.key, f.after]), [['masters/m-light/lib/com.stemma.featuresFromNames', ['smcp']], ['masters/m-bold/lib/com.stemma.featuresFromNames', ['smcp']]]);
});

test('small caps pair AE, OE and IJ with ae, oe and ij by code point, and by whole name without one', () => {
  const names = ['AE', 'ae', 'ae.sc', 'OE', 'oe', 'oe.sc', 'IJ', 'ij', 'IJ.sc', 'Lslash', 'lslash', 'lslash.sc'];
  const unicodes = new Map([['AE', [0xc6]], ['ae', [0xe6]], ['OE', [0x152]], ['oe', [0x153]], ['IJ', [0x132]], ['ij', [0x133]], ['Lslash', [0x141]], ['lslash', [0x142]]]);
  const rules = (u) => nameFeatureCode(names, { tags: ['smcp', 'c2sc'], unicodes: u }).text;
  for (const text of [rules(unicodes), rules(null)]) {
    assert.match(text, /sub \\AE by \\ae\.sc;/);
    assert.match(text, /sub \\OE by \\oe\.sc;/);
    assert.match(text, /sub \\ij by \\IJ\.sc;/);
    assert.match(text, /sub \\Lslash by \\lslash\.sc;/);
    assert.doesNotMatch(text, /\\aE|\\Ae|\\iJ/);
  }
});

test('the setting survives an empty master made the default', () => {
  let font = turnOn(namedFont(), ['smcp']);
  font = registry.apply(font, { op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, copy: 'empty' } }).font;
  font = registry.apply(font, { op: 'setDefaultMaster', args: { master: 'Black' } }).font ?? font;
  assert.deepEqual(featuresFromNamesOf(font), ['smcp']);
});

test('a small capital takes the capital of its own letter: long s and dotless i do not take S and I', () => {
  const unicodes = new Map([['S', [0x53]], ['s', [0x73]], ['longs', [0x17f]], ['I', [0x49]], ['i', [0x69]], ['dotlessi', [0x131]], ['AE', [0xc6]], ['ae', [0xe6]], ['s.sc', []], ['longs.sc', []], ['i.sc', []], ['dotlessi.sc', []], ['ae.sc', []]]);
  const { text } = nameFeatureCode([...unicodes.keys()], { tags: ['c2sc', 'smcp'], unicodes });
  const c2sc = /feature c2sc \{([^}]*)\}/.exec(text)?.[1] ?? '';
  assert.deepEqual([...c2sc.matchAll(/sub \\?(\S+) by \\?([^\s;]+)/g)].map((m) => `${m[1]} ${m[2]}`).sort(), ['AE ae.sc', 'I i.sc', 'S s.sc']);
  assert.match(text, /longs by \\?longs\.sc/, 'long s keeps its own');
  // The way back from ᾳ is two letters, and no other letter is meant.
  const greek = new Map([['Alphaprosgegrammeni', [0x1fbc]], ['alphaypogegrammeni', [0x1fb3]], ['Alphaprosgegrammeni.sc', []]]);
  assert.match(nameFeatureCode([...greek.keys()], { tags: ['c2sc', 'smcp'], unicodes: greek }).text, /alphaypogegrammeni by \\?Alphaprosgegrammeni\.sc/);
  // To the small letter as well: the Ohm sign's is ω, whose capital is Ω.
  const ohm = new Map([['Ohm', [0x2126]], ['omega', [0x3c9]], ['Ohm.sc', []]]);
  assert.doesNotMatch(nameFeatureCode([...ohm.keys()], { tags: ['c2sc', 'smcp'], unicodes: ohm }).text, /omega by/);
});
