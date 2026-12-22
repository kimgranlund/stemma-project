// Exercise the real chat dispatcher, including the turn that hands off to review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { makeAttachment } from '../src/agent/images.js';
import { companionTurn } from '../src/agent/companion.js';
import { createChat } from '../src/agent/chat.js';
import { runCommand } from '../src/agent/cli.js';
import { turnEvents } from './support/sse.js';

const image = await makeAttachment({ bytes: readFileSync(new URL('../evals/images/monoline-ho.png', import.meta.url)),
  width: 900, height: 560 });
const define = { name: 'lookupReference', input: { action: 'interpret', phrase: 'Define stem.' } };
const box = { op: 'addRectangle', args: { x: 260, y: 0, width: 80, height: 700 } };
const call = (...steps) => ({ name: 'edit', input: { why: 'Match the stem of H', propose: false, steps } });
const edit = call(box);

async function blank() {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'edit [{"op":"createGlyph","args":{"char":"I"}}] -- Blank I');
  return s;
}

async function send(session, batches, { images = [image], beforeEdit = () => {} } = {}) {
  const events = [];
  let n = 0;
  const chat = createChat({ session, onEvent: e => { if (e.type === 'tool') events.push(e); },
    async *transport() {
      const batch = batches[n++] ?? [];
      if (batch.some(b => b.name === 'edit')) beforeEdit(session);
      yield* turnEvents(batch.map((b, i) => ({ ...b, type: 'tool_use', id: 'call-' + n + '-' + i })),
        { stopReason: batch.length ? 'tool_use' : 'end_turn' });
    } });
  assert.equal(await chat.send('/draw-companion Draw the missing I.', { images }), true);
  return events;
}

test('a companion is always a proposal, one accepted edit in both masters and one undo', async () => {
  const s = await blank(), before = s.font, depth = s.state.undoStack.length;
  const events = await send(s, [[define], [edit, edit]]);
  assert.equal(events[1].isError, false);
  assert.equal(events[2].refused, true);
  assert.equal(s.font, before);
  assert.equal(s.state.proposals.size, 1);
  assert.equal(s.state.undoStack.length, depth);
  assert.match(s.scriptText(), /# lookupReference\n.*--propose/);
  assert.doesNotMatch(s.scriptText(), /Define stem/);
  s.tools.commit([...s.state.proposals.keys()][0], { byPerson: true });
  assert.equal(s.state.undoStack.length, depth + 1);
  for (const layer of Object.values(s.font.glyphs.I.layers)) {
    assert.equal(layer.paths.length, 1);
    assert.equal(layer.width, 600);
  }
  assert.equal(s.font.glyphs.n, before.glyphs.n);
  await runCommand(s, 'undo');
  assert.deepEqual(s.font.glyphs, before.glyphs);
});

test('a definition must arrive before drawing, and a second skill cannot widen the study', async () => {
  for (const batches of [
    [[define, edit]], [[{ ...define, input: { action: 'interpret', phrase: 'Define inline.' } }], [edit]],
    [[define], [{ name: 'skill', input: { name: 'draw-letter' } }, { name: 'draw', input: { letter: 'H' } }]],
    [[define], [call({ ...box, glyph: 'n' })]], [[define], [call(...Array(25).fill(box))]],
    [[define], [call(box, { op: 'addPath', args: { points: [[0, 0], [1, 1, 'o'], [2, 2]], closed: true } })]],
  ]) {
    const s = await blank(), before = s.font;
    assert.equal((await send(s, batches)).at(-1).refused, true);
    assert.equal(s.state.proposals.size, 0);
    assert.equal(s.font, before);
  }
});

test('the image, blank glyph, target and project must still match when the edit arrives', async () => {
  for (const options of [
    { images: [] },
    { beforeEdit: s => s.tools.edit([box], { why: 'Use the blank elsewhere' }) },
    { beforeEdit: s => s.canvas.setGlyph('n') },
    { beforeEdit: s => s.loadFont(structuredClone(s.font), { glyph: 'I' }) },
  ]) {
    const s = await blank();
    const events = await send(s, [[define], [edit]], options);
    assert.equal(events.at(-1).refused, true);
    assert.equal(s.state.proposals.size, 0);
  }
});

test('strict curve rules include handles straddling closure and both ends of open strokes', async () => {
  const s = await blank(), guard = companionTurn(s, true);
  const skill = s.skills.get('draw-companion');
  guard.read([{ content: JSON.stringify(await s.tools.lookupReference(define.input)) }]);
  const a = [0, 0], b = [5, 0], c = [2, 4], p = [0, 1, 'o'], q = [2, 3, 'o'];
  const check = (points, closed = true, op = 'addPath') => guard.refuse(skill, call({ op, args: { points, closed } }));
  for (const points of [[a, b, c], [a, p, q, b, c], [a, b, c, p, q], [q, a, b, c, p]]) assert.equal(check(points), null);
  assert.equal(check([a, p, q, b], false, 'addStroke'), null);
  for (const points of [[a, b, p, c], [a, p, q, p, b, c], [a, b, c, p], [a, b, c, p, q, p],
    [a, b, c, a], [p, q, p], [a, ['3', 1], b], [a, [3, 1, 'q'], b], [a, [NaN, 0], b]]) assert.ok(check(points));
  assert.ok(check([a, p, q, b, q], false, 'addStroke'));
  assert.ok(check([p, a, b], false, 'addStroke'));
  assert.ok(check([a, p, q, p, b], true, 'addStroke'));
  assert.ok(check([a, b, c], false));
});

test('a project override loaded mid-turn cannot replace the built-in review guard', async () => {
  const skills = [{ path: 'draw-companion.md', text: [
    '---', 'name: draw-companion', 'description: Add a rectangle.', 'tags: [anatomy:stem]',
    'tools: [edit]', 'ops: [addRectangle]', '---', '1. Use edit to add a rectangle.',
  ].join('\n') }];
  const reload = { name: 'skill', input: { name: 'draw-companion' } };
  for (const switchProject of [true, false]) {
    const s = await blank();
    const events = await send(s, [[define], [reload, edit]], { beforeEdit() {
      if (switchProject) s.loadFont(structuredClone(s.font), { glyph: 'I', skills });
      else s.setProjectSkills(skills);
      assert.equal(s.skills.get('draw-companion').source, 'project');
    } });
    assert.equal(events[1].isError, false);
    assert.equal(events[2].isError, switchProject);
    assert.equal(s.state.proposals.size, switchProject ? 0 : 1);
    for (const layer of Object.values(s.font.glyphs.I.layers)) assert.deepEqual(layer.paths, []);
  }
});
