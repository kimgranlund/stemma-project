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
