// Presence marks (src/ui/presence.js; docs/design/ui-components.md, decision of 21 December 2026): the glyphs the
// chat's last answer changed, by id, from the session's undo state. The browser half (the ring, its fade, forced
// colours, a cell drawn again) is scripts/presence-smoke.cjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat } from '../src/agent/chat.js';
import { runCommand } from '../src/agent/cli.js';
import { turnState } from '../src/agent/turnSteps.js';
import { turnMarks, showMark, MARK_NOTE } from '../src/ui/presence.js';
import { createViewState, flush } from '../src/ui/viewState.js';
import { GLYPHS, walk } from './support/answerWalk.js';
import { turnEvents } from './support/sse.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const edit = (/** @type {string} */ glyph, /** @type {number} */ width, /** @type {string} */ why) => ['edit', { steps: [{ op: 'setWidth', glyph, args: { width } }], why }];
const idOf = (/** @type {any} */ s, /** @type {string} */ name) => s.font.glyphs[name].id;
const marked = (/** @type {any} */ s) => [...turnMarks(s.state).ids()].sort();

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
  assert.equal(m.of(idOf(fresh(), 'n')), null);
  assert.equal(m.ids().size, 0);
});

test('an answer marks the glyphs it changed, by id, running while it answers and ended after', async () => {
  const s = fresh();
  /** @type {any} */
  let during = null;
  await chatOf(s, [[edit('n', 600, 'A'), edit('o', 610, 'B')], []], (i) => { if (i === 1) during = turnMarks(s.state); }).send('widen');
  assert.equal(during.of(idOf(s, 'n')), 'running');
  assert.deepEqual([...during.ids()].sort(), [idOf(s, 'n'), idOf(s, 'o')].sort());
  const after = turnMarks(s.state);
  assert.equal(after.of(idOf(s, 'n')), 'ended');
  assert.deepEqual([...after.ids()].sort(), [idOf(s, 'n'), idOf(s, 'o')].sort());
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
  assert.equal(s.state.turns, 2);
  assert.equal(during.ids().size, 0, 'cleared as the request starts');
  assert.deepEqual(marked(s), []);
});

test('a glyph the answer renamed keeps its mark under its new name', async () => {
  const s = fresh();
  const id = idOf(s, 'o');
  await chatOf(s, [[['edit', { steps: [{ op: 'renameGlyph', args: { glyph: 'o', to: 'o.ss01' } }], why: 'Rename' }]], []]).send('rename');
  assert.equal(idOf(s, 'o.ss01'), id);
  assert.ok(turnMarks(s.state).of(id));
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
  const a = turnMarks(s.state), ids = [...a.ids()]; // read before the edit: a later call moves what a says
  assert.deepEqual(ids, [idOf(s, 'o')]);
  assert.equal(turnMarks(s.state), a);
  await runCommand(s, 'edit setWidth width=595 -- Mine');
  assert.notEqual(turnMarks(s.state), a, 'a new step reads the stacks again');
  assert.deepEqual([...turnMarks(s.state).ids()], ids);
});

test('a glyph the answer made is marked by the id it was given; one it deleted leaves no mark on any cell', async () => {
  const s = fresh();
  await chatOf(s, [[['edit', { steps: [{ op: 'createGlyph', args: { char: 'A' } }], why: 'Make A' }]], []]).send('make A');
  const a = s.font.glyphs.A;
  assert.ok(a?.id, 'the new glyph has an id');
  assert.ok(turnMarks(s.state).of(a.id), 'the new glyph is marked');
  const o = idOf(s, 'o');
  await chatOf(s, [[['edit', { steps: [{ op: 'deleteGlyph', args: { glyph: 'o' } }], why: 'Delete o' }]], []]).send('delete o');
  assert.ok(!s.font.glyphs.o);
  assert.deepEqual(marked(s), [o], "the deleted glyph's id, which no cell carries");
});

/** A session with 25 more glyphs, so an agent's edit of them all waits for review, and the edit's tool call. */
function wide() {
  const s = fresh();
  const chars = [...'ABCDEFGHIJKLMQRSTUVWXYZ0123'].filter((c) => !Object.values(s.font.glyphs).some((g) => g.unicodes?.includes(c.codePointAt(0)))).slice(0, 25);
  s.tools.edit(chars.map((char) => ({ op: 'createGlyph', args: { char } })), { why: 'Glyphs' });
  const names = chars.map((c) => Object.values(s.font.glyphs).find((g) => g.unicodes?.includes(c.codePointAt(0))).name);
  return { s, names, call: ['edit', { steps: names.map((glyph) => ({ op: 'setWidth', glyph, args: { width: 640 } })), why: 'All wide' }] };
}

test("a proposal over 20 glyphs that the person accepts marks the accepted glyphs as the answer's, and stays the person's step", async () => {
  const { s, names, call } = wide();
  await chatOf(s, [[call], []]).send('widen them all');
  assert.equal(s.state.proposals.size, 1, 'the edit waits for review');
  assert.deepEqual(marked(s), [], 'nothing is marked while it waits');
  const taken = names.slice(0, 22);
  s.tools.commit([...s.state.proposals.keys()][0], { byPerson: true, glyphs: taken });
  assert.deepEqual(marked(s), taken.map((n) => idOf(s, n)).sort(), 'only the accepted ones');
  assert.throws(() => s.undoTurn('undo', s.state.turns), /no step left/, 'undoing the answer leaves what the person accepted');
  s.tools.history('undo');
  assert.deepEqual(marked(s), [], 'an undo clears them');
});

test('a proposal accepted after the next typed request marks nothing', async () => {
  const { s, call } = wide();
  await chatOf(s, [[call], []]).send('widen them all');
  await chatOf(s, [[]]).send('something else');
  s.tools.commit([...s.state.proposals.keys()][0], { byPerson: true });
  assert.deepEqual(marked(s), []);
});

test("a card's message keeps the marks of the answer before it, ended, beside its own; a typed request clears both", async () => {
  const s = fresh();
  await chatOf(s, [[edit('n', 600, 'A')], []]).send('widen, and ask');
  /** @type {any} */
  let during = null;
  await chatOf(s, [[edit('o', 610, 'B')], []], (i) => { if (i === 1) during = turnMarks(s.state); }).send('Answer to $q1: 1. Wider', { fromCard: true });
  assert.equal(during.of(idOf(s, 'n')), 'ended', "the asking answer's glyph does not run again");
  assert.equal(during.of(idOf(s, 'o')), 'running');
  assert.deepEqual(marked(s), [idOf(s, 'n'), idOf(s, 'o')].sort());
  await chatOf(s, [[]]).send('next');
  assert.deepEqual(marked(s), []);
});

test("an undone step of the person's that the answer redoes is marked; one it puts back where it was is not", async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  s.tools.history('undo');
  await chatOf(s, [[['history', { action: 'redo' }]], []]).send('bring it back');
  assert.deepEqual(marked(s), [idOf(s, 'n')], 'redone by the answer');
  s.tools.history('undo');
  assert.deepEqual(marked(s), [], "the person's undo clears it");
  await chatOf(s, [[['history', { action: 'redo' }], ['history', { action: 'undo' }]], []]).send('try it');
  assert.deepEqual(marked(s), [], 'redone and undone again');
  s.tools.history('redo');
  await chatOf(s, [[['history', { action: 'undo' }], ['history', { action: 'redo' }]], []]).send('look without it');
  assert.deepEqual(marked(s), [], 'undone and redone again');
});

const undo = ['history', { action: 'undo' }], redo = ['history', { action: 'redo' }];
const card = { fromCard: true };

test("a step of the person's that one answer undid and a card's answer redid is not marked: the glyph is back where it began", async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[undo], []]).send('take it back, and ask');
  assert.deepEqual(marked(s), [idOf(s, 'n')]);
  await chatOf(s, [[redo], []]).send('Answer to $q1: 1. Keep it', card);
  assert.deepEqual(marked(s), []);
  await chatOf(s, [[undo], []]).send('Answer to $q2: 1. No, without', card);
  assert.deepEqual(marked(s), [idOf(s, 'n')], 'undone once more, it is changed again');
});

test("the other way round, and an answer's own step that a card's answer undoes, leave no mark either", async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  s.tools.history('undo');
  await chatOf(s, [[redo], []]).send('bring it back, and ask');
  await chatOf(s, [[undo], []]).send('Answer to $q1: 1. Without', card);
  assert.deepEqual(marked(s), [], 'redone, then undone');
  await chatOf(s, [[edit('o', 610, 'B')], []]).send('widen, and ask');
  await chatOf(s, [[undo], []]).send('Answer to $q2: 1. No', card);
  assert.deepEqual(marked(s), [], 'made, then undone');
  /** @type {any} */
  let during = null;
  await chatOf(s, [[redo], []], (i) => { if (i === 1) during = turnMarks(s.state).of(idOf(s, 'o')); }).send('Answer to $q3: 1. Yes after all', card);
  assert.equal(during, 'running', 'made, undone, then redone: by the answer that runs');
  assert.deepEqual(marked(s), [idOf(s, 'o')]);
});

test("a card's answer that puts a step back as it found it leaves the ring, and the line, of the answer that undid it", async () => {
  const s = fresh();
  const line = (/** @type {number} */ turn) => { const { undid, redid } = turnState(s.state, turn); return { undid, redid }; };
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[undo], []]).send('take it back, and ask');
  /** @type {any[]} */
  const during = [];
  await chatOf(s, [[redo], [undo], []], (i) => { during[i] = turnMarks(s.state).of(idOf(s, 'n')); }).send('Answer to $q1: 1. Show me both', card);
  assert.deepEqual(during, ['ended', null, 'ended'], 'as the card is answered, once it is redone, and once it is undone again');
  assert.deepEqual(marked(s), [idOf(s, 'n')]);
  assert.deepEqual([line(1), line(2)], [{ undid: ['Mine'], redid: [] }, { undid: [], redid: [] }], "the first answer's line names it, the card's does not");
});

test("a card's answer is measured from where the person left the step, not from the request", async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[]]).send('look, and ask');
  s.tools.history('undo');
  await chatOf(s, [[redo], []]).send('Answer to $q1: 1. Keep it', card);
  assert.deepEqual(marked(s), [idOf(s, 'n')], 'the person undid it since, and the answer put it back');
  await chatOf(s, [[]]).send('look again, and ask');
  s.tools.edit([{ op: 'setWidth', glyph: 'o', args: { width: 640 } }], { why: 'Mine too' });
  await chatOf(s, [[undo], []]).send('Answer to $q2: 1. No', card);
  assert.deepEqual(marked(s), [idOf(s, 'o')], 'the person made it since, and the answer undid it');
});

test('a step the answer redid, or undid, is marked again once the person has moved it away and back', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  s.tools.history('undo');
  await chatOf(s, [[redo], []]).send('bring it back');
  s.tools.history('undo');
  assert.deepEqual(marked(s), []);
  s.tools.history('redo');
  assert.deepEqual(marked(s), [idOf(s, 'n')], 'redone by the answer');
  await chatOf(s, [[undo], []]).send('take it back');
  s.tools.history('redo');
  assert.deepEqual(marked(s), []);
  s.tools.history('undo');
  assert.deepEqual(marked(s), [idOf(s, 'n')], 'undone by the answer');
  await chatOf(s, [[]]).send('next');
  s.tools.history('redo');
  s.tools.history('undo');
  assert.deepEqual(marked(s), [], 'not after the next request');
});

test("the person's own undo or redo marks nothing where the answers together changed nothing", async () => {
  const lines = (/** @type {any} */ s) => [1, 2, 3].slice(0, s.state.turns).map((t) => turnState(s.state, t)).flatMap((t) => [...t.undid, ...t.redid]);
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[undo], []]).send('take it back, and ask');
  await chatOf(s, [[redo], []]).send('Answer to $q1: 1. Keep it', card);
  s.tools.history('undo');
  assert.deepEqual([marked(s), lines(s)], [[], []], 'undone, redone, then undone by the person');
  const r = fresh();
  await runCommand(r, 'edit setWidth width=590 -- Mine');
  r.tools.history('undo');
  await chatOf(r, [[redo], []]).send('bring it back, and ask');
  await chatOf(r, [[undo], []]).send('Answer to $q1: 1. Without', card);
  r.tools.history('redo');
  assert.deepEqual([marked(r), lines(r)], [[], []], 'redone, undone, then redone by the person');
  const b = fresh();
  await chatOf(b, [[]]).send('look, and ask');
  await runCommand(b, 'edit setWidth width=590 -- Mine');
  await chatOf(b, [[undo], []]).send('Answer to $q1: 1. Without', card);
  await chatOf(b, [[redo], []]).send('Answer to $q2: 1. Keep it', card);
  b.tools.history('undo');
  assert.deepEqual([marked(b), lines(b)], [[], []], 'made in between, undone, redone, then undone by the person');
});

test('an answer that put a step back itself is not the first to move it (Kim, #751)', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[undo], [redo], []]).send('take it back, no, keep it, and ask');
  assert.deepEqual(marked(s), [], 'undone and redone by one answer');
  s.tools.history('undo');
  await chatOf(s, [[redo], []]).send('Answer to $q1: 1. Keep it', card);
  assert.deepEqual(marked(s), [idOf(s, 'n')], 'the person undid it, and the next answer brought it back');
  const r = fresh();
  await runCommand(r, 'edit setWidth width=590 -- Mine');
  r.tools.history('undo');
  await chatOf(r, [[redo], [undo], []]).send('bring it back, no, leave it, and ask');
  r.tools.history('redo');
  await chatOf(r, [[undo], []]).send('Answer to $q1: 1. Without', card);
  assert.deepEqual(marked(r), [idOf(r, 'n')], 'the reverse');
});

test('what an answer did and straight away put back is no move, so the change before or after it is marked (Kim, #751)', async () => {
  const line = (/** @type {any} */ s, /** @type {number} */ turn) => { const { undid, redid } = turnState(s.state, turn); return { undid, redid }; };
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[undo], [redo], [redo], []], (i) => { if (i === 2) s.tools.history('undo'); }).send('take it back, no, keep it');
  assert.deepEqual([marked(s), line(s, 1)], [[idOf(s, 'n')], { undid: [], redid: ['Mine'] }], 'in one answer: undone, redone, undone by the person, redone');
  const r = fresh();
  await runCommand(r, 'edit setWidth width=590 -- Mine');
  await chatOf(r, [[undo], []]).send('take it back, and ask');
  r.tools.history('redo');
  await chatOf(r, [[undo], [redo], []]).send('Answer to $q1: 1. Keep it', card);
  assert.deepEqual(marked(r), [], 'the person has it back');
  r.tools.history('undo');
  assert.deepEqual([marked(r), line(r, 1), line(r, 2)], [[idOf(r, 'n')], { undid: ['Mine'], redid: [] }, { undid: [], redid: [] }], 'as the first answer left it');
});

test('an answer that put a step back twice did not move it, so the next answer to move it is marked', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[undo], [undo], [redo], [redo], []], (i) => { if (i === 1) s.tools.history('redo'); if (i === 3) s.tools.history('undo'); }).send('take it back, and ask');
  assert.deepEqual([marked(s), turnState(s.state, 1).redid], [[], []], 'the answer left it as it found it');
  s.tools.history('undo');
  await chatOf(s, [[redo], []]).send('Answer to $q1: 1. Keep it', card);
  assert.deepEqual([marked(s), turnState(s.state, 2).redid], [[idOf(s, 'n')], ['Mine']]);
});

test('an undo and redo in a row by one hand changes no ring and no line, in every history of one step up to 10 moves', () => {
  // A history is whether the step is applied at first and who made each move: 0 for the person, else the answer's number.
  // Up to 8 moves it is also read from the second and the third answer on, and with the last answer still going.
  const says = (/** @type {boolean} */ applied, /** @type {readonly number[]} */ hands, marksFrom = 1, turnRunning = false) => {
    const entry = { label: 'Mine', glyphs: { n: { before: { id: 'n' }, after: { id: 'n' } } } };
    const turnMoved = [];
    for (const turn of hands) {
      if (turn) turnMoved.push({ turn, entry, action: applied ? 'undo' : 'redo' });
      applied = !applied;
    }
    const state = /** @type {any} */ ({ turns: 3, marksFrom, turnRunning, undoStack: applied ? [entry] : [], redoStack: applied ? [] : [entry], turnUndid: [], turnMoved });
    const lines = [1, 2, 3].map((turn) => { const { undid, redid } = turnState(state, turn); return `${undid.length}${redid.length}`; });
    return { ring: turnMarks(state).of('n') ?? null, lines: lines.join(' ') };
  };
  let histories = 0;
  const rings = [0, 0, 0];
  const every = (/** @type {number[]} */ hands, /** @type {number} */ last) => {
    const pair = hands.findIndex((h, k) => k > 0 && h === hands[k - 1]);
    for (const applied of [true, false]) {
      histories++;
      for (const from of hands.length > 8 ? [1] : [1, 2, 3]) {
        const whole = says(applied, hands, from), at = `applied at first: ${applied}, moved by ${hands}, from answer ${from}`;
        if (whole.ring) rings[from - 1]++;
        if (pair > 0) assert.deepEqual(whole, says(applied, hands.toSpliced(pair - 1, 2), from), at);
        // Within one answer, the ring and the line under it say the same.
        if (from === 1 && last === 1) assert.equal(!!whole.ring, whole.lines !== '00 00 00', at);
        if (hands.length > 8) continue;
        // What an answer before the first one read moved counts as the person's move.
        if (from > 1) assert.equal(whole.ring, says(applied, hands.map((h) => (h < from ? 0 : h)), from).ring, at);
        // While the last answer goes on, the ring is there all the same, solid where the change is that answer's.
        const running = whole.ring && !whole.lines.endsWith('00') ? 'running' : whole.ring;
        assert.deepEqual(says(applied, hands, from, true), { ...whole, ring: running }, `${at}, still going`);
      }
    }
    if (hands.length < 10) for (const h of [0, 1, 2, 3]) if (h === 0 || h === last || h === last + 1) every([...hands, h], Math.max(last, h));
  };
  every([], 0);
  assert.ok(histories > 40000 && rings[0] > 10000 && rings[1] > 500 && rings[2] > 100, `${histories} histories, ${rings} with a ring, from each answer`);
});

test('no mark where the person moves a step while an answer runs', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  await chatOf(s, [[undo], []]).send('take it back, and ask');
  await chatOf(s, [[redo], []], (i) => { if (i === 1) s.tools.history('undo'); }).send('Answer to $q1: 1. Keep it', card);
  assert.deepEqual(marked(s), []);
  s.tools.history('redo');
  s.tools.history('undo');
  assert.deepEqual(marked(s), []);
});

test('no sequence of undo and redo by the person marks what the answers left as they found it, over seeded walks', () => {
  const base = fresh(), had = new Set(Object.keys(base.font.glyphs));
  base.tools.edit(Array.from({ length: GLYPHS }, (_, i) => ({ op: 'createGlyph', args: { glyph: `w${i}` } })), { why: 'Glyphs' });
  const names = Object.keys(base.font.glyphs).filter((n) => !had.has(n));
  const asked = { nothing: 0, held: 0, ringed: 0 };
  for (let seed = 1; seed <= 400; seed++) {
    const r = walk(seed, { session: createSession({ font: base.font, glyph: 'n' }), turnMarks, names });
    assert.equal(r.broke, null, `seed ${seed}`);
    for (const k of Object.keys(asked)) asked[/** @type {keyof typeof asked} */ (k)] += r.asked[/** @type {keyof typeof asked} */ (k)];
  }
  assert.ok(Object.values(asked).every((n) => n > 500), `each rule is asked often: ${JSON.stringify(asked)}`);
});

test("a listener that throws as the answer ends does not leave the chat busy", async () => {
  const s = fresh();
  s.subscribe((/** @type {string} */ why) => { if (why === 'turn' && !s.state.turnRunning) throw new Error('listener'); });
  const chat = chatOf(s, [[]]);
  await chat.send('look').catch(() => {});
  assert.equal(chat.busy, false);
});

test('nor does a listener that throws as the answer starts', async () => {
  const s = fresh();
  let broken = false;
  s.subscribe((/** @type {string} */ why) => { if (broken && why === 'turn' && s.state.turnRunning) throw new Error('listener'); });
  const chat = chatOf(s, [[], []]);
  await chat.send('look');
  assert.equal(chat.turn, 1);
  broken = true;
  await chat.send('look again').catch(() => {});
  assert.equal(chat.busy, false);
  assert.equal(s.state.turnRunning, false);
  assert.equal(chat.turn, null, "the panel does not draw the earlier answer's undo row again");
});

test('a font that opens drops the steps the last answer redid', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=590 -- Mine');
  s.tools.history('undo');
  await chatOf(s, [[['history', { action: 'redo' }]], []]).send('bring it back');
  assert.equal(s.state.turnMoved.length, 1);
  s.loadFont(structuredClone(s.font));
  assert.deepEqual(s.state.turnMoved, []);
  assert.deepEqual(marked(s), []);
});

test('a new step costs its own glyphs, not those of the answer before it, at 50,000 glyphs', () => {
  const glyphs = Object.fromEntries(Array.from({ length: 50000 }, (_, i) => [`g${i}`, { before: null, after: { id: `i${i}` } }]));
  const state = { turns: 1, marksFrom: 1, turnRunning: true, undoStack: [{ label: 'big', turn: 1, glyphs }], turnMoved: [] };
  assert.equal(turnMarks(state).of('i49999'), 'running');
  const times = [];
  for (let k = 0; k < 40; k++) {
    state.undoStack.push({ label: 'small', turn: 1, glyphs: { a: { before: null, after: { id: `new${k}` } } } });
    const t0 = performance.now();
    const m = turnMarks(state);
    assert.equal(m.of(`new${k}`), 'running');
    times.push(performance.now() - t0);
  }
  const ms = times.sort((a, b) => a - b)[20];
  assert.ok(ms < 1, `${ms.toFixed(2)} ms after a small step`);
});

test('asking for a cell\'s mark costs the same after 50 steps as after 5,000', () => {
  const reads = (/** @type {number} */ steps) => {
    let asked = 0;
    // Every lookup a mark makes is a Map's or a Set's has: counted, so a slow machine does not fail this.
    const state = { turns: 1, marksFrom: 1, undoStack: Array.from({ length: steps }, (_, i) => ({ label: 's', turn: 1, glyphs: { a: { before: null, after: { id: `i${i}` } } } })) };
    const m = turnMarks(state);
    const was = [Set.prototype.has, Map.prototype.has];
    Set.prototype.has = function (v) { asked++; return was[0].call(this, v); };
    Map.prototype.has = function (v) { asked++; return was[1].call(this, v); };
    try { m.of('no such glyph'); } finally { [Set.prototype.has, Map.prototype.has] = was; }
    return asked;
  };
  assert.ok(reads(50) > 0, 'the lookups are counted');
  assert.equal(reads(5000), reads(50));
});

test('a glyph that two steps changed keeps its mark until both are undone', async () => {
  const s = fresh();
  await chatOf(s, [[edit('o', 610, 'A'), edit('o', 620, 'B')], []]).send('widen');
  assert.deepEqual(marked(s), [idOf(s, 'o')]);
  s.tools.history('undo');
  assert.deepEqual(marked(s), [idOf(s, 'o')]);
  s.tools.history('undo');
  assert.deepEqual(marked(s), []);
});

test('showMark writes the mark, the tooltip and the description, only what changed, and takes them off again', () => {
  /** @type {Map<string, string>} */
  const attrs = new Map();
  let writes = 0;
  const el = /** @type {any} */ ({
    getAttribute: (/** @type {string} */ n) => attrs.get(n) ?? null,
    setAttribute: (/** @type {string} */ n, /** @type {string} */ v) => { writes++; attrs.set(n, v); },
    removeAttribute: (/** @type {string} */ n) => { writes++; attrs.delete(n); },
  });
  const now = () => { const n = writes; writes = 0; return [n, Object.fromEntries(attrs)]; };
  const tip = `n, U+006E. ${MARK_NOTE}`;
  showMark(el, null, 'n, U+006E');
  assert.deepEqual(now(), [1, { title: 'n, U+006E' }]);
  showMark(el, 'running', 'n, U+006E');
  assert.deepEqual(now(), [3, { title: tip, 'data-agent-mark': 'running', 'aria-description': tip }]);
  showMark(el, 'running', 'n, U+006E');
  assert.equal(now()[0], 0, 'the same mark again writes nothing');
  showMark(el, 'ended', 'n, U+006E');
  assert.deepEqual(now(), [1, { title: tip, 'data-agent-mark': 'ended', 'aria-description': tip }]);
  showMark(el, null, 'n, U+006E');
  assert.deepEqual(now(), [3, { title: 'n, U+006E' }]);
  // With no tooltip of its own, the note is all it says, and nothing is left when the mark goes.
  showMark(el, 'ended', '');
  assert.deepEqual(now()[1], { title: MARK_NOTE, 'data-agent-mark': 'ended', 'aria-description': MARK_NOTE });
  showMark(el, null, '');
  assert.deepEqual(now()[1], {});
});
