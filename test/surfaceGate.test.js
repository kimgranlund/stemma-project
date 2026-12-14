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

// Commands whose tool work goes through a helper or the file service rather than t.X(: the tool they spell.
const THROUGH_A_HELPER = { sample: ['sample'], derive: ['derive'] };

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

test('the file service asks for the tool whose work each method does, so a pane is refused too', () => {
  const s = createSession({ font: createSampleFont(), toolNeeds: { sample: ['workers'], project: ['storage:opfs|files'], derive: ['render:svg'] } });
  const files = createFileService({ store: /** @type {any} */ ({}), session: s });
  const methods = Object.entries(Object.getOwnPropertyDescriptors(files)).filter(([, d]) => typeof d.value === 'function').map(([k]) => k);
  assert.deepEqual(methods.filter((m) => !Object.hasOwn(TOOL_OF_METHOD, m) && !UNGATED_METHODS.includes(/** @type {any} */ (m))), [], 'every method is gated or listed as doing no tool\'s work');
  assert.deepEqual(Object.keys(TOOL_OF_METHOD).filter((m) => !methods.includes(m)), [], 'every gated method exists');
  assert.throws(() => files.sample({ action: 'list' }), (e) => e instanceof SurfaceRefusal && /sample: needs workers/.test(e.message));
  assert.throws(() => files.compare({ sample: 'EVE' }), /sample: needs workers/);
  assert.throws(() => files.derive({ action: 'list' }), /derive: needs render:svg/);
  assert.throws(() => files.openFiles([]), /project: needs storage/);
  assert.throws(() => files.save(), /project: needs storage/);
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
