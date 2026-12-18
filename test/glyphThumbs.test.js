// Glyphs drawn small in the chat (src/agent/glyphThumbs.js) and the trace's summary line
// (src/agent/chatPanel.js): which glyphs a step changed and where, which nodes moved, and the markup drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { makeLayer } from '../src/core/model.js';
import { changedGlyphs, changedView, nodeMoves, layerOf, beforeAfterHtml, THUMBS_MAX } from '../src/agent/glyphThumbs.js';
import { traceSummary } from '../src/agent/chatPanel.js';
import { escapeHtml } from '../src/core/html.js';

const count = (html, re) => (html.match(re) ?? []).length;

test('a drag changes one glyph, and only its moved nodes are marked', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = s.font, target = s.state.master;
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], 'Drag');
  const after = s.font;
  assert.deepEqual(changedGlyphs(before, after, target), ['n']);
  assert.deepEqual(changedGlyphs(after, after, target), []);
  const a = layerOf(before.glyphs.n, target), b = layerOf(after.glyphs.n, target);
  assert.notEqual(a, b, 'before is drawn from the before font');
  assert.deepEqual(nodeMoves(a, b), { marks: [{ x: 84, y: 0 }], largest: 4 });
  assert.deepEqual(nodeMoves(a, a), { marks: [], largest: null });
  const html = beforeAfterHtml({ before, after, target, names: ['n'], escape: escapeHtml });
  assert.equal(count(html, /<svg class="glyph-thumb"/g), 2, 'before and after');
  assert.equal(count(html, /glyph-thumb-mark/g), 1, 'one moved node marked');
  assert.match(html, /n · 4\u2009u/);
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
  assert.deepEqual(changedGlyphs(before, after, 'm-light'), [], 'Light is unchanged');
  assert.deepEqual(changedGlyphs(before, after, 'm-bold'), ['n']);
  assert.deepEqual(changedView(before, after, 'm-light'), { target: 'm-bold', names: ['n'] });
  assert.equal(changedView(after, after, 'm-light'), null);
  const html = beforeAfterHtml({ before, after, target: 'm-bold', names: ['n'], escape: escapeHtml, masterLabel: 'Bold' });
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
  assert.deepEqual(changedGlyphs(before, after, 'L~i1'), ['s']);
  assert.deepEqual(changedGlyphs(before, after, 'L'), [], 'the master itself is unchanged');
  assert.deepEqual(changedView(before, after, 'L~i1'), { target: 'L~i1', names: ['s'] });
  assert.match(beforeAfterHtml({ before, after, target: 'L~i1', names: ['s'], escape: escapeHtml }), /s · 25\u2009u/);
});

test('at most THUMBS_MAX glyphs are drawn and the rest counted; no glyph draws nothing', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const names = Array.from({ length: THUMBS_MAX + 2 }, () => 'n');
  const html = beforeAfterHtml({ before: s.font, after: s.font, target: s.state.master, names, escape: escapeHtml });
  assert.equal(count(html, /class="glyph-pair"/g), THUMBS_MAX);
  assert.match(html, /\+2 more/);
  assert.equal(beforeAfterHtml({ before: s.font, after: s.font, target: s.state.master, names: [], escape: escapeHtml }), '');
});

test('the trace summary counts steps, edits and failures', () => {
  assert.equal(traceSummary({ read: 1, edit: 0, failed: 0 }), '1 step');
  assert.equal(traceSummary({ read: 2, edit: 1, failed: 1 }), '4 steps · 1 edit · 1 failed');
});
