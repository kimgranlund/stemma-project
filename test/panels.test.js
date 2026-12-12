// The panel host (src/ui/panels/): every panel is a well-formed module, the
// saved layout accepts panel ids, and the Layers panel's markup is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANELS } from '../src/ui/panels/index.js';
import { layersHtml } from '../src/ui/panels/layers.js';
import { readLayout, RAIL_ITEMS } from '../src/ui/layout.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const store = (v) => ({ getItem: () => JSON.stringify(v), setItem() {} });

test('every panel has an id, label, icon, title and mount, and no id is taken twice', () => {
  const ids = PANELS.map((p) => p.id);
  assert.equal(new Set([...ids, ...RAIL_ITEMS]).size, ids.length + RAIL_ITEMS.length);
  for (const p of PANELS) {
    for (const k of ['id', 'label', 'icon', 'title']) assert.equal(typeof p[k], 'string', `${p.id}.${k}`);
    assert.equal(typeof p.mount, 'function');
  }
  assert.ok(ids.includes('layers'));
});

test('the saved layout keeps a panel rail only when that panel is registered', () => {
  assert.equal(readLayout(store({ rail: 'layers' }), [...RAIL_ITEMS, 'layers']).rail, 'layers');
  assert.equal(readLayout(store({ rail: 'layers' })).rail, 'glyphs', 'an unknown rail falls back to Glyphs');
  assert.equal(readLayout(store({ rail: null }), [...RAIL_ITEMS, 'layers']).rail, null);
});

test('the Layers panel lists masters, paths, treatments and endings for the glyph in view', () => {
  const font = createSampleFont();
  const html = layersHtml(font, 'n', 'm-bold');
  assert.match(html, /data-master="m-bold" aria-pressed="true">Bold/);
  assert.match(html, /data-master="m-light" aria-pressed="false">Light/);
  assert.match(html, /Paths in n/);
  assert.match(html, /<code>p\d+<\/code> \d+ nodes/);
  assert.match(html, /Not confirmed yet/);
  assert.match(layersHtml(font, 'n', 'nope'), /No layer in this master/);
});

// ---------------------------------------------------------------- Components (#62)
import { usesModel, placementsModel, transformWords, resolveTrail, goToGlyph, goBack, TRAIL_LIMIT } from '../src/ui/panels/componentsModel.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

async function usesSession() {
  const s = createSession({ font: createSampleFont() });
  const edit = (steps) => runCommand(s, `edit ${JSON.stringify(steps)} -- build`);
  await edit([{ op: 'createGlyph', args: { name: 'linked' } }, { op: 'addComponent', args: { base: 'o' } }]);
  await edit([{ op: 'createGlyph', args: { name: 'nested' } }, { op: 'addComponent', args: { base: 'linked', x: 20 } }]);
  await edit([{ op: 'createGlyph', args: { name: 'twice' } }, { op: 'addComponent', args: { base: 'o' } }, { op: 'addComponent', args: { base: 'o', x: 650 } }]);
  return s;
}

test('Components: "Used in" lists each route once, nested ones with the glyph they pass through', async () => {
  const s = await usesSession();
  const m = usesModel(s.font, 'o', 'm-light');
  assert.equal(m.complete, true);
  assert.match(m.verdict, /changes 3 glyphs, 4 placements \(1 through another component\)/);
  assert.deepEqual(m.rows.map((r) => [r.host, r.via, r.where]), [
    ['linked', '', 'at 0, 0'], ['nested', 'linked', 'at 20, 0'], ['twice', '', 'at 0, 0'], ['twice', '', 'at 650, 0'],
  ]);
  assert.match(usesModel(s.font, 'n', 'm-light').verdict, /n is not placed as a component in Light/);
  assert.deepEqual(placementsModel(s.font, 'twice', 'm-light').map((p) => [p.base, p.where, p.exists]), [['o', 'at 0, 0', true], ['o', 'at 650, 0', true]]);
});

test('Components: a transform reads in words, and a mirrored placement says so', () => {
  assert.equal(transformWords([1, 0, 0, -1, 0, 700]), 'at 0, 700, mirrored top to bottom');
  assert.equal(transformWords([-1, 0, 0, 1, 500, 0]), 'at 500, 0, mirrored left to right');
  assert.equal(transformWords([0.5, 0, 0, 0.5, 1.25, 0]), 'at 1.25, 0, scaled 0.5 × 0.5');
});

test('Components: going to a host and back restores glyph, master, selection and viewport, and never touches the font', async () => {
  const s = await usesSession();
  s.canvas.setGlyph('o');
  s.canvas.setMaster('m-bold');
  const ids = s.font.glyphs.o.layers['m-bold'].paths[0].points.slice(0, 2).map((p) => p.id);
  s.canvas.setSelection(ids);
  const rev = s.font.rev, undo = s.state.undoStack.length;
  let vp = { zoom: 2, tx: 10, ty: 20 }, fits = 0;
  const viewport = { get: () => vp, set: (v) => { vp = v; }, fit: () => { fits++; vp = { zoom: 1, tx: 0, ty: 0 }; } };
  let trail = goToGlyph(s, [], 'nested', viewport);
  assert.equal(s.state.glyph, 'nested');
  assert.equal(fits, 1, 'the host is fitted in view');
  assert.equal(trail.length, 1);
  trail = goBack(s, trail, viewport);
  assert.deepEqual([s.state.glyph, s.state.master, [...s.state.selection].sort()], ['o', 'm-bold', [...ids].sort()]);
  assert.deepEqual(vp, { zoom: 2, tx: 10, ty: 20 });
  assert.deepEqual(trail, []);
  assert.equal(s.font.rev, rev, 'going and coming back made no revision');
  assert.equal(s.state.undoStack.length, undo, 'and no undo step');
});

test('Components: the way back survives a rename, drops deleted points and dead stops, and is capped', async () => {
  const s = await usesSession();
  s.canvas.setGlyph('o');
  const ids = s.font.glyphs.o.layers['m-light'].paths[0].points.slice(0, 2).map((p) => p.id);
  s.canvas.setSelection([...ids, 'n999']);
  const trail = goToGlyph(s, [], 'twice');
  await runCommand(s, `edit ${JSON.stringify([{ op: 'renameGlyph', args: { name: 'o', to: 'o.round' } }])} -- rename`);
  const { stop } = resolveTrail(s.font, trail);
  assert.equal(stop.glyph, 'o.round', 'the stop holds the glyph id, so a rename keeps the way back');
  assert.deepEqual(stop.selection.sort(), [...ids].sort(), 'a point that is gone is not selected again');
  assert.equal(resolveTrail(s.font, [{ ...trail[0], glyphId: 'gone' }]).stop, null, 'a stop whose glyph is gone is dropped');
  let long = [];
  for (let i = 0; i < TRAIL_LIMIT + 5; i++) long = goToGlyph(s, long, i % 2 ? 'twice' : 'nested');
  assert.equal(long.length, TRAIL_LIMIT);
});

test('Components: the list follows an edit and its undo', async () => {
  const s = await usesSession();
  await runCommand(s, `edit ${JSON.stringify([{ op: 'createGlyph', args: { name: 'thrice' } }, { op: 'addComponent', args: { base: 'o', x: 5 } }])} -- more`);
  assert.equal(usesModel(s.font, 'o', 'm-light').rows.length, 5);
  await runCommand(s, 'undo');
  assert.equal(usesModel(s.font, 'o', 'm-light').rows.length, 4);
});
