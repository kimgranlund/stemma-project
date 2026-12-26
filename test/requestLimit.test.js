// The review threshold counts what a chat request changed, not one edit (docs/design/agent-tool-api.md, 25 December
// 2026): what counts, what is held, and that a saved script holds it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { replayScript, readScriptHeader, HELD_MARK, SCRIPT_FORMAT, HELD_FORMAT } from '../src/agent/scriptFile.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { decide } from '../src/core/policy.js';
import { registry } from '../src/kernel/index.js';
import { setup } from './support/files.js';
import { BOLT_M, renderPNG } from './fixtures/referenceShapes.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { replayRecord } from '../evals/agent-run.mjs';

const tools = createModelTools(registry);

/** The sample font with a review threshold. @param {number} glyphs */
const fontWith = (glyphs) => {
  const f = /** @type {any} */ (createSampleFont());
  return { ...f, settings: { ...f.settings, agent: { ...f.settings?.agent, reviewThreshold: { glyphs } } } };
};

/** A session, and a chat's calls in it: ask starts a request (card: a card's message), call runs a tool as its answer. */
function chat(limit = 2, s = /** @type {any} */ (createSession({ font: fontWith(limit), glyph: 'n' }))) {
  let turn = 0;
  /** @param {string} name @param {any} input */
  const call = async (name, input) => {
    const r = await tools.dispatch(s, name, input, { turn });
    if (r.isError) throw new Error(String(r.content));
    const text = String(r.content);
    return text.startsWith('{') ? JSON.parse(text) : text;
  };
  return {
    s, call,
    ask: ({ card = false } = {}) => { turn = s.beginTurn({ fromCard: card }); return turn; },
    line: (/** @type {string} */ line) => call('command', { line }),
    edit: (/** @type {any[]} */ steps, /** @type {any} */ more = {}) => call('edit', { steps, why: 'Try', ...more }),
    /** Widen a glyph as the agent. @param {string} glyph @param {number} [width] */
    widen: (glyph, width = 640) => call('edit', { steps: [{ op: 'setWidth', args: { width }, glyph }], why: `Widen ${glyph}` }),
  };
}
const TOTAL = /^adds 1 glyph to the 2 this request changed, more than 2$/;

test('small edits of one request add up, and only one that adds a glyph past the limit is held', async () => {
  const c = chat();
  c.ask();
  assert.ok((await c.widen('n')).applied);
  assert.ok((await c.widen('o')).applied);
  const third = await c.widen('v');
  assert.match(third.reason, TOTAL);
  assert.match(third.next, /in one edit/);
  assert.ok((await c.widen('n', 650)).applied, 'a glyph the request changed already lands');
  assert.ok((await c.line('edit setWidth width=660 --glyph o -- Again')).applied, 'through a line too');
  assert.ok((await c.edit([{ op: 'setFamilyName', args: { familyName: 'Other' } }])).applied, 'an edit of no glyph lands past the limit');
  const plan = await c.line('edit setWidth width=660 --glyph v --plan -- Look');
  assert.match(plan, /it becomes a proposal: adds 1 glyph to the 2 this request changed, more than 2\./);
  // One large edit keeps its words and gives no advice.
  c.ask();
  const large = await c.edit(['n', 'o', 'v'].map((glyph) => ({ op: 'setWidth', glyph, args: { width: 700 } })));
  assert.equal(large.reason, 'touches 3 glyphs, more than 2');
  assert.equal(large.next, undefined);
});

test('an undone step frees its place, a typed message starts again, and a card goes on', async () => {
  const c = chat();
  c.ask();
  await c.widen('n'); await c.widen('o');
  await runCommand(c.s, 'undo');
  assert.ok((await c.widen('v')).applied);
  assert.match((await c.widen('o')).reason, TOTAL);
  c.ask({ card: true });
  assert.match((await c.widen('o')).reason, TOTAL, 'a card goes on with the request');
  c.ask();
  assert.ok((await c.widen('o')).applied);
});

test('what the agent accepts itself counts, and what the designer does or asked for before does not', async () => {
  const c = chat();
  c.ask();
  // A check line proposes and accepts the edit itself.
  assert.ok((await c.line('edit setWidth width=640 --glyph n | check -- Wider')).committed);
  const own = await c.edit([{ op: 'setWidth', glyph: 'o', args: { width: 640 } }], { propose: true });
  await c.call('commit', { proposal: own.proposal });
  assert.match((await c.widen('v')).reason, TOTAL);
  const past = await c.line('edit setWidth width=640 --glyph v | check -- Wider');
  assert.deepEqual([past.committed, past.open], [false, true], 'a check line past the limit waits');
  assert.match(past.reason, TOTAL);

  // The designer's own edits and accepts.
  const d = chat();
  d.ask();
  await runCommand(d.s, 'edit setWidth width=640 --glyph n -- Mine');
  const p = await d.edit([{ op: 'setWidth', glyph: 'o', args: { width: 640 } }], { propose: true });
  await runCommand(d.s, `accept ${p.proposal}`);
  assert.ok((await d.widen('v')).applied);
  assert.deepEqual(d.s.state.undoStack.map((/** @type {any} */ e) => e.turn ?? null), [null, null, 1]);

  // A card's message goes on with the request, so what the agent accepts in it from that request counts; a typed one starts again.
  for (const card of [true, false]) {
    const f = chat();
    f.ask();
    const q = await f.edit(['n', 'o'].map((glyph) => ({ op: 'setWidth', glyph, args: { width: 640 } })), { propose: true });
    f.ask({ card });
    await f.call('commit', { proposal: q.proposal });
    const next = await f.widen('v');
    if (card) assert.match(next.reason, TOTAL); else assert.ok(next.applied);
  }

  // "Accept it, and widen the n": the proposal was made in the request before, or by the designer.
  for (const mine of [false, true]) {
    const e = chat();
    await runCommand(e.s, 'edit createGlyph glyph=a width=500 -- New');
    e.ask();
    const steps = ['n', 'o', 'v'].map((glyph) => ({ op: 'setWidth', glyph, args: { width: 700 } }));
    const old = mine ? await e.s.act('edit', { steps, why: 'Mine', propose: true }) : await e.edit(steps);
    e.ask();
    await e.call('commit', { proposal: old.proposal });
    assert.equal(e.s.state.undoStack.at(-1).turn, 2);
    assert.ok((await e.widen('a')).applied, mine ? 'the designer\'s proposal' : 'an older one of the agent\'s');
  }
});

test('glyphs count by id: made in one edit, renamed and deleted', async () => {
  const c = chat(3);
  c.ask();
  assert.ok((await c.edit([{ op: 'createGlyph', args: { glyph: 'K' } }, { op: 'createGlyph', args: { glyph: 'L' } }])).applied);
  // A renamed glyph shows two names and has one id, and it was counted when it was made.
  assert.ok((await c.edit([{ op: 'renameGlyph', args: { glyph: 'K', to: 'Kay' } }])).applied);
  assert.ok((await c.widen('n')).applied, 'the third');
  assert.ok((await c.edit([{ op: 'deleteGlyph', args: { glyph: 'L' } }])).applied, 'deleting one that was made is no fourth');
  assert.ok((await c.widen('Kay')).applied);
  assert.match((await c.widen('o')).reason, /adds 1 glyph to the 3/);
  assert.match((await c.edit([{ op: 'createGlyph', args: { glyph: 'M' } }])).reason, /adds 1 glyph to the 3/);
});

test('kerning pairs add up the same way', async () => {
  const c = chat(4);
  const masters = c.s.font.masters.length;
  assert.equal(masters, 2);
  /** @param {string} left @param {number} value */
  const kern = (left, value) => c.edit([{ op: 'setKerningPair', args: { first: left, second: 'v', value, masters: c.s.font.masters.map((/** @type {any} */ m) => m.name) } }]);
  c.ask();
  assert.ok((await kern('n', -11)).applied);
  assert.ok((await kern('o', -12)).applied);
  assert.ok((await kern('n', -13)).applied, 'the same pair again');
  assert.match((await kern('v', -14)).reason, /^adds 2 kerning pairs to the 4 this request changed, more than 4$/);
});

test('a redraw past the total is refused in true words; a project opened starts the count again', async () => {
  const c = chat();
  for (const l of ['H', 'E', 'L']) await runCommand(c.s, `draw ${l}${c.s.font.glyphs[l] ? ' --replace' : ''}`);
  await runCommand(c.s, 'system set sbStraight=90 --case upper');
  c.ask();
  await c.line('system redraw H E');
  assert.match((await c.call('apply', { treatment: 'inkTrap', target: 'v / all >> corner[concave][sharp]', params: { depth: 20 }, why: 'Traps' })).next, /in one edit/, 'apply gives the advice');
  assert.equal((await c.line('draw K -- New')).next?.includes('in one edit') ?? false, false, 'draw, a glyph at a time, does not');
  await assert.rejects(c.line('system redraw L'), (/** @type {Error} */ err) => /adds 1 glyph to the 2 this request changed/.test(err.message) && /The designer can run it/.test(err.message) && !/Name fewer/.test(err.message));
  // H again, which the request changed already; and in the next request all three, which is too many at once.
  await runCommand(c.s, 'system set sbStraight=80 --case upper');
  assert.deepEqual((await c.line('system redraw H')).redrawn, ['H']);
  await runCommand(c.s, 'system set sbStraight=70 --case upper');
  c.ask();
  await assert.rejects(c.line('system redraw H E L'), /touches 3 glyphs, more than 2.*Name fewer glyphs/);

  const { session, run } = setup();
  const d = chat(2, session);
  await run('save');
  d.ask();
  for (const g of ['n', 'o']) await d.widen(g);
  assert.equal(session.state.undoStack.filter((/** @type {any} */ e) => e.turn === 1).length, 2);
  const [{ name }] = await run('projects');
  await run(`open ${JSON.stringify(name)} --discard`);
  assert.equal(session.state.undoStack.length, 0);
});

test('a caller with no request is judged on each edit, and decide says which count held it', async () => {
  const s = /** @type {any} */ (createSession({ font: fontWith(1), glyph: 'n' }));
  for (const g of ['n', 'o', 'v']) assert.ok((await s.asAgent(() => runCommand(s, `edit setWidth width=640 --glyph ${g} -- W`))).applied);
  const agent = { reviewThreshold: { glyphs: 20 }, alwaysPropose: ['removeOverlap'] };
  const request = (/** @type {number} */ changed, /** @type {number} */ adds) => ({ glyphs: 5, ops: ['setWidth'], request: { changed: { glyphs: changed }, adds: { glyphs: adds } } });
  assert.deepEqual(decide('agent', request(15, 5), agent), { verdict: 'direct', column: 'edit', reason: null });
  assert.deepEqual(decide('agent', request(16, 5), agent), { verdict: 'propose', column: 'large', reason: 'adds 5 glyphs to the 16 this request changed, more than 20', forRequest: true });
  assert.equal(decide('agent', request(30, 0), agent).verdict, 'direct');
  assert.equal(decide('person', request(16, 5), agent).verdict, 'direct');
  assert.equal(decide('person', request(16, 5), agent).forRequest, undefined);
  assert.throws(() => decide('agent', request(NaN, 5), agent), /request\.changed\.glyphs/);
});

// ---- replay

/** The saved file of a session, replayed as the shell does. @param {any} live @param {any} font @param {{ record?: boolean }} [opts] */
async function replay(live, font, { record = false } = {}) {
  const f = await live.scriptFile();
  assert.ok(f);
  const again = /** @type {any} */ (createSession({ font, glyph: 'n' }));
  const r = await replayScript(f.text, { registry, run: (line, opts) => runCommand(again, line, { record, ...opts }) });
  return { ...f, again, failures: r.failures };
}
/** What two sessions must share: the glyphs, and the proposals that wait. @param {any} s */
const seen = (s) => ({ widths: Object.fromEntries(Object.entries(s.font.glyphs).map(([n, g]) => [n, Object.values(/** @type {any} */ (g).layers).map((/** @type {any} */ l) => l.width)])), open: [...s.state.proposals.keys()], steps: s.state.undoStack.map((/** @type {any} */ e) => e.label) });

test('a saved script holds the act again, whether it was accepted, rejected or left open', async () => {
  const acts = {
    edit: (/** @type {any} */ c) => c.widen('v'),
    'a line': (/** @type {any} */ c) => c.line('edit setWidth width=655 --glyph v -- Wider'),
    'a check line': (/** @type {any} */ c) => c.line('edit setWidth width=640 --glyph v | check -- Wider'),
    apply: (/** @type {any} */ c) => c.call('apply', { treatment: 'inkTrap', target: 'v / all >> corner[concave][sharp]', params: { depth: 20 }, why: 'Traps' }),
    'a drawn letter': (/** @type {any} */ c) => c.line('draw K -- New'),
  };
  for (const [name, act] of Object.entries(acts)) {
    for (const then of ['accept $p3', 'reject $p3', null]) {
      const font = fontWith(2), c = chat(2, createSession({ font, glyph: 'n' }));
      c.ask();
      await c.widen('n'); await c.widen('o');
      await act(c);
      assert.deepEqual([...c.s.state.proposals.keys()], ['$p3'], name);
      if (then) await runCommand(c.s, then);
      const { text, committed, again, failures } = await replay(c.s, font);
      assert.deepEqual(failures, [], `${name}, ${then}`);
      assert.deepEqual(seen(again), seen(c.s), `${name}, ${then}`);
      for (const t of [text, committed]) {
        assert.equal(readScriptHeader(t)?.format, HELD_FORMAT);
        assert.equal(t.split('\n').filter((l) => l === HELD_MARK).length, 1, name);
        assert.doesNotMatch(t, /# by agent/);
      }
      // A replay that is written down says the same again.
      const twice = await replay(c.s, font, { record: true });
      const file = await twice.again.scriptFile();
      assert.equal(readScriptHeader(file.text)?.format, HELD_FORMAT, name);
      assert.equal(file.text.split('\n').filter((/** @type {string} */ l) => l === HELD_MARK).length, 1, name);
    }
  }
});

test('a redraw counts alike whether the letters move in place or are drawn afresh', async () => {
  // A round end is more points than a cut one, so E, F and L are drawn afresh for it.
  for (const [set, stays] of /** @type {[string, boolean][]} */ ([['system set sbStraight=90 --case upper', true], ['system set terminal=round', false]])) {
    const c = chat();
    for (const l of ['E', 'F', 'L']) await runCommand(c.s, `draw ${l}`);
    await runCommand(c.s, set);
    const ids = () => c.s.font.glyphs.E.layers['m-light'].paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ n) => n.id)).join(' ');
    const was = ids(), L = c.s.font.glyphs.L;
    c.ask();
    await c.line('system redraw E F');
    assert.equal(ids() === was, stays, set);
    assert.ok(await c.line('system redraw L --plan'), 'a plan may look');
    await assert.rejects(c.line('system redraw L'), /adds 1 glyph to the 2 this request changed/);
    assert.equal(c.s.font.glyphs.L, L);
    assert.equal(c.s.state.proposals.size, 0);
  }
});

test('a refused redraw is refused again, and takes no proposal number from the acts after it', async () => {
  const font = fontWith(2), c = chat(2, createSession({ font, glyph: 'n' }));
  for (const l of ['H', 'E', 'L']) await runCommand(c.s, `draw ${l}${c.s.font.glyphs[l] ? ' --replace' : ''}`);
  await runCommand(c.s, 'system set sbStraight=90 --case upper');
  c.ask();
  await c.line('system redraw H E');
  await assert.rejects(c.line('system redraw L'), /this request changed/);
  const held = await c.widen('v');
  await runCommand(c.s, `accept ${held.proposal}`);
  for (const record of [false, true]) {
    const { text, again, failures } = await replay(c.s, font, { record });
    assert.deepEqual(failures, []);
    assert.deepEqual(seen(again), seen(c.s));
    assert.match(text, new RegExp(`^${HELD_MARK}\\n# failed \\(agent\\): system redraw L$`, 'm'));
    if (record) assert.match((await again.scriptFile()).text, new RegExp(`^${HELD_MARK}\\nedit `, 'm'));
  }
});

test('a redraw held for the accents it reaches takes no proposal number either, live or in a replay (#1114)', async () => {
  // By size alone, then for what its request had changed. Each letter carries an accent, which moves with its anchor.
  for (const [limit, first, redraw, mark, why] of /** @type {[number, string[], string, string, RegExp][]} */ ([
    [2, [], 'system redraw H E', '# by agent', /system redraw: touches 4 glyphs, more than 2, so it would be held as a proposal, .* Name fewer glyphs, or ask the designer to run it\./],
    [3, ['n', 'o'], 'system redraw H', HELD_MARK, /system redraw: adds 2 glyphs to the 2 this request changed, more than 3, so it would be held/],
  ])) {
    const font = fontWith(limit), c = chat(limit, createSession({ font, glyph: 'n' }));
    await runCommand(c.s, 'edit createGlyph glyph=acutecomb width=0 -- Accent');
    await runCommand(c.s, 'edit addRectangle x=0 y=720 width=40 height=80 --glyph acutecomb --every-master -- Mark');
    await runCommand(c.s, 'edit addAnchor name=_top x=20 y=700 --glyph acutecomb --every-master -- Anchor');
    for (const l of ['H', 'E']) {
      await runCommand(c.s, `draw ${l}`);
      await runCommand(c.s, `edit addAnchor name=top x=300 y=700 --glyph ${l} --every-master -- Anchor`);
      await runCommand(c.s, `edit createGlyph glyph=${l}acute width=600 -- New`);
      await runCommand(c.s, `edit [{"op":"addComponent","args":{"base":"${l}"}},{"op":"addComponent","args":{"base":"acutecomb","anchor":"top","live":true}}] --glyph ${l}acute -- Compose`);
    }
    await runCommand(c.s, 'system set sbStraight=90 --case upper');
    c.ask();
    for (const g of first) assert.ok((await c.widen(g)).applied);
    await assert.rejects(c.line(redraw), why);
    assert.equal(c.s.state.proposals.size, 0);
    // The number of the next held edit is the next one free, and accept finds it in the replay.
    const next = Number((await runCommand(c.s, 'propose setWidth width=700 --glyph v -- Wider')).proposal.slice(2));
    await runCommand(c.s, `accept $p${next}`);
    for (const record of [false, true]) {
      const { text, again, failures } = await replay(c.s, font, { record });
      assert.deepEqual(failures, [], redraw);
      assert.deepEqual(seen(again), seen(c.s), redraw);
      assert.ok(text.includes(`${mark}\n# failed (agent): ${redraw}`), text);
    }
  }
});

test('an edit the policy refuses leaves its proposal number for the next, and a refused plan, which took none, leaves the open ones', async () => {
  const s = createSession({ font: fontWith(20), glyph: 'n' });
  await runCommand(s, '# by web');
  await assert.rejects(runCommand(s, 'edit removeOverlap -- Merge'), /^Error: edit: /);
  assert.equal((await runCommand(s, 'propose setWidth width=700 -- Wider')).proposal, '$p1');
  for (const [mark, line] of [['# by web', 'edit removeOverlap --plan -- Look'], ['# by ci', 'edit setWidth width=650 --plan -- Look']]) {
    await runCommand(s, mark);
    await assert.rejects(runCommand(s, line), /^Error: edit: /);
  }
  assert.equal((await runCommand(s, 'propose setWidth width=660 --glyph o -- Second')).proposal, '$p2');
  assert.deepEqual([...s.state.proposals.keys()], ['$p1', '$p2']);
});

test('the hold ends with its act, and a mark typed during an answer takes nothing out of the count', async () => {
  const s = createSession({ font: fontWith(2), glyph: 'n' });
  for (const width of ['640', 'wide']) {
    await runCommand(s, HELD_MARK);
    const run = runCommand(s, `edit setWidth width=${width} --glyph n -- Held`);
    if (width === 'wide') await assert.rejects(run); else assert.ok((await run).proposal);
    assert.ok(s.tools.edit([{ op: 'setWidth', glyph: 'o', args: { width: width === 'wide' ? 610 : 620 } }], { why: 'Mine' }).applied, 'the designer\'s next edit lands');
  }
  const c = chat();
  c.ask();
  await c.widen('n'); await c.widen('o');
  // A line the mark is for is judged by it, though the request has room.
  const room = chat();
  room.ask();
  await runCommand(room.s, HELD_MARK);
  assert.ok((await room.line('edit setWidth width=640 --glyph n -- Wider')).proposal);
  assert.ok((await room.line('edit setWidth width=640 --glyph o -- Wider')).applied, 'and the next one is not');
  for (const mark of ['# by agent', HELD_MARK]) {
    await runCommand(c.s, mark);
    assert.match((await c.line(`edit setWidth width=${mark === HELD_MARK ? 650 : 640} --glyph v -- Wider`)).reason, TOTAL);
    // The mark goes with the line: the session is the designer's again, and so is the next edit.
    const { caller, turn } = c.s.whoNow();
    assert.deepEqual([caller, turn ?? null], ['person', null], mark);
    assert.ok((await runCommand(c.s, `edit setWidth width=${mark === HELD_MARK ? 700 : 690} --glyph v -- Mine`)).applied, mark);
    assert.equal(c.s.state.undoStack.at(-1).turn ?? null, null, mark);
    await runCommand(c.s, 'undo');
  }
});

test('a script with no such mark is written as before, and the mark can only tighten', async () => {
  const font = fontWith(2), c = chat(2, createSession({ font, glyph: 'n' }));
  c.ask();
  await c.widen('n');
  await c.line('edit removeOverlap --glyph n -- Clean');
  const { text } = await replay(c.s, font);
  assert.match(text, /# by agent/);
  assert.equal(readScriptHeader(text)?.format, SCRIPT_FORMAT);
  // CI stays CI and an MCP client an MCP client, whose small edit waits; the mark is spent by the act after it.
  for (const [by, want] of /** @type {const} */ ([['ci', /CI may not edit/], ['mcp', /edits by an MCP client/], ['agent', /the request it was part of/], ['person', /the request it was part of/]])) {
    const s = /** @type {any} */ (createSession({ font, glyph: 'n' }));
    const run = (/** @type {string} */ line) => s.asCaller(by, () => runCommand(s, line), { untilSettled: true });
    await run(HELD_MARK);
    const said = await run('edit setWidth width=640 -- W').then((/** @type {any} */ r) => r.reason, (/** @type {Error} */ err) => err.message);
    assert.match(said, want, by);
    if (by === 'person') assert.ok((await run('edit setWidth width=650 -- W')).applied);
    // Another comment between the mark and an act ends it.
    if (by === 'agent') { await run(HELD_MARK); await run('# a note'); assert.ok((await run('edit setWidth width=650 -- W')).applied); }
  }
});

test('the hold reaches the tools that wait, a line inside a line, and the replay of a recorded run', async () => {
  const held = /the request it was part of had changed as much/;
  const { session, run } = setup();
  const as = (/** @type {string} */ line) => session.asCaller('agent', () => run(line), { untilSettled: true });
  await run('checkpoint First');
  await run('edit setWidth width=640 -- W');
  await run(HELD_MARK);
  assert.match((await as('restore First')).reason, held);
  await run(HELD_MARK);
  assert.match((await run('command edit setWidth width=655 -- W')).reason, held);

  const s = /** @type {any} */ (createSession({ font: createSampleFont(), glyph: 'n' }));
  const shelf = createImageShelf();
  s.useImages(shelf);
  const att = await makeAttachment({ bytes: await renderPNG([BOLT_M], { width: 520, height: 700, k: 0.8, ox: 50, oy: 640 }), width: 520, height: 700, name: 'bolt.png' });
  shelf.keep(att);
  const place = { action: 'calibrate', image: att.ref, glyph: 'M.alt', left: 50 };
  const ref = async (/** @type {any} */ input) => { await runCommand(s, HELD_MARK); await runCommand(s, `reference ${JSON.stringify(input)}`); return s.state.proposals.size; };
  assert.equal(await ref(place), 1);
  await runCommand(s, 'accept $p1');
  assert.equal(await ref({ action: 'trace', glyph: 'M.alt', mode: 'polygon' }), 1);
  await runCommand(s, 'reject $p2');
  assert.equal(await ref({ action: 'strokes', glyph: 'M.alt' }), 1);

  const c = { id: 'held', category: 'node', glyph: 'n', master: 'Light', turns: ['Widen it.'], touches: [], calls: [], expect: [] };
  const again = await replayRecord(c, { script: [HELD_MARK, 'edit setWidth width=640 -- W', 'accept $p1'] });
  assert.deepEqual(again.failures, []);
  assert.equal(again.session.state.undoStack.length, 1);
});
