// Live placements follow what an edit changed, through every glyph that uses it (src/core/bindings.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveBindings } from '../src/core/bindings.js';

/** A layer with its anchors as { name: [x, y] } and its components as [base, anchor it follows].
 * @param {Record<string, number[]>} anchors @param {[string, string?][]} [places] */
const layer = (anchors, places = []) => ({
  masterId: 'm', width: 500, anchors: Object.entries(anchors).map(([name, [x, y]], i) => ({ id: `a${i}`, name, x, y })),
  components: places.map(([base, anchor], i) => ({ id: `c${i}`, base, transform: [1, 0, 0, 1, 0, 0], ...(anchor ? { bind: { mode: 'live', anchor } } : {}) })),
});
/** @param {Record<string, any>} layers @returns {any} */
const fontOf = (layers) => ({ glyphs: Object.fromEntries(Object.entries(layers).map(([name, l]) => [name, { name, layers: { m: l } }])) });
/** Where a glyph's placements sit. @param {any} font @param {string} name */
const at = (font, name) => font.glyphs[name].layers.m.components.map((/** @type {any} */ c) => c.transform.slice(4));

test('an edit of a base moves what is bound to it, at any depth, each glyph after those it uses, and leaves the font it was given alone (#991)', () => {
  // Listed users first: stacked places marked, which places base and carries an anchor of its own from there.
  const font = fontOf({
    stacked: layer({}, [['marked'], ['mark', 'top']]), marked: layer({ top: [30, 900] }, [['base'], ['mark', 'top']]), wide: layer({}, [['marked'], ['base', 'side']]),
    other: layer({}, [['plain'], ['mark', 'top']]), base: layer({ top: [100, 500], _side: [10, 0] }), mark: layer({ _top: [40, 0] }), plain: layer({ top: [7, 7] }),
  });
  const before = structuredClone(font), r = resolveBindings(font, ['base']);
  assert.deepEqual(font, before);
  assert.deepEqual([at(r.font, 'marked'), at(r.font, 'stacked'), r.changed], [[[0, 0], [60, 500]], [[0, 0], [-10, 900]], ['marked', 'stacked']]);
  assert.deepEqual(r.problems.map((p) => [p.glyph, p.reason]), [['wide', 'nothing placed before base has a side anchor']]);
  assert.deepEqual(Object.keys(r.font.glyphs), Object.keys(font.glyphs));
  assert.equal(r.font.glyphs.other, font.glyphs.other); // it does not use base
  // The mark reaches them all, and a font where nothing moves is the same font.
  assert.deepEqual(resolveBindings(font, ['mark']).changed, ['marked', 'other', 'stacked']);
  assert.equal(resolveBindings(r.font, ['base']).font, r.font);
  assert.deepEqual(resolveBindings(font, ['gone']).changed, []);
  // A user new in a later font is found, though the glyphs beside it are the same objects.
  const later = { ...r.font, glyphs: { ...r.font.glyphs, plain: { name: 'plain', layers: { m: layer({}, [['base'], ['mark', 'top']]) } } } };
  assert.deepEqual(resolveBindings(later, ['base']).changed, ['plain']);
});

test('a glyph that places the edited one on an intermediate or a smart layer alone is a user of it (#991)', () => {
  const font = fontOf({ base: layer({ top: [100, 500] }), mark: layer({ _top: [40, 0] }), plain: layer({ top: [7, 7] }), a: layer({}, [['plain'], ['mark', 'top']]), b: layer({}, [['plain'], ['mark', 'top']]) });
  font.glyphs.a.intermediates = { i1: layer({}, [['base']]) };
  font.glyphs.b.smartLayers = { m: [{ ...layer({}, [['base']]), smartId: 's1' }] };
  assert.deepEqual(resolveBindings(font, ['base']).changed, ['a', 'b']);
});
