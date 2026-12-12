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

// ---------------------------------------------------------------- Zones (#78)
import { zonesModel } from '../src/ui/panels/zonesModel.js';

test('Zones: each master lists its misses first, the master in view on top, and a master without zones says so', () => {
  const font = createSampleFont();
  font.masters = font.masters.map((m) => (m.id === 'm-light' ? { ...m, zones: { xHeight: 4, baseline: -12 } } : m));
  const [first, second] = zonesModel(font, 'n', 'm-bold');
  assert.equal(first.master, 'm-bold');
  assert.equal(first.zones, '');
  assert.deepEqual(first.rows, []);
  assert.equal(second.zones, 'xHeight +4, baseline -12');
  assert.deepEqual(second.rows[0], { id: 'n16', y: 505, metric: 'xHeight', place: 'outside', words: 'outside the zone at xHeight, 1 off' });
  assert.equal(second.counts.outside, 1);
  assert.ok(second.counts.on >= 4, 'the nodes on the baseline and the x-height line');
});
