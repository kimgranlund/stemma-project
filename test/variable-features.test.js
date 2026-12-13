// Variable features (issue #233): Glyphs' condition, #ifdef VARIABLE and variable positions,
// converted as glyphsLib 6.17.2 converts them, and feaLib's conditionset, variation blocks and
// variable scalars compiled into the variable font (FeatureVariations, GDEF deltas) and into static
// instances (the rules and values at each instance's location). Checked by shaping with HarfBuzz.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertVariableFeatures, fixedToStr } from '../src/store/glyphsApp/variableFeatures.js';
import { compileFonts } from '../src/export/compile.js';
import { compileVariable } from '../src/export/variable.js';
import { baseFont, roundTrip, NOW } from './support/alternates.js';
import { shaper } from './support/harfbuzz.js';

// Glyphs feature code, and what glyphsLib 6.17.2's VariableFeatureConverter makes of it on these
// axes (run on 13 December 2026; the converter's own output, pasted).
const GLYPHS_FEA = `feature rclt {
sub B by B.ss01;
#ifdef VARIABLE
condition 100 < wght;
sub C by C.ss01;
condition 100 < wght, 80 < wdth < 90;
sub O by O.ss01;
condition;
sub K by K.ss01;
#endif
#ifndef VARIABLE
sub E by E.ss01;
#endif
} rclt;

feature kern {
pos B period 10 (wght:150) -30;
pos C <0 0 10 0 (wght:150) 0 0 30 0 (wdth:80) 0 0 20 0>;
} kern;

feature calt {
condition 120 < wght < 60;
sub B by C;
} calt;
`;
const GLYPHSLIB_FEA = `feature rclt {
sub B by B.ss01;
#ifdef VARIABLE

sub K by K.ss01;
#endif
} rclt;

conditionset conditionset_1 {
    wdth 80.0 90.0;
    wght 650.0 900.0;
} conditionset_1;

variation rclt conditionset_1 {
sub C by C.ss01;
} rclt;

variation rclt conditionset_1 {
sub O by O.ss01;
} rclt;

conditionset conditionset_2 {
    wght 650.0 900.0;
} conditionset_2;

variation rclt conditionset_2 {
sub C by C.ss01;
} rclt;


feature kern {
pos B period (wght=300,wdth=100:10 wght=900.0:-30);
pos C <0 0 (wght=300,wdth=100:10 wght=900.0:30 wdth=80.0:20) 0>;
} kern;

feature calt {

} calt;

`;
const AXES = [{ tag: 'wght', min: 300, max: 900, default: 300, map: [[300, 30], [400, 50], [900, 150]] }, { tag: 'wdth', min: 75, max: 100, default: 100, map: null }];

test('#233: Glyphs conditions, #ifdef VARIABLE and variable positions convert as glyphsLib converts them', () => {
  const r = convertVariableFeatures(GLYPHS_FEA, AXES);
  assert.equal(r.fea, GLYPHSLIB_FEA);
  assert.deepEqual(r.warnings, ["dropping rules in feature 'calt': condition '750.0 < wght < 450.0' can never match"]);
  // Code with none of the syntax is left exactly as it was.
  assert.equal(convertVariableFeatures('feature liga { sub f i by fi; } liga;\n', AXES).fea, 'feature liga { sub f i by fi; } liga;\n');
  assert.equal(fixedToStr(733.3333333), '733.33333');
  assert.equal(fixedToStr(38), '38.0');
});

test('#233: the converter refuses what glyphsLib refuses, naming it', () => {
  assert.throws(() => convertVariableFeatures('feature rlig { lookup X { condition 100 < wght; sub a by b; } X; } rlig;', AXES), /inside lookup blocks are not supported in feature 'rlig'/);
  assert.throws(() => convertVariableFeatures('condition 100 < wght;\n', AXES), /outside feature blocks/);
  assert.throws(() => convertVariableFeatures('feature rlig { condition 100 < opsz; sub a by b; } rlig;', AXES), /unknown axis 'opsz'/);
  assert.throws(() => convertVariableFeatures('feature rlig { condition wght; sub a by b; } rlig;', AXES), /invalid condition axis range/);
});

// The fixture font has masters at wght 400 and 700. B is 560 wide.
const FEA = `conditionset heavy {
    wght 600 700;
} heavy;

feature rclt {
sub C by C.ss01;
} rclt;

variation rclt heavy {
sub B by B.ss01;
} rclt;

feature kern {
pos B (wght=400:0 wght=700:60);
} kern;
`;

function fixture(fea) {
  const { font, tree } = roundTrip(baseFont('VarFea', { twoMasters: true }));
  const ufo = font.masters.find((m) => m.id === 'm1').ufo.dir;
  const t = new Map(tree);
  t.set(`src/${ufo}/features.fea`, fea);
  return { font, tree: t };
}
const run = (f, text) => f.shape(text).map(({ glyph, xAdvance }) => [glyph, xAdvance]);

test('#233: a variable font swaps a variation block in where its conditionset holds and varies a position through GDEF', async () => {
  const { font, tree } = fixture(FEA);
  const v = await compileVariable(font, { tree, srcDir: 'src', now: NOW });
  const at = (wght) => run(shaper(v.font.bytes, { wght }), 'BC');
  assert.deepEqual(at(400), [['B', 560], ['C.ss01', 560]], 'the default: the feature alone, no extra advance');
  assert.deepEqual(at(550), [['B', 590], ['C.ss01', 560]], 'halfway: half the delta, below the conditionset');
  assert.deepEqual(at(600), [['B.ss01', 560], ['C.ss01', 560]], 'at the conditionset minimum the block applies (B.ss01 is not B, so no extra advance)');
  assert.deepEqual(at(700), [['B.ss01', 560], ['C.ss01', 560]]);
  // Without the variation block's glyph swap, the advance at 700 is the full delta.
  const p = fixture(FEA.replace(/variation rclt heavy \{[\s\S]*?\} rclt;/, ''));
  const plain = await compileVariable(p.font, { tree: p.tree, srcDir: 'src', now: NOW });
  assert.deepEqual(run(shaper(plain.font.bytes, { wght: 700 }), 'B'), [['B', 620]]);
});

test('#233: static instances take the variation blocks and values of their own location', async () => {
  const { font, tree } = fixture(FEA);
  const r = await compileFonts(font, { format: 'ttf', tree, srcDir: 'src', now: NOW });
  assert.deepEqual(r.failed, []);
  const byStyle = Object.fromEntries(r.fonts.map((f) => [f.fileName.replace(/^.*-|\.ttf$/g, ''), f.bytes]));
  assert.deepEqual(run(shaper(byStyle.Regular), 'BC'), [['B', 560], ['C.ss01', 560]]);
  assert.deepEqual(run(shaper(byStyle.Bold), 'BC'), [['B.ss01', 560], ['C.ss01', 560]]);
  const noSwap = fixture(FEA.replace(/variation rclt heavy \{[\s\S]*?\} rclt;/, ''));
  const r2 = await compileFonts(noSwap.font, { format: 'ttf', tree: noSwap.tree, srcDir: 'src', now: NOW });
  const bold = r2.fonts.find((f) => /Bold/.test(f.fileName));
  assert.deepEqual(run(shaper(bold.bytes), 'B'), [['B', 620]], 'the value at wght 700');
});

test('#233: what feaLib refuses is refused: no default value, an unknown conditionset or axis, a conditionset in a font with no axes', async () => {
  const fail = async (fea) => { const { font, tree } = fixture(fea); await assert.rejects(compileVariable(font, { tree, srcDir: 'src', now: NOW })); };
  await fail('feature kern { pos B (wght=500:0 wght=700:60); } kern;');
  await fail('variation rclt nowhere { sub B by B.ss01; } rclt;');
  await fail('conditionset x { opsz 10 20; } x;');
  await fail('feature kern { pos B (opsz=10:0 wght=400:5); } kern;');
  const { font, tree } = roundTrip(baseFont('OneMaster'));
  const t = new Map(tree);
  t.set(`src/${font.masters[0].ufo.dir}/features.fea`, 'conditionset x { wght 400 700; } x;');
  const r = await compileFonts(font, { format: 'ttf', tree: t, srcDir: 'src', now: NOW });
  assert.match(r.failed.map((f) => f.reason).join('\n'), /without an 'fvar' table/);
});

test('#233: a variable anchor is format 3, its device table after it', async () => {
  const { anchorTable } = await import('../src/export/layout.js');
  assert.deepEqual([...anchorTable({ x: { value: 10, device: { outer: 0, inner: 2 } }, y: 5 })], [0, 3, 0, 10, 0, 5, 0, 10, 0, 0, 0, 0, 0, 2, 0x80, 0]);
  assert.deepEqual([...anchorTable({ x: 10, y: 5 })], [0, 1, 0, 10, 0, 5]);
});

test('#233: an axis map that goes back down is refused for the variable font, as fontmake refuses it (Mona Sans)', async () => {
  const { font, tree } = fixture('');
  const inner = '<map input="400" output="400"/><map input="500" output="650"/><map input="700" output="600"/>';
  const bent = { ...font, designspace: { ...(font.designspace ?? {}), axes: [{ tag: 'wght', name: 'Weight', minimum: 400, maximum: 700, default: 400, inner }] } };
  await assert.rejects(compileVariable(bent, { tree, srcDir: 'src', now: NOW }), /Weight axis map goes back down \(user 500 is design 650, user 700 is design 600\)/);
});
