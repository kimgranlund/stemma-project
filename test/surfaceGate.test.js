// The tool surface gate reaches every path (issue #307, docs/design/foundation-gaps.md, "Surface
// manifest"): each command declares the tools it runs, a pipeline asks about all its stages first,
// the file service asks for the tool whose work it does, and a tool another tool calls declares no need.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { SurfaceRefusal } from '../src/core/registry.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, COMMAND_TABLE } from '../src/agent/cli.js';
import { COMMAND_SPECS, commandSpec } from '../src/agent/commandSpecs.js';
import { createFileService, TOOL_OF_METHOD, UNGATED_METHODS } from '../src/store/files.js';
import { createChat } from '../src/agent/chat.js';
import { turnEvents } from './support/sse.js';

const TOOLS = createModelTools(registry);
const NAMES = TOOLS.names();
/** Every session tool: the model's tools and the person's own (render, answer). */
const SESSION_TOOLS = Object.keys(createSession({ font: createSampleFont() }).tools);

/** The tools a command's code calls: t.X( or tools.X(, following COMMAND_TABLE.Y( to the command it hands on to. @param {string} cmd @returns {Set<string>} */
function scanned(cmd, seen = new Set()) {
  if (seen.has(cmd)) return new Set();
  seen.add(cmd);
  const src = COMMAND_TABLE[/** @type {keyof typeof COMMAND_TABLE} */ (cmd)].toString();
  const out = new Set([...src.matchAll(/\b(?:t|tools)\.(\w+)\(/g)].map((m) => m[1]).filter((n) => SESSION_TOOLS.includes(n)));
  for (const [, to] of src.matchAll(/COMMAND_TABLE\.(\w+)\(/g)) for (const n of scanned(to, seen)) out.add(n);
  return out;
}

// Commands whose tool work goes through a helper, the file service or a line they run rather than t.X(:
// the tools that work uses. explain plans and proposes on a scratch session (src/agent/explain.js).
const THROUGH_A_HELPER = { sample: ['sample'], derive: ['derive'], project: ['project'], explain: ['render', 'find', 'edit', 'apply', 'commit'] };

test('each command declares the tools its code runs, and every tool has a command', () => {
  const reached = new Set();
  for (const cmd of Object.keys(COMMAND_TABLE)) {
    const declared = new Set(commandSpec(cmd).tools ?? []);
    const found = scanned(cmd);
    for (const n of /** @type {Record<string, string[]>} */ (THROUGH_A_HELPER)[cmd] ?? []) found.add(n);
    assert.deepEqual([...declared].sort(), [...found].sort(), `${cmd}: declare tools: [${[...found].join(', ')}] in src/agent/commandSpecs.js`);
    for (const n of declared) reached.add(n);
  }
  assert.deepEqual(NAMES.filter((n) => !reached.has(n)), [], 'every model tool is run by some command');
  // An alias shares its command's declaration.
  for (const [cmd, spec] of Object.entries(COMMAND_SPECS)) if (spec.alias) assert.equal(spec.tools, undefined, `${cmd} is an alias; declare tools on ${spec.alias}`);
});

test('a tool that another tool calls, or a pipeline uses to take its edit back, declares no need', () => {
  // A refusal in the middle of another tool would leave that tool's work half done, so the gate's
  // promise (refused whole) needs these to be callable everywhere.
  const dir = new URL('../src/agent/', import.meta.url);
  const called = new Set(['commit', 'history']); // the pipeline's reject and undo
  for (const f of readdirSync(dir).filter((x) => x.endsWith('Tools.js'))) {
    for (const [, n] of readFileSync(new URL(f, dir), 'utf8').matchAll(/\btools\.(\w+)\(/g)) if (NAMES.includes(n)) called.add(n);
  }
  assert.ok(called.has('commit') && called.has('edit'), `found the tools other tools call: ${[...called].join(', ')}`);
  for (const n of called) assert.deepEqual(TOOLS.needs(n), [], `${n} is called by another tool; it cannot declare a need`);
});

test('a tool that declares a need is an async function, so its refusal always arrives as a rejection', () => {
  // The session's gate rejects for an async tool and throws for a synchronous one; a promise-returning
  // tool that is not declared async (measure, metrics, check, draw) would throw where callers expect a rejection.
  const dir = new URL('../src/agent/', import.meta.url);
  const src = readdirSync(dir).filter((x) => x.endsWith('Tools.js')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
  for (const n of NAMES) if (TOOLS.needs(n).length) assert.match(src, new RegExp(`\\basync ${n}\\(`), `${n} declares a need; declare it async`);
  assert.match(src, /\basync sample\(/, 'the scan finds async tools');
  // Negative control: measure returns a value without being declared async, and the scan must tell it apart.
  assert.match(src, /\bmeasure\(/);
  assert.doesNotMatch(src, /\basync measure\(/, 'the scan flags a tool that is not declared async');
});

const light = (/** @type {any} */ s) => s.font.masters[0].id;
const node = (/** @type {any} */ s) => s.font.glyphs.n.layers[light(s)].paths[0].points.find((/** @type {any} */ p) => p.kind === 'node');

test('a pipeline the surface cannot serve is refused before any stage runs', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n', toolNeeds: { check: ['workers'] } });
  const before = JSON.stringify(s.font);
  const a = node(s);
  await assert.rejects(runCommand(s, `edit moveNodes ids=${a.id} dx=10 dy=0 | check -- Nudge`), (e) => e instanceof SurfaceRefusal && /^check: needs workers/.test(e.message));
  assert.equal(JSON.stringify(s.font), before, 'the edit stage never ran');
  assert.equal(s.state.proposals.size, 0);
  assert.equal(s.scriptText(), '');
  // No handle was spent: the next proposal is $p1, as it is when the script replays.
  const p = await runCommand(s, `edit moveNodes ids=${a.id} dx=1 dy=0 --propose`);
  assert.match(JSON.stringify(p), /\$p1/);
});

test('an explain stage, which runs tools on a scratch session, is asked about before the edit stage runs', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n', toolNeeds: { apply: ['workers'] } });
  const a = node(s);
  await runCommand(s, "find 'n / all >> corner[concave][sharp]'");
  const script = s.scriptText();
  await assert.rejects(runCommand(s, `edit moveNodes ids=${a.id} dx=10 dy=0 --propose | explain inkTrap --depth 20 --on n $c1 -- x`), (e) => e instanceof SurfaceRefusal && /apply: needs workers/.test(e.message));
  assert.equal(s.state.proposals.size, 0);
  assert.equal(s.scriptText(), script);
  const p = await runCommand(s, `edit moveNodes ids=${a.id} dx=1 dy=0 --propose`);
  assert.match(JSON.stringify(p), /\$p1/, 'no handle was spent');
});

test('the file service asks for the tool whose work each method does, so a pane is refused too', async () => {
  const s = createSession({ font: createSampleFont(), toolNeeds: { sample: ['workers'], project: ['storage:opfs|files'], derive: ['render:svg'] } });
  const files = createFileService({ store: /** @type {any} */ ({}), session: s });
  const methods = Object.entries(Object.getOwnPropertyDescriptors(files)).filter(([, d]) => typeof d.value === 'function').map(([k]) => k);
  assert.deepEqual(methods.filter((m) => !Object.hasOwn(TOOL_OF_METHOD, m) && !UNGATED_METHODS.includes(/** @type {any} */ (m))), [], 'every method is gated or listed as doing no tool\'s work');
  assert.deepEqual(Object.keys(TOOL_OF_METHOD).filter((m) => !methods.includes(m)), [], 'every gated method exists');
  assert.throws(() => files.sample({ action: 'list' }), (e) => e instanceof SurfaceRefusal && /sample: needs workers/.test(e.message));
  await assert.rejects(files.compare({ sample: 'EVE' }), /sample: needs workers/);
  assert.throws(() => files.derive({ action: 'list' }), /derive: needs render:svg/);
  // An asynchronous method rejects, so files.save().catch(show) sees the refusal.
  await assert.rejects(files.openFiles(/** @type {any} */ ({ files: [] })), /project: needs storage/);
  await assert.rejects(files.save(), (e) => e instanceof SurfaceRefusal && /project: needs storage/.test(e.message));
  assert.doesNotThrow(() => files.dirty());
  assert.equal(s.scriptText(), '');
});

test('the sample line and scene trace reach the sample tool\'s refusal; other scene lines do not ask', async () => {
  const s = createSession({ font: createSampleFont(), toolNeeds: { sample: ['workers'] } });
  createFileService({ store: /** @type {any} */ ({}), session: s });
  await assert.rejects(runCommand(s, 'sample list'), /sample: needs workers/);
  await assert.rejects(runCommand(s, 'scene trace "nov"'), /sample: needs workers/);
  await assert.rejects(runCommand(s, 'scene trace'), /sample: needs workers/);
  assert.equal(s.scriptText(), '');
  await runCommand(s, 'scene proof');
  assert.equal(s.state.scene, 'proof');
  // gap <n> asks for kerning before it moves the picked gap.
  const k = createSession({ font: createSampleFont(), toolNeeds: { kerning: ['workers'] } });
  await runCommand(k, 'scene proof non');
  const gapBefore = k.canvas.proofGap(), scriptBefore = k.scriptText();
  await assert.rejects(runCommand(k, 'gap 0'), /kerning: needs workers/);
  assert.deepEqual(k.canvas.proofGap(), gapBefore);
  assert.equal(k.scriptText(), scriptBefore);
  // Without the stand-in, scene trace answers through the tool as it did directly.
  const plain = createSession({ font: createSampleFont() });
  const r = await runCommand(plain, 'scene trace "nov"');
  assert.ok(r && typeof r === 'object', 'a trace');
});

test('the agent\'s refused call is marked as the surface\'s, so the chat counts it apart from a malformed call', async () => {
  const s = createSession({ font: createSampleFont() });
  const tools = createModelTools(registry, { needs: { metrics: ['workers'] } });
  const out = await tools.dispatch(s, 'metrics', {});
  assert.equal(out.surface, true);
  const bad = await tools.dispatch(s, 'metrics', /** @type {any} */ ({ glyph: 3 }));
  assert.equal(bad.surface, true, 'refused whatever the input');
  const malformed = await createModelTools(registry).dispatch(s, 'metrics', /** @type {any} */ ({ glyph: 3 }));
  assert.equal(malformed.isError, true);
  assert.equal(malformed.surface, undefined);
});

test('the chat stops a model that keeps asking for what the surface lacks, and a surface refusal does not hide a skill refusal', async () => {
  const call = (/** @type {string} */ id, /** @type {string} */ name, /** @type {any} */ input) => turnEvents([{ type: 'tool_use', id, name, input }], { stopReason: 'tool_use' });
  const run = async (/** @type {any[]} */ turns) => {
    const events = /** @type {any[]} */ ([]);
    const transport = async function* () { const t = turns.shift(); if (!t) throw new Error('no more turns'); yield* t; };
    const chat = createChat({ session: createSession({ font: createSampleFont(), glyph: 'n' }), transport, tools: createModelTools(registry, { needs: { metrics: ['workers'], inspect: ['workers'] } }), onEvent: (e) => events.push(e) });
    return { ok: await chat.send('metrics please'), events };
  };
  const m = (/** @type {string} */ id) => call(id, 'metrics', {});
  const surface = await run([m('a'), m('b'), m('c'), m('d'), turnEvents([{ type: 'text', text: 'Done.' }])]);
  assert.equal(surface.ok, false);
  assert.match(surface.events.at(-1).message, /asked 4 times in a row for tools this surface cannot run/);
  // A skill refusal in a round that also has a surface refusal still counts toward the skill's limit.
  // inspect is one the skill allows, so its refusal is the surface's; edit is the skill's.
  const both = (/** @type {string} */ id) => turnEvents([
    { type: 'tool_use', id: `${id}1`, name: 'inspect', input: {} },
    { type: 'tool_use', id: `${id}2`, name: 'edit', input: { steps: [{ op: 'deleteNodes', args: { ids: ['n7'] } }], why: 'x' } },
  ], { stopReason: 'tool_use' });
  const mixed = await run([call('s', 'skill', { name: 'outline-review' }), both('a'), both('b'), both('c'), both('d'), turnEvents([{ type: 'text', text: 'Done.' }])]);
  assert.equal(mixed.ok, false);
  assert.match(mixed.events.at(-1).message, /times in a row for tools the skill outline-review does not allow/);
});

// Last, because it adds an op to the shared registry for the rest of this file.
test('an op the surface refuses inside the agent\'s edit is marked as the surface\'s and writes no line', async () => {
  registry.define({ name: 'gateProbe', run: () => ({}), needs: ['render:svg'] });
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const out = await createModelTools(registry).dispatch(s, 'edit', { steps: [{ op: 'gateProbe', args: {} }], why: 'probe' });
  assert.equal(out.isError, true);
  assert.match(String(out.content), /gateProbe: needs render:svg/);
  assert.equal(out.surface, true);
  assert.equal(out.cli, null);
  assert.equal(s.scriptText(), '');
});
