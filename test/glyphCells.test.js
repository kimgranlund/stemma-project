// The glyph cells' window and SVG cache (src/ui/glyphCells.js; docs/design/ui-components.md, "Glyph cells").
// The browser half (counts, keyboard, focus) is scripts/glyph-cells-smoke.cjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellWindow, cellSvg, cellCounts } from '../src/ui/glyphCells.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';

test('cellWindow draws nothing for no glyphs, no columns or no height', () => {
  assert.deepEqual(cellWindow({ count: 0, cols: 4, rowH: 80, scrollTop: 0, viewH: 600 }), { rows: 0, first: 0, last: 0 });
  assert.deepEqual(cellWindow({ count: 10, cols: 0, rowH: 80, scrollTop: 0, viewH: 600 }), { rows: 0, first: 0, last: 0 });
  assert.deepEqual(cellWindow({ count: 10, cols: 4, rowH: 80, scrollTop: 0, viewH: 0 }), { rows: 3, first: 0, last: 0 });
});

test('cellWindow draws one short row whole', () => {
  assert.deepEqual(cellWindow({ count: 3, cols: 5, rowH: 80, scrollTop: 0, viewH: 600 }), { rows: 1, first: 0, last: 1 });
});

test('cellWindow draws the rows in view and the overscan, clamped to the list', () => {
  // 1,000 glyphs in 4 columns: 250 rows of 80; a view of 400 at 8,000 shows rows 100 to 104.
  assert.deepEqual(cellWindow({ count: 1000, cols: 4, rowH: 80, scrollTop: 8000, viewH: 400, overscan: 2 }), { rows: 250, first: 98, last: 107 });
  // Above the top (an elastic scroll) starts at row 0; past the end ends at the last row.
  assert.deepEqual(cellWindow({ count: 1000, cols: 4, rowH: 80, scrollTop: -50, viewH: 400, overscan: 2 }), { rows: 250, first: 0, last: 7 });
  const end = cellWindow({ count: 1000, cols: 4, rowH: 80, scrollTop: 1e6, viewH: 400, overscan: 2 });
  assert.equal(end.last, 250);
  assert.ok(end.first <= end.last);
  // The last row is drawn when the list is scrolled to its end.
  assert.equal(cellWindow({ count: 1001, cols: 4, rowH: 80, scrollTop: 251 * 80 - 400, viewH: 400 }).last, 251);
});

/** A session-like view of another font, drawn through the real session's live outlines. */
const viewOf = (/** @type {any} */ s, /** @type {any} */ font) => ({ font, live: (/** @type {any} */ l, /** @type {string} */ t) => s.live(l, t, font) });

test('an unchanged cell reuses its SVG, and an edit to another glyph leaves it alone', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const m = s.state.master;
  const a = cellSvg(s, s.font.glyphs.o, m, false);
  const before = cellCounts.svgs;
  assert.equal(cellSvg(s, s.font.glyphs.o, m, false), a);
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 7, dy: 0 } }], { glyph: 'n' });
  assert.equal(cellSvg(s, s.font.glyphs.o, m, false), a);
  assert.equal(cellCounts.svgs, before, 'no string was built for o');
  assert.notEqual(cellSvg(s, s.font.glyphs.n, m, true), '');
});

test('editing a base redraws the composites that use it (Fable, plan review note 4)', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'v' });
  const m = s.state.master;
  s.tools.edit([{ op: 'addComponent', args: { base: 'o' } }], { glyph: 'v' });
  assert.ok(s.font.glyphs.v.layers[m].components.length, 'v places o');
  const first = cellSvg(s, s.font.glyphs.v, m, false);
  const built = cellCounts.svgs;
  assert.equal(cellSvg(s, s.font.glyphs.v, m, false), first, 'kept while nothing changed');
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 40, dy: 0 } }], { glyph: 'o' });
  const after = cellSvg(s, s.font.glyphs.v, m, false);
  assert.equal(cellCounts.svgs, built + 1);
  assert.notEqual(after, first, 'v draws the moved o');
});

test("a change to the master's metrics redraws a cell", () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const m = s.state.master;
  const a = cellSvg(s, s.font.glyphs.o, m, false);
  const masters = s.font.masters.map((x) => (x.id === m ? { ...x, metrics: { ...x.metrics, descender: x.metrics.descender - 100 } } : x));
  const font = { ...s.font, masters };
  const b = cellSvg(viewOf(s, font), font.glyphs.o, m, false);
  assert.notEqual(b, a, 'the viewBox follows the descender');
});

test("a change to a treatment's default redraws a cell whose treatment follows it", async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const m = s.state.master;
  await s.tools.apply('chamfer', 'n / all >> corner[concave]');
  assert.ok(s.font.glyphs.n.layers[m].treatments?.length, 'n carries live chamfers on the default length');
  const a = cellSvg(s, s.font.glyphs.n, m, false);
  assert.equal(cellSvg(s, s.font.glyphs.n, m, false), a);
  const settings = { ...s.font.settings, font: { ...s.font.settings.font, treatments: { chamfer: { length: 60 } } } };
  const font = { ...s.font, settings };
  const built = cellCounts.svgs;
  const b = cellSvg(viewOf(s, font), font.glyphs.n, m, false);
  assert.equal(cellCounts.svgs, built + 1);
  assert.notEqual(b, a, 'the chamfers are cut at the new default');
});
