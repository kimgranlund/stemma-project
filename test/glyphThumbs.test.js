// Glyphs drawn small in the chat (src/agent/glyphThumbs.js) and the trace's summary line
// (src/agent/chatPanel.js): which glyphs a step changed and where, which nodes moved, and the markup drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { makeLayer } from '../src/core/model.js';
import { changedDrawings, nodeMoves, layerOf, beforeAfterHtml, THUMBS_MAX } from '../src/agent/glyphThumbs.js';
import { traceSummary } from '../src/agent/chatPanel.js';
import { escapeHtml } from '../src/core/html.js';

const count = (html, re) => (html.match(re) ?? []).length;

test('a drag changes one glyph, and only its moved nodes are marked', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = s.font, target = s.state.master;
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], 'Drag');
  const after = s.font;
  assert.deepEqual(changedDrawings(before, after, target), { glyphs: [{ name: 'n', targets: [target] }], more: 0 });
  assert.deepEqual(changedDrawings(after, after, target), { glyphs: [], more: 0 });
  const a = layerOf(before.glyphs.n, target), b = layerOf(after.glyphs.n, target);
  assert.notEqual(a, b, 'before is drawn from the before font');
  assert.deepEqual(nodeMoves(a, b), { marks: [{ x: 84, y: 0 }], largest: 4 });
  assert.deepEqual(nodeMoves(a, a), { marks: [], largest: null });
  const html = beforeAfterHtml({ before, after, changes: changedDrawings(before, after, target), escape: escapeHtml });
  assert.equal(count(html, /<svg class="glyph-thumb"/g), 2, 'before and after');
  assert.equal(count(html, /glyph-thumb-mark/g), 1, 'one moved node marked');
  assert.match(html, /n \(Light\) · 4\u2009u/);
});

test('the caption gives the largest of several moves', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = s.font, target = s.state.master;
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 3, dy: 0 } }, { op: 'moveNodes', args: { ids: ['n3'], dx: 30, dy: 0 } }], 'Drag');
  const a = layerOf(before.glyphs.n, target), b = layerOf(s.font.glyphs.n, target);
  assert.equal(nodeMoves(a, b).largest, 30);
  assert.equal(nodeMoves(a, b).marks.length, 2);
});

test('an edit to another master is found there, and named in the caption', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = s.font;
  s.canvas.setMaster('m-bold');
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 10, dy: 0 } }], 'Drag');
  const after = s.font;
  assert.notEqual(before, after);
  assert.deepEqual(changedDrawings(before, after, 'm-light').glyphs, [{ name: 'n', targets: ['m-bold'] }]);
  const html = beforeAfterHtml({ before, after, changes: changedDrawings(before, after, 'm-light'), escape: escapeHtml });
  assert.match(html, /n \(Bold\) · 10\u2009u/);
});

test('with an intermediate layer in view, an edit to it is found and drawn from it', () => {
  const rect = (w) => ({ closed: true, points: [[50, 0], [50 + w, 0], [50 + w, 500], [50, 500]] });
  const masters = [{ id: 'L', name: 'Light', metrics: { ascender: 750, descender: -250 } }, { id: 'B', name: 'Bold', metrics: { ascender: 750, descender: -250 } }];
  const layers = { L: makeLayer('s', 'L', 400, [rect(60)]), B: makeLayer('s', 'B', 600, [rect(160)]) };
  const mid = makeLayer('s', 'L', 450, [rect(90)]);
  const designspace = { axes: [], instances: [], extra: [], extraSources: [], intermediates: [{ id: 'i1', name: '{500}', master: 'L', location: {} }] };
  const before = { masters, designspace, glyphs: { s: { name: 's', layers, intermediates: { i1: mid } } } };
  const moved = { ...mid, paths: mid.paths.map((p) => ({ ...p, points: p.points.map((pt, i) => (i === 1 ? { ...pt, x: pt.x + 25 } : pt)) })) };
  const after = { ...before, glyphs: { s: { ...before.glyphs.s, intermediates: { i1: moved } } } };
  assert.equal(layerOf(after.glyphs.s, 'L~i1'), moved, 'the layer in view, not its master');
  assert.deepEqual(changedDrawings(before, after, 'L~i1').glyphs, [{ name: 's', targets: ['L~i1'] }], 'the master itself is unchanged');
  assert.match(beforeAfterHtml({ before, after, changes: changedDrawings(before, after, 'L~i1'), escape: escapeHtml }), /s \(Light \{500\}\) · 25\u2009u/);
});

/** What a strip's captions say. @param {any} before @param {any} after @param {string} view */
const captions = (before, after, view) => [...beforeAfterHtml({ before, after, changes: changedDrawings(before, after, view), escape: escapeHtml }).matchAll(/glyph-(?:pair-caption|more)">([^<]*)/g)].map((m) => m[1]);
/** Set widths, each in one master. @param {any} s @param {[string, string, number][]} rows glyph, layer target, width */
const widths = (s, rows) => s.tools.edit(rows.map(([glyph, master, width]) => ({ op: 'setWidth', glyph, master, allMasters: false, args: { width } })), { why: 'Wider' });

test('a letter that changed in both masters is drawn in both, the one in view first', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = s.font;
  widths(s, [['n', 'm-light', 700], ['n', 'm-bold', 710], ['o', 'm-bold', 710], ['v', 'm-light', 705]]);
  assert.deepEqual(captions(before, s.font, 'm-light'), ['n (Light)', 'n (Bold)', 'v (Light)', 'o (Bold)'], 'those in view first, and the places of one letter together');
  assert.deepEqual(captions(before, s.font, 'm-bold'), ['n (Bold)', 'n (Light)', 'o (Bold)', 'v (Light)']);
});

test('with an intermediate layer in view, each letter is drawn where it changed, and the layer is named', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'Between' });
  const [iid] = Object.keys(s.font.glyphs.n.intermediates), view = `m-light~${iid}`, before = s.font, name = s.font.designspace.intermediates[0].name;
  widths(s, [['n', 'm-light', 700], ['n', 'm-bold', 710], ['o', 'm-light', 700], ['o', 'm-bold', 710]]);
  assert.deepEqual(captions(before, s.font, view), ['o (Light)', 'o (Bold)', 'n (Light)', 'n (Bold)'], 'n changed in its masters alone; o has no layer there');
  const then = s.font;
  widths(s, [['o', 'm-light', 720]]);
  assert.deepEqual(captions(then, s.font, view), ['o (Light)'], 'once, not as the layer in view and as its master');
  const last = s.font;
  widths(s, [['n', view, 650], ['n', 'm-light', 720]]);
  assert.deepEqual(captions(last, s.font, view), [`n (Light ${name})`, 'n (Light)']);
});

test('a letter that loses its layer in view is drawn from that layer to its master; a master that goes keeps its name', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'Between' });
  const [iid] = Object.keys(s.font.glyphs.n.intermediates), view = `m-light~${iid}`;
  s.tools.edit([{ op: 'moveNodes', glyph: 'n', master: view, allMasters: false, args: { ids: ['n2'], dx: 25, dy: 0 } }], { why: 'Move' });
  const before = s.font;
  s.tools.edit([{ op: 'deleteIntermediate', args: { glyph: 'n', id: iid } }], { why: 'Gone' });
  assert.deepEqual(captions(before, s.font, view), ['n (Light) · 25\u2009u'], 'from the layer to the master it shows now');
  const { 'm-bold': _gone, ...layers } = before.glyphs.n.layers;
  const without = { ...before, masters: before.masters.filter((/** @type {any} */ m) => m.id !== 'm-bold').concat({ ...before.masters[0], id: 'm-new', name: 'New' }), glyphs: { ...before.glyphs, n: { ...before.glyphs.n, layers } } };
  assert.deepEqual(captions(before, without, 'm-bold'), ['n (Bold)']);
  // A glyph that is a new object with the layers it had draws nothing.
  assert.deepEqual(captions(before, { ...before, glyphs: { ...before.glyphs, n: { ...before.glyphs.n } } }, 'm-light'), []);
});

test('of several masters that changed, the one in view and the one farthest from it on the axes are drawn', () => {
  const rect = (/** @type {number} */ w) => ({ closed: true, points: /** @type {[number, number][]} */ ([[50, 0], [50 + w, 0], [50 + w, 500], [50, 500]]) });
  const ids = ['L', 'B', 'R'], places = /** @type {Record<string, number>} */ ({ L: 300, B: 700, R: 400 });
  const still = /** @type {Record<string, any>} */ (Object.fromEntries(ids.map((id) => [id, makeLayer('s', id, 400, [rect(60)])])));
  const fontOf = (/** @type {string[]} */ moved, placed = true) => /** @type {any} */ ({ masters: ids.map((id) => ({ id, name: id, metrics: {}, ...(placed ? { location: { wght: places[id], opsz: 12 } } : {}) })), glyphs: { s: { name: 's', layers: Object.fromEntries(ids.map((id) => [id, moved.includes(id) ? makeLayer('s', id, 400, [rect(65)]) : still[id]])) } } });
  const targets = (/** @type {string[]} */ moved, /** @type {string} */ view, placed = true) => changedDrawings(fontOf([], placed), fontOf(moved, placed), view).glyphs.map((g) => g.targets.join(' ')).join();
  assert.equal(targets(ids, 'L'), 'L B', 'the Bold, though the Regular was added last');
  assert.equal(targets(ids, 'B'), 'B L');
  assert.equal(targets(ids, 'R'), 'R B');
  assert.equal(targets(['L', 'R'], 'L'), 'L R');
  assert.equal(targets(['B', 'R'], 'L'), 'B R', 'the first that changed, when the one in view did not');
  assert.equal(targets([], 'L'), '');
  assert.equal(targets(ids, 'L', false), 'L R', 'with no places, the last in the list');
  // Each axis counts by its own span, so a whole slant of 1 outweighs 200 units of weight.
  const two = /** @type {any} */ ({ L: { wght: 300, slnt: 0 }, B: { wght: 340, slnt: 1 }, R: { wght: 500, slnt: 0.1 } });
  const onTwo = (/** @type {any} */ f) => ({ ...f, masters: f.masters.map((/** @type {any} */ m) => ({ ...m, location: two[m.id] })) });
  assert.deepEqual(changedDrawings(onTwo(fontOf([])), onTwo(fontOf(ids)), 'L').glyphs[0].targets, ['L', 'B'], '1.2 of the two spans, against 1.1');
});

test('at most THUMBS_MAX letters are drawn, each in its places, and the rest counted; a font of one master names none', () => {
  const layer = (/** @type {string} */ m, /** @type {number} */ w) => makeLayer('x', m, w, []);
  const fontOf = (/** @type {number} */ w, /** @type {string[]} */ ids) => /** @type {any} */ ({ masters: ids.map((id, i) => ({ id, name: id, metrics: { ascender: 700 + 100 * i, descender: -200 } })), glyphs: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((name) => [name, { name, layers: Object.fromEntries(ids.map((id) => [id, layer(id, w)])) }])) });
  assert.equal(THUMBS_MAX, 3);
  assert.deepEqual(captions(fontOf(400, ['L', 'B']), fontOf(410, ['L', 'B']), 'L'), ['a (L)', 'a (B)', 'b (L)', 'b (B)', 'c (L)', 'c (B)', '+2 more']);
  assert.deepEqual(captions(fontOf(400, ['L']), fontOf(410, ['L']), 'L'), ['a', 'b', 'c', '+2 more']);
  const html = beforeAfterHtml({ before: fontOf(400, ['L', 'B']), after: fontOf(410, ['L', 'B']), changes: { glyphs: [{ name: 'a', targets: ['L', 'B'] }], more: 0 }, escape: escapeHtml });
  assert.deepEqual([...html.matchAll(/viewBox="-40 (-\d+)/g)].map((m) => m[1]), ['-740', '-740', '-840', '-840'], 'each on its own master\'s heights');
  assert.equal(captions(fontOf(400, ['L']), fontOf(400, ['L']), 'L').length, 4, 'a layer that is a new object counts as changed');
  const same = fontOf(400, ['L']);
  assert.equal(beforeAfterHtml({ before: same, after: same, changes: changedDrawings(same, same, 'L'), escape: escapeHtml }), '');
});

test('a letter that is new, and one that is gone', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = s.font, { n, ...rest } = before.glyphs;
  assert.deepEqual(captions({ ...before, glyphs: rest }, before, 'm-light'), ['n (Light) · new', 'n (Bold) · new']);
  assert.deepEqual(captions(before, { ...before, glyphs: rest }, 'm-light'), []);
  assert.ok(n);
});

test('the trace summary counts steps, edits and failures', () => {
  assert.equal(traceSummary({ read: 1, edit: 0, failed: 0 }), '1 step');
  assert.equal(traceSummary({ read: 2, edit: 1, failed: 1 }), '4 steps · 1 edit · 1 failed');
});
