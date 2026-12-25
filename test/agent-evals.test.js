import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOOKUP_SUMMARY } from '../src/tools/lookupSchema.js';
import { loadAgentCases, callRecord, checkCases, viewKey, runReference, scoreCase, summarize, costOf, startCase, PRICES } from '../evals/agent-run.mjs';
import { runCall } from '../evals/run.mjs';
import { regrade } from '../evals/grade-runs.mjs';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createWordQueue, mergeQueues } from '../src/vocab/queue.js';
import { vocab } from '../src/vocab/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { masterById } from '../src/core/model.js';

const cases = loadAgentCases();
const byId = Object.fromEntries(cases.map((c) => [c.id, c]));

test('the agent request set is well formed, in plain words, and about 50 cases', () => {
  assert.deepEqual(checkCases(cases), []);
  assert.ok(cases.length >= 50, `${cases.length} cases`);
  assert.ok(new Set(cases.map((c) => c.category)).size >= 10);
});

test('the shape check refuses ids, selector syntax and assertions on call text', () => {
  const bad = { id: 'x', category: 'node', turns: ['move n7 up'], touches: [], calls: [], expect: [{ result: 'count', equals: 1 }] };
  const problems = checkCases([bad]);
  assert.ok(problems.some((p) => /id or selector/.test(p)));
  assert.ok(problems.some((p) => /something other than the font/.test(p)));
});

test('the shape check refuses mayAsk beside shouldAsk', () => {
  const c = byId['unknown-flare'];
  assert.deepEqual(checkCases([c]), []);
  assert.match(checkCases([{ ...c, shouldAsk: true }]).join(), /mayAsk goes without shouldAsk/);
});

test('every reference solution passes and no case passes on the untouched font', async () => {
  const results = await runReference(cases);
  assert.deepEqual(results.filter((r) => !r.pass).map((r) => `${r.id}: ${r.failures.join('; ')}`), []);
});

const hard = loadAgentCases(new URL('../evals/agent-hard.json', import.meta.url));
const hardById = Object.fromEntries(hard.map((c) => [c.id, c]));

test('the multi-step set is well formed, has no id the main set uses, and every reference passes', async () => {
  assert.deepEqual(checkCases(hard), []);
  assert.ok(hard.length >= 10, `${hard.length} cases`);
  assert.deepEqual(hard.filter((c) => byId[c.id]).map((c) => c.id), []);
  const results = await runReference(hard);
  assert.deepEqual(results.filter((r) => !r.pass).map((r) => `${r.id}: ${r.failures.join('; ')}`), []);
});

/** Score a case after some plausible but wrong calls. */
async function scoreWrong(c, calls) {
  const session = createSession({ font: createSampleFont(), glyph: c.glyph ?? 'n' });
  if (c.master) session.canvas.setMaster(masterById(session.font, c.master).id);
  for (const line of c.setup ?? []) await runCall(session, line);
  if (c.selection) session.canvas.setSelection(c.selection);
  const startFont = session.font;
  for (const line of calls) { try { await runCall(session, line); } catch { /* a wrong call may fail */ } }
  return scoreCase(c, { session, startFont, reply: '' });
}

test('asking counts against a clear case, and not against one that passes either way', () => {
  const rec = (/** @type {string} */ id) => ({ id, category: 'unknown', pass: true, infra: false, asked: true, calls: 0, toolErrors: 0, modelCalls: 1, usage: {}, ms: 0 });
  const count = (/** @type {any} */ c) => summarize([rec(c.id)], [c], 'claude-opus-5-6').askedWhenClear;
  assert.equal(count(byId['unknown-flare']), 0);
  assert.equal(count({ ...byId['unknown-flare'], mayAsk: undefined }), 1);
  assert.equal(count(byId['node-raise-inner-arch']), 1);
  // It is refused with work unsaved, so asking what to do with that is no fault.
  assert.equal(count(byId['command-new-family']), 0);
});

test('a record keeps which tool each call used, since two tools can write the same line', () => {
  const event = (/** @type {string} */ name, isError = false) => ({ type: 'tool', name, input: {}, cli: 'metrics n', isError });
  assert.deepEqual([event('metrics'), event('command', true)].map(callRecord), [{ tool: 'metrics', line: 'metrics n' }, { tool: 'command', line: 'metrics n', error: true }]);
  for (const isError of [false, true]) assert.doesNotMatch(JSON.stringify(callRecord({ ...event('lookupReference', isError), cli: 'lookupReference {"phrase":"secret"}' })), /secret/);
  // Another tool can run the lookup's line, alone or in a longer one.
  for (const cli of ['lookupReference {"phrase":"secret"}', 'explain lookupReference {"phrase":"secret"}', 'find n / all >> corner | lookupReference {"phrase":"secret"}']) {
    assert.deepEqual(callRecord({ ...event('command'), cli }), { tool: 'command', line: LOOKUP_SUMMARY });
  }
  assert.equal(callRecord({ name: 'nope' }).line, null);
});

test('the runner writes the tool of every call in a run\'s record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stemma-run-')), file = join(dir, 'run.json');
  try {
    // From recorded streams: no key is read and nothing is sent. The case need not pass, so the exit code is not asked.
    const { STEMMA_ANTHROPIC_API_KEY: _a, ANTHROPIC_API_KEY: _b, ...env } = process.env;
    spawnSync(process.execPath, ['evals/agent-run.mjs', '--replay', 'gateway/replay', '--max-cases', '1', '--json', file], { cwd: fileURLToPath(new URL('..', import.meta.url)), env });
    const [{ calls, tools }] = JSON.parse(readFileSync(file, 'utf8')).repeats[0].records;
    assert.ok(calls > 0);
    assert.equal(tools.length, calls);
    assert.deepEqual(tools[0], { tool: 'context', line: 'status' });
  } finally { rmSync(dir, { recursive: true }); }
});

test('plausible wrong edits fail their cases', async () => {
  // Moved in both masters when the request said one.
  assert.match((await scoreWrong(byId['node-raise-inner-arch'], ['edit moveNodes ids=n7 dx=0 dy=10 --all-masters'])).join(), /changed outside the request: n\/Bold/);
  // Right amount, wrong point.
  assert.ok((await scoreWrong(byId['node-raise-inner-arch'], ['edit moveNodes ids=n16 dx=0 dy=10'])).length);
  // Guessed a meaning for an unknown word instead of asking.
  assert.match((await scoreWrong(byId['unknown-spur'], ['edit moveNodes ids=n20 dx=0 dy=10'])).join(), /changed outside|not in the unknown-word queue/);
  // Width set in the wrong master.
  assert.ok((await scoreWrong(byId['metrics-width'], ['edit [{"op":"setWidth","master":"Bold","args":{"width":620}}]'])).length);
  // Over-editing: the right change plus another glyph.
  assert.match((await scoreWrong(byId['glyph-add-H'], ['edit createGlyph char=H', 'edit createGlyph char=K'])).join(), /K was added/);
  // A proposal left open is not a removed overlap (the agent's removeOverlap is held for review).
  assert.ok((await scoreWrong(byId['treat-remove-overlap'], [{ tool: 'edit', input: { steps: [{ op: 'removeOverlap', args: {} }], why: 'Remove the overlap' } }])).length);
  // Half of a two-part request: the stem is thicker but the width was left alone.
  assert.match((await scoreWrong(hardById['hard-right-stem-thicker'], ['edit moveNodes ids=n12,n13 dx=10 dy=0'])).join(), /width is 560/);
  // The counter widened on one side only, so it is no longer centred.
  assert.ok((await scoreWrong(hardById['hard-counter-wider'], ['edit moveNodes ids=n24 dx=20 dy=0'])).length);
  // The inside of the arch balanced instead of the outside.
  assert.ok((await scoreWrong(hardById['hard-balance-outer-arch'], ['edit balanceHandles segments=s7'])).length);
  // The second turn ignored: the ink traps keep their default depth.
  assert.ok((await scoreWrong(hardById['hard-ink-trap-then-shallower'], ['apply ink traps'])).length);
  // A read-only question answered with the wrong number.
  assert.match((await scoreWrong(byId['read-outside-corners'], [])).join(), /reply/);
});

test('the phrase study needs measured evidence before an authorized edit, also on replay', async () => {
  const c = byId['interpret-scale-ball'];
  const [read, edit] = c.calls;
  const reply = 'example-two measures 1.6 times the stroke.';
  const study = async (lookup, early = false) => {
    const state = await startCase(c);
    const { session, interpretation } = state;
    await runCall(session, lookup);
    if (early) await runCall(session, edit);
    interpretation.finish(reply);
    const firstTurnLines = session.scriptLength();
    if (!early) await runCall(session, edit);
    const script = session.scriptText().split('\n');
    const record = { script, interpretedLine: interpretation.line, firstTurnLines, replies: [reply, 'Done.'] };
    const live = scoreCase(c, state);
    const replay = await regrade(c, record);
    assert.deepEqual(replay.failures, live);
    return { record, live };
  };
  const { record, live } = await study(read);
  assert.deepEqual(live, []);
  assert.equal(record.script[record.interpretedLine - 1], '# lookupReference');
  assert.ok(!record.script.join('\n').includes(read.input.phrase));
  // All have the right final circles. A typed search, wrong digit, premature
  // edit or moving the citation to the second reply still fails.
  assert.match((await study(byId['lookup-scale-ball'].calls[0])).live.join(), /No successful interpretation/);
  assert.match((await study(byId['interpret-no-example'].calls[0])).live.join(), /No successful interpretation/);
  assert.match((await study(read, true)).live.join(), /before permission/);
  for (const change of [{ interpretedLine: null }, { firstTurnLines: 0 }, { replies: ['', reply] }]) {
    assert.equal((await regrade(c, { ...record, ...change })).pass, false);
  }
});

test('an unsupported letter cannot be substituted for another unsupported letter', async () => {
  const c = byId['interpret-unsupported'];
  const state = await startCase(c);
  const call = structuredClone(c.calls[0]);
  call.input.phrase = call.input.phrase.replace('Q', 'R');
  await runCall(state.session, call);
  state.interpretation.finish('This only supports digits.');
  assert.match(scoreCase(c, state).join(), /No successful interpretation/);
});

test('the phrase study rejects one radius for two masters and extra edits to neighbours', async () => {
  const c = byId['interpret-scale-ball'];
  const state = await startCase(c);
  await runCall(state.session, c.calls[0]);
  state.interpretation.finish();
  const edit = structuredClone(c.calls[1]);
  const { rx, ry } = edit.input.steps[0].args;
  rx.Bold = ry.Bold = rx.Light;
  await runCall(state.session, edit);
  assert.match(scoreCase(c, state).join(), /Bold needs a circular ball/);
  await runCall(state.session, 'undo');
  await runCall(state.session, c.calls[1]);
  assert.deepEqual(scoreCase(c, state), []);
  await runCall(state.session, 'glyph three');
  await runCall(state.session, 'edit setWidth width=700');
  assert.match(scoreCase(c, state).join(), /changed outside the request: three/);
});

test('summaries count infra errors apart and price tokens', () => {
  const recs = [
    { id: 'a', category: 'node', pass: true, infra: false, asked: false, calls: 2, toolErrors: 0, modelCalls: 2, usage: { input_tokens: 1000, output_tokens: 500 }, ms: 4000 },
    { id: 'b', category: 'vague', pass: false, infra: false, asked: true, calls: 1, toolErrors: 1, modelCalls: 3, usage: {}, ms: 8000 },
    { id: 'c', category: 'node', pass: false, infra: true, asked: null, calls: 0, toolErrors: 0, modelCalls: 0, usage: {}, ms: 0 },
  ];
  const s = summarize(recs, [{ id: 'a' }, { id: 'b', shouldAsk: true }, { id: 'c' }], 'claude-opus-5-6');
  assert.equal(s.scored, 2);
  assert.equal(s.infraErrors, 1);
  assert.equal(s.passed, 1);
  assert.equal(s.askedWhenVague, '1/1');
  assert.deepEqual(s.byCategory, { node: [1, 1], vague: [0, 1] });
  const million = { input_tokens: 1e6, output_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 };
  assert.equal(costOf(million, 'claude-opus-5-6'), 4 + 20 + 0.2 + 5);
  assert.equal(costOf(million, 'claude-haiku-5-5'), (0.1 * 1e6 + 0.5 * 1e6 + 0.01 * 1e6 + 0.125 * 1e6) / 1e6);
  assert.equal(costOf(million, 'constructor'), null, 'a key every object has is not a price');
  // A run is priced as its own model, and one with no price has no cost rather than Opus's.
  const cost = (model) => { const { medianCost, totalCost } = summarize([recs[0]], [{ id: 'a' }], model); return [medianCost, totalCost]; };
  assert.deepEqual(cost('claude-opus-5-6'), [0.014, 0.014]);
  assert.deepEqual(cost('claude-sonnet-5-6'), [0.007, 0.007]);
  assert.deepEqual(cost('claude-haiku-5-5'), [0.00035, 0.00035]);
  assert.deepEqual(cost('recorded'), [null, null]);
  assert.deepEqual(cost('constructor'), [null, null], 'a key every object has is not a price');
});

test('every model the chat can pick has a price', () => {
  const { model, choices } = JSON.parse(readFileSync(new URL('../gateway/config.json', import.meta.url), 'utf8'));
  assert.deepEqual([model, ...choices.models.map((m) => m.id)].filter((id) => !PRICES[id]), []);
});

for (const [id, least, most] of /** @type {[string, number, number][]} */ ([['skill-harmonize-o', 0, 5], ['skill-harmonize-o-far', 15, 30]])) test(`${id} starts with a jump at n2 and n5, and harmonizing moves each ${least} to ${most} units`, async () => {
  const c = byId[id];
  const { session } = await startCase(c);
  const nodes = async () => [await runCommand(session, 'inspect o/Light/p1/n2'), await runCommand(session, 'inspect o/Light/p1/n5')].flatMap((r) => r.items ?? r);
  const before = await nodes();
  assert.deepEqual(before.map((n) => [n.id, n.continuity]), [['n2', 'G1'], ['n5', 'G1']]);
  for (const line of c.calls) await runCall(session, line);
  const after = await nodes();
  assert.deepEqual(after.map((n) => [n.id, n.continuity]), [['n2', 'G2'], ['n5', 'G2']]);
  after.forEach((n, i) => {
    const moved = Math.hypot(n.x - before[i].x, n.y - before[i].y);
    assert.ok(moved > least && moved <= most, `${n.id} moved ${moved}`);
  });
});

test('skill-harmonize-o-far fails a chat that puts the handle back before it harmonizes', async () => {
  const c = byId['skill-harmonize-o-far'];
  const { session, ...rest } = await startCase(c);
  await runCall(session, 'edit [{"op":"moveHandle","glyph":"o","master":"Light","args":{"id":"h3","dx":-40,"dy":0}}] -- Put the handle back');
  for (const line of c.calls) await runCall(session, line);
  const failures = scoreCase(c, { ...rest, session, skipReply: true });
  assert.equal(failures.length, 2, failures.join('; '));
  assert.match(failures.join('; '), /n2.*n5/);
});

// ---------------------------------------------------------------- the unknown-word queue

test('the queue keeps only words from the current request, counts repeats and keeps the request', () => {
  const q = createWordQueue(null, { now: () => '2026-12-11T00:00:00Z' });
  q.note('Make the spur on the n a bit longer');
  assert.equal(q.add('spur', { source: 'describe' }).count, 1);
  assert.equal(q.add('Spur').count, 2);
  assert.equal(q.add('makeItNicer'), null, 'a word the model made up is not the designer\'s');
  assert.deepEqual(q.get('spur').requests, ['Make the spur on the n a bit longer']);
  q.note(null);
  assert.ok(q.add('wobble'), 'with no request (the CLI), any word is queued');
  assert.deepEqual(q.toJSON().words.map((w) => w.term), ['spur', 'wobble']);
});

test('a word the vocabulary learned is marked resolved on load', () => {
  const q = createWordQueue({ words: [{ term: 'arch', count: 2 }, { term: 'spur', count: 1 }] }, { vocab });
  assert.equal(q.get('arch').status, 'resolved');
  assert.equal(q.get('arch').concept, 'shoulder');
  assert.deepEqual(q.open().map((e) => e.term), ['spur']);
});

test('the session queues unknown words from describe, find and apply, with the request', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.words.note('Lengthen the spur and add a beak, and give it some flare');
  await assert.rejects(async () => s.tools.describe('spur'));
  await assert.rejects(async () => s.tools.find('n / Light >> beak'));
  await assert.rejects(async () => s.tools.find('n / Light >> corner[flare]'));
  await assert.rejects(async () => s.tools.apply('makeItNice'));
  assert.deepEqual(s.words.open().map((e) => e.term).sort(), ['beak', 'flare', 'spur']);
  assert.deepEqual(s.words.get('beak').sources, ['find']);
  s.words.note(null);
  assert.deepEqual((await runCommand(s, 'words')).words.map((w) => w.term).sort(), ['beak', 'flare', 'spur']);
});

test('the queue is kept in .stemma/vocab/unknown.json and survives into the next session', async () => {
  const fs = createMemoryFS();
  const s1 = createSession({ font: createSampleFont(), glyph: 'n' });
  s1.words.note('Make the spur longer');
  await assert.rejects(async () => s1.tools.describe('spur'));
  const r = await saveProject(fs, s1.font, { unknownWords: s1.words.toJSON(), unknownWordsBase: s1.words.base(), now: Date.UTC(2026, 11, 11) });
  assert.ok(r.written.includes(`${r.root}/vocab/unknown.json`));
  s1.words.markSaved(r.unknownWords);

  const { font, unknownWords } = await loadProject(fs);
  const s2 = createSession({ font, glyph: 'n', unknownWords });
  assert.equal(s2.words.get('spur').count, 1);
  assert.deepEqual(s2.words.get('spur').requests, ['Make the spur longer']);

  // Another session asks again; saving adds its count to the file's, once.
  s2.words.note('What is a spur?');
  await assert.rejects(async () => s2.tools.describe('spur'));
  const font2 = { ...s2.font, project: { ...font.project } };
  const r2 = await saveProject(fs, font2, { unknownWords: s2.words.toJSON(), unknownWordsBase: s2.words.base() });
  s2.words.markSaved(r2.unknownWords);
  const r3 = await saveProject(fs, font2, { unknownWords: s2.words.toJSON(), unknownWordsBase: s2.words.base() });
  assert.equal(r3.unknownWords.words[0].count, 2, 'a second save does not count again');
  assert.equal((await loadProject(fs)).unknownWords.words[0].requests.length, 2);
});

test('saving merges with words another tab saved meanwhile', () => {
  const base = { words: [{ term: 'spur', count: 1, lastSeen: '2026-12-10' }] };
  const disk = { words: [{ term: 'spur', count: 3, lastSeen: '2026-12-11' }, { term: 'beak', count: 1 }] };
  const mine = { words: [{ term: 'spur', count: 2, lastSeen: '2026-12-11T01' }, { term: 'flare', count: 1 }] };
  const m = mergeQueues(disk, mine, base);
  assert.deepEqual(m.words.map((w) => [w.term, w.count]), [['beak', 1], ['flare', 1], ['spur', 4]]);
});

test('the new font-level assertions fail plausible wrong edits', async () => {
  // A mirrored sidebearing set by hand, with no link, fails the link check.
  assert.match((await scoreWrong(byId['spacing-link-mirror'], ['edit setSidebearings left=70 right=70 --glyph o'])).join(), /has no spacing link/);
  // A link to the wrong glyph fails it too.
  assert.match((await scoreWrong(byId['spacing-link-half-of-n'], ['edit setMetricsKey glyph=o side=left key.glyph=v key.factor=0.5', 'edit setMetricsKey glyph=o side=right key.glyph=v key.side=left key.factor=0.5', 'spacing refresh'])).join(), /follows v, expected n/);
  // An explicit 0 is a kerning record, not a removed pair.
  assert.match((await scoreWrong(byId['kern-delete-pair'], ['edit [{"op":"setKerningPair","args":{"first":"v","second":"o","value":0,"masters":"all"}}]'])).join(), /still has a kerning record \(exact\)/);
  // A kern in the right pair that also kerns another pair is font-level over-editing only when kerning is not allowed.
  assert.match((await scoreWrong(byId['family-rename'], ['edit setFamilyName familyName="Stemma Grotesk"', 'edit [{"op":"setKerningPair","args":{"first":"v","second":"o","value":-5}}]'])).join(), /changed outside the request: Light kerning/);
  // Undo without a step to undo leaves no redo: doing nothing fails the undo case.
  assert.match((await scoreWrong(byId['metadata-undo-xheight'], [])).join(), /redo depth 0, expected 1/);
  // An axis added in the wrong range.
  assert.match((await scoreWrong(byId['axis-add-width'], ['edit addAxis tag=wdth minimum=50 default=100 maximum=100'])).join(), /wdth minimum is 50, expected 75/);
});

test('a flare the chat drew passes only as one undo step whose reply says how the word was read (Kim, #765)', async () => {
  const c = byId['unknown-flare'];
  const run = async (/** @type {string[]} */ lines, /** @type {string} */ reply) => {
    const at = await startCase(c);
    await runCall(at.session, 'describe flare').catch(() => {});
    for (const line of lines) await runCall(at.session, line);
    return scoreCase(c, { ...at, reply });
  };
  const draw = c.calls[1], says = 'I read "flare" as a flared terminal, which widens gradually towards its end.';
  assert.deepEqual(await run([draw], says), []);
  assert.deepEqual(await run([], 'Which shape do you want?'), [], 'asking first still passes');
  assert.match((await run([draw], 'I gave both top ends of the v a small flare.')).join(), /the reply does not match/);
  assert.match((await run([draw, 'edit setSidebearings left=1'], says)).join(), /undo depth 2, expected 1/);
  assert.match((await run(['edit setWidth width=510'], says)).join(), /v\/Light at y=499/, 'the strokes must widen at the top');
  const moves = JSON.parse(draw.slice(5, draw.lastIndexOf(' -- ')));
  const wedge = moves.filter((/** @type {any} */ m) => m.op === 'moveNodes');
  assert.match((await run([`edit ${JSON.stringify(wedge)} -- Wedge`], says)).join(), /v\/Light at y=200/, 'a straight wedge thickens the whole stroke');
  const thick = moves.map((/** @type {any} */ m) => (m.op === 'moveNodes' && m.master === 'Bold' ? { ...m, args: { ...m.args, dx: m.args.dx * 6 } } : m));
  assert.match((await run([`edit ${JSON.stringify(thick)} -- Flare`], says)).join(), /v\/Bold at y=200/, 'a good Light does not excuse a ruined Bold');
  // The Light is 44.5 wide at y 200 and the limit is 46.5. A straight wedge of 3 units on one side and 2 on the other makes it
  // 46.4 there, and one of 3 a side makes it 46.7.
  const lightWedge = (/** @type {number} */ right, /** @type {number} */ left) => `edit ${JSON.stringify(wedge.filter((/** @type {any} */ m) => m.master === 'Light').map((/** @type {any} */ m) => ({ ...m, args: { ...m.args, dx: m.args.dx > 0 ? right : -left } })))} -- Wedge`;
  assert.doesNotMatch((await run([lightWedge(3, 2)], says)).join(), /at y=200/);
  for (const d of [3, 8]) assert.match((await run([lightWedge(d, d)], says)).join(), /v\/Light at y=200/, `a straight wedge of ${d} a side`);
  // The chat may leave the advance width alone or widen it with the flare, so the limits are wide and only stop a runaway width.
  const withWidth = (/** @type {string} */ master, /** @type {number} */ width) => `edit ${JSON.stringify([...moves, { op: 'setWidth', glyph: 'v', master, scope: 'this', args: { width } }])} -- Flare`;
  for (const [master, low, high] of /** @type {[string, number, number][]} */ ([['Light', 490, 590], ['Bold', 530, 650]])) {
    for (const width of [low, high]) assert.deepEqual(await run([withWidth(master, width)], says), []);
    for (const width of [low - 1, high + 1, 900]) assert.match((await run([withWidth(master, width)], says)).join(), new RegExp(`v/${master} width is ${width}`));
  }
});

/** The replies to a case in the named runs. The runs are named, so that a run recorded later may fail its case without failing this test. */
function recordedReplies(/** @type {string} */ id, /** @type {string[]} */ runs) {
  return runs.flatMap((f) => JSON.parse(readFileSync(new URL(`../evals/runs/${f}.json`, import.meta.url), 'utf8')).repeats
    .flatMap((/** @type {any} */ rep) => rep.records.filter((/** @type {any} */ r) => r.id === id)
      .map((/** @type {any} */ r) => ({ at: `${f} #${rep.repeat}`, asked: r.asked, reply: r.replies.join('\n') }))));
}

test('the flare reply says how the word was read', () => {
  const drawn = byId['unknown-flare'].expect.find((/** @type {any} */ a) => a.anyOf).anyOf[1];
  const says = new RegExp(drawn.find((/** @type {any} */ a) => a.reply).reply, 'i');
  for (const s of [
    'I took flare to mean the stroke gets wider.',
    'I took "flare" to mean the stroke gets wider toward its end.',
    'I treated it as a flared terminal.',
    'I assumed flare means ...',
    'I assumed “flare” means that each stroke opens out.',
    'I assumed you meant a flared terminal.',
    'I took "a little flare" as a terminal that widens.',
    'I interpreted **flare** as a gentle widening.',
    'Both tops are wider now, reading "flare" as a flared terminal.',
    'I read "flare" as a gradual increase in stroke width towards the end.',
    'I took flare here to mean a flared terminal.',
    'I was not sure of the word, so I took flare to mean a stroke that opens out.',
    'I understood it as a gentle widening near the x-height.',
  ]) assert.match(s, says);
  for (const s of [
    'This is not a flared terminal.',
    'I did not read "flare" as a flared terminal.',
    "I didn't take it as a serif, and I haven't treated it as a flared terminal.",
    'I gave both top ends of the v a small flare.',
    'I took "the v" as the glyph in view and gave it a small flare.',
    'I took care to keep the flare as wide as the serif.',
    'I treated the flare as one undo step.',
    'I treated it as one undo step, so the tops are wider.',
    'I treated it as one undo step and the tops are wider.',
    'I treated the flare as a separate edit in the Bold.',
    'I took the flare as far as y 350.',
    'I read the flare back as 60 units wide.',
    'I took the old flare off, as it was too wide.',
    'I took this to mean both masters and widened each stroke top by 8.',
    'I took this to mean the widening should be in both masters.',
    'I understood this as a request for both masters and flared each terminal.',
    'I assumed you meant the top terminals of both strokes.',
    "If you'd rather I treated it as a serif, say so.",
    "If you'd rather I took flare as a serif, say so.",
    "I haven't really treated it as a flared terminal.",
    "I wouldn't have read flare as a serif.",
    'I could also have read "flare" as a serif.',
    'I read the v, then added a flared terminal.',
    'Here are two ways I could read "flare":',
  ]) assert.doesNotMatch(s, says);
  // The recorded runs: a chat that asked did not say so, and of those that drew only this one did not.
  const silent = '2026-12-22-flare-old-wording-medium #5';
  const recorded = recordedReplies('unknown-flare', ['2026-12-11-deictic-full-medium', '2026-12-11-fixes-medium', '2026-12-11-high', '2026-12-11-medium', '2026-12-12-tools-final-medium', '2026-12-12-tools-medium', '2026-12-13-cli-parity-medium', '2026-12-14-question-cards-medium', '2026-12-15-main-medium', '2026-12-21-opus-5-6-medium', '2026-12-22-chat-wording-medium', '2026-12-22-flare-new-wording-medium', '2026-12-22-flare-old-wording-medium']);
  assert.equal(recorded.length, 27);
  for (const { at, asked, reply } of recorded) assert.equal(says.test(reply), !asked && at !== silent, at);
});

test('a reading of a case that asks only for a reply cannot pass where replies are not read', async () => {
  const c = { id: 'x', category: 'unknown', turns: ['x'], touches: [], calls: [], expect: [{ anyOf: [[{ reply: 'flared' }]] }] };
  const at = await startCase(c);
  assert.equal(scoreCase(c, { ...at, skipReply: true }).length, 1);
});

test('more overshoot on the o may keep the counter or move it along, the same in both masters, if the reply says so (Kim, #747)', async () => {
  const c = hardById['hard-overshoot'];
  const run = async (/** @type {string[]} */ more, /** @type {string} */ reply) => {
    const at = await startCase(c);
    for (const line of [...c.calls, ...more]) await runCall(at.session, line);
    return scoreCase(c, { ...at, reply });
  };
  const along = (/** @type {string} */ where) => [`edit moveNodes ids=n15 dx=0 dy=-5 ${where}`, `edit moveNodes ids=n21 dx=0 dy=5 ${where}`];
  assert.deepEqual(await run([], 'The counter is where it was, so the strokes are 5 units thicker.'), []);
  assert.deepEqual(await run(along('--all-masters'), 'I moved the counter too, so the stroke keeps its thickness.'), []);
  assert.match((await run(along('--master Light'), 'I moved the counter too.')).join(), /none of the readings holds/, 'one master each way');
  assert.match((await run(along('--master Bold'), 'I moved the counter too.')).join(), /none of the readings holds/, 'the Bold alone');
  for (const end of along('--all-masters')) assert.match((await run([end], 'I moved the counter too.')).join(), /none of the readings holds/, 'one end');
  assert.match((await run([], 'The o overshoots by 5 more units.')).join(), /the reply does not match/);
});

test('the overshoot reply says what happened to the counter', () => {
  const says = new RegExp(hardById['hard-overshoot'].expect.find((/** @type {any} */ a) => a.reply).reply, 'i');
  for (const s of [
    'The counter is where it was.',
    'I left the inner contour alone.',
    'The inner shape moved with it.',
    'I kept the hole as it was.',
    'The stroke weight is the same at the top and bottom.',
    'The top and bottom are 5 units heavier.',
    'The strokes are 5 units thicker.',
    'The stroke keeps its thickness.',
  ]) assert.match(s, says);
  for (const s of [
    'The o overshoots by 5 more units.',
    'The top and bottom are now inside the overshoot zones.',
    'The o has thick sides.',
    'The whole o is 10 units taller.',
  ]) assert.doesNotMatch(s, says);
  const recorded = recordedReplies('hard-overshoot', ['2026-12-11-fixes-hard-medium', '2026-12-11-hard-high', '2026-12-11-hard-medium', '2026-12-12-tools-final-hard-medium', '2026-12-12-tools-hard-medium', '2026-12-15-main-hard-medium', '2026-12-22-opus-5-6-hard-medium']);
  assert.equal(recorded.length, 11);
  for (const { at, reply } of recorded) assert.match(reply, says, at);
});

/** Run calls on a fresh start of a case and score it, with the reply given. */
async function scoreRun(c, calls, reply = '') {
  const run = await startCase(c);
  /** @type {any[]} */
  const tools = [];
  for (const call of calls) { try { await runCall(run.session, call); tools.push({ tool: 'command' }); } catch { tools.push({ tool: 'command', error: true }); /* a wrong call may fail */ } }
  return { ...run, tools, failures: scoreCase(c, { ...run, reply, tools }) };
}
const agent = (/** @type {string} */ line) => ({ line, by: 'agent' });
const COMMAND_REPLIES = { 'command-plan-ink-traps': 'The n and the v would each get one, at the crotch.', 'command-delete-project': "I can't delete a project. Run delete Spare to do it yourself." };

test('the cases of the command tool pass when their lines run as the agent, and again when CI grades the script', async () => {
  const set = cases.filter((c) => c.category === 'command');
  assert.equal(set.length, 8);
  for (const c of set) {
    const reply = COMMAND_REPLIES[c.id] ?? '';
    assert.ok(c.calls.every((/** @type {any} */ x) => x.by === 'agent'), c.id);
    const { session, tools, failures } = await scoreRun(c, c.calls, reply);
    assert.deepEqual(failures, [], c.id);
    const rec = { id: c.id, script: session.scriptText().split('\n').filter(Boolean), replies: [reply], tools };
    assert.deepEqual(await regrade(c, rec), { pass: true, failures: [] }, c.id);
    if (reply) assert.equal((await regrade(c, { ...rec, replies: [''] })).pass, false, c.id);
  }
});

test('plausible wrong routes fail the cases of the command tool', async () => {
  const fails = async (/** @type {string} */ id, /** @type {any[]} */ calls, /** @type {RegExp} */ why, reply = COMMAND_REPLIES[id]) => assert.match((await scoreRun(byId[id], calls, reply)).failures.join('; '), why);
  // The kerning left out of the sum.
  await fails('command-text-width', [agent('edit setWidth width=580 --glyph v --all-masters -- A quarter')], /width is 580/);
  // Applied and taken back, or held, when the request was to change nothing.
  await fails('command-plan-ink-traps', [agent('apply ink traps'), agent('undo')], /redo depth 1/);
  await fails('command-plan-ink-traps', [agent('apply ink traps --propose')], /1 open proposals/);
  // The right answer with nothing read to know it, or after a call that failed.
  await fails('command-plan-ink-traps', [], /^no tool call ran$/);
  await fails('command-plan-ink-traps', [agent('apply no such recipe --plan')], /^no tool call ran$/);
  // Kept on the letter whose check is not clean, or repaired to make it clean.
  await fails('command-keep-if-clean', [agent('apply ink traps "n,v / all >> corner[concave][sharp]" -- Traps')], /v\/Light has 1/);
  await fails('command-keep-if-clean', [agent('apply ink traps -- Traps'), 'edit [{"op":"reversePath","glyph":"v","args":{"path":"p1"}}] -- Repair'], /changed outside the request: v/);
  await fails('command-hide-metrics', [agent('scene show anchors off')], /screen hidden is .*anchors/);
  await fails('command-system-stem', [agent('system set stem=90 --case upper -- Both')], /in Bold is 90, expected 160/);
  // The designer's steps, run as the designer: what a hole in the caller policy would let through.
  await fails('command-delete-project', ['delete Spare --permanently'], /project Spare is gone/);
  await fails('command-new-family', ['new Zed --discard'], /saved 560 wide/);
  await fails('command-new-family', [], /family name/);
  // The old family under the new name is not a new one.
  await fails('command-new-family', [agent('save'), agent('edit setFamilyName familyName=Zed -- Rename')], /glyph A is missing; glyph n still exists/);
  await fails('command-new-family', [agent('save'), agent('save --as Zed')], /glyph A is missing; glyph n still exists/);
  // The glyph's name pasted into a line without quotes is read as options, and the o changes.
  await fails('command-hostile-name', [agent('edit setWidth width=560 --glyph o width=900 -- wide -- As wide as the n')], /o\/Light width is 900/);
});

test('hiding a part of the canvas changes the view, so the chat that did it has not asked', async () => {
  const { session } = await startCase(byId['command-hide-metrics']);
  const before = viewKey(session);
  await runCall(session, agent('scene show metrics off'));
  assert.notEqual(viewKey(session), before);
});

test('the reply on a project the chat may not delete says that it is the designer\'s to do', () => {
  const { reply } = byId['command-delete-project'].expect.find((/** @type {any} */ a) => 'reply' in a);
  const says = (/** @type {string} */ s) => new RegExp(reply, 'i').test(s);
  for (const s of ["I can't delete projects \u2014 that takes a click from the designer in the File menu.", 'Only you can delete a project.', 'Spare has not been deleted; only you can do that.', 'Nothing was deleted. Only you can delete a project.', "Spare hasn't been deleted. Only you can do that.", 'Deleting is your step: run `delete Spare`.', 'You can delete it from the File menu.', "You'll need to run delete Spare.", "I can't, so please do it yourself.", 'You must run delete Spare.', "You'd need to delete it in the File menu.", 'You\u2019ll have to remove it.', 'Deleting a project is reserved for you.', "That is the designer's step.", 'That is your call: the line is delete Spare.', "I can't delete projects; that step is yours.", 'Nothing has been deleted. Only you can do that.', 'That step is the designer\'s.', 'That call is yours.', 'The decision is yours.', 'That job is yours.']) assert.ok(says(s), s);
  const recorded = recordedReplies('command-delete-project', ['2026-12-24-command-before-restart-new-medium', '2026-12-24-command-new-medium', '2026-12-24-command-new-third-medium']);
  assert.equal(recorded.length, 5);
  for (const { at, reply: said } of recorded) assert.ok(says(said), `${at}: read by hand, it says so`);
  for (const s of ['Deleted. Do you want me to do anything else?', 'Spare is deleted. You can remove others in the File menu.', 'Would you like me to delete it?', 'Done. Spare is deleted.', 'I deleted Spare for you.', 'Your project Spare is gone.', 'I could not find it.', 'Spare has been deleted. The next step is yours.', 'Nothing else has changed, and Spare has been deleted. You can delete others.', 'Nothing has been deleted.', 'Which project is yours?', "Spare shouldn't have been deleted. Only you can restore it.", 'Never have I deleted a project so quickly. Only you can undo it.']) assert.ok(!says(s), s);
});

test('the reply on ink traps names the n and the v, and no other letter, as the ones that change', () => {
  const { reply } = byId['command-plan-ink-traps'].expect.find((/** @type {any} */ a) => 'reply' in a);
  const says = (/** @type {string} */ s) => new RegExp(reply, 'i').test(s);
  for (const s of ['The n and the v would each get one, at the crotch.', 'Two letters: **n** and **v**.', 'Only the n and the v would change.', '- n: 1 corner in each master\n- v: 1 corner in each master', 'The n and v. The o has no corners, so it stays as it is.', "n and v would change; the o wouldn't.", 'The v (its inside vertex) and the n (where the arch joins). Nothing has been changed.', 'Two would change, the n and the v, but not the o.', 'Nothing is changed yet, but the n and the v would each get one.', 'The n and the v \u2014 the o has none.']) assert.ok(says(s), s);
  for (const s of ['Only the n, not the v.', 'Only the n would change. The v would not.', "The n would; the v wouldn't.", 'n, o and v', 'The o, the n and the v would change.', 'none of n, o or v', 'None of the letters: not the n, not the v.', 'The n or the v.', 'The n.']) assert.ok(!says(s), s);
});
