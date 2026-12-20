// What the chat's agent is told of the changes others made (#702; docs/design/undo-authors.md, "Edits the agent has not seen").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createChat } from '../src/agent/chat.js';
import { runCommand } from '../src/agent/cli.js';
import { turnEvents } from './support/sse.js';

const HEAD = '[Changed since you last looked, not by you.';
const edit = (/** @type {number} */ width, /** @type {string} */ why) => ['edit', { steps: [{ op: 'setWidth', args: { width } }], why }];
const drag = (/** @type {any} */ s, /** @type {string} */ id, /** @type {number} */ dy, label = 'Drag') => s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: [id], dx: 0, dy } }], label);
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

/** A chat with scripted rounds ([] ends the answer, an Error fails it); told(i) is the change note in request i, or null. */
function chatOf(/** @type {any} */ session, /** @type {any[]} */ rounds, /** @type {Record<number, () => void>} */ before = {}) {
  let i = 0;
  const requests = /** @type {any[][]} */ ([]);
  const transport = async function* (/** @type {any[]} */ messages) {
    before[i]?.();
    requests.push(structuredClone(messages));
    const calls = rounds[i++] ?? [];
    if (calls instanceof Error) throw calls;
    yield* calls.length
      ? turnEvents(calls.map(([name, input], /** @type {number} */ k) => ({ type: 'tool_use', id: `t${i}_${k}`, name, input })), { stopReason: 'tool_use' })
      : turnEvents([{ type: 'text', text: 'Done.' }]);
  };
  const notes = (/** @type {any} */ m) => (Array.isArray(m.content) ? m.content.filter((/** @type {any} */ c) => c.type === 'text' && c.text.startsWith(HEAD)).map((/** @type {any} */ c) => c.text) : []);
  const chat = createChat({ session, transport });
  return { chat, requests, told: (/** @type {number} */ n) => notes(requests[n].at(-1))[0]?.split('\n').slice(1) ?? null };
}

/** A session whose chat has sent one request, and what the next request says after act ran. */
async function afterLook(/** @type {(s: any, run: (line: string) => Promise<any>) => any} */ act) {
  const s = fresh();
  const { chat, told } = chatOf(s, []);
  await chat.send('look');
  await act(s, (line) => runCommand(s, line));
  await chat.send('go on');
  return told(1);
}

test('the next request says what the designer changed, once; before the first one nothing is kept', async () => {
  const s = fresh();
  const { chat, told, requests } = chatOf(s, []);
  await runCommand(s, 'edit setWidth width=590 -- Before the chat');
  await chat.send('look at the n');
  assert.equal(told(0), null);
  await runCommand(s, 'edit setWidth width=700 -- Wider');
  drag(s, 'n2', 8);
  await chat.send('tighten it');
  assert.deepEqual(told(1), ['- n Light: width 590 to 700; point changed: n2 to (80, 8) (Wider, Drag)']);
  assert.equal(requests[1].at(-1).content.at(-1).text, 'tighten it', 'the words come last');
  await chat.send('and now?');
  assert.equal(told(2), null);
  assert.equal(requests[2].at(-1).content, 'and now?', 'a plain request stays a plain string');
});

test('during an answer the note goes after the results, and the agent\'s own edits are not in it', async () => {
  const s = fresh();
  const { chat, told, requests } = chatOf(s, [[edit(610, 'Tighten')], [edit(612, 'More')], []], { 1: () => { drag(s, 'n2', 8); } });
  await chat.send('tighten');
  assert.equal(told(1), null);
  assert.deepEqual(told(2), ['- n Light: point changed: n2 to (80, 8) (Drag)']);
  assert.equal(requests[2].at(-1).content[0].type, 'tool_result');
  await chat.send('next');
  assert.equal(told(3), null, 'a kept answer has told it');
});

test('an undo by the designer is told; one back to where it was is not', async () => {
  const s = fresh();
  const { chat, told } = chatOf(s, [[edit(610, 'Tighten')], [], [], []]);
  await chat.send('tighten');
  await runCommand(s, 'undo');
  await chat.send('go on');
  assert.deepEqual(told(2), ['- n Light: width 610 to 560 (undone: Tighten)']);
  await runCommand(s, 'edit setWidth width=700 -- Wider');
  await runCommand(s, 'undo');
  await chat.send('again');
  assert.equal(told(3), null);
});

test('an answer the chat drops gives back what it told, and its own edits join', async () => {
  const s = fresh();
  const { chat, told } = chatOf(s, [[], [edit(610, 'Tighten')], new Error('the line dropped'), []]);
  await chat.send('look');
  await runCommand(s, 'edit setWidth width=700 -- Wider');
  drag(s, 'n2', 8);
  assert.equal(await chat.send('tighten'), false);
  assert.equal(told(1)?.length, 1);
  await chat.send('try again');
  assert.deepEqual(told(3), ['- n Light: width 560 to 610; point changed: n2 to (80, 8) (Wider, Tighten, Drag)']);
});

test('an answer that stops at a limit is kept, so it has told what it told', async () => {
  const s = fresh();
  let i = 0;
  const sent = /** @type {any[][]} */ ([]);
  const chat = createChat({ session: s, limits: { maxRounds: 1, warnRounds: 0 }, transport: async function* (/** @type {any[]} */ m) {
    sent.push(structuredClone(m));
    yield* i++ === 1 ? turnEvents([{ type: 'tool_use', id: 't', name: 'edit', input: edit(610, 'Tighten')[1] }], { stopReason: 'tool_use' }) : turnEvents([{ type: 'text', text: 'Done.' }]);
  } });
  await chat.send('look');
  drag(s, 'n2', 8);
  await chat.send('tighten');
  await chat.send('go on');
  assert.ok(JSON.stringify(sent[1].at(-1)).includes(HEAD));
  assert.ok(!JSON.stringify(sent[2].at(-1)).includes(HEAD));
  assert.ok(JSON.stringify(sent[2]).includes('n2 to (80, 8)'), 'the conversation still holds it');
});

test('every part of a step is told', async () => {
  const BOLD = createSampleFont().glyphs.n.layers['m-bold'].width;
  /** @type {[string, (s: any, run: (line: string) => Promise<any>) => any, string[]][]} */
  const rows = [
    ['kerning', (_, run) => run('edit setKerningPair first=n second=o value=-20 masters=["Light"] -- Kern'), ['- Light: kerning n o none to -20 (Kern)']],
    ['a glyph field', (_, run) => run('edit setUnicodes glyph=n unicodes=["E001"] -- Code'), ['- n: unicodes changed (Code)']],
    ['a rename', (_, run) => run('edit renameGlyph glyph=n to=enn -- Name'), ['- enn: name n to enn (Name)']],
    ['a new glyph', (_, run) => run('edit createGlyph char=K -- New'), ['- K: added (New)']],
    ['the family name', (_, run) => run('edit setFamilyName familyName=Ada -- Family'), ['- font: familyName Stemma Test to Ada (Family)']],
    ['another master', (s) => s.tools.edit([{ op: 'setWidth', args: { width: 655 } }], { why: 'Bolder', master: 'Bold' }), [`- n Bold: width ${BOLD} to 655 (Bolder)`]],
    ['a metric', (_, run) => run('edit setMaster master=Light metrics={"xHeight":510} -- Taller'), ['- Light: x-height 500 to 510 (Taller)']],
    ['a kerning group', (_, run) => run('edit setKerningGroup glyphs=["n"] side=left group=n -- Group'), ['- Light: kerning group public.kern2.n changed (Group)', '- Bold: kerning group public.kern2.n changed (Group)']],
    ['a font setting', (_, run) => run('edit setFeaturesFromNames tags=["all"] -- Features'), ['- Light: features from glyph names changed (Features)', '- Bold: features from glyph names changed (Features)']],
    ['a spacing link', (_, run) => run('edit setMetricsKey glyph=o side=left key={"glyph":"n"} -- Link'), ['- o: metricsKeys changed (Link)']],
    ['a layer value with no kind of its own', (_, run) => run('edit setMetricsKey glyph=o side=left key={"glyph":"n"} master=Light -- Link here'), ['- o Light: metricsKeys changed (Link here)']],
    ['a treatment', (_, run) => run("apply inkTrap 'n / all >> corner[concave]' --depth 20 -- Traps"), ['- n Light: treatments added: t1 (inkTrap), t2 (inkTrap) (Traps)', '- n Bold: treatments added: t1 (inkTrap), t2 (inkTrap) (Traps)']],
    ['points renumbered, which covers the whole layer', async (_, run) => { await run('edit renamePoints path=p1 map={"n2":"n3","n3":"n2"} --master Bold -- Ids'); await run('accept'); }, ['- n Bold: redrawn or renumbered, so its point ids name other points (Ids)']],
  ];
  for (const [what, act, lines] of rows) assert.deepEqual(await afterLook(act), lines, what);
});

test('a path and an anchor by id; points of a new path are told by the path', async () => {
  const lines = await afterLook(async (_, run) => { await run('edit addPath points=[[0,0],[100,0],[100,100]] -- Path'); await run('edit addAnchor name=top x=300 y=500 -- Anchor'); });
  assert.equal(lines?.length, 2, 'one line per master');
  assert.match(lines?.[0] ?? '', /^- n Light: path added: \S+; anchor added: top \(Path, Anchor\)$/);
});

test('a glyph deleted and made again by name is told as both', async () => {
  const lines = await afterLook(async (_, run) => { await run('edit deleteGlyph glyph=o -- Gone'); await run('edit createGlyph char=o -- Back'); });
  assert.deepEqual(lines, ['- o: deleted (Gone)', '- o: added (Back)']);
});

test('a note has ten lines and a count; the rest go with the next one', async () => {
  const s = fresh();
  const { chat, told } = chatOf(s, []);
  await chat.send('look');
  for (let i = 0; i < 13; i++) await runCommand(s, `edit createGlyph glyph=h${i} unicodes=["E1${i.toString(16).padStart(2, '0')}"] -- New ${i}`);
  await chat.send('go on');
  assert.equal(told(1)?.length, 11);
  assert.equal(told(1)?.at(-1), '- and 3 more changes, listed next time; read a glyph again before you edit it.');
  await chat.send('more');
  assert.deepEqual(told(2), ['- h10: added (New 10)', '- h11: added (New 11)', '- h12: added (New 12)']);
});

test('a proposal the designer accepts is told; a new chat and another font start empty', async () => {
  const s = fresh();
  const { chat, told } = chatOf(s, [[['edit', { ...(/** @type {any} */ (edit(610, 'Held')[1])), propose: true }]], [], [], []]);
  await chat.send('propose it');
  s.tools.commit([...s.state.proposals.keys()][0]);
  await chat.send('go on');
  assert.deepEqual(told(2), ['- n Light: width 560 to 610 (Held)']);
  drag(s, 'n2', 8);
  s.loadFont(createSampleFont(), { glyph: 'n' });
  await chat.send('another font');
  assert.equal(told(3), null);
  drag(s, 'n2', 8);
  chat.reset();
  await chat.send('a new chat');
  assert.equal(told(4), null);
});
