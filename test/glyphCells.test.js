// The glyph cells' window and SVG cache (src/ui/glyphCells.js; docs/design/ui-components.md, "Glyph cells").
// The browser half (counts, keyboard, focus) is scripts/glyph-cells-smoke.cjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellWindow, cellSvg, cellCounts, glyphMatches, labelMark, glyphCategories, NO_CATEGORY, cellHtml } from '../src/ui/glyphCells.js';
import { LABEL_COLORS, LABEL_NAMES, labelCss } from '../src/core/glyphProperties.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { makeLayer } from '../src/core/model.js';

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

// Fable's review of PR #477, note 5: each part of what a cell's drawing is keyed on, held by a test that fails without it.

test('a composite redraws when a base of its base changes (the walk is nested)', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const m = s.state.master;
  s.tools.edit([{ op: 'addComponent', args: { base: 'o' } }], { glyph: 'v' });
  s.tools.edit([{ op: 'addComponent', args: { base: 'v' } }], { glyph: 'n' });
  const first = cellSvg(s, s.font.glyphs.n, m, false);
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 40, dy: 0 } }], { glyph: 'o' });
  assert.notEqual(cellSvg(s, s.font.glyphs.n, m, false), first, 'n draws v, which draws the moved o');
});

test("a composite redraws when the master's metrics change", () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const m = s.state.master;
  s.tools.edit([{ op: 'addComponent', args: { base: 'o' } }], { glyph: 'v' });
  const a = cellSvg(s, s.font.glyphs.v, m, false);
  const masters = s.font.masters.map((x) => (x.id === m ? { ...x, metrics: { ...x.metrics, descender: x.metrics.descender - 100 } } : x));
  const font = { ...s.font, masters };
  assert.notEqual(cellSvg(viewOf(s, font), font.glyphs.v, m, false), a, 'the viewBox follows the descender');
});

test("a composite with live treatments is drawn each time, so it follows a treatment's default", async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const m = s.state.master;
  await s.tools.apply('chamfer', 'n / all >> corner[concave]');
  s.tools.edit([{ op: 'addComponent', args: { base: 'o' } }], { glyph: 'n' });
  const layer = s.font.glyphs.n.layers[m];
  assert.ok(layer.treatments?.length && layer.components?.length, 'n is a composite with live chamfers');
  const a = cellSvg(s, s.font.glyphs.n, m, false);
  const settings = { ...s.font.settings, font: { ...s.font.settings.font, treatments: { chamfer: { length: 60 } } } };
  const font = { ...s.font, settings };
  assert.notEqual(cellSvg(viewOf(s, font), font.glyphs.n, m, false), a, 'the chamfers are cut at the new default');
});

test("an intermediate layer is drawn each time, so its components follow the intermediate's location", () => {
  const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
  const rect = (/** @type {number} */ w) => ({ closed: true, points: [[40, 0], [w - 40, 0], [w - 40, 500], [40, 500]] });
  const o = (/** @type {string} */ id, /** @type {number} */ w) => makeLayer('o', id, w, [rect(w)]);
  const c = (/** @type {string} */ id) => ({ ...makeLayer('c', id, 700, []), components: [{ base: 'o', transform: [1, 0, 0, 1, 0, 0] }] });
  const font = {
    familyName: 'Brace', unitsPerEm: 1000, rev: 0, defaultMaster: 'Light',
    masters: [{ id: 'Light', name: 'Light', location: { wght: 300 }, metrics }, { id: 'Bold', name: 'Bold', location: { wght: 700 }, metrics }],
    designspace: { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [],
      intermediates: [{ id: 'i1', name: '{400}', master: 'Light', location: { wght: 400 } }] },
    glyphs: {
      o: { name: 'o', unicodes: [0x6f], layers: { Light: o('Light', 400), Bold: o('Bold', 800) } },
      c: { name: 'c', unicodes: [0x63], layers: { Light: c('Light'), Bold: c('Bold') }, intermediates: { i1: { ...c('Light'), masterId: 'Light' } } },
    },
  };
  const s = createSession({ font, glyph: 'c' });
  const a = cellSvg(s, s.font.glyphs.c, 'Light~i1', true);
  assert.notEqual(a, '');
  const moved = { ...s.font, designspace: { ...s.font.designspace, intermediates: [{ ...s.font.designspace.intermediates[0], location: { wght: 650 } }] } };
  assert.notEqual(cellSvg(viewOf(s, moved), moved.glyphs.c, 'Light~i1', true), a, 'o is drawn wider nearer Bold');
});

test('the Glyphs filter matches part of a name, the character or the code point', () => {
  const eacute = { unicodes: [0xe9] };
  assert.equal(glyphMatches('eacute', eacute, ''), true, 'an empty filter matches every glyph');
  assert.equal(glyphMatches('eacute', eacute, 'ACU'), true, 'part of the name, in any case');
  assert.equal(glyphMatches('eacute', eacute, 'é'), true, 'the character');
  assert.equal(glyphMatches('eacute', eacute, 'U+00E9'), true, 'the code point with U+');
  assert.equal(glyphMatches('eacute', eacute, '00e9'), true, 'the code point alone');
  assert.equal(glyphMatches('eacute', eacute, 'x'), false, 'neither');
  assert.equal(glyphMatches('a.ss01', undefined, 'e'), false, 'an unencoded glyph matches by name only');
});

test('a colour label is marked in its own colour and named; a glyph with none, or a number past the twelve, has no mark', () => {
  // Every label by its number: two names or two colours swapped would mark a glyph wrongly.
  assert.deepEqual(LABEL_COLORS.map((_, i) => `${LABEL_NAMES[i]} ${labelCss(i)}`), [
    'red rgb(85% 26% 6%)', 'orange rgb(99% 62% 11%)', 'brown rgb(65% 48% 20%)', 'yellow rgb(97% 100% 0%)',
    'light green rgb(67% 95% 38%)', 'dark green rgb(4% 57% 4%)', 'light blue rgb(0% 67% 91%)', 'dark blue rgb(18% 16% 78%)',
    'purple rgb(50% 9% 79%)', 'magenta rgb(98% 36% 67%)', 'light gray rgb(75% 75% 75%)', 'charcoal rgb(25% 25% 25%)',
  ]);
  assert.match(labelMark(6), /aria-label="light blue label" style="--label: rgb\(0% 67% 91%\)"/);
  for (const none of [undefined, 12, -1]) assert.equal(labelMark(none), '');
});

test('the category menu lists what the glyphs have: Glyphs\' order, then others by name, then none, each with its count', () => {
  const of = (/** @type {(string | undefined)[]} */ ...list) => Object.fromEntries(list.map((category, i) => [`g${i}`, { category }]));
  assert.deepEqual(glyphCategories(of('Symbol', 'Letter', undefined, 'Icon', 'Letter', 'Corner', '')), [
    ['Letter', 'Letter', 2], ['Symbol', 'Symbol', 1], ['Corner', 'Corner', 1], ['Icon', 'Icon', 1], [NO_CATEGORY, 'No category', 2],
  ]);
  assert.deepEqual(glyphCategories({}), []);
  // A file can hold a category that is not text: it counts as none, and the sort does not trip on it.
  assert.deepEqual(glyphCategories(/** @type {any} */ (of(/** @type {any} */ (3), /** @type {any} */ (4), 'Letter'))), [['Letter', 'Letter', 1], [NO_CATEGORY, 'No category', 2]]);
});

test("a cell's markup: the name alone in the pane, and the code point beside it in a list or the Grid", () => {
  const cell = (/** @type {object} */ glyph, /** @type {boolean} */ withCode) => cellHtml({ name: 'a<b', glyph, svg: '<svg></svg>', withCode });
  assert.equal(cell({ unicodes: [0xe9] }, false), '<svg></svg><span class="grid-name">a&lt;b</span>');
  assert.equal(cell({ unicodes: [0xe9, 0x41] }, true), '<svg></svg><span class="grid-name">a&lt;b</span><span class="grid-code">U+00E9</span>');
  assert.equal(cell({}, true), '<svg></svg><span class="grid-name">a&lt;b</span><span class="grid-code"></span>', 'a glyph with no code point keeps the column');
  assert.match(cell({ label: 4 }, true), /light green label/);
});
