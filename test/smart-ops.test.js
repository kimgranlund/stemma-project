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

test('a waiting delete of a part\'s axis does not take a value set on it since in a glyph it does not show (#1014)', async () => {
  const s = await session(), m = s.font.masters[0].id;
  s.tools.edit([{ op: 'addGlyphAxis', args: { glyph: '_part.stem', name: 'Depth', min: 0, max: 100 } }]);
  const drop = s.tools.edit([{ op: 'deleteGlyphAxis', args: { glyph: '_part.stem', name: 'Depth' } }], { propose: true });
  assert.ok(!drop.glyphs.includes('A'));
  s.tools.edit([{ op: 'addComponent', args: { base: '_part.stem' } }], { glyph: 'A' });
  const { id } = s.font.glyphs.A.layers[m].components.find((c) => c.base === '_part.stem');
  s.tools.edit([{ op: 'setComponentValues', args: { id, values: { Depth: 70 } } }], { glyph: 'A' });
  assert.throws(() => s.tools.commit(drop.proposal), /the components of A changed since it was proposed/);
  s.tools.history('undo');
  s.tools.commit(drop.proposal);
  assert.ok(!s.font.glyphs['_part.stem'].axes.some((a) => a.name === 'Depth'));
});

test('a waiting rename of a part\'s axis lands, and a value set on it since follows, in a glyph it shows or not (#1014)', async () => {
  const s = await session(), m = s.font.masters[0].id, depth = (/** @type {string} */ glyph, /** @type {number} */ Depth) => {
    const { id } = s.font.glyphs[glyph].layers[m].components.find((c) => c.base === '_part.stem');
    s.tools.edit([{ op: 'setComponentValues', args: { id, values: { Depth } } }], { glyph });
  };
  s.tools.edit([{ op: 'addGlyphAxis', args: { glyph: '_part.stem', name: 'Depth', min: 0, max: 100 } }]);
  depth('h', 40);
  const { proposal } = s.tools.edit([{ op: 'setGlyphAxis', args: { glyph: '_part.stem', name: 'Depth', rename: 'Tall' } }], { propose: true });
  s.tools.edit([{ op: 'addComponent', args: { base: '_part.stem' } }], { glyph: 'A' });
  depth('A', 70);
  depth('h', 60);
  s.tools.commit(proposal);
  const values = (/** @type {string} */ glyph) => s.font.glyphs[glyph].layers[m].components.find((c) => c.base === '_part.stem').values;
  assert.deepEqual([values('A').Tall, values('h').Tall, values('A').Depth, values('h').Depth], [70, 60, undefined, undefined]);
});

test('a waiting delete of one axis beside a rename of another is refused where both have a new value since, also where one gets the other\'s name (#1014)', async () => {
  const axis = (/** @type {string} */ op, /** @type {any} */ args) => ({ op, args: { glyph: '_part.stem', ...args } });
  for (const to of ['Reach', 'Tall']) for (const glyph of ['h', 'A']) {
    const s = await session(), m = s.font.masters[0].id, stem = () => s.font.glyphs[glyph].layers[m].components.find((c) => c.base === '_part.stem');
    const set = (/** @type {any} */ values) => ({ op: 'setComponentValues', args: { id: stem().id, values }, glyph });
    s.tools.edit([axis('addGlyphAxis', { name: 'Tall', min: 0, max: 100 }), axis('addGlyphAxis', { name: 'Depth', min: 0, max: 100 })]);
    if (glyph === 'h') s.tools.edit([set({ Tall: 40, Depth: 10 })]);
    const { proposal } = s.tools.edit([axis('removeGlyphAxis', { name: 'Tall' }), axis('setGlyphAxis', { name: 'Depth', rename: to })], { propose: true });
    if (glyph === 'A') s.tools.edit([{ op: 'addComponent', args: { base: '_part.stem' } }], { glyph });
    // Only the renamed one has a new value: it follows, and the accept lands.
    s.tools.edit([set({ Depth: 20 })]);
    assert.doesNotThrow(() => s.tools.commit(proposal, { trial: true }));
    s.tools.edit([set({ Tall: 70 })]);
    assert.throws(() => s.tools.commit(proposal), new RegExp(`the components of ${glyph} changed since it was proposed`), `${to} ${glyph}`);
    assert.equal(stem().values.Tall, 70);
  }
});

test('a waiting rename of a part\'s axis leaves the value of another part\'s axis of that name alone (#1014)', async () => {
  const s = await session(), m = s.font.masters[0].id, depth = (/** @type {string} */ glyph) => ({ op: 'addGlyphAxis', args: { glyph, name: 'Depth', min: 0, max: 100 } });
  s.tools.edit([depth('_part.stem'), depth('m'), { op: 'addComponent', args: { base: 'm' }, glyph: 'A' }]);
  const { id } = s.font.glyphs.A.layers[m].components.find((c) => c.base === 'm'), set = (/** @type {number} */ Depth) => [{ op: 'setComponentValues', args: { id, values: { Depth } }, glyph: 'A' }];
  s.tools.edit(set(40));
  const { proposal } = s.tools.edit([{ op: 'setGlyphAxis', args: { glyph: '_part.stem', name: 'Depth', rename: 'Tall' } }, { op: 'setWidth', args: { width: 700 }, glyph: 'A' }], { propose: true });
  s.tools.edit(set(70));
  s.tools.commit(proposal);
  assert.deepEqual([s.font.glyphs.A.layers[m].width, s.font.glyphs.A.layers[m].components.find((c) => c.base === 'm').values], [700, { Depth: 70 }]);
});

test('and so where the edit, or the designer since, renames the part (#1014)', async () => {
  const stem = '_part.stem', bar = '_part.bar', step = (/** @type {string} */ op, /** @type {any} */ args) => ({ op, args });
  const height = (/** @type {string} */ glyph) => step('setGlyphAxis', { glyph, name: 'height', rename: 'Tall' });
  const one = step('renameGlyph', { glyph: stem, to: bar }), batch = step('renameGlyphs', { glyphs: [stem], find: 'stem', replace: 'bar' });
  const after = step('renameGlyph', { glyph: stem, to: '_part.post' });
  for (const [steps, since] of /** @type {[any[], any[]][]} */ ([[[one, height(bar)], []], [[after, step('renameGlyph', { glyph: '_part.post', to: bar }), height(bar)], []], [[batch, height(bar)], []], [[height(stem), one], []], [[height(stem)], [after]]])) for (const glyph of ['h', 'A']) {
    const s = await session(), m = s.font.masters[0].id, { id: partId } = s.font.glyphs[stem];
    const placed = () => s.font.glyphs[glyph].layers[m].components.find((/** @type {any} */ c) => s.font.glyphs[c.base]?.id === partId);
    // A width of h, so that the proposal shows it.
    const { proposal } = s.tools.edit([{ op: 'setWidth', args: { width: 700 }, glyph: 'h' }, ...steps], { propose: true });
    if (glyph === 'A') s.tools.edit([{ op: 'addComponent', args: { base: stem } }], { glyph });
    s.tools.edit([{ op: 'setComponentValues', args: { id: placed().id, values: { height: 70 } }, glyph }]);
    if (since.length) s.tools.edit(since);
    s.tools.commit(proposal);
    assert.deepEqual(placed().values, { Tall: 70 }, `${steps.map((x) => x.op)} ${glyph}`);
  }
  // Nor is one refused that also sets that value, where the designer has only renamed the part since.
  const r = await session(), first = r.font.masters[0].id, { id } = stemOf(r.font, first);
  r.tools.edit([{ op: 'setComponentValues', args: { id, values: { height: 40 } }, glyph: 'h' }]);
  const { proposal: waits } = r.tools.edit([height(stem), { op: 'setComponentValues', args: { id, values: { Tall: 55 } }, glyph: 'h' }], { propose: true });
  r.tools.edit([after]);
  r.tools.commit(waits);
  assert.deepEqual(r.font.glyphs.h.layers[first].components.find((/** @type {any} */ c) => c.id === id).values, { Tall: 55 });
  // A name that goes to another part means that one from there on: the value of the first is left alone.
  const s = await session(), m = s.font.masters[0].id;
  s.tools.edit([step('addGlyphAxis', { glyph: 'm', name: 'height', min: 0, max: 100 })]);
  const { proposal } = s.tools.edit([one, step('renameGlyph', { glyph: 'm', to: stem }), step('deleteGlyphAxis', { glyph: stem, name: 'height' })], { propose: true });
  s.tools.edit([{ op: 'setComponentValues', args: { id: stemOf(s.font, m).id, values: { height: 70 } }, glyph: 'h' }]);
  s.tools.commit(proposal);
  assert.equal(s.font.glyphs.h.layers[m].components.find((/** @type {any} */ c) => c.base === bar).values.height, 70);
});

test('a waiting rename of an axis does not take a value of another one that the designer has given that name since (#1014)', async () => {
  const s = await session(), m = s.font.masters[0].id, stem = '_part.stem', { id } = stemOf(s.font, m), set = (/** @type {any} */ values) => ({ op: 'setComponentValues', args: { id, values }, glyph: 'h' });
  s.tools.edit([{ op: 'addGlyphAxis', args: { glyph: stem, name: 'Depth', min: 0, max: 100 } }, set({ height: 20, Depth: 20 })]);
  const { proposal } = s.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: { [stem]: s.font.glyphs[stem] } } }, { op: 'setGlyphAxis', args: { glyph: stem, name: 'Depth', rename: 'Wide' } }], { propose: true });
  s.tools.edit([set({ height: 90 }), { op: 'setGlyphAxis', args: { glyph: stem, name: 'height', rename: 'Wide' } }]);
  assert.throws(() => s.tools.commit(proposal), /\bh\b/);
  assert.throws(() => s.tools.commit(proposal, { exceptGlyphs: [stem] }), /the components of h changed since it was proposed/);
  assert.deepEqual(stemOf(s.font, m).values, { Wide: 90, Depth: 20 });
});

test('a waiting edit that puts a part back and renames its axis lands where the designer has brought the part back too, and set a value (#1014)', async () => {
  const part = '_part.extra', step = (/** @type {string} */ op, /** @type {any} */ args) => ({ op, args });
  const rename = (/** @type {string} */ name, /** @type {string} */ to) => step('setGlyphAxis', { glyph: part, name, rename: to });
  for (const [steps, set, values] of /** @type {[any[], any, any][]} */ ([[[rename('Height', 'Tall')], { Height: 70 }, { Tall: 70 }], [[step('deleteGlyphAxis', { glyph: part, name: 'Height' }), rename('Depth', 'Height')], { Depth: 20 }, { Height: 20 }]])) {
    const s = await session(), m = s.font.masters[0].id;
    s.tools.edit([step('createGlyph', { glyph: part }), ...['Height', 'Depth'].map((name) => step('addGlyphAxis', { glyph: part, name, min: 0, max: 100 }))]);
    const record = s.font.glyphs[part];
    s.tools.edit([step('deleteGlyph', { glyph: part })]);
    const { proposal } = s.tools.edit([step('restoreGlyphs', { glyphs: { [part]: record } }), ...steps], { propose: true });
    s.tools.history('undo');
    s.tools.edit([step('addComponent', { base: part })], { glyph: 'A' });
    const placed = () => s.font.glyphs.A.layers[m].components.find((/** @type {any} */ c) => c.base === part);
    s.tools.edit([{ op: 'setComponentValues', args: { id: placed().id, values: set }, glyph: 'A' }]);
    s.tools.commit(proposal);
    assert.deepEqual(placed().values, values);
  }
  // Put back over itself and then renamed, it is still that part.
  const r = await session(), first = r.font.masters[0].id, stemId = stemOf(r.font, first).id;
  const { proposal: over } = r.tools.edit([{ op: 'setWidth', args: { width: 700 }, glyph: 'h' }, step('restoreGlyphs', { glyphs: { '_part.stem': r.font.glyphs['_part.stem'] } }), step('renameGlyph', { glyph: '_part.stem', to: '_part.bar' }), step('setGlyphAxis', { glyph: '_part.bar', name: 'height', rename: 'Tall' })], { propose: true });
  r.tools.edit([{ op: 'setComponentValues', args: { id: stemId, values: { height: 70 } }, glyph: 'h' }]);
  r.tools.commit(over);
  assert.deepEqual(r.font.glyphs.h.layers[first].components.find((/** @type {any} */ c) => c.id === stemId).values, { Tall: 70 });
  // Put back beside the glyph that holds its id, it is another part, and the axes of the first are left alone.
  const s = await session(), m = s.font.masters[0].id, stem = '_part.stem';
  const { proposal } = s.tools.edit([step('restoreGlyphs', { glyphs: { [part]: s.font.glyphs[stem] } }), rename('height', 'Tall'), { op: 'setWidth', args: { width: 700 }, glyph: 'h' }], { propose: true });
  s.tools.edit([{ op: 'setComponentValues', args: { id: stemOf(s.font, m).id, values: { height: 70 } }, glyph: 'h' }]);
  s.tools.commit(proposal);
  assert.equal(stemOf(s.font, m).values.height, 70);
});

test('a step of a waiting edit means the part that had the name then, also where the edit hands the name on (#1014)', async () => {
  const stem = '_part.stem', part = '_part.extra', more = '_part.more', step = (/** @type {string} */ op, /** @type {any} */ args) => ({ op, args });
  const name = (/** @type {string} */ glyph, /** @type {string} */ to) => step('renameGlyph', { glyph, to }), tall = (/** @type {string} */ glyph) => step('setGlyphAxis', { glyph, name: 'height', rename: 'Tall' });
  for (const shown of [false, true]) for (const kind of ['put back', 'made', 'beside']) {
    const s = await session(), m = s.font.masters[0].id, { id } = stemOf(s.font, m);
    const make = [step('createGlyph', { glyph: part }), step('addGlyphAxis', { glyph: part, name: 'height', min: 0, max: 100 })];
    let first = make;
    if (kind === 'put back') {
      s.tools.edit(make);
      first = [step('restoreGlyphs', { glyphs: { [part]: s.font.glyphs[part] } })];
      s.tools.edit([step('deleteGlyph', { glyph: part })]);
    }
    // The stem takes the name of the part, or a record of the stem its name: the axis that is renamed is never the stem's.
    const steps = kind === 'beside' ? [name(stem, more), step('restoreGlyphs', { glyphs: { [stem]: s.font.glyphs[stem] } }), tall(stem)] : [...first, name(part, more), name(stem, part), tall(more)];
    const { proposal } = s.tools.edit([...steps, ...(shown ? [{ op: 'setWidth', args: { width: 700 }, glyph: 'h' }] : [])], { propose: true });
    s.tools.edit([{ op: 'setComponentValues', args: { id, values: { height: 70 } }, glyph: 'h' }]);
    s.tools.commit(proposal);
    const { base, values } = s.font.glyphs.h.layers[m].components.find((/** @type {any} */ c) => c.id === id);
    assert.deepEqual([base, values.height, values.Tall], [kind === 'beside' ? more : part, 70, undefined], `${kind} ${shown}`);
  }
});

test('in a glyph the edit shows, a value on an axis it deletes is not taken unsaid, and one on the axis that gets its name follows (#1014)', async () => {
  const stem = '_part.stem', axis = (/** @type {string} */ op, /** @type {any} */ args) => ({ op, args: { glyph: stem, ...args } });
  /** The edit deletes Tilt and gives Depth its name, with h shown; the designer's values come before and after. @param {any} first @param {any} since */
  const held = async (first, since) => {
    const s = await session(), m = s.font.masters[0].id, { id } = stemOf(s.font, m), set = (/** @type {any} */ values) => ({ op: 'setComponentValues', args: { id, values }, glyph: 'h' });
    s.tools.edit([...['Tilt', 'Depth'].map((name) => axis('addGlyphAxis', { name, min: 0, max: 100 })), set({ height: null, ...first })]);
    const { proposal } = s.tools.edit([{ op: 'setWidth', args: { width: 700 }, glyph: 'h' }, axis('deleteGlyphAxis', { name: 'Tilt' }), axis('setGlyphAxis', { name: 'Depth', rename: 'Tilt' })], { propose: true });
    s.tools.edit([set(since)]);
    return { s, proposal, values: () => stemOf(s.font, m).values };
  };
  const lost = await held({ Tilt: 40, Depth: 10 }, { Tilt: 70, Depth: null });
  assert.throws(() => lost.s.tools.commit(lost.proposal), /the components of h changed since it was proposed/);
  assert.equal(lost.values().Tilt, 70);
  const kept = await held({ Tilt: 40 }, { Depth: 20 });
  kept.s.tools.commit(kept.proposal);
  assert.deepEqual(kept.values(), { Tilt: 20 });
});

test('an axis step on a glyph the edit makes under a name it freed is not one on the part that had the name (#1014)', async () => {
  const s = await session(), m = s.font.masters[0].id, stem = '_part.stem', step = (/** @type {string} */ op, /** @type {any} */ args) => ({ op, args });
  const width = { op: 'setWidth', args: { width: 700 }, glyph: 'h' };
  const axis = (/** @type {string} */ name, /** @type {string} */ rename) => step('setGlyphAxis', { glyph: stem, name, rename });
  // A chain of names, and the last of them on the new glyph too.
  const { proposal } = s.tools.edit([width, width, width, axis('height', 'Tall'), axis('Tall', 'Reach'), step('renameGlyph', { glyph: stem, to: '_part.bar' }), step('createGlyph', { glyph: stem }), step('addGlyphAxis', { glyph: stem, name: 'Reach', min: 0, max: 100 }), axis('Reach', 'Wide')], { propose: true });
  s.tools.edit([{ op: 'setComponentValues', args: { id: stemOf(s.font, m).id, values: { height: 70 } }, glyph: 'h' }]);
  s.tools.commit(proposal);
  assert.equal(s.font.glyphs.h.layers[m].components.find((/** @type {any} */ c) => c.base === '_part.bar').values.Reach, 70);
});

test('nor does a waiting value on a renamed axis, or on one that gets the freed name, go over a later one (#1014)', async () => {
  const s = await session(), m = s.font.masters[0].id, { id } = stemOf(s.font, m), part = { glyph: '_part.stem' };
  s.tools.edit([{ op: 'addGlyphAxis', args: { ...part, name: 'Depth', min: 0, max: 100 } }]);
  const set = (/** @type {any} */ values) => ({ op: 'setComponentValues', args: { id, values }, glyph: 'h' });
  s.tools.edit([set({ Depth: 10 })]);
  const { proposal } = s.tools.edit([{ op: 'setGlyphAxis', args: { ...part, name: 'Depth', rename: 'Reach' } }, set({ Reach: 55 })], { propose: true });
  s.tools.edit([set({ Depth: 70 })]);
  assert.throws(() => s.tools.commit(proposal), /the components of h changed since it was proposed/);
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
