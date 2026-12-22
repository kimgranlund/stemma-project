// .glyphs and .glyphspackage import and export (Glyphs 2 and 3), checked against glyphsLib 6.17.2's reading of the same files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseOpenStep, writeOpenStep } from '../src/store/glyphsApp/openstep.js';
import { readGlyphs, readGlyphsData, regularMaster } from '../src/store/glyphsApp/readGlyphs.js';
import { legacyNode } from '../src/store/glyphsApp/glyphs2.js';
import { piecewiseLinearMap } from '../src/store/glyphsApp/axes.js';
import { findPackage, readPackage } from '../src/store/glyphsApp/package.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { parsePlist } from '../src/formats/plist.js';
import { unzipTree } from '../src/store/zip.js';
import { defaultMasterOf } from '../src/core/model.js';
import { componentPaths } from '../src/core/model.js';
import { parseXML, elements, firstElement } from '../src/formats/xml.js';
import { readInstances } from '../src/formats/designspace.js';
import { axisMap } from '../src/core/designspace.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { setup } from './support/files.js';
import { problemLines } from '../bin/terminal.mjs';

const FIX = (name) => fileURLToPath(new URL(`./fixtures/glyphs/${name}`, import.meta.url));
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const geometry = (font) => JSON.stringify(Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, { u: g.unicodes, layers: Object.values(g.layers).map((l) => ({ w: l.width, paths: l.paths.map((p) => ({ closed: p.closed, pts: p.points.map((q) => [q.x, q.y, q.kind, q.nodeType ?? null]) })), components: (l.components ?? []).map((c) => [c.base, c.transform.map(r5)]) })) }])));
/** How many components a font places, over every glyph and master: a round trip that drops them fails on this. */
const componentCount = (font) => Object.values(font.glyphs).reduce((k, g) => k + Object.values(g.layers).reduce((j, l) => j + (l.components?.length ?? 0), 0), 0);

test('openstep: strings stay strings, escapes, data, nesting; write reads back', () => {
  const v = parseOpenStep('{\n.formatVersion = 3;\nname = "a \\"b\\" \\\\ \\012c";\nlist = (1,(2,-3.5,l),"",x.sc);\nd = <4142>;\n"@MMK_L_A" = {B = -30;};\n}');
  assert.equal(v['.formatVersion'], '3');
  assert.equal(v.name, 'a "b" \\ \nc');
  assert.deepEqual(v.list, ['1', ['2', '-3.5', 'l'], '', 'x.sc']);
  assert.deepEqual([...v.d.data], [65, 66]);
  assert.deepEqual(v['@MMK_L_A'], { B: '-30' });
  const back = parseOpenStep(writeOpenStep({ a: 'x y', b: '1', c: 1, n: [[1, 2, 'l']], e: '', q: 'say "hi"\n' }));
  assert.deepEqual(back, { a: 'x y', b: '1', c: '1', n: [['1', '2', 'l']], e: '', q: 'say "hi"\n' });
  assert.throws(() => parseOpenStep('{ a = 1 '), /line 1/);
});

// What glyphsLib makes of each fixture (scripts/make-glyphs-fixture.py), and the
// tree of files that holds it: a .glyphs file, or a package folder read from disk.
async function fixtureTree(name) {
  const root = FIX(name);
  const tree = new Map();
  if (name.endsWith('.glyphspackage')) {
    for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const full = join(e.parentPath ?? e.path, e.name);
      tree.set(`${name}/${relative(root, full).split(sep).join('/')}`, await readFile(full));
    }
  }
  return tree;
}
const reference = async (name) => JSON.parse(await readFile(FIX(`${name}.glyphslib.json`), 'utf8'));

/** Glyphs that place a smart component (a glyph with partsSettings): glyphsLib's UFOs have them drawn out, Stemma's keep the component. */
function smartUsers(doc) {
  const parts = new Set((doc.glyphs ?? []).filter((g) => g.partsSettings).map((g) => String(g.glyphname)));
  const out = new Set();
  for (const g of doc.glyphs ?? []) for (const l of g.layers ?? []) for (const c of [...(l.shapes ?? []), ...(l.components ?? [])]) if (parts.has(String(c.ref ?? c.name))) out.add(String(g.glyphname));
  return out;
}

const close = (a, b) => Math.abs(a - b) < 1e-6;
/** Glyph data equal to glyphsLib's: coordinates and transforms within 1e-6, the rest exactly. */
function assertGlyph(got, want, where) {
  assert.equal(got.width, want.width, `${where} width`);
  assert.deepEqual(got.unicodes, want.unicodes, `${where} unicodes`);
  assert.equal(got.contours.length, want.contours.length, `${where} contours`);
  got.contours.forEach((c, i) => {
    assert.deepEqual(c.map((p) => [p[2], p[3]]), want.contours[i].map((p) => [p[2], p[3]]), `${where} contour ${i} types`);
    c.forEach((p, k) => assert.ok(close(p[0], want.contours[i][k][0]) && close(p[1], want.contours[i][k][1]), `${where} contour ${i} point ${k}: ${p} vs ${want.contours[i][k]}`));
  });
  assert.deepEqual(got.components.map((c) => c[0]), want.components.map((c) => c[0]), `${where} components`);
  got.components.forEach((c, i) => c[1].forEach((v, k) => assert.ok(close(v, want.components[i][1][k]), `${where} component ${i} transform`)));
  assert.deepEqual(got.anchors, want.anchors, `${where} anchors`);
}

/** The designspace rules of a converted tree, as the reference stores them (conditions sorted by axis name). */
function designspaceRules(tree) {
  const ds = parseXML([...tree].find(([p]) => p.endsWith('.designspace'))[1]);
  const rules = firstElement(ds, 'rules');
  return rules ? elements(rules, 'rule').map((r) => ({
    name: r.attrs.name,
    conditionSets: elements(r, 'conditionset').map((cs) => elements(cs, 'condition').map((c) => [c.attrs.name, Number(c.attrs.minimum), Number(c.attrs.maximum)]).sort()),
    subs: elements(r, 'sub').map((x) => [x.attrs.name, x.attrs.with]),
  })) : [];
}

/** Compare a converted tree against glyphsLib's reference; returns the number of glyphs compared. */
function compareWithGlyphsLib(tree, ref, skip) {
  const dirs = [...new Set([...tree.keys()].filter((p) => p.includes('.ufo/')).map((p) => p.split('/')[0]))];
  assert.equal(dirs.length, Object.keys(ref.masters).length, 'one UFO per master');
  const ds = parseXML([...tree].find(([p]) => p.endsWith('.designspace'))[1]);
  // Sparse layer sources (brace layers) are checked in test/intermediates.test.js; the reference lists masters only.
  const sources = elements(firstElement(ds, 'sources'), 'source').filter((src) => !src.attrs.layer);
  const axisNames = elements(firstElement(ds, 'axes'), 'axis').map((a) => a.attrs.name);
  // The axis default is a user value; the sources sit at design values, through the axis map when there is one.
  const toDesign = (a, u) => { const m = elements(a, 'map').map((x) => [Number(x.attrs.input), Number(x.attrs.output)]); return m.length ? piecewiseLinearMap(u, Object.fromEntries(m)) : u; };
  const defaults = Object.fromEntries(elements(firstElement(ds, 'axes'), 'axis').map((a) => [a.attrs.name, toDesign(a, Number(a.attrs.default))]));
  const at = (src) => Object.fromEntries(elements(firstElement(src, 'location'), 'dimension').map((d) => [d.attrs.name, Number(d.attrs.xvalue)]));
  const isDefault = sources.filter((src) => axisNames.every((n) => at(src)[n] === defaults[n]));
  assert.deepEqual(isDefault.map((src) => src.attrs.stylename), [ref.default], 'the default master');
  for (const src of sources) assert.deepEqual(at(src), ref.locations[src.attrs.stylename], `${src.attrs.stylename} location`);
  let compared = 0;
  for (const d of dirs) {
    const info = parsePlist(tree.get(`${d}/fontinfo.plist`));
    const r = ref.masters[info.styleName];
    assert.ok(r, `${d}: glyphsLib has a master ${info.styleName}`);
    for (const k of ['familyName', 'unitsPerEm', 'ascender', 'descender', 'xHeight', 'capHeight']) assert.equal(info[k], r.info[k], `${d} ${k}`);
    const lib = parsePlist(tree.get(`${d}/lib.plist`));
    assert.deepEqual(lib['public.glyphOrder'], r.order);
    assert.deepEqual(lib['public.skipExportGlyphs'], r.skipExport);
    const kern = tree.has(`${d}/kerning.plist`) ? parsePlist(tree.get(`${d}/kerning.plist`)) : {};
    const flat = {};
    for (const [a, row] of Object.entries(kern)) for (const [b, v] of Object.entries(row)) flat[`${a}|${b}`] = v;
    assert.deepEqual(Object.entries(flat).sort(), Object.entries(r.kerning).sort(), `${d} kerning`);
    const groups = tree.has(`${d}/groups.plist`) ? parsePlist(tree.get(`${d}/groups.plist`)) : {};
    assert.deepEqual(Object.entries(groups).sort(), Object.entries(r.groups).sort(), `${d} groups`);
    const contents = parsePlist(tree.get(`${d}/glyphs/contents.plist`));
    for (const [name, want] of Object.entries(r.glyphs)) {
      if (skip.has(name)) continue;
      const g = parseXML(tree.get(`${d}/glyphs/${contents[name]}`));
      const outline = firstElement(g, 'outline');
      assertGlyph({
        width: Number(firstElement(g, 'advance').attrs.width),
        unicodes: elements(g, 'unicode').map((e) => parseInt(e.attrs.hex, 16)),
        contours: outline ? elements(outline, 'contour').map((c) => elements(c, 'point').map((p) => [Number(p.attrs.x), Number(p.attrs.y), p.attrs.type ?? null, p.attrs.smooth === 'yes'])) : [],
        components: outline ? elements(outline, 'component').map((c) => [c.attrs.base, ['xScale', 'xyScale', 'yxScale', 'yScale', 'xOffset', 'yOffset'].map((k, i) => Number(c.attrs[k] ?? (i === 0 || i === 3 ? 1 : 0)))]) : [],
        anchors: elements(g, 'anchor').map((a) => [a.attrs.name, Number(a.attrs.x), Number(a.attrs.y)]).sort(),
      }, want, `${d} ${name}`);
      compared++;
    }
  }
  // Brace layers: a sparse source per layer, named and placed as glyphsLib places it, and the glyphs in that UFO layer.
  const layerSources = elements(firstElement(ds, 'sources'), 'source').filter((src) => src.attrs.layer);
  assert.deepEqual(layerSources.map((src) => [src.attrs.layer, src.attrs.name, at(src)]), (ref.layerSources ?? []).map((l) => [l.layer, l.name, l.location]), 'brace layer sources');
  for (const want of ref.layerSources ?? []) {
    const src = layerSources.find((x) => x.attrs.layer === want.layer);
    const d = src.attrs.filename;
    assert.equal(parsePlist(tree.get(`${d}/fontinfo.plist`)).styleName, want.master, `${want.layer} sits in ${want.master}'s UFO`);
    const folder = parsePlist(tree.get(`${d}/layercontents.plist`)).find(([n]) => n === want.layer)[1];
    const contents = parsePlist(tree.get(`${d}/${folder}/contents.plist`));
    assert.deepEqual(Object.keys(contents).sort(), Object.keys(want.glyphs), `${want.layer} glyphs`);
    for (const [name, g] of Object.entries(want.glyphs)) {
      const x = parseXML(tree.get(`${d}/${folder}/${contents[name]}`));
      const outline = firstElement(x, 'outline');
      assert.equal(Number(firstElement(x, 'advance').attrs.width), g.width, `${want.layer} ${name} width`);
      assert.deepEqual(outline ? elements(outline, 'contour').map((c) => elements(c, 'point').map((p) => [Number(p.attrs.x), Number(p.attrs.y), p.attrs.type ?? null])) : [], g.contours, `${want.layer} ${name} contours`);
      compared++;
    }
  }
  return compared;
}

test('import: a Glyphs 3 file gives the UFOs glyphsLib gives', async () => {
  const text = await readFile(FIX('GlyphsUnitTestSans3.glyphs'), 'utf8');
  const { tree, report, formatVersion } = readGlyphs(text, { fileName: 'GlyphsUnitTestSans3.glyphs' });
  assert.equal(formatVersion, 3);
  // Smart placements stay components in the UFOs (Stemma draws them live; see the smart components test). glyphsLib draws them out, so those glyphs are compared there.
  assert.equal(report.notImported['smart component settings'], undefined);
  const skip = smartUsers(parseOpenStep(text));
  assert.deepEqual([...skip].sort(), ['h', 'm', 'n']);
  assert.equal(compareWithGlyphsLib(tree, await reference('GlyphsUnitTestSans3.glyphs'), skip), 3 * 8 + 1, 'and the a of the {155} brace layer');
});

test('import: a Glyphs 2 file gives the UFOs glyphsLib gives', async () => {
  const text = await readFile(FIX('GlyphsUnitTestSans.glyphs'), 'utf8');
  const doc = parseOpenStep(text);
  assert.equal(doc['.formatVersion'], undefined, 'the fixture is a Glyphs 2 file');
  const { tree, formatVersion, report } = readGlyphs(text, { fileName: 'GlyphsUnitTestSans.glyphs' });
  assert.equal(formatVersion, 2);
  const skip = smartUsers(doc);
  assert.deepEqual([...skip].sort(), ['h', 'm', 'n']);
  // 12 glyphs (I has two unicodes, 0049 and 0069), 3 smart users left out, 3 masters.
  assert.equal(compareWithGlyphsLib(tree, await reference('GlyphsUnitTestSans.glyphs'), skip), 3 * 9 + 1, 'and the a of the {155, 100} brace layer');
  const I = parseXML(tree.get(`${[...tree.keys()].find((p) => p.endsWith('/glyphs/I_.glif'))}`));
  assert.deepEqual(elements(I, 'unicode').map((e) => e.attrs.hex), ['0049', '0069']);
  assert.ok(!Object.keys(report.notImported).some((k) => /^font (copyright|designer|manufacturer|kerning)/.test(k)), 'Glyphs 2 font keys are read, not reported');
});

test('import: .glyphspackage folders give the UFOs glyphsLib gives', async () => {
  // Playfair's _dollar-bar has bracket layers and dollar places it, so dollar gets bracket glyphs of its own (glyphsLib's align_alternate_layers).
  for (const [name, smart, count] of [['GlyphsUnitTestSans3.glyphspackage', ['h', 'm', 'n'], 3 * 8 + 1], ['Playfair-dollar.glyphspackage', [], 8 * 7]]) {
    const tree = await fixtureTree(name);
    assert.equal(findPackage([...tree.keys()]), name);
    const doc = readPackage(tree);
    assert.deepEqual([...smartUsers(doc)].sort(), smart);
    const r = readGlyphsData(doc, { fileName: name });
    const ref = await reference(name);
    assert.equal(compareWithGlyphsLib(r.tree, ref, smartUsers(doc)), count, name);
    assert.ok(!Object.keys(r.report.notImported).some((k) => /bracket/.test(k)), `${name}: bracket layers are imported`);
    assert.deepEqual(designspaceRules(r.tree), ref.rules.map((x) => ({ ...x, conditionSets: x.conditionSets.map((cs) => [...cs].sort()) })), `${name} rules`);
  }
  const playfair = await fixtureTree('Playfair-dollar.glyphspackage');
  assert.ok(![...playfair.keys()].some((p) => p.endsWith('UIState.plist')), 'Playfair has no UIState.plist');
});

test('package: found at the root or inside, order.plist first then by name, two packages refused', () => {
  const g = (name) => `{\nglyphname = ${name};\nlayers = ();\n}\n`;
  const files = new Map([['fontinfo.plist', '{\nfamilyName = X;\nfontMaster = ({id = m;});\n}'], ['order.plist', '(b, a)'], ['UIState.plist', '{displayStrings = (ab);}'], ['glyphs/a.glyph', g('a')], ['glyphs/b.glyph', g('b')], ['glyphs/Z_.glyph', g('Z')], ['glyphs/c.glyph', g('c')]]);
  assert.equal(findPackage([...files.keys()]), '');
  const doc = readPackage(files);
  assert.deepEqual(doc.glyphs.map((x) => x.glyphname), ['b', 'a', 'Z', 'c']);
  assert.deepEqual(doc.DisplayStrings, ['ab']);
  const nested = new Map([...files].map(([p, d]) => [`X.glyphspackage/${p}`, d]));
  assert.equal(findPackage([...nested.keys()]), 'X.glyphspackage');
  const two = new Map([...nested, ...[...files].map(([p, d]) => [`Y.glyphspackage/${p}`, d])]);
  assert.throws(() => findPackage([...two.keys()]), /2 \.glyphspackage folders/);
  assert.equal(findPackage(['a/glyphs/x.glyph']), null, 'no fontinfo.plist: not a package');
});

test('package: a package gives the same font as the single file', async () => {
  const store = createProjectStore(createMemoryFS());
  const file = await store.importGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const pkg = await store.importFiles({ files: [...await fixtureTree('GlyphsUnitTestSans3.glyphspackage')] });
  assert.equal(pkg.report.glyphsFormat, 3);
  assert.deepEqual(Object.keys(pkg.font.glyphs), Object.keys(file.font.glyphs));
  assert.equal(geometry(pkg.font), geometry(file.font));
  assert.deepEqual(pkg.font.masters.map((m) => [m.name, m.location, m.metrics]), file.font.masters.map((m) => [m.name, m.location, m.metrics]));
});

test('package: export as a zipped .glyphspackage, then open the zip: same outlines, masters and kerning', async () => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans.glyphs')), fileName: 'GlyphsUnitTestSans.glyphs' });
  assert.equal(r.report.glyphsFormat, 2);
  const e = await store.exportFile({ projectId: r.projectId, format: 'glyphspackage' });
  assert.equal(e.fileName, 'GlyphsUnitTestSans.glyphspackage.zip');
  const files = await unzipTree(e.bytes);
  const paths = [...files.keys()].sort();
  assert.ok(paths.includes('GlyphsUnitTestSans.glyphspackage/fontinfo.plist'));
  assert.ok(paths.includes('GlyphsUnitTestSans.glyphspackage/order.plist'));
  assert.ok(paths.includes('GlyphsUnitTestSans.glyphspackage/glyphs/A_dieresis.glyph'), 'capitals get an underscore, as Glyphs writes them');
  assert.equal(paths.filter((p) => p.endsWith('.glyph')).length, Object.keys(r.font.glyphs).length);
  const info = parseOpenStep(new TextDecoder().decode(files.get('GlyphsUnitTestSans.glyphspackage/fontinfo.plist')));
  assert.equal(info['.formatVersion'], '3');
  assert.equal(info.glyphs, undefined, 'glyphs live in their own files');
  const again = await store.importZip({ bytes: e.bytes });
  assert.ok(componentCount(r.font) >= 15);
  assert.equal(componentCount(again.font), componentCount(r.font), 'every component comes back');
  assert.equal(geometry(again.font), geometry(r.font));
  assert.deepEqual(Object.keys(again.font.glyphs), Object.keys(r.font.glyphs), 'glyph order from order.plist');
  assert.deepEqual(again.font.masters.map((m) => [m.name, m.location, m.metrics]), r.font.masters.map((m) => [m.name, m.location, m.metrics]));
  const kern = async (x) => (await store.readFiles({ projectId: x.projectId, prefix: 'sources/' })).filter(([p]) => p.endsWith('kerning.plist')).map(([, t]) => parsePlist(t));
  assert.deepEqual(await kern(again), await kern(r));
  assert.ok((await kern(r)).length === 3);
});

test('glyphs 2: node strings, transforms, axes, master names and the default master', () => {
  assert.deepEqual(legacyNode('10 -20.5 CURVE SMOOTH {name = "hr00";}'), [10, -20.5, 'cs', { name: 'hr00' }]);
  assert.deepEqual(legacyNode('1 2 OFFCURVE'), [1, 2, 'o']);
  assert.deepEqual(legacyNode('1e2 2 LINE'), [100, 2, 'l']);
  assert.throws(() => legacyNode('1 2 MOVE'), /cannot read the node/);
  const font = (masters, params = '') => `{\n.appVersion = "1114";\n${params}familyName = T;\nunitsPerEm = 1000;\nfontMaster = (${masters});\nglyphs = (\n{\nglyphname = A;\nunicode = 0041;\nleftKerningGroup = L;\nrightKerningGroup = R;\nlayers = (\n{\nlayerId = a;\nwidth = 500;\ncomponents = ({name = B; transform = "{-1, 0, 0.2, 1, 500, 0}";});\nanchors = ({name = top; position = "{250, 700}";});\n}\n);\n},\n{\nglyphname = B;\nlayers = ({layerId = a; width = 400;});\n}\n);\n}`;
  // No Axes parameter: Weight kept (the masters differ), Width and Custom dropped; names from weight/width; Bold Italic from italicAngle.
  let r = readGlyphs(font('{id = a; weight = Light; weightValue = 30;},{id = b; weight = Bold; weightValue = 200; italicAngle = 10;}'));
  let ds = parseXML(r.tree.get('T.designspace'));
  assert.deepEqual(elements(firstElement(ds, 'axes'), 'axis').map((a) => [a.attrs.tag, a.attrs.minimum, a.attrs.maximum, a.attrs.default]), [['wght', '30', '200', '30']]);
  assert.deepEqual(elements(firstElement(ds, 'sources'), 'source').map((s) => s.attrs.stylename), ['Light', 'Bold Italic']);
  const a = parseXML(r.tree.get('T-Light.ufo/glyphs/A_.glif'));
  assert.deepEqual(firstElement(firstElement(a, 'outline'), 'component').attrs, { base: 'B', xScale: '-1', yxScale: '0.2', xOffset: '500', identifier: 'c1' });
  assert.deepEqual(elements(a, 'anchor').map((x) => x.attrs), [{ x: '250', y: '700', name: 'top' }]);
  assert.deepEqual(parsePlist(r.tree.get('T-Light.ufo/groups.plist')), { 'public.kern1.R': ['A'], 'public.kern2.L': ['A'] });
  // Masters that agree everywhere still get an axis (glyphsLib's last resort: Weight).
  r = readGlyphs(font('{id = a;}'));
  assert.match(r.tree.get('T.designspace'), /tag="wght"/);
  assert.ok(r.tree.has('T-Regular.ufo/fontinfo.plist'), 'a master with no names is Regular');
  // An Axes parameter: values by index (weightValue, widthValue, customValue), every named axis kept; Master Name wins.
  r = readGlyphs(font('{id = a; weightValue = 5; widthValue = 100; customValue = 3; customParameters = ({name = "Master Name"; value = Tiny;});},{id = b; weightValue = 9; widthValue = 100; customValue = 3; name = Big;}', 'customParameters = ({name = Axes; value = ({Name = Optical; Tag = opsz;},{Name = Width; Tag = wdth;},{Name = Grade; Tag = GRAD;});},{name = "Variation Font Origin"; value = Big;});\n'));
  ds = parseXML(r.tree.get('T.designspace'));
  assert.deepEqual(elements(firstElement(ds, 'axes'), 'axis').map((x) => [x.attrs.tag, x.attrs.minimum, x.attrs.maximum, x.attrs.default]), [['opsz', '5', '9', '9'], ['wdth', '100', '100', '100'], ['GRAD', '3', '3', '3']]);
  assert.deepEqual(elements(firstElement(ds, 'sources'), 'source').map((s) => s.attrs.stylename), ['Tiny', 'Big']);
});

test('default master follows glyphsLib: origin id, old origin name, shared style, first', () => {
  const ms = [{ id: 'l', name: 'Light' }, { id: 'r', name: 'Regular' }, { id: 'b', name: 'Bold' }];
  assert.equal(regularMaster([{ name: 'Variable Font Origin', value: 'b' }], ms).id, 'b');
  assert.equal(regularMaster([{ name: 'Variation Font Origin', value: 'Light' }], ms).id, 'l');
  assert.equal(regularMaster([], ms).id, 'r');
  assert.equal(regularMaster([], [{ id: 'a', name: 'Condensed Light' }, { id: 'b', name: 'Condensed' }, { id: 'c', name: 'Condensed Bold' }]).id, 'b');
  assert.equal(regularMaster([], [{ id: 'a', name: 'Thin' }, { id: 'b', name: 'Black' }]).id, 'a');
});

test('import refuses what is not a Glyphs file, or a format it does not know', () => {
  assert.throws(() => readGlyphs('{ a = 1; }'), /not a \.glyphs file/);
  assert.throws(() => readGlyphs('{ .formatVersion = 4; fontMaster = ({id = m;}); glyphs = (); }', { fileName: 'New.glyphs' }), /format 4.*2 and 3/);
});

test('import opens as a project; export and import again keep the outlines', async () => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  assert.equal(r.font.familyName, 'Glyphs Unit Test Sans');
  assert.equal(r.font.masters.length, 3);
  assert.ok(!r.report.problems.some((p) => /not imported from Glyphs: .*instances/.test(p.problem)), 'instances are imported');
  const e = await store.exportFile({ projectId: r.projectId, format: 'glyphs' });
  assert.equal(e.fileName, 'GlyphsUnitTestSans.glyphs');
  const again = await store.importGlyphs({ bytes: e.bytes, fileName: e.fileName });
  assert.ok(componentCount(r.font) >= 15, 'the fixture places components (Adieresis, adieresis, h, m, n in three masters)');
  assert.equal(componentCount(again.font), componentCount(r.font), 'every component comes back');
  assert.ok((new TextDecoder().decode(e.bytes).match(/\bref = /g) ?? []).length >= componentCount(r.font), 'the exported text has a ref per component');
  assert.equal(geometry(again.font), geometry(r.font));
  assert.deepEqual(again.font.masters.map((m) => [m.id, m.name, m.location, m.metrics]), r.font.masters.map((m) => [m.id, m.name, m.location, m.metrics]));
  assert.equal(defaultMasterOf(again.font).name, 'Regular');
  assert.equal(defaultMasterOf(again.font).id, defaultMasterOf(r.font).id, 'the default master survives the round trip');
  // The axis map (from the instances' weight classes) and the instances come back as they went out.
  const axesOf = (f) => f.designspace.axes.map((a) => [a.tag, a.minimum, a.default, a.maximum, axisMap(a)]);
  assert.ok(axisMap(r.font.designspace.axes[0]).length > 2, 'the fixture has a weight map');
  assert.deepEqual(axesOf(again.font), axesOf(r.font));
  const instOf = (f) => readInstances(f).instances.map((i) => [i.styleName, i.familyName, i.styleMapFamilyName, i.styleMapStyleName, i.location]);
  assert.ok(instOf(r.font).length >= 5);
  assert.deepEqual(instOf(again.font), instOf(r.font));
});

test('export of the sample font: masters, kerning sides, live treatments drawn in, and it reads back', async () => {
  const store = createProjectStore(createMemoryFS());
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  await s.tools.apply('inkTrap');
  s.tools.edit([{ op: 'setNodeType', args: { ids: ['n5'], type: 'g2' } }], { glyph: 'o' }); // super-smooth survives in the node's user data
  const saved = await store.save({ font: s.font });
  const e = await store.exportFile({ projectId: saved.projectId, format: 'glyphs' });
  assert.ok(e.notes.some((n) => /live treatments drawn in/.test(n)));
  const doc = parseOpenStep(new TextDecoder().decode(e.bytes));
  assert.equal(doc['.formatVersion'], '3');
  assert.deepEqual(doc.fontMaster.map((m) => m.name), ['Light', 'Bold']);
  const v = doc.glyphs.find((g) => g.glyphname === 'v');
  const liveNodes = s.live(s.font.glyphs.v.layers[s.font.masters[0].id], s.font.masters[0].id).layer.paths.reduce((k, p) => k + p.points.length, 0);
  assert.equal(v.layers[0].shapes.reduce((k, sh) => k + sh.nodes.length, 0), liveNodes, 'the traps are in the outline');
  const back = await store.importGlyphs({ bytes: e.bytes, fileName: e.fileName });
  assert.equal(geometry({ glyphs: { n: back.font.glyphs.n, o: back.font.glyphs.o } }), geometry({ glyphs: { n: s.font.glyphs.n, o: s.font.glyphs.o } }));
});

test('open a .glyphs file and export .glyphs through the files service', async () => {
  const { files, run, downloads, session } = setup();
  const o = await files.openGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans3.glyphs')), name: 'GlyphsUnitTestSans3.glyphs' });
  assert.equal(o.opened, 'Glyphs Unit Test Sans');
  assert.equal(session.font.familyName, 'Glyphs Unit Test Sans');
  const p = await run('export glyphs --propose');
  const a = await run(`accept ${p.proposal}`);
  assert.equal(a.exported, 'GlyphsUnitTestSans.glyphs');
  assert.equal(downloads.length, 1);
  const p2 = await run('export glyphspackage --propose');
  const a2 = await run(`accept ${p2.proposal}`);
  assert.equal(a2.exported, 'GlyphsUnitTestSans.glyphspackage.zip');
  const z = await files.openZip({ bytes: downloads[1].bytes, name: a2.exported, discard: true });
  assert.equal(z.opened, 'Glyphs Unit Test Sans');
});

// ---------------------------------------------------------------- smart components

/** A glyph as the canvas draws it in one master: own paths, then every component's (smart parts interpolated). */
const drawn = (font, name, masterId) => { const l = font.glyphs[name].layers[masterId]; return [...l.paths, ...componentPaths(l, font)]; };

/** Contours equal to glyphsLib's within 1e-6, in the same order; a closed contour may start at another node. */
function assertContours(got, want, where) {
  assert.equal(got.length, want.length, `${where}: contour count`);
  got.forEach((path, i) => {
    const w = want[i];
    const pts = path.points.map((q) => [q.x, q.y, q.kind === 'node']);
    assert.equal(pts.length, w.length, `${where} contour ${i}: point count`);
    const fits = (k) => pts.every((p, j) => { const q = w[(j + k) % w.length]; return close(p[0], q[0]) && close(p[1], q[1]) && p[2] === (q[2] !== null); });
    assert.ok([...w.keys()].some(fits), `${where} contour ${i}: ${JSON.stringify(pts.slice(0, 4))} vs ${JSON.stringify(w.slice(0, 4))}`);
  });
}

test('smart components: placements draw live, and match glyphsLib\'s drawn-out outlines (Glyphs 2 and 3)', async () => {
  for (const name of ['GlyphsUnitTestSans3.glyphs', 'GlyphsUnitTestSans.glyphs']) {
    const store = createProjectStore(createMemoryFS());
    const r = await store.importGlyphs({ bytes: await readFile(FIX(name)), fileName: name });
    const ref = await reference(name);
    const part = r.font.glyphs['_part.shoulder'];
    assert.deepEqual(part.axes, [{ name: 'crotchDepth', min: -100, max: 0 }, { name: 'shoulderWidth', min: 0, max: 100 }]);
    assert.equal(Object.keys(part.smartLayers).length, 3, 'smart layers in every master');
    let compared = 0;
    for (const m of r.font.masters) for (const g of ['h', 'm', 'n']) {
      assert.ok(r.font.glyphs[g].layers[m.id].components.length > 0, `${g} keeps its components`);
      assertContours(drawn(r.font, g, m.id), ref.masters[m.name].glyphs[g].contours, `${name} ${m.name} ${g}`);
      compared++;
    }
    assert.equal(compared, 9);
    // Negative control: drawn at the part's master shape (no interpolation), h does not match glyphsLib.
    const flat = { ...r.font, glyphs: { ...r.font.glyphs, '_part.shoulder': { ...part, axes: [] } } };
    const m0 = r.font.masters[0];
    assert.throws(() => assertContours(drawn(flat, 'h', m0.id), ref.masters[m0.name].glyphs.h.contours, 'flat'), /contour/);
  }
});

test('smart components survive save and open, .glyphs export and import, and glyphsLib reads the export', async () => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const reopened = await store.load({ projectId: r.projectId });
  const smartState = (font) => JSON.stringify(['_part.shoulder', '_part.stem', 'h', 'm', 'n'].map((n) => {
    const g = font.glyphs[n];
    return [g.axes ?? null, Object.fromEntries(font.masters.map((m) => [m.name, {
      location: g.layers[m.id].location ?? null,
      values: (g.layers[m.id].components ?? []).map((c) => c.values ?? null),
      smart: (g.smartLayers?.[m.id] ?? []).map((l) => [l.smartId, l.location, l.paths.map((p) => p.points.map((q) => [q.id, q.x, q.y]))]),
    }]))];
  }));
  assert.equal(smartState(reopened.font), smartState(r.font), 'save and open');
  const e = await store.exportFile({ projectId: r.projectId, format: 'glyphs' });
  const doc = parseOpenStep(new TextDecoder().decode(e.bytes));
  const shoulder = doc.glyphs.find((g) => g.glyphname === '_part.shoulder');
  assert.deepEqual(shoulder.partsSettings.map((a) => [a.name, a.bottomValue, a.topValue]), [['crotchDepth', '-100', '0'], ['shoulderWidth', '0', '100']]);
  assert.equal(shoulder.layers.filter((l) => l.associatedMasterId && l.partSelection).length, 6, 'two smart layers in each of three masters');
  assert.deepEqual(doc.glyphs.find((g) => g.glyphname === 'h').layers[0].shapes.map((sh) => [sh.ref, sh.piece]), [['_part.stem', { height: '100' }], ['_part.shoulder', { crotchDepth: '-80.20097' }]]);
  const again = await store.importGlyphs({ bytes: e.bytes, fileName: e.fileName });
  assert.equal(smartState(again.font).replace(/"s\d+"/g, 'S'), smartState(r.font).replace(/"s\d+"/g, 'S'), '.glyphs round trip');
  for (const m of again.font.masters) for (const g of ['h', 'm', 'n']) assertContours(drawn(again.font, g, m.id), (await reference('GlyphsUnitTestSans3.glyphs')).masters[m.name].glyphs[g].contours, `again ${m.name} ${g}`);
});

test('smart components: UFO export draws placements out, so other UFO tools draw what Stemma shows', async () => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const e = await store.exportFile({ projectId: r.projectId, format: 'ufo' });
  assert.match(e.notes.join(' '), /9 glyph layers have smart components drawn out/);
  const back = await store.importZip({ bytes: e.bytes });
  const ref = await reference('GlyphsUnitTestSans3.glyphs');
  for (const m of back.font.masters) for (const g of ['h', 'm', 'n']) {
    const layer = back.font.glyphs[g].layers[m.id];
    assert.ok(!(layer.components ?? []).some((c) => c.base.startsWith('_part.')), `${m.name} ${g}: no smart placements left`);
    assertContours(drawn(back.font, g, m.id), ref.masters[m.name].glyphs[g].contours, `ufo ${m.name} ${g}`);
  }
  // The project itself keeps its live placements.
  const kept = await store.load({ projectId: r.projectId });
  assert.ok(kept.font.glyphs.h.layers[kept.font.masters[0].id].components.some((c) => c.base === '_part.shoulder'));
});

test('smart components: an incompatible smart layer is reported on open and the placement draws the master shape', async () => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  assert.ok(!r.report.problems.some((p) => p.glyph), 'the fixture is compatible');
  const font = r.font, m = font.masters[0], part = font.glyphs['_part.shoulder'];
  const [s1, ...rest] = part.smartLayers[m.id];
  const broken = { ...s1, paths: s1.paths.map((p, i) => (i ? p : { ...p, points: p.points.slice(1) })) };
  const bad = { ...font, glyphs: { ...font.glyphs, '_part.shoulder': { ...part, smartLayers: { ...part.smartLayers, [m.id]: [broken, ...rest] } } } };
  const { smartProblems, smartBase } = await import('../src/core/smart.js');
  assert.deepEqual(smartProblems(bad).map((p) => p.glyph), ['_part.shoulder']);
  assert.match(smartProblems(bad)[0].problem, new RegExp(`not compatible.*${m.name}`));
  assert.deepEqual(smartBase(bad, '_part.shoulder', m.id, { crotchDepth: -50 }).paths, part.layers[m.id].paths);
});

test('axes and instances: the designspace glyphsLib gives, for Axis Mappings, Axis Location, weight classes and instance names (#187, #188)', async () => {
  const ref = JSON.parse(await readFile(FIX('axes-instances.glyphslib.json'), 'utf8'));
  const round = (x) => JSON.parse(JSON.stringify(x), (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v));
  let checked = 0;
  for (const [name, want] of Object.entries(ref.files)) {
    const r = name.endsWith('.glyphspackage')
      ? readGlyphsData(readPackage(await fixtureTree(name)), { fileName: name })
      : readGlyphs(await readFile(FIX(name), 'utf8'), { fileName: name });
    const text = r.tree.get(r.designspace);
    const doc = parseXML(typeof text === 'string' ? text : new TextDecoder().decode(text));
    const axesEl = firstElement(doc, 'axes');
    const axes = elements(axesEl, 'axis').map((a) => ({
      tag: a.attrs.tag, name: a.attrs.name, min: Number(a.attrs.minimum), default: Number(a.attrs.default), max: Number(a.attrs.maximum),
      map: elements(a, 'map').map((m) => [Number(m.attrs.input), Number(m.attrs.output)]),
    }));
    assert.deepEqual(round(axes), round(want.axes), `${name} axes`);
    const instEl = firstElement(doc, 'instances');
    const instances = (instEl ? elements(instEl, 'instance') : []).map((i) => ({
      familyName: i.attrs.familyname, styleName: i.attrs.stylename, postscriptFontName: i.attrs.postscriptfontname ?? null,
      styleMapFamilyName: i.attrs.stylemapfamilyname ?? null, styleMapStyleName: i.attrs.stylemapstylename ?? null,
      location: Object.fromEntries(elements(firstElement(i, 'location'), 'dimension').map((d) => [d.attrs.name, Number(d.attrs.xvalue)])),
    }));
    assert.deepEqual(round(instances), round(want.instances), `${name} instances`);
    checked += instances.length;
  }
  assert.ok(checked >= 40, `${checked} instances checked`);
});

test('glyphs 2 axes: a weight axis at 400 is dropped unless an instance moves it, as glyphsLib does (Fuggles, DotGothic16)', () => {
  const g2 = (inst) => `{ familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; weightValue = 400; widthValue = 5; }); glyphs = (); instances = ({ name = Regular; ${inst} }); }`;
  const tags = (inst) => { const r = readGlyphs(g2(inst), { fileName: 'T.glyphs' }); return [...r.tree.get(r.designspace).matchAll(/<axis tag="(\w+)"/g)].map((m) => m[1]); };
  // Width 5 sits off its default user location (100), so it stays; Weight 400 is that location, so it goes.
  assert.deepEqual(tags('interpolationWeight = 400; interpolationWidth = 5;'), ['wdth']);
  // An instance with no interpolationWeight sits at design 100 with weight class 400: a map the master cannot give, so Weight stays.
  assert.deepEqual(tags('interpolationWidth = 5;'), ['wght', 'wdth']);
});

test('a Glyphs number that cannot be read is said by glyph and place, and the font opens without it (#737)', async () => {
  const source = await readFile(FIX('GlyphsUnitTestSans3.glyphs'), 'utf8');
  const open = async (/** @type {(t: string) => string} */ change) => {
    const changed = change(source);
    assert.notEqual(changed, source);
    const r = await createProjectStore(createMemoryFS()).importGlyphs({ bytes: new TextEncoder().encode(changed), fileName: 'Test.glyphs' });
    assert.ok(!JSON.stringify(r.font, (_k, v) => (typeof v === 'number' && !Number.isFinite(v) ? 'NOT FINITE' : v)).includes('NOT FINITE'));
    return problemLines(r.report.problems, 50).join('\n'); // as the stemma binary prints them
  };
  assert.match(await open((t) => t.replace('\n(555,700,l)', '\n(1e999,700,l)')), /^A in \S.* had a number that cannot be read: the x of point n\d+ was Infinity and is now 0\. Set it again in A$/m);
  assert.match(await open((t) => t.replace(/(glyphname = A;[\s\S]*?\nwidth = )\d+;/, '$11e999;')), /^A in \S.*: the width was Infinity and is now 0/m);
  assert.match(await open((t) => t.replace(/(kerningLTR = \{[\s\S]*?= )-?\d+;/, '$11e999;')), /^Test\.glyphs Light: the kerning of the group A and the group J was Infinity, which is not a number a font can hold, so it was left out\. Set it again$/m);
  assert.match(await open((t) => t.replace(/(metricValues = \(\n\{\n(?:over = -?\d+;\n)?pos = )-?\d+;/, '$11e999;')), /^Test\.glyphs Light: the ascender was Infinity, which is not a number a font can hold, so it was left out\. Set it again$/m);
  assert.match(await open((t) => t.replace(/(topValue = )-?\d+;/, '$11e999;')), /^Test\.glyphs \S+: its smart component axes was Infinity.* left out\. Set it again$/m);
});

test('export glyphs before a save leaves out what the open left out (#872)', async () => {
  const { files, run, rootFS, downloads } = setup();
  await run('save');
  const id = /** @type {string} */ (files.projectId);
  const info = (await rootFS.list()).find((/** @type {string} */ p) => p.includes(id) && p.endsWith('Light.ufo/fontinfo.plist')) ?? '';
  for (const [name, body] of [['kerning', '<key>n</key><dict><key>o</key><real>1OO</real><key>v</key><integer>-10</integer></dict>'], ['groups', '<key>public.kern1.x</key><array><integer>1OO</integer></array>']]) {
    await rootFS.write(info.replace('fontinfo', name), `<plist version="1.0"><dict>${body}</dict></plist>`);
  }
  await run('new Other --discard');
  assert.equal((await run(`open ${id} --discard`)).problems.length, 2);
  await run('export glyphs');
  const doc = parseOpenStep(new TextDecoder().decode(downloads[0].bytes));
  assert.deepEqual(Object.values(doc.kerningLTR), [{ n: { v: '-10' } }]);
});

test('a Glyphs code point that is no number is left out and said with its text, in both formats (#872)', async () => {
  const open = async (/** @type {string} */ version, /** @type {string} */ unicode) => {
    const source = `{ ${version} familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; }); glyphs = ({ glyphname = A; unicode = ${unicode}; layers = ({ layerId = m1; width = 500; }); }); }`;
    const store = createProjectStore(createMemoryFS());
    const { font, report, projectId } = await store.importGlyphs({ bytes: new TextEncoder().encode(source), fileName: 'T.glyphs' });
    const said = report.problems.filter((/** @type {any} */ p) => /code point/.test(p.problem));
    assert.ok(said.every((/** @type {any} */ p) => p.altered));
    assert.deepEqual((await store.load({ projectId })).font.glyphs.A.unicodes, font.glyphs.A.unicodes, 'as the project holds it');
    return [font.glyphs.A.unicodes, said.map((/** @type {any} */ p) => p.problem.replace(/, which.*/, ''))];
  };
  const three = '.formatVersion = 3;';
  assert.deepEqual(await open('', '"0041,00G1,4l,110000,00e9"'), [[0x41, 0xe9], ['A: a code point was 00G1', 'A: a code point was 4l', 'A: a code point was 110000']]);
  assert.deepEqual(await open('', '0041'), [[0x41], []]);
  assert.deepEqual(await open(three, '(65,"6S",1114112,233)'), [[65, 233], ['A: a code point was 6S', 'A: a code point was 1114112']]);
  assert.deepEqual(await open(three, '65'), [[65], []]);
});

test('a Glyphs mark\'s width and a component\'s offset and scale that cannot be read are said, not taken for the default (#737)', async () => {
  const source = `{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; fontMaster = ({ id = m1; name = Regular; });
glyphs = ({ glyphname = A; unicode = 65; layers = ({ layerId = m1; width = 500; shapes = ({ ref = acutecomb; pos = (abc,10); scale = (def,1); }); }); },
{ glyphname = acutecomb; unicode = 769; layers = ({ layerId = m1; width = 1e999; }); }); }`;
  const r = await createProjectStore(createMemoryFS()).importGlyphs({ bytes: new TextEncoder().encode(source), fileName: 'T.glyphs' });
  const said = problemLines(r.report.problems, 50).join('\n');
  assert.match(said, /^A in Regular had numbers that cannot be read: the xScale of component acutecomb was NaN and is now 1; .*the xOffset of component acutecomb was NaN and is now 0/m);
  assert.match(said, /^acutecomb in Regular had a number that cannot be read: the width was Infinity and is now 0/m);
  assert.deepEqual(r.font.glyphs.A.layers.m1.components[0].transform, [1, 0, 0, 1, 0, 10]);
});
