// The feature compiler (src/formats/fea.js, src/export/feaBuild.js, src/export/layout.js):
// features.fea compiled into the fonts Stemma exports, merged with its own kern, mark, mkmk and
// calt. Checked against fontmake through test/fixtures/features/expected.json, which
// scripts/make-features-fixture.py writes only when HarfBuzz shapes every case the same in
// Stemma's fonts and fontmake's, and fontTools reads the same GDEF classes, names and parameters.
// HarfBuzz also shapes today's fonts live (harfbuzzjs, test/support/harfbuzz.js), every case,
// and must give the recorded results that fontmake's fonts gave.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readSfnt } from '../src/export/sfnt.js';
import { compileFonts } from '../src/export/compile.js';
import { compileVariable } from '../src/export/variable.js';
import { parseFea, FeaError } from '../src/formats/fea.js';
import { compileFeatures } from '../src/export/feaBuild.js';
import { kernLookup } from '../src/export/tables.js';
import { fontLayout } from '../src/export/features.js';
import { buildFeatureFonts, fixtureSources, FIXTURES, CASES, NOW } from './support/features.js';
import { readKernPairs, readGDEFClasses } from './support/gpos.js';
import { shaper } from './support/harfbuzz.js';

const expected = JSON.parse(await readFile(new URL('./fixtures/features/expected.json', import.meta.url), 'utf8'));
const built = await buildFeatureFonts();
const sha = (b) => createHash('sha256').update(b).digest('hex');

test('GSUB, GPOS and GDEF are byte for byte the tables HarfBuzz shaped the same as fontmake\'s', () => {
  let n = 0;
  for (const family of Object.keys(FIXTURES)) {
    for (const format of ['otf', 'ttf']) {
      const exp = expected.fonts[`${family}.${format}`];
      const { tables } = readSfnt(built[family][format]);
      for (const tag of ['GSUB', 'GPOS', 'GDEF']) {
        assert.ok(tables.get(tag), `${family}.${format} has ${tag}`);
        assert.equal(sha(tables.get(tag)), exp.tables[tag], `${family}.${format} ${tag} changed since the fixture was shaped; rerun scripts/make-features-fixture.py, which compares it with fontmake`);
        n++;
      }
      assert.equal(exp.cases.length, CASES.length, 'every case was shaped');
    }
  }
  assert.equal(n, Object.keys(FIXTURES).length * 6);
});

test('HarfBuzz shapes today\'s fonts live as it shaped fontmake\'s: every case, OTF and TTF', () => {
  let n = 0;
  for (const family of Object.keys(FIXTURES)) {
    for (const format of ['otf', 'ttf']) {
      const f = shaper(built[family][format]);
      for (const c of expected.fonts[`${family}.${format}`].cases) {
        const got = f.shape(c.text, c.features, c.lang).map((g) => [g.glyph, g.cluster, g.xAdvance, g.xOffset, g.yOffset]);
        assert.deepEqual(got, c.glyphs, `${family}.${format} ${JSON.stringify(c.text)} ${JSON.stringify(c.features)} ${c.lang}`);
        n++;
      }
    }
  }
  assert.equal(n, Object.keys(FIXTURES).length * 2 * CASES.length);
});

test('the shaped cases cover each rule kind (the fixture is not vacuous)', () => {
  const a = Object.fromEntries(expected.fonts['FeaA.otf'].cases.map((c) => [`${c.text}|${JSON.stringify(c.features)}|${c.lang}`, c.glyphs.map((g) => g[0])]));
  assert.deepEqual(a['office|{}|en'], ['o', 'f_f_i', 'c', 'e.fina'], 'ligature (f f i) and a chained lookup at the word end (calt)');
  assert.deepEqual(a['fit flit ffi|{}|tr'].slice(0, 2), ['f', 'i.TRK'], 'Turkish excludes the default fi ligature and localises i');
  assert.deepEqual(a['fifl|{}|de'], ['f_i', 'f_l'], 'German includes the default lookups');
  assert.deepEqual(a['abcde|{"smcp":true}|en'], ['a.sc', 'b.sc', 'c.sc', 'd.sc', 'e.sc']);
  assert.deepEqual(a['bead|{"salt":2}|en'], ['b', 'e.fina', 'a.alt2', 'd'], 'alternate substitution, second alternate (salt runs before calt, so e is no longer before a-e)');
  assert.deepEqual(a['1. 0.10|{"onum":true}|en'].slice(0, 2), ['one.onum', 'period'], 'a named lookup called from a feature');
  assert.deepEqual(a['act ctt cttt|{"dlig":true}|en'].slice(0, 3), ['a', 'c_t', 'space'], 'contextual ligature, with its ignore rule');
  assert.deepEqual(a['aäe|{}|en'], ['a', 'a', 'dieresiscomb', 'e.fina'], 'multiple substitution (ccmp)');
  const kerned = expected.fonts['FeaA.otf'].cases.find((c) => c.text === 'TaToVoWa AV' && !c.features.kern);
  assert.ok(kerned.glyphs[0][2] !== 560, 'kerning from both kerning.plist and the file changes the T advance');
});

test('the notes say which generated features the file replaced, as ufo2ft skips them', () => {
  assert.ok(built.FeaB.notes.some((n) => /has a kern feature of its own/.test(n)));
  assert.ok(built.FeaB.notes.some((n) => /has a mark feature of its own/.test(n)));
  assert.ok(built.FeaA.notes.some((n) => /has an mkmk feature of its own/.test(n)));
  assert.ok(!built.FeaA.notes.some((n) => /has a (kern|mark) feature of its own/.test(n)), 'an # Automatic Code marker merges them instead');
  assert.ok(built.FeaA.notes.some((n) => /features\.fea is compiled into the font/.test(n)));
});

test('a variable font compiles the default master\'s features.fea, and its feature names do not collide with fvar\'s', async () => {
  const { font, tree, ufoDir } = await fixtureSources('FeaA');
  const bold = 'm2';
  font.masters[0].location = { wght: 400 };
  font.masters.push({ ...structuredClone(font.masters[0]), id: bold, name: 'Bold', location: { wght: 700 }, ufo: undefined });
  for (const g of Object.values(font.glyphs)) g.layers[bold] = { ...structuredClone(g.layers.m1), masterId: bold };
  const r = await compileVariable(font, { tree, srcDir: 'src', now: NOW });
  const vf = r.font ?? r.fonts?.[0];
  const { tables } = readSfnt(vf.bytes);
  const stat = readSfnt(built.FeaA.ttf).tables;
  assert.equal(sha(tables.get('GPOS')), sha(stat.get('GPOS')), 'the same GPOS as the static default master (no positions vary here)');
  assert.ok(tables.get('GSUB').length === stat.get('GSUB').length, 'the same GSUB but for the name IDs its feature parameters point to');
  assert.ok(ufoDir);
  // Name records: every ID used once per platform and language.
  const name = tables.get('name');
  const v = new DataView(name.buffer, name.byteOffset);
  const seen = new Set();
  for (let i = 0; i < v.getUint16(2); i++) {
    const key = [0, 2, 4, 6].map((k) => v.getUint16(6 + i * 12 + k)).join(' ');
    assert.ok(!seen.has(key), `name record ${key} written once`);
    seen.add(key);
  }
  const strings = new TextDecoder('utf-16be');
  const records = [...seen].map((k, i) => ({ id: Number(k.split(' ')[3]), text: strings.decode(name.subarray(v.getUint16(4) + v.getUint16(6 + i * 12 + 10), v.getUint16(4) + v.getUint16(6 + i * 12 + 10) + v.getUint16(6 + i * 12 + 8))) }));
  const ss01 = records.find((r) => r.text === 'Round e and o');
  assert.ok(ss01 && ss01.id >= 256, 'the ss01 name is written, from 256 up');
  assert.ok(records.some((r) => r.text === 'wght' && r.id >= 256 && r.id !== ss01.id), 'fvar names take other IDs');
});

test('an error names the file, the line and what to do; that font is listed as not built', async () => {
  const { font, tree, ufoDir } = await fixtureSources('FeaA');
  tree.set(`${ufoDir}/features.fea`, 'languagesystem DFLT dflt;\n\nfeature liga {\n  sub f i by fi_missing;\n} liga;\n');
  const r = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', now: NOW });
  assert.equal(r.fonts.length, 0);
  assert.match(r.failed[0].reason, /features\.fea line 4: Glyph "fi_missing" is not in the font/);
  tree.set(`${ufoDir}/features.fea`, 'include(nowhere.fea);\n');
  const r2 = await compileFonts(font, { format: 'otf', tree, srcDir: 'src', now: NOW });
  assert.match(r2.failed[0].reason, /line 1: The included file nowhere\.fea was not found/);
});

test('parser: ranges, hyphenated glyph names, classes, comments and errors', () => {
  const glyphs = new Set(['a', 'b', 'c', 'a-cy', 'A.sc', 'B.sc', 'one01', 'one02', 'one03']);
  const ast = parseFea('@X = [a-c A.sc - B.sc one01-one03 a-cy]; # comment\nfeature liga { sub @X by a; } liga;', { glyphs });
  const lookup = ast.statements.find((s) => s.type === 'feature').statements[0];
  assert.deepEqual(lookup.mapping.map(([f]) => f), ['a', 'b', 'c', 'A.sc', 'B.sc', 'one01', 'one02', 'one03', 'a-cy']);
  assert.throws(() => parseFea('feature liga { sub a by b } liga;', { glyphs }), (e) => e instanceof FeaError && /line 1/.test(e.message));
  assert.throws(() => parseFea('feature liga {\n sub @Y by a;\n} liga;', { glyphs }), /line 2: Unknown glyph class @Y/);
  const varied = parseFea('lookup L { pos a (wght=400:10 wght=700:-20); } L;', { glyphs }).statements[0].statements[0];
  assert.deepEqual(varied.pos[0][1].xAdvance.values, [{ location: { wght: 400 }, value: 10 }, { location: { wght: 700 }, value: -20 }]);
  assert.throws(() => parseFea('lookupflag (wght=400:1);', { glyphs }), FeaError);
});

test('class kerning: overlapping classes take the first rule that covers a pair, as fontTools does', () => {
  const gidOf = new Map(['.notdef', 'A', 'B', 'C', 'D'].map((n, i) => [n, i]));
  const fea = 'feature kern { pos [A B] [C D] -10; pos [B] [D] -99; pos [A] [C] -50; } kern;';
  const { GPOS } = compileFeatures({ fea, gidOf });
  // Read the format 2 subtable: B D stays -10 (the first rule covers it), not -99.
  const v = new DataView(GPOS.buffer, GPOS.byteOffset);
  const ll = v.getUint16(8), l = ll + v.getUint16(ll + 2), s = l + v.getUint16(l + 6);
  assert.equal(v.getUint16(s), 2, 'PairPos format 2');
  const classOf = (off, g) => { const fmt = v.getUint16(off); if (fmt === 1) { const start = v.getUint16(off + 2); return g >= start && g < start + v.getUint16(off + 4) ? v.getUint16(off + 6 + (g - start) * 2) : 0; } for (let i = 0; i < v.getUint16(off + 2); i++) { const a = v.getUint16(off + 4 + i * 6), b = v.getUint16(off + 6 + i * 6); if (g >= a && g <= b) return v.getUint16(off + 8 + i * 6); } return 0; };
  const c2 = v.getUint16(s + 14);
  const value = (g1, g2) => v.getInt16(s + 16 + (classOf(s + v.getUint16(s + 8), g1) * c2 + classOf(s + v.getUint16(s + 10), g2)) * 2);
  assert.equal(value(2, 4), -10, 'B D');
  assert.equal(value(1, 3), -10, 'A C: the first rule, not the later -50');
  assert.equal(value(1, 4), -10, 'A D');
});

test('a layout table past 64 KB goes through Extension lookups and still reads back', () => {
  const n = 1200;
  const gidOf = new Map(Array.from({ length: n + 1 }, (_, i) => [i ? `g${i}` : '.notdef', i]));
  const pairs = new Map();
  for (let a = 1; a <= n; a += 2) pairs.set(a, new Map(Array.from({ length: 40 }, (_, k) => [1 + ((a + k * 7) % n), -(k + 1)])));
  const big = kernLookup(pairs);
  // Stemma's kern goes first (the marker), so the lookup after it sits past 64 KB from the list.
  const fea = 'feature kern {\n  # Automatic Code\n} kern;\nfeature liga { sub g1 g2 by g3; } liga;\nfeature dist { pos g2 g4 -7; } dist;';
  const { GPOS } = compileFeatures({ fea, gidOf, generated: [{ tag: 'kern', lookups: [big] }] });
  assert.ok(GPOS.length > 0x10000);
  const v = new DataView(GPOS.buffer, GPOS.byteOffset);
  const ll = v.getUint16(8);
  assert.equal(v.getUint16(ll + v.getUint16(ll + 2)), 9, 'lookups are Extension lookups');
  const read = readKernPairs(GPOS);
  assert.equal(read.get('1 2'), -1);
  assert.equal(read.get('1 9'), -2);
  assert.equal(read.get('2 4'), -7, 'the lookup after it reads back too');
  assert.equal(read.size, 1 + [...pairs.values()].reduce((s, m) => s + m.size, 0));
});

test('explicit GDEF classes replace the anchor classes; otherwise feaLib\'s inferred classes join them', () => {
  const b = readGDEFClasses(readSfnt(built.FeaB.otf).tables.get('GDEF'));
  const a = readGDEFClasses(readSfnt(built.FeaA.otf).tables.get('GDEF'));
  const names = [...Object.keys(built.FeaA.font.glyphs)];
  const gid = (n) => names.indexOf(n) + 1;
  assert.equal(a.get(gid('f_i')), 2, 'a ligature in pos ligature is class 2');
  assert.equal(a.get(gid('A')), 1, 'a base with anchors is class 1');
  assert.equal(a.get(gid('acutecomb')), 3);
  assert.equal(a.get(gid('T')), undefined, 'a glyph no mark lookup uses stays unclassified, as in fontmake');
  assert.equal(b.get(gid('c_t')), 2, 'FeaB lists c_t as a ligature');
});

test('Stemma\'s calt rule beside a calt block in an included file is refused, not dropped', () => {
  const gidOf = new Map([['.notdef', 0], ['a', 1], ['b', 2]]);
  const calt = new (class { constructor() { this.table = 'GSUB'; this.type = 1; this.flag = 0; this.classes = null; } subtables() { return []; } maxContext() { return 1; } alternateGlyphs() { return new Map(); } })();
  const include = () => ({ text: 'feature calt { sub a by b; } calt;', file: 'more.fea' });
  assert.throws(() => compileFeatures({ fea: 'include(more.fea);', include, gidOf, generated: [{ tag: 'calt', lookups: [calt], exclusive: true }] }), /defines calt too/);
});

test('a kerning pair with a mark gets a lookup of its own without IgnoreMarks, so it applies (a deliberate difference from ufo2ft)', () => {
  // ufo2ft 3.11.0 knows marks only from a GDEF table in features.fea or public.openTypeCategories;
  // without either it puts T acutecomb in the IgnoreMarks lookup, where it never applies. Stemma
  // knows the marks from the anchors (marks.js), so the pair is kept apart and applies.
  const gidOf = new Map([['.notdef', 0], ['T', 1], ['a', 2], ['acutecomb', 3]]);
  const pairs = new Map([[1, new Map([[2, -70], [3, -5]])]]);
  const marks = { marks: { base: [], mark: [] }, classes: new Map([[1, 1], [2, 1], [3, 3]]) };
  const { GPOS } = fontLayout({ source: null, gidOf, pairs, marks, calt: null });
  const v = new DataView(GPOS.buffer, GPOS.byteOffset);
  const ll = v.getUint16(8);
  const flags = Array.from({ length: v.getUint16(ll) }, (_, i) => { const at = ll + v.getUint16(ll + 2 + i * 2); return [v.getUint16(at), v.getUint16(at + 2)]; });
  assert.deepEqual(flags, [[2, 8], [2, 0]], 'base pairs ignore marks; the mark pair is in a second lookup that does not');
  const read = readKernPairs(GPOS);
  assert.equal(read.get('1 2'), -70);
  assert.equal(read.get('1 3'), -5);
});

test('features: a glyph class defined inside a lookup is known after it, as feaLib reads it (Work Sans ccmp)', () => {
  const text = 'lookup a { @X = [b c]; sub @X by d; } a;\nfeature liga { @Y = [d]; } liga;\nlookup b { sub @X\' @Y by e; } b;\n';
  const r = parseFea(text, { glyphs: new Set(['b', 'c', 'd', 'e']) });
  assert.ok(r.statements.length >= 3);
});
