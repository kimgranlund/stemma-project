// The pane fit and the saved widths (src/ui/layout.js; docs/design/screen-layout.md, 21 December 2026): a window holds
// the panes full, slim or floating, a width the person dragged is never changed for a fit, and the rail's groups.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paneFit, shownWidth, widestBeside, readLayout, writeLayout, PANES, NARROW_MAX, RAIL_GROUPS, RAIL_ITEMS } from '../src/ui/layout.js';
import { PANELS } from '../src/ui/panels/index.js';

const start = { left: PANES.left.start, right: PANES.right.start };
const memory = (value) => {
  const mem = new Map(value === undefined ? [] : [['stemma.layout.v1', JSON.stringify(value)]]);
  return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
};

test('the panes stand beside the canvas at their start widths down to 1048 px, and slim down to 976', () => {
  assert.equal(paneFit(NARROW_MAX + 1, start), 'full');
  assert.equal(paneFit(NARROW_MAX, start), 'slim');
  // 48 rail + 208 + 320 slim widths + 400 px of canvas
  const slimMin = 48 + PANES.left.slim + PANES.right.slim + 400;
  assert.equal(slimMin, 976);
  assert.equal(paneFit(slimMin, start), 'slim');
  assert.equal(paneFit(slimMin - 1, start), 'float');
  assert.equal(paneFit(720, start), 'float');
});

test('a slim fit narrows only the panes the person has not dragged, and never below their floor', () => {
  for (const side of ['left', 'right']) {
    assert.equal(shownWidth(side, PANES[side].start, 'slim'), PANES[side].slim);
    assert.ok(PANES[side].slim >= PANES[side].min && PANES[side].slim < PANES[side].start);
    assert.equal(shownWidth(side, 300, 'slim', true), 300, 'a dragged width stays');
    assert.equal(shownWidth(side, PANES[side].start, 'full'), PANES[side].start);
    assert.equal(shownWidth(side, PANES[side].start, 'float'), PANES[side].start);
  }
  // The left pane dragged to 300 keeps it, so the slim right pane alone has to make the room: 48 + 300 + 320 + 400.
  const dragged = { left: 300, right: PANES.right.start, sized: { left: true } };
  assert.equal(paneFit(1068, dragged), 'full', 'over 1047 px the panes stand beside the canvas whatever their widths');
  assert.equal(paneFit(1047, dragged), 'float');
  assert.equal(paneFit(1047, { ...dragged, left: 279 }), 'slim');
  // Both dragged wide: no step makes room, so they float, as they did below 1048 px before the slim step.
  assert.equal(paneFit(1000, { left: 360, right: 360, sized: { left: true, right: true } }), 'float');
  // Both dragged narrow: they fit beside the canvas as they are.
  assert.equal(paneFit(900, { left: 160, right: 280, sized: { left: true, right: true } }), 'full');
  assert.equal(paneFit(888, { left: 160, right: 280, sized: { left: true, right: true } }), 'full', 'exactly 400 px of canvas is enough');
  assert.equal(paneFit(887, { left: 160, right: 280, sized: { left: true, right: true } }), 'float');
});

test('a resize stops where the canvas reaches 400 px, so it never floats the pane being resized', () => {
  for (const width of [976, 1000, 1047]) {
    for (const side of ['left', 'right']) {
      const other = side === 'left' ? 'right' : 'left';
      const most = widestBeside(side, width, start);
      assert.equal(most, Math.min(PANES[side].max, width - 448 - PANES[other].slim));
      const set = (px) => paneFit(width, { ...start, [side]: px, sized: { [side]: true } });
      assert.notEqual(set(most), 'float', `${side} at ${width}`);
      if (most < PANES[side].max) assert.equal(set(most + 1), 'float', `${side} at ${width}, one wider`);
    }
  }
  assert.equal(widestBeside('left', 1048, start), PANES.left.max, 'a wide window sets no limit');
  assert.equal(widestBeside('right', 900, start), PANES.right.max, 'nor do floating panes');
  assert.equal(shownWidth('left', 180, 'slim'), 180, 'a slim fit never widens a pane');
});

test('the saved layout keeps which widths the person dragged; an older layout counts a width off its start as dragged', () => {
  assert.deepEqual(readLayout(memory()).sized, { left: false, right: false });
  assert.deepEqual(readLayout(memory({ left: 300, right: 360 })).sized, { left: true, right: false });
  assert.deepEqual(readLayout(memory({ left: 240, right: 360, sized: { left: true, right: false } })).sized, { left: true, right: false });
  assert.deepEqual(readLayout(memory({ left: 300, sized: { left: 'yes' } })).sized, { left: true, right: false }, 'a bad flag falls back');
  const storage = memory();
  writeLayout(storage, { ...readLayout(storage), sized: { left: true, right: false } });
  assert.deepEqual(readLayout(storage).sized, { left: true, right: false });
});

test('the rail groups glyph work, font-wide work and find, in the order the keyboard already went', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const nav = html.slice(html.indexOf('<nav class="rail"'), html.indexOf('</nav>'));
  const groups = [...nav.matchAll(/<div (?:role="group" aria-label="([^"]+)" )?data-rail-group="([^"]+)">/g)];
  assert.deepEqual(groups.map((m) => m[2]), RAIL_GROUPS);
  // Find's group holds one button of the same name, so it has no label for a screen reader to say twice (#749).
  assert.deepEqual(groups.map((m) => m[1]), ['Glyph work', 'Font-wide work', undefined]);
  for (const p of PANELS) assert.ok(RAIL_GROUPS.includes(p.railGroup ?? 'glyph'), `${p.id}: rail group ${p.railGroup}`);
  // Where each button lands: the HTML items in their groups, each panel appended to its own.
  const order = Object.fromEntries(RAIL_GROUPS.map((g) => [g, []]));
  for (const id of RAIL_ITEMS) order[id === 'find' ? 'find' : 'glyph'].push(id);
  for (const p of PANELS) order[p.railGroup ?? 'glyph'].push(p.id);
  assert.deepEqual(order, { glyph: ['glyphs', 'selection', 'structure', 'metrics'], font: ['designspace', 'features'], find: ['find'] });
  assert.deepEqual(RAIL_GROUPS.flatMap((g) => order[g]), ['glyphs', 'selection', 'structure', 'metrics', 'designspace', 'features', 'find']);
});

test('the saved layout keeps whether the Glyphs pane is a list; anything but true is cells', () => {
  assert.equal(readLayout(memory()).glyphList, false);
  assert.equal(readLayout(memory({ glyphList: 'yes' })).glyphList, false);
  const storage = memory();
  writeLayout(storage, { ...readLayout(storage), glyphList: true });
  assert.equal(readLayout(storage).glyphList, true);
});
