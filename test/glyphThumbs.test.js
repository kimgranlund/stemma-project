// Glyphs drawn small in the chat (src/agent/glyphThumbs.js) and the trace's summary line
// (src/agent/chatPanel.js): which glyphs a step changed, which nodes moved, and the markup drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { changedGlyphs, movedNodes, largestMove, layerOf, beforeAfterHtml, THUMBS_MAX } from '../src/agent/glyphThumbs.js';
import { traceSummary } from '../src/agent/chatPanel.js';
import { escapeHtml } from '../src/core/html.js';

test('a drag changes one glyph, and only its moved nodes are marked', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = s.font, master = s.state.master;
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], 'Drag');
  const after = s.font;
  assert.deepEqual(changedGlyphs(before, after, master), ['n']);
  assert.deepEqual(changedGlyphs(after, after, master), []);
  const a = layerOf(before.glyphs.n, master), b = layerOf(after.glyphs.n, master);
  assert.equal(movedNodes(a, b).length, 1);
  assert.equal(largestMove(a, b), 4);
  assert.equal(largestMove(a, a), null);
  const html = beforeAfterHtml({ before, after, master, names: ['n'], escape: escapeHtml });
  assert.equal((html.match(/<svg class="glyph-thumb"/g) ?? []).length, 2, 'before and after');
  assert.equal((html.match(/glyph-thumb-mark/g) ?? []).length, 1, 'one moved node marked');
  assert.match(html, /n · 4\u2009u/);
});

test('past THUMBS_MAX glyphs the strip counts the rest, and no glyph draws nothing', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const names = Array.from({ length: THUMBS_MAX + 2 }, () => 'n');
  const html = beforeAfterHtml({ before: s.font, after: s.font, master: s.state.master, names, escape: escapeHtml });
  assert.match(html, /\+2 more/);
  assert.equal(beforeAfterHtml({ before: s.font, after: s.font, master: s.state.master, names: [], escape: escapeHtml }), '');
});

test('the trace summary counts steps, edits and failures', () => {
  assert.equal(traceSummary({ read: 1, edit: 0, failed: 0 }), '1 step');
  assert.equal(traceSummary({ read: 2, edit: 1, failed: 1 }), '4 steps · 1 edit · 1 failed');
});
