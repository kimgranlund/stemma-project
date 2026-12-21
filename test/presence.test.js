// Presence marks (src/ui/presence.js; docs/design/ui-components.md, decision of 21 December 2026): the glyphs the
// chat's last answer changed, by id, from the session's undo state. The browser half (the ring, its fade, forced
// colours, a cell drawn again) is scripts/presence-smoke.cjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat } from '../src/agent/chat.js';
import { runCommand } from '../src/agent/cli.js';
import { turnMarks } from '../src/ui/presence.js';
import { createViewState, flush } from '../src/ui/viewState.js';
import { turnEvents } from './support/sse.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const edit = (/** @type {string} */ glyph, /** @type {number} */ width, /** @type {string} */ why) => ['edit', { steps: [{ op: 'setWidth', glyph, args: { width } }], why }];
const idOf = (/** @type {any} */ s, /** @type {string} */ name) => s.font.glyphs[name].id;
const marked = (/** @type {any} */ s) => [...turnMarks(s.state).ids].sort();

/** A chat that answers with these rounds of tool calls, then ends; before(i) runs as round i is asked for. */
function chatOf(/** @type {any} */ session, /** @type {any[][]} */ rounds, before = (/** @type {number} */ _i) => {}) {
  let i = 0;
  const transport = async function* () {
    before(i);
    const calls = rounds[i++] ?? [];
    yield* calls.length
      ? turnEvents(calls.map(([name, input], k) => ({ type: 'tool_use', id: `t${i}_${k}`, name, input })), { stopReason: 'tool_use' })
      : turnEvents([{ type: 'text', text: 'Done.' }]);
  };
  return createChat({ session, transport });
}

test('no request yet marks nothing', () => {
  const m = turnMarks(fresh().state);
  assert.equal(m.turn, null);
  assert.equal(m.running, false);
  assert.equal(m.ids.size, 0);
});

test('an answer marks the glyphs it changed, by id, running while it answers and ended after', async () => {
  const s = fresh();
  /** @type {any} */
  let during = null;
  await chatOf(s, [[edit('n', 600, 'A'), edit('o', 610, 'B')], []], (i) => { if (i === 1) during = turnMarks(s.state); }).send('widen');
  assert.equal(during.running, true);
  assert.deepEqual([...during.ids].sort(), [idOf(s, 'n'), idOf(s, 'o')].sort());
  const after = turnMarks(s.state);
  assert.equal(after.running, false);
  assert.deepEqual([...after.ids].sort(), [idOf(s, 'n'), idOf(s, 'o')].sort());
});

test("the person's own edit marks nothing, and leaves the answer's marks as they were", async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  assert.deepEqual(marked(s), [], 'an edit before any request');
  await chatOf(s, [[edit('o', 610, 'B')], []]).send('widen');
  await runCommand(s, 'edit setWidth width=595 -- Mine again');
  assert.deepEqual(marked(s), [idOf(s, 'o')], 'n, edited by the person after the answer, is not marked');
});

test("an undo of the answer's step clears its mark, and a redo brings it back", async () => {
  const s = fresh();
  await chatOf(s, [[edit('o', 610, 'B')], []]).send('widen');
  s.tools.history('undo');
  assert.deepEqual(marked(s), []);
  s.tools.history('redo');
  assert.deepEqual(marked(s), [idOf(s, 'o')]);
});

test('the next request clears the last one\'s marks, also when it changes nothing', async () => {
  const s = fresh();
  await chatOf(s, [[edit('o', 610, 'B')], []]).send('widen');
  /** @type {any} */
  let during = null;
  await chatOf(s, [[]], () => { during = turnMarks(s.state); }).send('just look');
  assert.equal(during.running, true);
  assert.equal(during.ids.size, 0, 'cleared as the request starts');
  assert.deepEqual(marked(s), []);
});

test('a glyph the answer renamed keeps its mark under its new name', async () => {
  const s = fresh();
  const id = idOf(s, 'o');
  await chatOf(s, [[['edit', { steps: [{ op: 'renameGlyph', args: { glyph: 'o', to: 'o.ss01' } }], why: 'Rename' }]], []]).send('rename');
  assert.equal(idOf(s, 'o.ss01'), id);
  assert.ok(turnMarks(s.state).ids.has(id));
});

test("a step of the person's that the answer undid is marked; a step the answer took back itself is not", async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[['history', { action: 'undo' }]], []]).send('undo mine');
  assert.deepEqual(marked(s), [idOf(s, 'n')], "the person's step, undone by the answer");
  await chatOf(s, [[edit('o', 610, 'Slip'), ['history', { action: 'undo' }]], []]).send('try and take back');
  assert.deepEqual(marked(s), [], 'its own slip is no change');
});

test('the agentTurn root changes as a request starts and as its answer ends, so the cells redraw', async () => {
  const s = fresh();
  const ui = createViewState(s);
  const seen = [];
  const stop = ui.effect(() => ui.agentTurn(), (v) => seen.push(v));
  flush();
  await chatOf(s, [[]], () => flush()).send('look');
  flush();
  assert.deepEqual(seen, ['0|ended', '1|running', '1|ended']);
  stop();
  ui.dispose();
});

test('turnMarks is kept while the stacks and the turn are the same, and read again when a step lands', async () => {
  const s = fresh();
  await chatOf(s, [[edit('o', 610, 'B')], []]).send('widen');
  const a = turnMarks(s.state);
  assert.equal(turnMarks(s.state), a);
  await runCommand(s, 'edit setWidth width=595 -- Mine');
  assert.notEqual(turnMarks(s.state), a, 'a new step reads the stacks again');
  assert.deepEqual([...turnMarks(s.state).ids], [...a.ids]);
});

test('a glyph the answer made is marked by the id it was given; one it deleted leaves no mark on any cell', async () => {
  const s = fresh();
  await chatOf(s, [[['edit', { steps: [{ op: 'createGlyph', args: { char: 'A' } }], why: 'Make A' }]], []]).send('make A');
  const a = s.font.glyphs.A;
  assert.ok(a?.id, 'the new glyph has an id');
  assert.ok(turnMarks(s.state).ids.has(a.id), 'the new glyph is marked');
  const o = idOf(s, 'o');
  await chatOf(s, [[['edit', { steps: [{ op: 'deleteGlyph', args: { glyph: 'o' } }], why: 'Delete o' }]], []]).send('delete o');
  assert.ok(!s.font.glyphs.o);
  assert.deepEqual(marked(s), [o], "the deleted glyph's id, which no cell carries");
});
