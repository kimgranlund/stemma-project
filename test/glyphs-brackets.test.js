// Glyphs bracket layers -> <glyph>.BRACKET.varAltNN glyphs and designspace rules, and what a static
// instance keeps of them. Expected values are glyphsLib 6.17.2's to_designspace of
// test/fixtures/glyphs/Brackets.glyphs (minimal, no anchor propagation), run 12 December 2026.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { readGlyphs } from '../src/store/glyphsApp/readGlyphs.js';
import { axisRules } from '../src/store/glyphsApp/brackets.js';
import { readSources } from '../src/store/ufo.js';
import { exportTargets, resolveExportTarget, dropUnusedBrackets } from '../src/export/sources.js';
import { readRules } from '../src/formats/designspace.js';
import { parsePlist } from '../src/formats/plist.js';
import { parseXML, elements, firstElement } from '../src/formats/xml.js';

const FIX = fileURLToPath(new URL('./fixtures/glyphs/Brackets.glyphs', import.meta.url));

async function convert() {
  const r = readGlyphs(await readFile(FIX, 'utf8'), { fileName: 'Brackets.glyphs' });
  const text = (p) => r.tree.get(p);
  const ufo = (style) => [...r.tree.keys()].find((p) => p.endsWith(`-${style}.ufo/fontinfo.plist`)).split('/')[0];
  const glyph = (style, name) => {
    const contents = parsePlist(text(`${ufo(style)}/glyphs/contents.plist`));
    if (!contents[name]) return null;
    const g = parseXML(text(`${ufo(style)}/glyphs/${contents[name]}`));
    const outline = firstElement(g, 'outline');
    return {
      width: Number(firstElement(g, 'advance').attrs.width),
      unicodes: elements(g, 'unicode').map((e) => parseInt(e.attrs.hex, 16)),
      points: outline ? elements(outline, 'contour').map((c) => elements(c, 'point').map((p) => [Number(p.attrs.x), Number(p.attrs.y)])) : [],
      components: outline ? elements(outline, 'component').map((c) => c.attrs.base) : [],
    };
  };
  return { r, text, ufo, glyph };
}

test('brackets: glyphs, rules and kerning as glyphsLib makes them (ordinary, reverse and component-aligned brackets)', async () => {
  const { r, text, ufo, glyph } = await convert();
  assert.deepEqual(r.report.problems, []);
  const ds = parseXML(text(r.designspace));
  const rules = firstElement(ds, 'rules');
  assert.equal(rules.attrs.processing, 'last', 'Feature for Feature Variations = rclt');
  assert.deepEqual(elements(rules, 'rule').map((x) => [x.attrs.name,
    elements(firstElement(x, 'conditionset'), 'condition').map((c) => [c.attrs.name, Number(c.attrs.minimum), Number(c.attrs.maximum)]),
    elements(x, 'sub').map((s) => [s.attrs.name, s.attrs.with])]), [
    ['BRACKET.Weight_500_900', [['Weight', 500, 900]], [['Adieresis', 'Adieresis.BRACKET.varAlt01'], ['A', 'A.BRACKET.varAlt01']]],
    ['BRACKET.Weight_100_300', [['Weight', 100, 300]], [['B', 'B.BRACKET.varAlt01']]],
  ]);
  const want = {
    Thin: {
      A: [500, [[0, 0], [100, 0], [50, 100]], []], 'A.BRACKET.varAlt01': [510, [[0, 0], [110, 0], [55, 90]], []],
      Adieresis: [500, [], ['A']], 'Adieresis.BRACKET.varAlt01': [500, [], ['A.BRACKET.varAlt01']],
      // Reverse bracket: the blank alternate is B's drawing, the master layer becomes the alternate.
      B: [530, [[0, 0], [130, 0], [65, 210]], []], 'B.BRACKET.varAlt01': [520, [[0, 0], [120, 0], [60, 200]], []],
    },
    Black: {
      A: [600, [[0, 0], [200, 0], [100, 100]], []], 'A.BRACKET.varAlt01': [610, [[0, 0], [210, 0], [105, 90]], []],
      Adieresis: [600, [], ['A']], 'Adieresis.BRACKET.varAlt01': [600, [], ['A.BRACKET.varAlt01']],
      // No bracket layer in this master: its master layer stands in.
      B: [620, [[0, 0], [220, 0], [110, 200]], []], 'B.BRACKET.varAlt01': [620, [[0, 0], [220, 0], [110, 200]], []],
    },
  };
  for (const [style, glyphs] of Object.entries(want)) {
    for (const [name, [width, pts, comps]] of Object.entries(glyphs)) {
      const g = glyph(style, name);
      assert.ok(g, `${style} ${name} exists`);
      const sorted = (c) => c.map((pts) => [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
      assert.deepEqual([g.width, sorted(g.points), g.components], [width, sorted(pts.length ? [pts] : []), comps], `${style} ${name}`);
      assert.deepEqual(g.unicodes.length > 0, !name.includes('.BRACKET.'), `${style} ${name}: a bracket glyph has no Unicode value`);
    }
    const lib = parsePlist(text(`${ufo(style)}/lib.plist`));
    assert.ok(!lib['public.glyphOrder'].some((n) => n.includes('.BRACKET.')), 'bracket glyphs are not in the glyph order, as glyphsLib writes it');
    const groups = parsePlist(text(`${ufo(style)}/groups.plist`));
    assert.deepEqual(groups['public.kern1.A'], ['A', 'A.BRACKET.varAlt01']);
  }
  const kern = parsePlist(text(`${ufo('Thin')}/kerning.plist`));
  assert.deepEqual(kern, { 'public.kern1.A': { 'public.kern2.V': -50 }, A: { A: -5 }, 'A.BRACKET.varAlt01': { 'A.BRACKET.varAlt01': -5 } });
});

test('brackets: Glyphs 2 layer names give the rules on the first axis', () => {
  assert.deepEqual(axisRules({ name: 'Bold [120]' }, 2), [[120, null]]);
  assert.deepEqual(axisRules({ name: 'Bold ]120]' }, 2), [[null, 120]]);
  assert.equal(axisRules({ name: 'Bold {120}' }, 2), null);
  assert.deepEqual(axisRules({ attr: { axisRules: [{ min: '5' }, {}] } }, 3), [[5, null], [null, null]]);
});

test('brackets: a static instance draws the bracket glyph its location picks and keeps no unused bracket glyph', async () => {
  const { r } = await convert();
  const enc = new TextEncoder();
  const tree = new Map([...r.tree].map(([p, t]) => [`src/${p}`, enc.encode(t)]));
  const { font } = readSources(tree, `src/${r.designspace}`);
  assert.equal(readRules(font).featureTags[0], 'rclt');
  // An instance at Black's location (wght 900): A and Adieresis swap; B does not (its rule is wght 100 to 300).
  const t = { ...exportTargets(font).targets.find((x) => x.kind === 'master' && x.styleName === 'Black'), kind: 'instance', id: 'instance:heavy', styleName: 'Heavy' };
  const out = resolveExportTarget(font, t, { tree, srcDir: 'src' });
  assert.deepEqual(out.swaps, [['Adieresis', 'Adieresis.BRACKET.varAlt01'], ['A', 'A.BRACKET.varAlt01']]);
  assert.equal(out.layers.A.width, 610);
  assert.deepEqual(out.layers.Adieresis.components.map((c) => c.base), ['A'], 'the composite still places the drawing it should');
  assert.deepEqual(Object.keys(out.layers).filter((n) => n.includes('.BRACKET.')), [], 'unused bracket glyphs are left out');
  assert.ok(!out.kerning.has('A.BRACKET.varAlt01 A.BRACKET.varAlt01'));
});

test('brackets: a bracket glyph a kept glyph places, or the features name, stays', () => {
  const L = (components = []) => ({ components, paths: [] });
  const layers = { a: L([{ base: 'x.BRACKET.varAlt01' }]), 'x.BRACKET.varAlt01': L([{ base: 'y.BRACKET.varAlt01' }]), 'y.BRACKET.varAlt01': L(), 'z.BRACKET.varAlt01': L(), 'w.BRACKET.varAlt01': L() };
  const r = dropUnusedBrackets(layers, new Map([['a w.BRACKET.varAlt01', -5], ['a a', 3]]), 'sub q by z.BRACKET.varAlt01;');
  assert.deepEqual(Object.keys(r.layers).sort(), ['a', 'x.BRACKET.varAlt01', 'y.BRACKET.varAlt01', 'z.BRACKET.varAlt01']);
  assert.deepEqual(r.removed, ['w.BRACKET.varAlt01']);
  assert.deepEqual([...r.kerning], [['a a', 3]]);
});

test('brackets: a .glyphs export writes bracket glyphs back as bracket layers, and importing it again gives the same rules and glyphs', async () => {
  const { createProjectStore } = await import('../src/store/store.js');
  const { createMemoryFS } = await import('../src/store/fs.js');
  const { parseOpenStep } = await import('../src/store/glyphsApp/openstep.js');
  const store = createProjectStore(createMemoryFS());
  const first = await store.importGlyphs({ bytes: await readFile(FIX), fileName: 'Brackets.glyphs' });
  const e = await store.exportFile({ projectId: first.projectId, format: 'glyphs' });
  const doc = parseOpenStep(new TextDecoder().decode(e.bytes));
  assert.ok(!doc.glyphs.some((g) => String(g.glyphname).includes('.BRACKET.')), 'no bracket glyph is written as a glyph');
  const layersOf = (name) => doc.glyphs.find((g) => g.glyphname === name).layers.filter((l) => l.attr?.axisRules).map((l) => [l.associatedMasterId, l.name, l.attr.axisRules.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]))), (l.shapes ?? []).map((s) => s.ref).filter(Boolean)]);
  const [thin, black] = first.font.masters.map((m) => m.id);
  assert.deepEqual(layersOf('A'), [[thin, 'Thin [500]', [{ min: 500 }], []], [black, 'Black [500]', [{ min: 500 }], []]]);
  // Adieresis's bracket layers were made from its master layers (its component A has brackets), and B's Black one is
  // its master layer standing in: none go back, and the next import makes them again.
  assert.deepEqual(layersOf('Adieresis'), []);
  // B's reverse bracket comes back as an ordinary one: the drawing Glyphs exported for Thin is the master layer.
  assert.deepEqual(layersOf('B'), [[thin, 'Thin []', [{ max: 300 }], []]]);
  assert.ok(!JSON.stringify(doc.kerningLTR ?? {}).includes('BRACKET'), 'inherited bracket kerning is left out');
  const again = await store.importGlyphs({ bytes: e.bytes, fileName: e.fileName });
  const rulesOf = (f) => readRules(f).rules.map((r) => [r.conditionSets, r.subs]);
  assert.equal(rulesOf(first.font).length, 2);
  assert.deepEqual(rulesOf(again.font), rulesOf(first.font));
  const drawn = (f) => JSON.stringify(Object.keys(f.glyphs).sort().map((n) => [n, f.masters.map((m) => { const l = f.glyphs[n].layers[m.id]; return [l.width, l.paths.map((p) => p.points.map((q) => [q.x, q.y]).sort()), (l.components ?? []).map((c) => c.base)]; })]));
  assert.equal(drawn(again.font), drawn(first.font));
});
