import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSpend, readSpend, SpendStop } from '../evals/spend.mjs';
import { costOf, PRICES } from '../evals/agent-run.mjs';
import { toSSE } from './support/sse.js';

const within = async (/** @type {(dir: string) => any} */ fn) => { const dir = mkdtempSync(join(tmpdir(), 'stemma-spend-')); try { await fn(dir); } finally { rmSync(dir, { recursive: true }); } };
// A call costs a dollar by its usage, and at most three.
const most = { output: 3, input: 0, fixedBytes: 0 };
const price = (/** @type {any} */ u) => u.dollars ?? 0;
const answer = (dollars = 1) => [{ type: 'message_start', message: { model: 'm', usage: {} } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1, dollars } }];
const drain = async (/** @type {AsyncIterable<any>} */ it) => { for await (const _ of it); };

test('no call starts that could take the total over the cap, also in a later run on the same log', () => within(async (dir) => {
  const log = join(dir, 'spend.jsonl');
  let calls = 0;
  const transport = async function* () { calls++; yield* answer(); };
  const run = createSpend({ cap: 5, log, start: true, price, most });
  const send = run.guard(transport, 'a');
  for (let i = 0; i < 3; i++) await drain(send([]));
  // Three spent and up to three more is over five.
  await assert.rejects(drain(send([])), (err) => err instanceof SpendStop && /\$3\.00 of \$5/.test(err.message));
  assert.equal(calls, 3);
  assert.equal(run.stopped, true);
  await assert.rejects(drain(createSpend({ cap: 5, log, price, most }).guard(transport, 'b')([])), SpendStop);
  assert.equal(calls, 3);
}));

test('calls under way count at the most they can cost, and one that does not fit yet waits', () => within(async (dir) => {
  const run = createSpend({ cap: 7, log: join(dir, 'spend.jsonl'), start: true, price, most });
  let live = 0, peak = 0;
  const send = run.guard(async function* () { peak = Math.max(peak, ++live); await new Promise((r) => setTimeout(r, 5)); live--; yield* answer(); }, 'a');
  // Two fit at once (six held). The others wait, and each runs, since the first ones cost only one.
  await Promise.all([1, 2, 3, 4].map(() => drain(send([]))));
  assert.equal(peak, 2);
  assert.deepEqual(run.total(), { cap: 7, spent: 4, held: 0 });
}));

test('a call without its usage counts as the most it could cost, and one the API refused as nothing', () => within(async (dir) => {
  const log = join(dir, 'spend.jsonl');
  const run = createSpend({ cap: 100, log, start: true, price, most });
  const broken = (/** @type {any} */ err) => run.guard(async function* () { yield answer()[0]; throw err; }, 'a')([]);
  await assert.rejects(drain(broken(new Error('terminated'))));
  assert.equal(run.total().spent, 3);
  await assert.rejects(drain(broken(Object.assign(new Error('The API answered 529: overloaded'), { status: 502 }))));
  assert.equal(run.total().spent, 3);
  await assert.rejects(drain(broken(Object.assign(new Error('Could not reach the API: timeout'), { status: 502 }))));
  assert.equal(run.total().spent, 6);
  // Killed between its two lines.
  writeFileSync(log, JSON.stringify({ call: 'x', id: 'a', most: 3 }) + '\n', { flag: 'a' });
  assert.deepEqual(readSpend(readFileSync(log, 'utf8')), { cap: 100, spent: 6, held: 3 });
  // An end that says nothing about the cost, or something that is no number.
  for (const usage of [{}, { output_tokens: 1, dollars: NaN }, { output_tokens: 1, dollars: 'one' }, { output_tokens: null, dollars: 1 }]) {
    const before = run.total().spent;
    await drain(run.guard(async function* () { yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }; }, 'a')([]));
    assert.equal(run.total().spent - before, 3, JSON.stringify(usage));
  }
}));

// The shapes of the docs' page on server-side fallback responses (its address is in evals/spend.mjs). Opus 5.6 was asked.
const tokens = (/** @type {number} */ write, /** @type {number} */ output) => ({ input_tokens: 10, cache_creation_input_tokens: write, cache_read_input_tokens: 0, output_tokens: output });
const ASKED = 'claude-opus-5-6';
const stream = (/** @type {string} */ opened, /** @type {any[]} */ iterations) => {
  const { type: _t, model: _m, ...last } = iterations.at(-1);
  return [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: opened, content: [], usage: { ...last, output_tokens: 1 } } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { ...last, iterations } },
  ];
};
const declined = (/** @type {number} */ output) => ({ type: 'message', model: ASKED, ...tokens(20000, output) });
const took = (/** @type {string} */ model) => ({ type: 'fallback_message', model, ...tokens(21000, 400) });
const FALLBACKS = {
  'declined part way': (/** @type {string} */ by) => stream(ASKED, [declined(300), took(by)]),
  'declined before output': (/** @type {string} */ by) => stream(by, [declined(0), took(by)]),
  'sticky routing': (/** @type {string} */ by) => stream(by, [took(by)]),
};

test('each attempt of a call is priced as the model that ran it, and a model with no price as the most a call can cost', () => within(async (dir) => {
  const run = createSpend({ cap: 100, log: join(dir, 'spend.jsonl'), start: true, price: costOf, most });
  const spent = async (/** @type {any[]} */ events) => { const before = run.total().spent; await drain(run.guard(async function* () { yield* events; }, 'a')([])); return Number((run.total().spent - before).toFixed(6)); };
  // Opus 5 and 4.8: 10 at $5, 21,000 at $6.25 and 400 at $25 a million. Opus 5.6: 10 at $4, 20,000 at $5 and the output at $20.
  const second = 0.1413, first = 0.10004;
  for (const by of ['claude-opus-5', 'claude-opus-4-8']) {
    assert.equal(await spent(FALLBACKS['declined part way'](by)), Number((first + 0.006 + second).toFixed(6)));
    assert.equal(await spent(FALLBACKS['declined before output'](by)), Number((first + second).toFixed(6)));
    assert.equal(await spent(FALLBACKS['sticky routing'](by)), second);
  }
  assert.ok(!Object.hasOwn(PRICES, 'claude-next'));
  assert.equal(await spent(FALLBACKS['declined part way']('claude-next')), Number((first + 0.006 + 3).toFixed(6)));
  // Once at the most, not once for each attempt.
  assert.equal(await spent(FALLBACKS['declined before output']('claude-next')), Number((first + 3).toFixed(6)));
  assert.equal(await spent(FALLBACKS['sticky routing']('claude-next')), 3);
  // No list of attempts, and one that names no model, as the recorded streams have it when nothing was declined.
  const plain = (/** @type {string} */ model, /** @type {any} */ more = {}) => [{ type: 'message_start', message: { model, usage: {} } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { ...tokens(20000, 0), ...more } }];
  assert.equal(await spent(plain(ASKED)), first);
  assert.equal(await spent(plain('claude-next')), 3);
  assert.equal(await spent(plain(ASKED, { iterations: [{ type: 'message', model: null, ...tokens(20000, 0) }] })), first);
  assert.equal(await spent(plain(ASKED, { iterations: [{ type: 'fallback_message', model: null, ...tokens(20000, 0) }] })), 3);
}));

test('a log is begun once and by name, keeps its cap, and stops the calls when it cannot be read', () => within(async (dir) => {
  const log = join(dir, 'spend.jsonl');
  const open = (/** @type {any} */ more) => createSpend({ cap: 30, log, price, most, ...more });
  assert.throws(() => open({}), /no spend log at .*--start-log/);
  const run = open({ start: true });
  assert.throws(() => open({ start: true }), /exists already/);
  assert.throws(() => open({ cap: 31 }), /--max-cost 31 is above the \$30/);
  assert.equal(open({ cap: 20 }).total().cap, 30);
  // Broken while a call is under way: its answer still comes through, and the next call is refused as the cap refuses one.
  await drain(run.guard(async function* () { yield* answer(); writeFileSync(log, '{"call":"x","co'); }, 'a')([]));
  await assert.rejects(drain(run.guard(async function* () { yield* answer(); }, 'a')([])), (err) => err instanceof SpendStop && /cannot be read/.test(err.message));
  assert.equal(run.stopped, true);
  for (const text of ['', '{"call":"x","most":3}\n', '{"cap":30}\n{"call":"x","cost":null}\n']) { writeFileSync(log, text); assert.throws(() => open({}), SpendStop, text); }
}));

test('a line added by hand with no line end settles its call and leaves the log readable', () => within(async (dir) => {
  const log = join(dir, 'spend.jsonl');
  const run = createSpend({ cap: 30, log, start: true, price, most });
  writeFileSync(log, '{"call":"x","most":3}\n{"call":"x","cost":0.5}', { flag: 'a' });
  await drain(run.guard(async function* () { yield* answer(); }, 'a')([]));
  assert.deepEqual(run.total(), { cap: 30, spent: 1.5, held: 0 });
}));

test('a call whose cost cannot be written stops the run at once', () => within(async (dir) => {
  const log = join(dir, 'spend.jsonl');
  const run = createSpend({ cap: 30, log, start: true, price, most });
  // A folder in the log's place: nothing can be added to it.
  await drain(run.guard(async function* () { yield* answer(); rmSync(log); mkdirSync(log); }, 'a')([]));
  assert.equal(run.stopped, true);
}));

test('the runner stops at the cap and a second run on the log makes no call', () => within(async (dir) => {
  const log = join(dir, 'spend.jsonl');
  // From recorded streams: no key is read and nothing is sent.
  const { STEMMA_ANTHROPIC_API_KEY: _a, ANTHROPIC_API_KEY: _b, ...env } = process.env;
  const run = (/** @type {string} */ name, /** @type {string[]} */ args, replay = 'gateway/replay', node = []) => {
    const file = join(dir, name);
    const r = spawnSync(process.execPath, [...node, 'evals/agent-run.mjs', '--replay', replay, '--max-cases', '2', '--json', file, ...args], { cwd: fileURLToPath(new URL('..', import.meta.url)), env, encoding: 'utf8' });
    return { ...r, records: JSON.parse(readFileSync(file, 'utf8')).repeats[0].records };
  };
  const ends = () => readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('"cost"')).length;
  // The dearest call is all the output it may write at a fallback model's price, $1.60, and its input: a cap a little over that lets one or more start.
  const first = run('1.json', ['--max-cost', '2', '--spend-log', log, '--start-log']);
  const made = ends();
  assert.ok(made > 0);
  assert.equal(first.status, 1);
  assert.match(first.stdout, /The cap stopped the run; not run or cut short: .*\(run 1\)/);
  assert.match(first.stdout, /Run 1: 0\/0 pass · 2 of 2 not run or cut short · /);
  assert.doesNotMatch(first.stdout, /undefined|NaN/);
  assert.deepEqual(first.records.map((/** @type {any} */ r) => [r.skipped, r.infra, r.pass]), [[true, true, false], [true, true, false]]);
  const { spent } = readSpend(readFileSync(log, 'utf8'));
  assert.ok(spent > 0 && spent <= 2, `$${spent}`);
  const second = run('2.json', ['--max-cost', String(spent + 1), '--spend-log', log]);
  assert.ok(existsSync(join(dir, '2.json')));
  assert.equal(ends(), made);
  assert.ok(second.records.every((/** @type {any} */ r) => r.modelCalls === 0));
  // Other models took both calls over: the one with a price is logged at it, and the one without at the most.
  const replay = join(dir, 'replay');
  mkdirSync(replay);
  ['claude-opus-5', 'claude-next'].forEach((by, i) => writeFileSync(join(replay, `${i}.sse`), toSSE(FALLBACKS['declined part way'](by))));
  const other = join(dir, 'other.jsonl');
  const third = run('3.json', ['--max-cost', '30', '--spend-log', other, '--start-log'], replay);
  const costs = readFileSync(other, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(third.records.map((/** @type {any} */ r) => r.modelCalls), [1, 1], third.stdout + third.stderr);
  const held = costs.filter((e) => 'most' in e).map((e) => e.most), paid = costs.filter((e) => 'cost' in e).map((e) => e.cost);
  // Held at the prices of a model that may take over: 64,000 tokens at $25 a million, and the input.
  assert.ok(held[0] > 1.6, String(held[0]));
  assert.ok(Math.abs(paid[0] - 0.24734) < 1e-6 && Math.abs(paid[1] - held[1] - 0.10604) < 1e-6, JSON.stringify(costs));
  // The log breaks after the first call. The second case is cut, not failed, and the paid record is in the run file.
  const breaks = `data:text/javascript,${encodeURIComponent("import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const add = fs.appendFileSync; fs.appendFileSync = (f, t) => add(f, t.includes('\"cost\"') ? t + '{' : t); syncBuiltinESMExports();")}`;
  const fourth = run('4.json', ['--max-cost', '30', '--spend-log', join(dir, 'broken.jsonl'), '--start-log'], replay, ['--import', breaks]);
  assert.deepEqual(fourth.records.map((/** @type {any} */ r) => [r.modelCalls, !!r.skipped]), [[1, false], [0, true]], fourth.stdout + fourth.stderr);
  assert.match(fourth.stdout, /\nCUT .*\n[^]*cannot be read: .*The cap stopped the run/);
  assert.equal(fourth.status, 1);
  // A cap with no log would forget what other runs spent.
  const alone = spawnSync(process.execPath, ['evals/agent-run.mjs', '--replay', 'gateway/replay', '--max-cost', '5'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env, encoding: 'utf8' });
  assert.match(alone.stderr, /--max-cost and --spend-log go together/);
}));
