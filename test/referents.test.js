// "This", "these" and "it" with and without a selection, and the selection as chat context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat } from '../src/agent/chat.js';
import { turnEvents } from './support/sse.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('with nothing selected, "these" is the glyphs in view and "this" the glyph in view', () => {
  const s = fresh();
  const c = s.tools.context();
  assert.deepEqual(c.inView, ['v', 'n', 'o']);
  assert.deepEqual(c.referents.these, { source: 'glyphs in view', glyphs: ['v', 'n', 'o'], master: 'Light' });
  assert.deepEqual(c.referents.this, { source: 'glyph in view', glyphs: ['n'], master: 'Light' });
  assert.equal(c.referents.order[0], 'selection');
});

test('the glyphs in view follow the text line when one is set', () => {
  const s = fresh();
  s.canvas.setLine(['o', 'n', 'x']); // x does not exist and is left out
  assert.deepEqual(s.tools.context().inView, ['o', 'n']);
  s.canvas.setLine(['o', 'v']); // the glyph being edited is always in view
  assert.deepEqual(s.glyphsInView(), ['o', 'v', 'n']);
  s.canvas.setLine(null);
  assert.deepEqual(s.glyphsInView(), ['v', 'n', 'o']);
});

test('a selection wins over the glyphs in view, by address', () => {
  const s = fresh();
  s.canvas.setSelection(['n1', 'n2', 'h3']);
  const r = s.tools.context().referents;
  assert.equal(r.these.source, 'selection');
  assert.deepEqual(r.these.targets, ['n/Light/n1', 'n/Light/n2', 'n/Light/h3']);
  assert.equal(r.these.summary, '3 points selected · n / Light');
  assert.equal(r.this, r.these);
});

test('a highlighted find result comes after the selection and before the glyphs in view', async () => {
  const s = fresh();
  await s.tools.find('all / Light >> corner[concave]', { inPool: false });
  let r = s.tools.context().referents;
  assert.equal(r.these.source, 'find');
  assert.equal(r.these.set, '$c1');
  assert.ok(r.these.count > 0);
  s.canvas.setSelection(['n1']);
  assert.equal(s.tools.context().referents.these.source, 'selection');
  s.canvas.setSelection([]);
  s.canvas.clearHighlight();
  r = s.tools.context().referents;
  assert.equal(r.these.source, 'glyphs in view');
});

test('removing the chip leaves the selection out of the chat until the selection changes', () => {
  const s = fresh();
  assert.equal(s.selectionContext(), null);
  s.canvas.setSelection(Array.from({ length: 16 }, (_, i) => (i % 2 ? `h${i}` : `n${i}`)));
  const c = s.selectionContext();
  assert.equal(c.label, '16 points selected · n / Light');
  assert.match(c.note, /^\[Selection when this message was sent\] 16 points in n \/ Light: n\/Light\/n0 /);
  s.canvas.setSelectionInChat(false);
  assert.equal(s.selectionContext(), null);
  const ctx = s.tools.context();
  assert.equal(ctx.selectionLeftOutOfChat, true);
  assert.equal(ctx.referents.these.source, 'glyphs in view');
  s.canvas.setSelection(['n1']);
  assert.equal(s.selectionContext().label, '1 point selected · n / Light');
});

test('the chip counts segments and components apart from points', () => {
  const s = fresh();
  s.canvas.setSelection(['s3', 's5', 'c1', 'n2']);
  assert.equal(s.selectionContext().label, '1 point, 2 segments, 1 component selected · n / Light');
});

test('send puts the context note ahead of the text in one user message, and keeps it', async () => {
  const s = fresh();
  const requests = [];
  const turns = [turnEvents([{ type: 'text', text: 'Taking "these" as the 2 selected points.' }]), turnEvents([{ type: 'text', text: 'Ok.' }])];
  const chat = createChat({ session: s, transport: async function* (m) { requests.push(structuredClone(m)); yield* turns.shift(); } });
  s.canvas.setSelection(['n1', 'n2']);
  assert.equal(await chat.send('move these up', { context: s.selectionContext().note }), true);
  // The note goes just ahead of the request (after the skill catalog, when there is one).
  const blocks = requests[0][0].content;
  assert.ok(blocks.every((b) => b.type === 'text'));
  assert.match(blocks.at(-2).text, /^\[Selection when this message was sent\] 2 points in n \/ Light: n\/Light\/n1 n\/Light\/n2\./);
  assert.equal(blocks.at(-1).text, 'move these up');
  // Without context the message is plain text, and the earlier note stays as it was sent.
  assert.equal(await chat.send('thanks'), true);
  assert.deepEqual(requests[1][0], requests[0][0]);
  assert.equal(requests[1][2].content, 'thanks'); // no note: plain text
});
