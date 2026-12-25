// An open says that a glyph's intermediate or smart layers changed since a saved proposal was made (#1038), as it does of its masters' layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { setup } from './support/files.js';

const between = (/** @type {number} */ wght) => ({ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght }, copy: 'master' } });
const smart = [{ op: 'addGlyphAxis', args: { glyph: 'n', name: 'Tall', min: 0, max: 100 } }, { op: 'addSmartLayer', args: { glyph: 'n', location: { Tall: 0 } } }];

/** What an open says changed, where a width of o and one of n wait and the designer then does this. @param {any[]} first @param {((font: any) => any)[]} since */
async function changed(first, since) {
  const rootFS = createMemoryFS(), s = setup({ rootFS });
  s.session.tools.edit(first);
  s.session.tools.edit(['o', 'n'].map((glyph) => ({ op: 'setWidth', args: { width: 640 }, glyph })), { propose: true });
  for (const step of since) s.session.tools.edit([step(s.session.font)]);
  await s.run('save');
  const again = async () => { const t = setup({ rootFS }); return [t, await t.run(`open ${(await t.run('projects'))[0].id}`)]; };
  const [t, o] = await again();
  // A save of what was opened, and another open, say the same.
  t.session.tools.edit([{ op: 'setWidth', args: { width: 610 }, glyph: 'v' }]);
  await t.run('save');
  assert.deepEqual((await again())[1].proposals[0].changedSince, o.proposals[0].changedSince);
  return o.proposals[0].changedSince ?? [];
}
/** @param {string} id of an intermediate or a smart layer of Light */
const moved = (id) => ({ op: 'moveNodes', args: { ids: [`n/Light~${id}/p1/n2`], dx: 9, dy: 0 } });
const layerOf = (/** @type {any} */ font) => Object.keys(font.glyphs.n.intermediates)[0];

test('an open names a glyph whose intermediate layer was moved, added or deleted while a proposal waited', async () => {
  const move = (/** @type {any} */ font) => moved(layerOf(font));
  assert.deepEqual(await changed([between(500)], [move]), ['n']);
  assert.deepEqual(await changed([between(500)], [() => between(600)]), ['n']);
  // Once, where a master's layer changed too.
  assert.deepEqual(await changed([between(500)], [() => ({ op: 'setWidth', args: { width: 700 }, glyph: 'n', master: 'Light' }), move]), ['n']);
  assert.deepEqual(await changed([], [() => between(500)]), ['n']);
  assert.deepEqual(await changed([between(500)], [(font) => ({ op: 'deleteIntermediate', args: { glyph: 'n', id: layerOf(font) } })]), ['n']);
});

test('and one whose smart layer changed', async () => {
  const id = (/** @type {any} */ font) => Object.values(font.glyphs.n.smartLayers).flat()[0].smartId;
  assert.deepEqual(await changed(smart, [(font) => moved(id(font))]), ['n']);
  assert.deepEqual(await changed(smart, [(font) => ({ op: 'setSmartLayerLocation', args: { glyph: 'n', id: id(font), location: { Tall: 20 } } })]), ['n']);
  assert.deepEqual(await changed(smart, [(font) => ({ op: 'deleteSmartLayer', args: { glyph: 'n', id: id(font) } })]), ['n']);
});

test('a master added or deleted since names no glyph by the layers that came or went with it', async () => {
  const medium = { op: 'addMaster', args: { name: 'Medium', location: { wght: 550 }, from: 'Light' } }, inMedium = { op: 'addIntermediate', args: { glyph: 'n', master: 'Medium', location: { wght: 600 }, copy: 'master' } };
  for (const first of [[between(500)], smart, [between(500), ...smart]]) assert.deepEqual(await changed(first, [() => medium]), []);
  for (const first of [[between(500)], smart, [inMedium]]) assert.deepEqual(await changed([medium, ...first], [() => ({ op: 'deleteMaster', args: { master: 'Medium' } })]), []);
  // One of a master that stays is still told.
  assert.deepEqual(await changed([between(500)], [() => medium, (font) => moved(layerOf(font))]), ['n']);
});

test('and none where nothing of it changed, whatever layers it has', async () => {
  const other = () => ({ op: 'setWidth', args: { width: 700 }, glyph: 'v' });
  for (const first of [[between(500)], smart, [between(500), ...smart], [between(500), between(600)]]) assert.deepEqual(await changed(first, [other]), []);
});
