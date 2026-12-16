// Opening a compiled font (docs/design/opening-compiled-fonts.md, slice 1: a static CFF .otf).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileFonts } from '../src/export/compile.js';
import { readOpenTypeFont, charstringContours } from '../src/export/readFont.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { setup } from './support/files.js';

/** Every point of every path of a layer, in path order, as "x,y" (on-curve and off-curve alike). */
const points = (layer) => layer.paths.map((p) => p.points.map((n) => `${n.x},${n.y}`).sort().join(' ')).sort();

test('an exported .otf reads back with its names, code points, widths, metrics and outlines', async () => {
  const font = createSampleFont();
  const built = await compileFonts(font, { format: 'otf' });
  const light = built.fonts.find((f) => f.fileName.endsWith('-Light.otf'));
  const r = readOpenTypeFont(light.bytes);
  assert.equal(r.familyName, 'Stemma Test');
  assert.equal(r.styleName, 'Light');
  assert.equal(r.unitsPerEm, font.unitsPerEm);
  assert.equal(r.report.names, 'kept');
  const m = font.masters.find((x) => x.name === 'Light');
  assert.equal(r.metrics.xHeight, m.metrics.xHeight);
  assert.equal(r.metrics.capHeight, m.metrics.capHeight);
  const n = r.glyphs.find((g) => g.name === 'n');
  assert.deepEqual(n.unicodes, [0x6e]);
  assert.equal(n.width, font.glyphs.n.layers[m.id].width);
  assert.equal(n.contours.length, 1);
  assert.equal(r.glyphs[0].name, '.notdef', 'glyph order is kept');
});

test('a charstring with subroutines, a hint mask, flex and a width reads to the same contour as the plain one', () => {
  // Plain: width 500, rmoveto 100 0, rlineto 0 100, rrcurveto 50 0 50 50 0 50, endchar.
  const n = (v) => v + 139;
  const plain = Uint8Array.of(248, 136, n(100), n(0), 21, n(0), n(100), 5, n(50), n(0), n(50), n(50), n(0), n(50), 8, 14);
  // The same with a stem hint and a hint mask, the curve in a local subroutine (index 0, bias 107),
  // the line in a global one, and the width carried by hstemhm.
  const local = [Uint8Array.of(n(50), n(0), n(50), n(50), n(0), n(50), 8, 11)];
  const global = [Uint8Array.of(n(0), n(100), 5, 11)];
  const fancy = Uint8Array.of(248, 136, n(10), n(20), 18, 19, 0x80, n(100), n(0), 21, n(-107), 29, n(-107), 10, 14);
  const a = charstringContours(plain, [], []), b = charstringContours(fancy, global, local);
  assert.deepEqual(b, a);
  assert.deepEqual(a, [[{ x: 100, y: 0, type: 'line' }, { x: 100, y: 100, type: 'line' }, { x: 150, y: 100 }, { x: 200, y: 150 }, { x: 200, y: 200, type: 'curve' }]]);
  // flex (12 35) draws its two curves.
  const flex = Uint8Array.of(n(0), n(0), 21, n(10), n(0), n(10), n(10), n(0), n(10), n(10), n(0), n(10), n(-10), n(0), n(-10), n(50), 12, 35, 14);
  assert.equal(charstringContours(flex, [], [])[0].filter((p) => p.type === 'curve').length, 2);
});

test('open a font file: a new project with the glyphs, and what was not read in the report', async () => {
  const built = await compileFonts(createSampleFont(), { format: 'otf' });
  const bold = built.fonts.find((f) => f.fileName.endsWith('-Bold.otf'));
  const { session, files } = setup();
  const o = await files.openFont({ bytes: bold.bytes, name: 'StemmaTest-Bold.otf', discard: true });
  assert.equal(session.font.familyName, 'Stemma Test');
  assert.equal(session.font.masters.length, 1);
  assert.equal(session.font.masters[0].name, 'Bold');
  const source = createSampleFont();
  const sourceLayer = source.glyphs.o.layers[source.masters.find((m) => m.name === 'Bold').id];
  const opened = session.font.glyphs.o.layers[session.font.masters[0].id];
  assert.equal(opened.width, sourceLayer.width);
  assert.equal(opened.paths.length, sourceLayer.paths.length);
  for (const g of ['n', 'o', 'v']) {
    const want = source.glyphs[g].layers[source.masters.find((m) => m.name === 'Bold').id];
    assert.deepEqual(points(session.font.glyphs[g].layers[session.font.masters[0].id]), points(want), `${g}: every point comes back where it was`);
  }
  assert.ok(opened.paths.every((p) => p.points.every((nd) => typeof nd.id === 'string')), 'every point has a stable id');
  assert.ok(o.problems.some((p) => /hints are not kept/.test(p.problem)), 'the report says hints were dropped');
});

test('a TrueType font is refused with what Stemma opens so far', async () => {
  const built = await compileFonts(createSampleFont(), { format: 'ttf' });
  assert.throws(() => readOpenTypeFont(built.fonts[0].bytes), /TrueType outlines.*\.otf/);
});
