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
  assert.throws(() => s.undoTurn('undo', 1), /"Between" came between that answer's edits, so undo step by step\. Nothing was changed/);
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
    const r = await replayScript(t, { registry, run: (line, opts) => runCommand(again, line, { record: false, ...opts }) });
    assert.deepEqual(r.failures, []);
    assert.equal(widthOf(again), 610);
    assert.equal(again.state.undoStack.length, 1);
  }
});

/** Replays both copies of a session's script from start, and hands each session it left to check. */
async function replayed(/** @type {any} */ s, /** @type {any} */ start, /** @type {(again: any) => void} */ check) {
  const { text, committed } = await s.scriptFile();
  for (const t of [text, committed]) {
    const again = fresh();
    again.loadFont(structuredClone(start), { glyph: 'n' });
    const r = await replayScript(t, { registry, run: (line, opts) => runCommand(again, line, { record: false, ...opts }) });
    assert.deepEqual(r.failures, []);
    check(again);
  }
}

test('undo and redo of an answer that moved the view or the selection replay to the same font', async () => {
  for (const [undo, redo] of [[(/** @type {any} */ s) => s.undoTurn('undo', 1), (/** @type {any} */ s) => s.undoTurn('redo', 1)], [(/** @type {any} */ s) => runCommand(s, 'undo --turn'), (/** @type {any} */ s) => runCommand(s, 'redo --turn')]]) {
    const s = fresh();
    const start = structuredClone(s.font);
    s.loadFont(structuredClone(start), { glyph: 'n' });
    await chatOf(s, [[['edit', { steps: [{ op: 'createGlyph', args: { glyph: 'zz' } }], why: 'New' }], ['edit', { steps: [{ op: 'setWidth', glyph: 'n', args: { width: 610 } }], why: 'n' }]], []]).send('go');
    await runCommand(s, 'glyph n');
    await undo(s);
    await redo(s);
    await runCommand(s, 'edit setWidth width=333 -- Here');
    const widths = (/** @type {any} */ x) => ['n', 'zz'].map((g) => x.font.glyphs[g].layers['m-light'].width);
    await replayed(s, start, (again) => assert.deepEqual(widths(again), widths(s)));
  }
  const s = fresh();
  const start = structuredClone(s.font);
  s.loadFont(structuredClone(start), { glyph: 'n' });
  const ids = () => s.font.glyphs.n.layers['m-light'].paths[0].points.map((/** @type {any} */ p) => p.id);
  const was = new Set(ids());
  await chatOf(s, [[['edit', { steps: [{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], why: 'Point' }], edit(610, 'Width')], []]).send('go');
  await runCommand(s, `select --ids ${ids().find((/** @type {string} */ id) => !was.has(id))}`);
  s.undoTurn('undo', 1);
  await replayed(s, start, (again) => assert.equal(again.state.undoStack.length, 0));
});

test('a step the agent took back itself stays undone through Undo all and Redo all, until it is redone alone', async () => {
  const s = fresh();
  await chatOf(s, [[edit(610, 'A'), edit(650, 'Slip'), ['history', { action: 'undo' }]], []]).send('tighten');
  s.undoTurn('undo', 1);
  const line = () => turnLine(turnState(s.state, 1));
  assert.deepEqual([line().text, line().button], ['1 edit undone', 'Redo']);
  assert.deepEqual(s.undoTurn('redo', 1), { redo: ['A'] });
  assert.equal(widthOf(s), 610, 'back to the font the answer left');
  await assert.rejects(runCommand(s, 'redo --turn'), /no step left to redo/);
  await runCommand(s, 'redo');
  assert.deepEqual([line().text, line().button], ['2 edits', 'Undo all'], 'redone by the designer, it is the answer\'s again');
});

test('what is in the way is said as it is: after, between, or before on redo', async () => {
  const s = fresh();
  const chat = chatOf(s, [[edit(610, 'A')], [edit(612, 'B')], []], (i) => { if (i === 1) s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], 'Between'); });
  await chat.send('tighten');
  assert.throws(() => s.undoTurn('undo', 1), /"Between" came between that answer's edits, so undo step by step\. Nothing was changed/);
  const r = fresh();
  await chatOf(r, [[edit(610, 'A')], []]).send('tighten');
  r.undoTurn('undo', 1);
  r.undoTurn('redo', 1);
  await runCommand(r, 'edit setWidth width=700 -- Later');
  await runCommand(r, 'undo');
  await runCommand(r, 'undo');
  await assert.doesNotReject(runCommand(r, 'redo --turn'));
  const q = fresh();
  await runCommand(q, 'edit setWidth width=590 -- Earlier');
  await chatOf(q, [[edit(610, 'A')], []]).send('tighten');
  await runCommand(q, 'undo');
  await runCommand(q, 'undo');
  assert.throws(() => q.undoTurn('redo', 1), /"Earlier" comes before that answer's edits, so redo it first/);
  await assert.rejects(runCommand(q, 'undo --turn 3'), /takes the agent's newest answer and nothing after it, not "3"/);
});

test('no listener runs while an answer is half undone', async () => {
  const s = fresh();
  await chatOf(s, [[edit(610, 'A'), edit(612, 'B')], []]).send('tighten');
  const seen = /** @type {number[]} */ ([]);
  s.subscribe(() => seen.push(s.state.undoStack.length));
  s.undoTurn('undo', 1);
  assert.deepEqual([...new Set(seen)], [0]);
});

test('a call made inside another has no number of its own', () => {
  const s = fresh();
  s.asCaller('agent', () => s.asCaller('agent', () => s.tools.edit([{ op: 'setWidth', args: { width: 610 } }], { why: 'Inner' })), { turn: 4 });
  assert.equal(s.state.undoStack.at(-1).turn, undefined);
});

test('a script line replayed during an answer is not part of it', async () => {
  const s = fresh();
  const chat = chatOf(s, [[edit(610, 'A')], [edit(612, 'B')], []]);
  // "# by agent" runs the next line as the agent, while the answer is open.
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
  assert.deepEqual(says(), ['The agent undid "Mine"', '', null, '']);
  s.loadFont(createSampleFont());
  assert.deepEqual(s.state.turnUndid, [], 'another font starts empty');
  const only = fresh();
  await runCommand(only, 'edit setWidth width=590 -- Mine');
  await chatOf(only, [[undo], []]).send('take that back');
  assert.equal(turnLine(turnState(only.state, 1)).text, 'The agent undid "Mine"', 'an answer that only undid says so');
});

test('a step the agent undid and redid in the same answer is not called undone', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[['history', { action: 'undo' }], ['history', { action: 'redo' }], edit(610, 'A')], []]).send('look');
  assert.deepEqual(turnState(s.state, 1), { applied: 1, undone: 0, undid: [], redid: [] });
});

test("the chat's line reads well for one step and for several, undone, redone or both", () => {
  const says = (/** @type {string[]} */ undid, /** @type {string[]} */ redid) => [0, 1].map((applied) => { const l = turnLine({ applied, undone: 0, undid, redid }); return applied ? l.note : l.text; });
  assert.deepEqual(says([], []), ['No edits left to undo', '']);
  assert.deepEqual(says(['A', 'B'], []), ['The agent undid "A" and "B"', 'The agent also undid "A" and "B", which stay undone.']);
  assert.deepEqual(says(['A'], ['B', 'C']), ['The agent undid "A", and redid "B" and "C"', 'The agent also undid "A", which stays undone, and redid "B" and "C", which stay applied.']);
  assert.deepEqual(says([], ['A', 'B', 'C']), ['The agent redid "A", "B" and "C"', 'The agent also redid "A", "B" and "C", which stay applied.']);
});

test("the chat's line names a step the agent redid, for as long as it is applied", async () => {
  const says = (/** @type {any} */ s, turn = 1) => { const l = turnLine(turnState(s.state, turn)); return [l.text, l.button, l.note]; };
  const redo = ['history', { action: 'redo' }];
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await runCommand(s, 'undo');
  await chatOf(s, [[redo, edit(610, 'A')], []]).send('bring it back, and tighten');
  assert.deepEqual(says(s), ['1 edit', 'Undo', 'The agent also redid "Mine", which stays applied.']);
  s.undoTurn('undo', 1);
  assert.equal(widthOf(s), 590, 'undoing the answer leaves it, as the line said');
  const only = fresh();
  await runCommand(only, 'edit setWidth width=590 -- Mine');
  await runCommand(only, 'undo');
  await chatOf(only, [[redo], []]).send('bring it back');
  assert.deepEqual(says(only), ['The agent redid "Mine"', '', '']);
  await runCommand(only, 'undo');
  assert.deepEqual(says(only), ['No edits left to undo', '', '']);
  await runCommand(only, 'redo');
  assert.deepEqual(says(only), ['The agent redid "Mine"', '', ''], 'back as the answer left it');
});

test('undo and redo with nothing to take, and what they tell the app', async () => {
  const s = fresh();
  assert.deepEqual([s.tools.history('undo'), s.tools.history('redo')], [{ undo: null }, { redo: null }]);
  await runCommand(s, 'edit createGlyph char=K -- New');
  const seen = /** @type {string[]} */ ([]);
  s.subscribe((/** @type {string} */ why) => seen.push(why));
  s.tools.history('undo');
  assert.deepEqual(seen, ['history', 'glyph'], 'the glyph in view went, so the view is told');
  s.tools.edit([{ op: 'addMaster', args: { name: 'Wide', location: { wght: 900 }, copy: 'empty' } }], { why: 'Wide' });
  await runCommand(s, 'master Wide');
  seen.length = 0;
  s.tools.history('undo');
  assert.ok(seen.includes('master'), `the master in view went, so the view is told: ${seen}`);
});
