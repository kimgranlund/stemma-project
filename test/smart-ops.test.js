// Editing live smart components: axes, smart layers, placement values and smart-layer addressing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createProjectStore } from '../src/store/store.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createSession } from '../src/agent/session.js';
import { componentPaths, masterById } from '../src/core/model.js';
import { smartProblems } from '../src/core/smart.js';

const FIX = fileURLToPath(new URL('fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url));

async function session(glyph = 'h') {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX), fileName: 'GlyphsUnitTestSans3.glyphs' });
  return createSession({ font: r.font, glyph });
}

const drawn = (font, name, masterId) => { const l = font.glyphs[name].layers[masterId]; return [...l.paths, ...componentPaths(l, font)]; };
const top = (paths) => Math.max(...paths.flatMap((p) => p.points.map((q) => q.y)));
const stemOf = (font, m) => font.glyphs.h.layers[m].components.find((c) => c.base === '_part.stem');

test('setComponentValues reshapes one placement in one master, and undo puts it back', async () => {
  const s = await session();
  const [light, regular] = s.font.masters.map((m) => m.id);
  const c = stemOf(s.font, light);
  const stemTop = (font, m) => top(componentPaths({ ...font.glyphs.h.layers[m], components: [stemOf(font, m)] }, font));
  const before = { light: stemTop(s.font, light), regular: stemTop(s.font, regular) };
  // _part.stem's height runs 0..100; the h's stem sits at 100. At 50 the stem is half way between the two shapes.
  const r = s.tools.edit([{ op: 'setComponentValues', args: { id: c.id, values: { height: 50 } } }], { glyph: 'h', why: 'shorten the stem' });
  assert.equal(r.applied, true);
  assert.deepEqual(stemOf(s.font, light).values, { height: 50 });
  assert.ok(stemTop(s.font, light) < before.light, 'the stem got shorter in Light');
  assert.equal(stemTop(s.font, regular), before.regular, 'Regular is untouched');
  s.tools.history('undo');
  assert.equal(stemTop(s.font, light), before.light);
  assert.throws(() => s.tools.edit([{ op: 'setComponentValues', args: { id: c.id, values: { width: 1 } } }], { glyph: 'h' }), /no axis width/);
});

test('setComponentValues in all masters; a value outside the range warns and extrapolates', async () => {
  const s = await session();
  const c = stemOf(s.font, s.font.masters[0].id);
  const r = s.tools.edit([{ op: 'setComponentValues', args: { id: c.id, values: { height: 120 } } }], { glyph: 'h', allMasters: true });
  for (const m of s.font.masters) assert.deepEqual(stemOf(s.font, m.id).values, { height: 120 });
  assert.match(r.warnings.join(' '), /outsideAxis/);
});

test('addGlyphAxis and addSmartLayer make a new part smart; editing the smart layer by address reshapes placements', async () => {
  const s = await session('A');
  const m = s.font.masters[0];
  s.tools.edit([{ op: 'addGlyphAxis', args: { glyph: 'A', name: 'Tall', min: 0, max: 100 } }], { why: 'axis' });
  // The master layer sits at max (100); a smart layer at 0 starts as a copy, so nothing changes yet.
  const r = s.tools.edit([{ op: 'addSmartLayer', args: { glyph: 'A', location: { Tall: 0 } } }], { why: 'layer' });
  assert.equal(r.applied, true);
  const A = s.font.glyphs.A;
  assert.deepEqual(A.axes, [{ name: 'Tall', min: 0, max: 100 }]);
  assert.equal(Object.keys(A.smartLayers).length, s.font.masters.length);
  const sl = A.smartLayers[m.id][0];
  assert.equal(sl.smartId, 's1');
  assert.deepEqual(sl.location, { Tall: 0 });
  // Move every node of the smart layer in Light down 100 by address: A~s1.
  const ids = sl.paths.flatMap((p) => p.points.filter((q) => q.kind === 'node').map((q) => `A/${m.name}~s1/${p.id}/${q.id}`));
  s.tools.edit([{ op: 'moveNodes', args: { ids, dx: 0, dy: -100 } }], { why: 'squash' });
  assert.equal(top(s.font.glyphs.A.smartLayers[m.id][0].paths), top(A.layers[m.id].paths) - 100);
  assert.equal(top(s.font.glyphs.A.layers[m.id].paths), top(A.layers[m.id].paths), 'the master layer did not move');
  // A placement of A at Tall = 50 draws half way.
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'Asmall' } }, { op: 'addComponent', args: { base: 'A' } }], { why: 'place' });
  const comp = s.font.glyphs.Asmall.layers[m.id].components[0];
  assert.equal(top(drawn(s.font, 'Asmall', m.id)), top(A.layers[m.id].paths), 'no values: the master shape');
  s.tools.edit([{ op: 'setComponentValues', args: { id: comp.id, values: { Tall: 50 } } }], { glyph: 'Asmall' });
  assert.ok(Math.abs(top(drawn(s.font, 'Asmall', m.id)) - (top(A.layers[m.id].paths) - 50)) < 1e-9);
  assert.deepEqual(smartProblems(s.font), []);
});

test('a structural edit to a part runs in its smart layers too, so they stay compatible', async () => {
  const s = await session('_part.stem');
  const g0 = s.font.glyphs['_part.stem'];
  const m = s.font.masters[0];
  const seg = g0.layers[m.id].paths[0].points.find((q) => q.kind === 'node');
  s.tools.edit([{ op: 'insertNode', args: { segment: 's' + seg.id.slice(1), at: { arc: 0.5 } } }], { why: 'add a node' });
  const g = s.font.glyphs['_part.stem'];
  const count = (l) => l.paths.map((p) => p.points.length).join();
  for (const mm of s.font.masters) for (const sl of g.smartLayers[mm.id]) assert.equal(count(sl), count(g.layers[mm.id]), `${mm.name} ${sl.smartId}`);
  assert.deepEqual(smartProblems(s.font), []);
});

test('setGlyphAxis renames through locations and placements and clamps values; removeGlyphAxis is refused while a layer sits off the default', async () => {
  const s = await session();
  const c = stemOf(s.font, s.font.masters[0].id);
  s.tools.edit([{ op: 'setComponentValues', args: { id: c.id, values: { height: 120 } } }], { glyph: 'h' });
  assert.throws(() => s.tools.edit([{ op: 'setGlyphAxis', args: { glyph: '_part.stem', name: 'height', max: 80 } }]), /smart layer s1 sits at height = 100/);
  const r = s.tools.edit([{ op: 'setGlyphAxis', args: { glyph: '_part.stem', name: 'height', rename: 'Height', max: 110 } }], { why: 'rename' });
  assert.ok(r.applied, JSON.stringify(r));
  const g = s.font.glyphs['_part.stem'];
  assert.deepEqual(g.axes.map((a) => a.name), ['Height']);
  for (const m of s.font.masters) for (const sl of g.smartLayers[m.id] ?? []) assert.ok(!('height' in sl.location));
  assert.deepEqual(stemOf(s.font, s.font.masters[0].id).values, { Height: 110 });
  assert.match(r.warnings.join(' '), /valuesClamped/);
  assert.throws(() => s.tools.edit([{ op: 'deleteGlyphAxis', args: { glyph: '_part.stem', name: 'Height' } }]), /sits at Height/);
});

test('removeSmartLayer and setSmartLayerLocation; a part with no smart layers draws its master shape', async () => {
  const s = await session();
  const m = s.font.masters[0];
  const id = s.font.glyphs['_part.stem'].smartLayers[m.id][0].smartId;
  assert.throws(() => s.tools.edit([{ op: 'setSmartLayerLocation', args: { glyph: '_part.stem', id, location: { height: 500 } } }]), /outside/);
  s.tools.edit([{ op: 'deleteSmartLayer', args: { glyph: '_part.stem', id } }]);
  assert.equal(s.font.glyphs['_part.stem'].smartLayers, undefined);
  const stem = componentPaths({ ...s.font.glyphs.h.layers[m.id], components: [stemOf(s.font, m.id)] }, s.font);
  assert.equal(top(stem), top(s.font.glyphs['_part.stem'].layers[m.id].paths));
});

test('smart edits save and open again', async () => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const s = createSession({ font: r.font, glyph: 'A' });
  s.tools.edit([{ op: 'addGlyphAxis', args: { glyph: 'A', name: 'Tall', min: 0, max: 100 } }, { op: 'addSmartLayer', args: { glyph: 'A', location: { Tall: 0 } } }]);
  await store.save({ projectId: r.projectId, font: s.font });
  const back = await store.load({ projectId: r.projectId });
  assert.deepEqual(back.font.glyphs.A.axes, [{ name: 'Tall', min: 0, max: 100 }]);
  assert.deepEqual(back.font.glyphs.A.smartLayers[masterById(back.font, 'Light').id].map((l) => [l.smartId, l.location]), [['s1', { Tall: 0 }]]);
});
