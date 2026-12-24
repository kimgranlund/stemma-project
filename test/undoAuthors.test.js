// Who made each undo step (#702; docs/design/undo-authors.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat } from '../src/agent/chat.js';
import { runCommand } from '../src/agent/cli.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { registry } from '../src/kernel/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { setup } from './support/files.js';
import { turnEvents } from './support/sse.js';

const tools = createModelTools(registry);
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const width = (/** @type {number} */ w, why = `Width ${w}`) => ({ steps: [{ op: 'setWidth', args: { width: w } }], why });
const steps = (/** @type {any} */ s) => s.state.undoStack.map((/** @type {any} */ { label, by, acceptedBy, turn }) => JSON.parse(JSON.stringify({ label, by, acceptedBy, turn })));
/** The agent's call, as an MCP client's or the chat's dispatch makes it. @param {any} s @param {string} name @param {any} input @param {any} [opts] */
const call = async (s, name, input, opts) => {
  const r = await tools.dispatch(s, name, input, opts);
  assert.ok(!r.isError, String(r.content));
  return JSON.parse(String(r.content));
};

/** A chat whose model answers with these rounds; before(i) runs as round i is asked for. */
function chatOf(/** @type {any} */ session, /** @type {any[]} */ rounds, /** @type {{ before?: (i: number) => void, limits?: object }} */ { before = () => {}, limits } = {}) {
  let i = 0;
  const events = /** @type {any[]} */ ([]);
  const transport = async function* () {
    before(i);
    const r = rounds[i++];
    if (r instanceof Error) throw r;
    const blocks = r.map((/** @type {any} */ b, /** @type {number} */ k) => (typeof b === 'string' ? { type: 'text', text: b } : { type: 'tool_use', id: `t${i}_${k}`, name: b[0], input: b[1] }));
    yield* turnEvents(blocks, r.some((/** @type {any} */ b) => typeof b !== 'string') ? { stopReason: 'tool_use' } : undefined);
  };
  return { events, chat: createChat({ session, transport, onEvent: (e) => events.push(e), ...(limits ? { limits } : {}) }) };
}

test('a step says who made it, and who accepted it when it waited', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=600 -- Typed');
  s.canvas.commitSteps([{ op: 'setWidth', args: { width: 601 } }], 'Dragged');
  await call(s, 'edit', width(602, 'Agent direct'));
  await runCommand(s, `accept ${(await call(s, 'edit', { ...width(603, 'Agent proposed'), propose: true })).proposal}`);
  await call(s, 'edit', { ...width(604, 'Asked to commit'), propose: true });
  await call(s, 'commit', {});
  const door = await call(s, 'edit', width(605, 'From a door'), { by: 'mcp' });
  await runCommand(s, `accept ${door.proposal}`);
  await runCommand(s, 'propose setWidth width=606 -- My own proposal');
  await runCommand(s, 'accept');
  await s.asCaller('shell', () => runCommand(s, 'edit setWidth width=607 -- In the shell'), { untilSettled: true });
  await s.asCaller('shell', () => runCommand(s, 'gesture [{"op":"moveNodes","args":{"ids":["n2"],"dx":1,"dy":0}}] -- Shell gesture'), { untilSettled: true });
  assert.deepEqual(steps(s), [
    { label: 'Typed', by: 'person' },
    { label: 'Dragged', by: 'person' },
    { label: 'Agent direct', by: 'agent' },
    { label: 'Agent proposed', by: 'agent', acceptedBy: 'person' },
    { label: 'Asked to commit', by: 'agent', acceptedBy: 'agent' },
    { label: 'From a door', by: 'mcp', acceptedBy: 'person' },
    { label: 'My own proposal', by: 'person', acceptedBy: 'person' },
    { label: 'In the shell', by: 'shell' },
    { label: 'Shell gesture', by: 'shell' },
  ]);
  // The steps are the same objects through undo and redo: the save state and the decision cards hold them.
  const top = s.state.undoStack.at(-1);
  await runCommand(s, 'undo');
  await runCommand(s, 'redo');
  assert.equal(s.state.undoStack.at(-1), top);
});

test('an agent that undoes a step not its own is told whose it was; the designer\'s undo says nothing more', async () => {
  const s = fresh();
  await runCommand(s, 'edit setWidth width=700 -- Mine');
  assert.deepEqual(await call(s, 'history', { action: 'undo' }), { undo: 'Mine', by: 'the designer' });
  assert.deepEqual(await call(s, 'history', { action: 'redo' }), { redo: 'Mine', by: 'the designer' });
  await call(s, 'edit', width(610, 'Its own'));
  assert.deepEqual(await call(s, 'history', { action: 'undo' }), { undo: 'Its own' });
  await runCommand(s, `accept ${(await call(s, 'edit', { ...width(611, 'Accepted'), propose: true })).proposal}`);
  assert.deepEqual(await call(s, 'history', { action: 'undo' }), { undo: 'Accepted', acceptedBy: 'the designer' });
  await call(s, 'edit', width(612, 'Agent\'s'));
  assert.deepEqual(await runCommand(s, 'undo'), { undo: 'Agent\'s' });
  assert.deepEqual(s.tools.history('list'), { undo: ['Mine'], redo: ['Agent\'s'] });
});

test('the steps of one answer carry its number: not a drag while a tool waits, not a proposal the designer accepts', async () => {
  const s = fresh();
  const { chat } = chatOf(s, [
    [['edit', width(610, 'First')], ['apply', { treatment: 'inkTrap', target: 'n / all >> corner[concave]', params: { depth: 20 }, why: 'Traps' }], ['edit', { ...width(612, 'Held'), propose: true }]],
    ['Done.'],
    [['edit', width(615, 'Second answer')]],
    ['Done.'],
  ], { before: (i) => { if (i === 1) s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], 'Between'); } });
  // The drag lands while apply waits on its worker: as soon as the edit before it is in.
  let dragged = false;
  s.subscribe(() => {
    if (dragged || s.state.undoStack.at(-1)?.label !== 'First') return;
    dragged = true;
    queueMicrotask(() => queueMicrotask(() => s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n3'], dx: 1, dy: 0 } }], 'Dragged')));
  });
  await chat.send('tighten the n');
  assert.equal(s.state.actorTurn, null, 'the number goes with the call');
  const held = [...s.state.proposals.keys()][0];
  await runCommand(s, `accept ${held}`);
  await call(s, 'edit', width(613, 'Outside the chat'));
  await chat.send('a bit more');
  const all = steps(s);
  assert.deepEqual(Object.fromEntries(all.map((/** @type {any} */ e) => [e.label, [e.by, e.turn ?? null]])), {
    First: ['agent', 1], Dragged: ['person', null], Traps: ['agent', 1], Between: ['person', null], Held: ['agent', null], 'Outside the chat': ['agent', null], 'Second answer': ['agent', 2],
  });
  assert.ok(all.findIndex((/** @type {any} */ e) => e.label === 'Dragged') < all.findIndex((/** @type {any} */ e) => e.label === 'Traps'), 'the drag landed while the tool was waiting');
});

test('during an answer, who landed a proposal decides its number: the designer\'s accept has none, the agent\'s has', async () => {
  const s = fresh();
  const { chat } = chatOf(s, [
    [['edit', { ...width(610, 'Held'), propose: true }]],
    [['commit', {}]],
    ['Done.'],
  ], { before: (i) => {
    if (i !== 1) return;
    s.tools.commit([...s.state.proposals.keys()][0]);
    s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], { why: 'Mine', propose: true });
  } });
  await chat.send('tighten the n');
  assert.deepEqual(steps(s), [
    { label: 'Held', by: 'agent', acceptedBy: 'person' },
    { label: 'Mine', by: 'person', acceptedBy: 'agent', turn: 1 },
  ]);
});

test('an answer that fails keeps its number on its steps, and one that stops at a limit counts only its own steps', async () => {
  const failed = fresh();
  const a = chatOf(failed, [[['edit', width(610, 'Kept')]], new Error('the line dropped')]);
  assert.equal(await a.chat.send('tighten'), false);
  assert.deepEqual(steps(failed), [{ label: 'Kept', by: 'agent', turn: 1 }]);

  const s = fresh();
  const { chat, events } = chatOf(s, [[['edit', width(609, 'An earlier answer')]], ['Done.'], [['edit', width(610, 'Agent one')]], [['edit', width(611, 'Agent two')]]], {
    limits: { maxRounds: 2, warnRounds: 0 },
    before: (i) => { if (i === 3) s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], 'Mine'); },
  });
  await chat.send('first');
  await chat.send('tighten');
  assert.match(events.at(-1).message, /2 edits applied and kept in undo: Agent one; Agent two\.$/);
});

test('a proposal reopened from the project keeps its author, through two reloads', async () => {
  const rootFS = createMemoryFS();
  const a = setup({ rootFS });
  await call(a.session, 'edit', { ...width(640, 'The agent\'s'), propose: true });
  // Each of a glyph of its own: a second width of one glyph would undo the first (#987).
  await call(a.session, 'edit', { why: 'A door\'s', steps: [{ op: 'setWidth', glyph: 'o', args: { width: 641 } }] }, { by: 'mcp' });
  a.session.tools.edit([{ op: 'setWidth', glyph: 'v', args: { width: 642 } }], { why: 'Mine', propose: true });
  await a.run('save');
  const id = (await a.run('projects'))[0].id;
  const b = setup({ rootFS });
  await b.run(`open ${id}`);
  await b.run('edit setGlyphProperties glyph=n label=3 -- So that a save has something to write');
  await b.run('save');
  // A record whose author is no caller kind reads as the person's.
  const mine = [...rootFS.files.keys()].find((p) => p.includes('/proposals/') && new TextDecoder().decode(rootFS.files.get(p)).includes('"Mine"')) ?? '';
  const rec = JSON.parse(new TextDecoder().decode(rootFS.files.get(mine)));
  rootFS.files.set(mine, new TextEncoder().encode(JSON.stringify({ ...rec, by: 'somebody' })));
  const c = setup({ rootFS });
  await c.run(`open ${id}`);
  for (const p of [...c.session.state.proposals.keys()]) await c.run(`accept ${p}`);
  assert.deepEqual(steps(c.session).map((/** @type {any} */ e) => [e.label, e.by, e.acceptedBy]).sort(), [['A door\'s', 'mcp', 'person'], ['Mine', 'person', 'person'], ['The agent\'s', 'agent', 'person']]);
});

test('the history git keeps does not say who made a change', async () => {
  const { session, run, rootFS } = setup();
  // A step that has all three: the agent accepts a waiting proposal while it answers.
  const { chat } = chatOf(session, [[['edit', { ...width(610, 'Tighter'), propose: true }]], [['commit', {}]], ['Done.']]);
  await chat.send('tighten');
  assert.deepEqual(steps(session), [{ label: 'Tighter', by: 'agent', acceptedBy: 'agent', turn: 1 }]);
  await run('save');
  const files = [...rootFS.files.keys()].filter((p) => /\/history\/(index\.jsonl|sessions\/)/.test(p));
  assert.equal(files.length, 2);
  for (const p of files) assert.ok(!/"(by|acceptedBy|turn)"/.test(new TextDecoder().decode(rootFS.files.get(p))), p);
});
