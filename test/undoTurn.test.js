// Undo and redo of one answer (#702; docs/design/undo-authors.md, "Undo a turn").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat } from '../src/agent/chat.js';
import { registry } from '../src/kernel/index.js';
import { runCommand } from '../src/agent/cli.js';
import { replayScript } from '../src/agent/scriptFile.js';
import { turnLine, turnState } from '../src/agent/turnSteps.js';
import { turnEvents } from './support/sse.js';
import { setup } from './support/files.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const edit = (/** @type {number} */ width, /** @type {string} */ why) => ['edit', { steps: [{ op: 'setWidth', args: { width } }], why }];
const widthOf = (/** @type {any} */ s) => s.font.glyphs.n.layers[s.state.master].width;
const labels = (/** @type {any} */ s) => s.tools.history('list');

/** A chat that answers with these rounds of tool calls, then ends; before(i) runs as round i is asked for. */
function chatOf(/** @type {any} */ session, /** @type {any[][]} */ rounds, before = (/** @type {number} */ _i) => {}) {
  let i = 0;
  const transport = async function* () {
    before(i);
    const calls = rounds[i++];
    yield* calls.length
      ? turnEvents(calls.map(([name, input], k) => ({ type: 'tool_use', id: `t${i}_${k}`, name, input })), { stopReason: 'tool_use' })
      : turnEvents([{ type: 'text', text: 'Done.' }]);
  };
  return createChat({ session, transport });
}

test('undo takes back one answer and no more, newest first; redo brings it back', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  const chat = chatOf(s, [[edit(600, 'A')], [], [edit(610, 'B'), edit(612, 'C')], [edit(614, 'D')], []]);
  await chat.send('one');
  await chat.send('two');
  const steps = [...s.state.undoStack];
  assert.deepEqual(s.undoTurn('undo', 2), { undo: ['D', 'C', 'B'] });
  assert.equal(widthOf(s), 600, 'the first answer stays');
  assert.deepEqual(s.undoTurn('redo', 2), { redo: ['B', 'C', 'D'] });
  assert.equal(widthOf(s), 614);
  assert.ok(steps.every((e, i) => e === s.state.undoStack[i]), 'the same steps, not copies: the save state holds them');
});

test('a later edit in the way: nothing changes, and it is named', async () => {
  const s = fresh();
  const chat = chatOf(s, [[edit(610, 'A')], [edit(612, 'B')], []], (i) => { if (i === 1) s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], 'Between'); });
  await chat.send('tighten');
  const was = s.font;
  assert.throws(() => s.undoTurn('undo', 1), /"Between" came after that answer's edits, so undo it first\. Nothing was changed/);
  await runCommand(s, 'edit setWidth width=700 -- Mine after');
  const then = s.font, script = s.scriptText();
  assert.throws(() => s.undoTurn('undo', 1), /"Mine after" came after/);
  assert.equal(s.font, then);
  assert.notEqual(then, was);
  assert.equal(s.scriptText(), script, 'a refused click writes no line');
  // The last answer by name: the designer's own step is the next one.
  await assert.rejects(runCommand(s, 'undo --turn'), /"Mine after", is not one the agent made while it answered/);
  assert.equal(s.font, then);
});

test('undo --turn and redo --turn, and an empty stack', async () => {
  const s = fresh();
  await assert.rejects(runCommand(s, 'undo --turn'), /there is nothing to undo/);
  await chatOf(s, [[edit(610, 'A'), edit(612, 'B')], []]).send('tighten');
  assert.deepEqual(await runCommand(s, 'undo --turn'), { undo: ['B', 'A'] });
  assert.deepEqual(await runCommand(s, 'redo --turn'), { redo: ['A', 'B'] });
  assert.deepEqual(await runCommand(s, 'undo'), { undo: 'B' }, 'plain undo still takes one step');
  assert.throws(() => s.undoTurn('undo', 7), /no step left to undo/);
  await assert.rejects(s.asCaller('mcp', () => runCommand(s, 'undo --turn'), { untilSettled: true }), /may list the history but not undo/);
});

test('the script holds plain undo lines, and replays to the same font in the whole and the committed copy', async () => {
  const s = fresh();
  const start = structuredClone(s.font);
  s.loadFont(structuredClone(start), { glyph: 'n' });
  await chatOf(s, [[edit(610, 'A'), edit(612, 'B')], [], [edit(620, 'C'), edit(622, 'D')], []]).send('one');
  s.undoTurn('undo', 1);
  s.undoTurn('redo', 1);
  await runCommand(s, 'undo --turn');
  await runCommand(s, 'redo');
  const { text, committed } = await s.scriptFile();
  for (const t of [text, committed]) {
    assert.deepEqual(t.split('\n').filter((l) => /^(undo|redo)/.test(l)), ['undo', 'undo', 'redo', 'redo', 'undo', 'undo', 'redo']);
    const again = fresh();
    again.loadFont(structuredClone(start), { glyph: 'n' });
    const r = await replayScript(t, { registry, run: (line) => runCommand(again, line, { record: false }) });
    assert.deepEqual(r.failures, []);
    assert.equal(widthOf(again), 610);
    assert.equal(again.state.undoStack.length, 1);
  }
});

test('a script line replayed during an answer is not part of it', async () => {
  const s = fresh();
  const chat = chatOf(s, [[edit(610, 'A')], [edit(612, 'B')], []]);
  // "# by agent" runs the next line as the agent, until it settles, while the answer is open.
  let replayed = Promise.resolve();
  s.subscribe((/** @type {string} */ why) => {
    if (why !== 'commit' || s.state.undoStack.at(-1)?.label !== 'A') return;
    replayed = runCommand(s, '# by agent').then(() => runCommand(s, 'edit setWidth width=640 -- Replayed'));
  });
  await chat.send('tighten');
  await replayed;
  assert.deepEqual(s.state.undoStack.map((/** @type {any} */ e) => [e.label, e.by, e.turn ?? null]).sort(), [['A', 'agent', 1], ['B', 'agent', 1], ['Replayed', 'agent', null]]);
});

test('a restore, which waits on the store, keeps its answer\'s number', async () => {
  const { session, run } = setup();
  await run('save');
  await run('checkpoint start');
  await run('edit setWidth width=700 -- Wider');
  await chatOf(session, [[['project', { action: 'restore', name: 'start' }]], []]).send('put it back');
  const top = session.state.undoStack.at(-1);
  assert.deepEqual([top.label, top.by, top.turn], ['Restore start', 'agent', 1]);
});

test('the chat\'s line: what is left to undo, what can be redone, and what the agent undid itself', async () => {
  const s = fresh();
  const says = (turn = 1) => { const l = turnLine(turnState(s.state, turn)); return [l.text, l.button, l.action, l.note]; };
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  const undo = ['history', { action: 'undo' }];
  await chatOf(s, [[undo, edit(610, 'A'), edit(612, 'Slip'), undo, edit(614, 'B')], []]).send('tighten');
  const note = 'The agent also undid "Mine", which stays undone.';
  assert.deepEqual(says(), ['2 edits', 'Undo all', 'undo', note], 'its own slip is not in the note');
  await runCommand(s, 'undo');
  assert.deepEqual(says(), ['1 edit', 'Undo', 'undo', note]);
  await runCommand(s, 'undo');
  assert.deepEqual(says(), ['2 edits undone', 'Redo all', 'redo', '']);
  await runCommand(s, 'edit setWidth width=580 -- Mine again');
  assert.deepEqual(says(), ['No edits left to undo', '', null, '']);
  s.loadFont(createSampleFont());
  assert.deepEqual(s.state.turnUndid, [], 'another font starts empty');
});

test('a step the agent undid and redid in the same answer is not called undone', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[['history', { action: 'undo' }], ['history', { action: 'redo' }], edit(610, 'A')], []]).send('look');
  assert.deepEqual(turnState(s.state, 1), { applied: 1, undone: 0, undid: [] });
});
