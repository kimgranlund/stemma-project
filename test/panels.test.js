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

test('the Alternates pane checks a draft as typed: pairs, review flags, refusals, and nothing to set when it matches the rule', async () => {
  const { draftModel, draftFromRule, parseNames } = await import('../src/ui/panels/alternates.js');
  const { baseFont, withRule } = await import('./support/alternates.js');
  const font = baseFont('T');
  assert.deepEqual(parseNames(' B, C\n/Ccedilla '), ['B', 'C', 'Ccedilla']);
  const ok = draftModel(font, { defaults: 'B C', alternates: 'B.ss01 C.ss01', mode: 'class' });
  assert.equal(ok.canSet, true);
  assert.deepEqual(ok.step, { op: 'setAlternates', args: { defaults: ['B', 'C'], alternates: ['B.ss01', 'C.ss01'], mode: 'class' } });
  const swapped = draftModel(font, { defaults: 'C Ccedilla', alternates: 'Ccedilla.ss01 C.ss01', mode: 'class' });
  assert.deepEqual(swapped.pairs.map((p) => p.review), [true, true]);
  assert.equal(swapped.canSet, true, 'a flagged pairing can be sent; it arrives as a proposal');
  const bad = draftModel(font, { defaults: 'B C', alternates: 'B.ss01', mode: 'class' });
  assert.equal(bad.canSet, false);
  assert.match(bad.problems.join(' '), /same length/);
  assert.equal(draftModel(font, { defaults: '', alternates: '', mode: 'class' }).canSet, false);
  const ruled = withRule(font, ['B', 'C'], 'repeat');
  assert.deepEqual(draftFromRule(ruled), { defaults: 'B C', alternates: 'B.ss01 C.ss01', mode: 'repeat' });
  assert.equal(draftModel(ruled, draftFromRule(ruled)).canSet, false, 'the rule as it stands has nothing to set');
  assert.equal(draftModel(ruled, { ...draftFromRule(ruled), mode: 'class' }).canSet, true);
  assert.equal(draftModel(ruled, { defaults: 'C B', alternates: 'C.ss01 B.ss01', mode: 'repeat' }).same, true, 'the same pairs in another order are the same rule');
  assert.equal(draftModel(ruled, { defaults: 'C B', alternates: 'B.ss01 C.ss01', mode: 'repeat' }).same, false);
});
