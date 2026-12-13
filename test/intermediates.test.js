// Intermediate layers (Glyphs brace layers, designspace sparse layer sources), issue #234:
// the model and store round trip, blending through them, static instances, deleting their master.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLayer } from '../src/core/model.js';
import { glyphAt, glyphSources } from '../src/core/interpolate.js';
import { readSources, writeSources, designAxes } from '../src/store/ufo.js';
import { resolveExportTarget } from '../src/export/sources.js';
import { createSession } from '../src/agent/session.js';

const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
const rect = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });

/** Light at wght 300 (default), Bold at 700; s has an intermediate at 500 that is narrower than the midpoint; o has none. */
function braceFont() {
  const s = (m, w, stem) => makeLayer('s', m, w, [rect(50, 0, stem, 500)]);
  const o = (m, w) => makeLayer('o', m, w, [rect(40, 0, w - 80, 500)]);
  return {
    familyName: 'Brace', unitsPerEm: 1000, rev: 0, defaultMaster: 'Light',
    masters: [
      { id: 'Light', name: 'Light', location: { wght: 300 }, metrics: { ...metrics } },
      { id: 'Bold', name: 'Bold', location: { wght: 700 }, metrics: { ...metrics } },
    ],
    designspace: {
      axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [],
      intermediates: [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }],
    },
    glyphs: {
      s: { name: 's', unicodes: [0x73], layers: { Light: s('Light', 400, 60), Bold: s('Bold', 600, 160) }, intermediates: { i1: s('Light', 450, 90) } },
      o: { name: 'o', unicodes: [0x6f], layers: { Light: o('Light', 500), Bold: o('Bold', 700) } },
    },
  };
}

const xs = (layer) => layer.paths[0].points.map((p) => Math.round(p.x * 1000) / 1000);

test('intermediates: a glyph blends through its intermediate layer; other glyphs keep the masters alone', () => {
  const font = braceFont();
  const axes = designAxes(font);
  const at500 = glyphAt(font, 's', { wght: 500 }, { axes });
  assert.equal(at500.layer.width, 450, 'at the intermediate the glyph is its drawing there');
  assert.deepEqual(xs(at500.layer), [50, 140, 140, 50]);
  assert.deepEqual(at500.weights, { '{500}': 1 });
  const at400 = glyphAt(font, 's', { wght: 400 }, { axes });
  assert.equal(at400.layer.width, 425, 'halfway between Light and the intermediate, not a quarter of the way to Bold (450)');
  assert.deepEqual(at400.sources.map((s) => s.label).sort(), ['Light', '{500}']);
  assert.equal(glyphAt(font, 'o', { wght: 500 }, { axes }).layer.width, 600, 'a glyph with no intermediate layer interpolates as before');
  assert.deepEqual(glyphSources(font, font.glyphs.s).map((s) => s.label), ['Light', 'Bold', '{500}']);
});

test('intermediates: a static instance at or near the intermediate draws through it', () => {
  const font = braceFont();
  const r = resolveExportTarget(font, { kind: 'instance', location: { wght: 500 } });
  assert.equal(r.layers.s.width, 450);
  assert.equal(r.layers.o.width, 600);
  assert.equal(r.problems.length, 0);
});

test('intermediates: written as glyphsLib writes a brace layer, a UFO layer and a sparse <source layer>, and read back', () => {
  const { files, designspace } = writeSources(braceFont(), 'sources');
  const ds = files.get(designspace);
  assert.match(ds, /<source filename="Brace-Light\.ufo" layer="\{500\}">\s*<location>\s*<dimension name="Weight" xvalue="500"\/>/);
  assert.doesNotMatch(ds, /intermediateIds/, 'ids a reader would assign are not written');
  const layers = files.get('sources/Brace-Light.ufo/layercontents.plist');
  assert.match(layers, /<string>\{500\}<\/string>\s*<string>glyphs\.[^<]+<\/string>/);
  const back = readSources(files, designspace).font;
  assert.deepEqual(back.designspace.intermediates.map(({ id, name, master, location }) => ({ id, name, master, location })), [{ id: 'i1', name: '{500}', master: 'Light', location: { wght: 500 } }]);
  assert.equal(back.glyphs.s.intermediates.i1.width, 450);
  assert.equal(back.glyphs.s.intermediates.i1.masterId, 'Light');
  assert.equal(back.glyphs.o.intermediates, undefined);
  assert.equal(back.masters[0].ufo.layers.length, 0, 'the intermediate is not also kept as a plain UFO layer');
  assert.equal(back.designspace.extraSources.length, 0);
  // Written and read again, nothing changes (the first read adds the guessed category to each glif).
  const again = writeSources(back, 'sources').files;
  const third = writeSources(readSources(again, designspace).font, 'sources').files;
  assert.deepEqual([...third.keys()].sort(), [...again.keys()].sort());
  for (const [p, t] of again) assert.equal(third.get(p), t, p);
});

test('intermediates: a sparse layer source in a UFO that is not a master is kept as written', () => {
  const { files, designspace } = writeSources(braceFont(), 'sources');
  const ds = files.get(designspace).replace('filename="Brace-Light.ufo" layer="{500}"', 'filename="Other.ufo" layer="{500}"');
  files.set(designspace, ds);
  const back = readSources(files, designspace).font;
  assert.equal(back.designspace.intermediates, undefined);
  assert.equal(back.designspace.extraSources.length, 1);
  assert.match(back.designspace.extraSources[0], /Other\.ufo/);
});

test('intermediates: deleting a master deletes its intermediates, and undo brings them back', () => {
  const font = braceFont();
  font.designspace.intermediates[0].master = 'Bold';
  font.glyphs.s.intermediates.i1.masterId = 'Bold';
  const s = createSession({ font });
  const r = s.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }], { why: 'Drop Bold' });
  assert.equal(r.applied, true);
  assert.deepEqual(s.font.designspace.intermediates, []);
  assert.equal(s.font.glyphs.s.intermediates, undefined);
  s.tools.history('undo');
  assert.equal(s.font.designspace.intermediates.length, 1);
  assert.equal(s.font.glyphs.s.intermediates.i1.width, 450);
});

test('intermediates: .glyphs brace layers come in as intermediates and go back out as brace layers', async () => {
  const { readFile } = await import('node:fs/promises');
  const { readGlyphs } = await import('../src/store/glyphsApp/readGlyphs.js');
  const { writeGlyphs } = await import('../src/store/glyphsApp/writeGlyphs.js');
  const text = await readFile(new URL('./fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url), 'utf8');
  const r = readGlyphs(text, { fileName: 'GlyphsUnitTestSans3.glyphs' });
  assert.equal(r.report.notImported['brace layers'], undefined, 'brace layers are no longer listed as not imported');
  const font = readSources(r.tree, r.designspace).font;
  const pick = (f) => f.designspace.intermediates.map(({ name, location }) => ({ name, master: f.masters.find((m) => m.id === f.designspace.intermediates[0].master).name, location }));
  assert.deepEqual(pick(font), [{ name: '{155}', master: 'Regular', location: { wght: 155 } }]);
  assert.deepEqual(Object.values(font.glyphs).filter((g) => g.intermediates).map((g) => g.name), ['a']);
  const out = writeGlyphs(font, r.tree, '');
  assert.match(out.text, /associatedMasterId = [^;]+;\nattr = \{\ncoordinates = \(155\);\n\};\nname = "\{155\}";/);
  const back = readGlyphs(out.text, { fileName: 'again.glyphs' });
  const again = readSources(back.tree, back.designspace).font;
  assert.deepEqual(pick(again), pick(font));
  const w = (f) => f.glyphs.a.intermediates[f.designspace.intermediates[0].id];
  assert.equal(w(again).width, w(font).width);
  assert.deepEqual(w(again).paths.map((p) => p.points.map((q) => [q.x, q.y])), w(font).paths.map((p) => p.points.map((q) => [q.x, q.y])));
});

test('intermediates: the variable font varies a glyph through its intermediate, and a glyph drawn out of it too, as fontmake does', async () => {
  const hb = await import('harfbuzzjs');
  const { compileVariable } = await import('../src/export/variable.js');
  const font = braceFont();
  // so: a contour of its own plus s as a component, so it is drawn out (decomposed) and its s part follows s's intermediate.
  const so = (m) => ({ ...makeLayer('so', m, 700, [rect(500, 0, 50, 500)]), components: [{ id: 'c1', base: 's', transform: [1, 0, 0, 1, 0, 0] }] });
  font.glyphs.so = { name: 'so', unicodes: [0x24], layers: { Light: so('Light'), Bold: so('Bold') } };
  const v = await compileVariable(font, {});
  assert.ok([...v.notes].some((n) => /1 intermediate layer \(\{500\}\) vary 1 glyphs/.test(n)), [...v.notes].join('\n'));
  const face = new hb.Face(new hb.Blob(v.font.bytes));
  const at = (wght) => {
    const f = new hb.Font(face);
    f.setVariations([new hb.Variation('wght', wght)]);
    const s = f.glyphFromName('s'), so2 = f.glyphFromName('so');
    return { s: f.glyphHAdvance(s), sBox: f.glyphExtents(s).width, so: f.glyphToPath(so2) };
  };
  assert.deepEqual([300, 400, 500, 700].map((w) => at(w).s), [400, 425, 450, 600], 's advances through {500}: halfway between Light and it at 400');
  assert.deepEqual([300, 400, 500, 700].map((w) => at(w).sBox), [60, 75, 90, 160], 's stem width');
  // so's drawn-out s stem is 90 wide at 500 (its right edge at x 140), as s is there, not the masters' midpoint (x 160).
  const xs = (path) => [...path.matchAll(/[ML](-?[\d.]+),/g)].map((m) => Number(m[1]));
  assert.ok(xs(at(500).so).includes(140), at(500).so);
  assert.ok(!xs(at(500).so).includes(160), at(500).so);
  assert.ok(xs(at(400).so).includes(125), at(400).so);
});

test('intermediates: addIntermediate draws the glyph as it blends there, and its points are edited by address', () => {
  const s = createSession({ font: braceFont() });
  const r = s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'o', master: 'Light', location: { wght: 400 } } }], { why: 'Brace o' });
  assert.equal(r.applied, true, JSON.stringify(r));
  const im = s.font.designspace.intermediates.find((x) => x.name === '{400}');
  assert.deepEqual({ id: im.id, master: im.master, location: im.location }, { id: 'i2', master: 'Light', location: { wght: 400 } });
  const o = s.font.glyphs.o.intermediates.i2;
  assert.equal(o.width, 550, 'o blends halfway from Light (500) to its midpoint at 500 (600)');
  assert.deepEqual(xs(o), [40, 510, 510, 40]);
  assert.deepEqual(o.paths[0].points.map((p) => p.id), s.font.glyphs.o.layers.Light.paths[0].points.map((p) => p.id), 'the master\'s point ids');
  // s at 500 joins the existing {500} rather than making a second one; s already has one there.
  assert.throws(() => s.tools.edit([{ op: 'addIntermediate', args: { glyph: 's', master: 'Light', location: { wght: 500 } } }], { why: 'again' }), /already has the intermediate layer \{500\} \(i1\) there/);
  // o's right side at {400} moves 20 by address; the masters stay.
  const p = o.paths[0];
  const right = p.points.filter((q) => q.x === 510).map((q) => `o/Light~i2/${p.id}/${q.id}`);
  assert.equal(s.tools.edit([{ op: 'moveNodes', args: { ids: right, dx: 20, dy: 0 } }], { why: 'widen o at 400' }).applied, true);
  assert.deepEqual(xs(s.font.glyphs.o.intermediates.i2), [40, 530, 530, 40]);
  assert.deepEqual(xs(s.font.glyphs.o.layers.Light), [40, 460, 460, 40]);
  // Static instance at 400 draws o's intermediate.
  assert.equal(resolveExportTarget(s.font, { kind: 'instance', location: { wght: 400 } }).layers.o.paths[0].points[1].x, 530);
});

test('intermediates: a structural edit runs in the intermediate layers too, so they stay compatible', () => {
  const s = createSession({ font: braceFont() });
  const p = s.font.glyphs.s.layers.Light.paths[0];
  const seg = 's' + p.points[1].id.slice(1);
  const r = s.tools.edit([{ op: 'insertNode', args: { segment: seg, at: { t: 0.5 } } }], { why: 'Add a node', glyph: 's' });
  assert.equal(r.applied, true, JSON.stringify(r));
  const counts = (l) => l.paths[0].points.length;
  assert.equal(counts(s.font.glyphs.s.intermediates.i1), counts(s.font.glyphs.s.layers.Light));
  assert.equal(counts(s.font.glyphs.s.intermediates.i1), counts(s.font.glyphs.s.layers.Bold));
  assert.equal(counts(s.font.glyphs.s.intermediates.i1), 5);
});

test('intermediates: setIntermediate moves one in every glyph and renames a brace name with it; deleteIntermediate takes it out and undo brings it back', () => {
  const s = createSession({ font: braceFont() });
  assert.equal(s.tools.edit([{ op: 'setIntermediate', args: { id: 'i1', location: { wght: 450 } } }], { why: 'Move' }).applied, true);
  assert.deepEqual(s.font.designspace.intermediates.map(({ id, name, location }) => ({ id, name, location })), [{ id: 'i1', name: '{450}', location: { wght: 450 } }]);
  assert.throws(() => s.tools.edit([{ op: 'setIntermediate', args: { id: 'i1', location: { wght: 700 } } }], { why: 'Onto Bold' }), /where the master Bold sits/);
  assert.equal(s.tools.edit([{ op: 'deleteIntermediate', args: { id: '{450}' } }], { why: 'Drop it' }).applied, true);
  assert.deepEqual(s.font.designspace.intermediates, []);
  assert.equal(s.font.glyphs.s.intermediates, undefined);
  assert.equal(glyphAt(s.font, 's', { wght: 500 }, { axes: designAxes(s.font) }).layer.width, 500, 's blends between its masters again');
  s.tools.history('undo');
  assert.equal(s.font.glyphs.s.intermediates.i1.width, 450);
  assert.equal(s.font.designspace.intermediates[0].name, '{450}');
});
