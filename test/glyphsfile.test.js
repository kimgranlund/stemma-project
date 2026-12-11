// .glyphs import and export, checked against glyphsLib 6.17.2's reading of the same file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { parse, write } from '../src/store/glyphs/openstep.js';
import { glyphsToUFO } from '../src/store/glyphs/toUFO.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { parsePlist } from '../src/store/plist.js';
import { parseXML, elements, firstElement } from '../src/store/xml.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { setup } from './support/files.js';

const FIX = (name) => fileURLToPath(new URL(`./fixtures/glyphs/${name}`, import.meta.url));
const geometry = (font) => JSON.stringify(Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, { u: g.unicodes, layers: Object.values(g.layers).map((l) => ({ w: l.width, paths: l.paths.map((p) => ({ closed: p.closed, pts: p.points.map((q) => [q.x, q.y, q.kind, q.nodeType ?? null]) })) })) }])));

test('openstep: strings stay strings, escapes, data, nesting; write reads back', () => {
  const v = parse('{\n.formatVersion = 3;\nname = "a \\"b\\" \\\\ \\012c";\nlist = (1,(2,-3.5,l),"",x.sc);\nd = <4142>;\n"@MMK_L_A" = {B = -30;};\n}');
  assert.equal(v['.formatVersion'], '3');
  assert.equal(v.name, 'a "b" \\ \nc');
  assert.deepEqual(v.list, ['1', ['2', '-3.5', 'l'], '', 'x.sc']);
  assert.deepEqual([...v.d.data], [65, 66]);
  assert.deepEqual(v['@MMK_L_A'], { B: '-30' });
  const back = parse(write({ a: 'x y', b: '1', c: 1, n: [[1, 2, 'l']], e: '', q: 'say "hi"\n' }));
  assert.deepEqual(back, { a: 'x y', b: '1', c: '1', n: [['1', '2', 'l']], e: '', q: 'say "hi"\n' });
  assert.throws(() => parse('{ a = 1 '), /line 1/);
});

test('import: a Glyphs 3 file gives the UFOs glyphsLib gives', async () => {
  const ref = JSON.parse(await readFile(FIX('glyphslib-ufos.json'), 'utf8'));
  const { tree, report } = glyphsToUFO(await readFile(FIX('GlyphsUnitTestSans3.glyphs'), 'utf8'), { fileName: 'GlyphsUnitTestSans3.glyphs' });
  // Smart components are not imported as such (reported); glyphsLib draws them out. Those glyphs are left out of the comparison.
  assert.ok(report.notImported['smart component settings'] > 0);
  const smart = new Set(['h', 'm', 'n']);
  const dirs = [...new Set([...tree.keys()].filter((p) => p.includes('.ufo/')).map((p) => p.split('/')[0]))];
  assert.equal(dirs.length, 3);
  let compared = 0;
  for (const d of dirs) {
    const info = parsePlist(tree.get(`${d}/fontinfo.plist`));
    const r = ref.masters[info.styleName];
    for (const k of ['familyName', 'unitsPerEm', 'ascender', 'descender', 'xHeight', 'capHeight']) assert.equal(info[k], r.info[k], `${d} ${k}`);
    const lib = parsePlist(tree.get(`${d}/lib.plist`));
    assert.deepEqual(lib['public.glyphOrder'], r.order);
    assert.deepEqual(lib['public.skipExportGlyphs'], r.skipExport);
    const kern = parsePlist(tree.get(`${d}/kerning.plist`));
    const flat = {};
    for (const [a, row] of Object.entries(kern)) for (const [b, v] of Object.entries(row)) flat[`${a}|${b}`] = v;
    assert.deepEqual(Object.entries(flat).sort(), Object.entries(r.kerning).sort(), `${d} kerning`);
    assert.deepEqual(Object.entries(parsePlist(tree.get(`${d}/groups.plist`))).sort(), Object.entries(r.groups).sort(), `${d} groups`);
    const contents = parsePlist(tree.get(`${d}/glyphs/contents.plist`));
    for (const [name, want] of Object.entries(r.glyphs)) {
      if (smart.has(name)) continue;
      const g = parseXML(tree.get(`${d}/glyphs/${contents[name]}`));
      const outline = firstElement(g, 'outline');
      const got = {
        width: Number(firstElement(g, 'advance').attrs.width),
        unicodes: elements(g, 'unicode').map((e) => parseInt(e.attrs.hex, 16)),
        contours: outline ? elements(outline, 'contour').map((c) => elements(c, 'point').map((p) => [Number(p.attrs.x), Number(p.attrs.y), p.attrs.type ?? null, p.attrs.smooth === 'yes'])) : [],
        components: outline ? elements(outline, 'component').map((c) => [c.attrs.base, ['xScale', 'xyScale', 'yxScale', 'yScale', 'xOffset', 'yOffset'].map((k, i) => Number(c.attrs[k] ?? (i === 0 || i === 3 ? 1 : 0)))]) : [],
        anchors: elements(g, 'anchor').map((a) => [a.attrs.name, Number(a.attrs.x), Number(a.attrs.y)]).sort(),
      };
      assert.deepEqual(got, want, `${d} ${name}`);
      compared++;
    }
  }
  assert.equal(compared, 24);
});

test('import refuses Glyphs 2 and says what to do', () => {
  assert.throws(() => glyphsToUFO('{ familyName = X; fontMaster = ({id = m1;}); glyphs = (); }', { fileName: 'Old.glyphs' }), /Glyphs 2 file.*Glyphs 3/);
  assert.throws(() => glyphsToUFO('{ a = 1; }'), /not a \.glyphs file/);
});

test('import opens as a project; export and import again keep the outlines', async () => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX('GlyphsUnitTestSans3.glyphs')), fileName: 'GlyphsUnitTestSans3.glyphs' });
  assert.equal(r.font.familyName, 'Glyphs Unit Test Sans');
  assert.equal(r.font.masters.length, 3);
  assert.ok(r.report.problems.some((p) => /not imported from Glyphs: .*instances/.test(p.problem)));
  const e = await store.exportFile({ projectId: r.projectId, format: 'glyphs' });
  assert.equal(e.fileName, 'GlyphsUnitTestSans.glyphs');
  const again = await store.importGlyphs({ bytes: e.bytes, fileName: e.fileName });
  assert.equal(geometry(again.font), geometry(r.font));
  assert.deepEqual(again.font.masters.map((m) => [m.id, m.name, m.location, m.metrics]), r.font.masters.map((m) => [m.id, m.name, m.location, m.metrics]));
});

test('export of the sample font: masters, kerning sides, live treatments drawn in, and it reads back', async () => {
  const store = createProjectStore(createMemoryFS());
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  await s.tools.apply('inkTrap');
  s.tools.edit([{ op: 'setNodeType', args: { ids: ['n5'], type: 'g2' } }], { glyph: 'o' }); // super-smooth survives in the node's user data
  const saved = await store.save({ font: s.font });
  const e = await store.exportFile({ projectId: saved.projectId, format: 'glyphs' });
  assert.ok(e.notes.some((n) => /live treatments drawn in/.test(n)));
  const doc = parse(new TextDecoder().decode(e.bytes));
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
  const p = await run('export glyphs');
  const a = await run(`accept ${p.proposal}`);
  assert.equal(a.exported, 'GlyphsUnitTestSans.glyphs');
  assert.equal(downloads.length, 1);
});
