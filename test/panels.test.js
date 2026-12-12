// The panel host (src/ui/panels/): every panel is a well-formed module, the
// saved layout accepts panel ids, and the Layers panel's markup is pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANELS } from '../src/ui/panels/index.js';
import { layersHtml } from '../src/ui/panels/layers.js';
import { mastersModel, locationText, outOfStepText, freeMasterName } from '../src/ui/panels/masters.js';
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

test('the Masters panel lists masters, axes and instances, and the glyphs out of step', async () => {
  const font = createSampleFont();
  const m = mastersModel(font, 'm-bold');
  assert.deepEqual(m.masters.map((x) => [x.id, x.inView]), font.masters.map((x) => [x.id, x.id === 'm-bold']));
  assert.equal(m.masters.filter((x) => x.isDefault).length, 1);
  assert.equal(m.axes.length, new Set(font.masters.flatMap((x) => Object.keys(x.location ?? {}))).size);
  assert.deepEqual(m.problems, []);
  for (const x of m.masters) assert.equal(outOfStepText(x), null, `${x.name} starts in step`);
  assert.match(locationText(m.masters[0].location), /^\w+ -?\d/);
  assert.equal(freeMasterName(font, 'Bold'), 'Bold 2');
  assert.equal(freeMasterName(font, 'Heavy'), 'Heavy');

  // A one-master repair that drops a node leaves n out of step in that master only.
  const other = m.masters.find((x) => !x.isDefault).id;
  const glyph = font.glyphs.n;
  const layer = glyph.layers[other];
  const path = layer.paths[0];
  const cut = { ...glyph, layers: { ...glyph.layers, [other]: { ...layer, paths: [{ ...path, points: path.points.slice(1) }, ...layer.paths.slice(1)] } } };
  const after = mastersModel({ ...font, glyphs: { ...font.glyphs, n: cut } }, 'm-bold');
  assert.deepEqual(after.masters.find((x) => x.id === other).incompatible, ['n']);
  assert.match(outOfStepText(after.masters.find((x) => x.id === other)), /1 glyph out of step/);
  for (const x of after.masters.filter((y) => y.id !== other)) assert.deepEqual(x.incompatible, []);
});

test('the Masters panel shows instances in user coordinates, and a linked one by its master', async () => {
  const { createSession } = await import('../src/agent/session.js');
  const session = createSession({ font: createSampleFont() });
  const def = mastersModel(session.state.font, session.state.master).masters.find((x) => x.isDefault);
  const tag = def.location[0].tag;
  session.tools.edit([{ op: 'addInstance', args: { styleName: 'Mid', location: { [tag]: def.location[0].user } } }, { op: 'addInstance', args: { styleName: 'Same', linkedMaster: def.id } }], { why: 'test' });
  const m = mastersModel(session.state.font, session.state.master);
  assert.deepEqual(m.instances.map((i) => i.styleName), ['Mid', 'Same']);
  assert.equal(m.instances[0].location[0].user, def.location[0].user);
  assert.equal(m.instances[1].linkedMaster.id, def.id);
});
