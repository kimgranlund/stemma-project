import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadAgentCases, checkCases, runReference, scoreCase, summarize, costOf, startCase, PRICES } from '../evals/agent-run.mjs';
import { runCall } from '../evals/run.mjs';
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
  assert.deepEqual(await run([draw], 'I took "flare" to mean the stroke gets wider toward its end.'), []);
  assert.match((await run([draw], 'This is not a flared terminal.')).join(), /the reply does not match/);
  const moves = JSON.parse(draw.slice(5, draw.lastIndexOf(' -- ')));
  const wedge = moves.filter((/** @type {any} */ m) => m.op === 'moveNodes');
  assert.match((await run([`edit ${JSON.stringify(wedge)} -- Wedge`], says)).join(), /v\/Light at y=200/, 'a straight wedge thickens the whole stroke');
  const thick = moves.map((/** @type {any} */ m) => (m.op === 'moveNodes' && m.master === 'Bold' ? { ...m, args: { ...m.args, dx: m.args.dx * 6 } } : m));
  assert.match((await run([`edit ${JSON.stringify(thick)} -- Flare`], says)).join(), /v\/Bold at y=200/, 'a good Light does not excuse a ruined Bold');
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
  assert.match((await run([], 'The o overshoots by 5 more units.')).join(), /the reply does not match/);
});
