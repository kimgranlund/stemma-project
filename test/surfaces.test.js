// The surface manifests and needs (src/surfaces/, docs/design/foundation-gaps.md, "Surface manifest").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPABILITIES, SURFACES, needProblem, manifestProblems, vocabularyProblems, missingNeeds, surfacesWith, activeSurface, useSurface, refusal } from '../src/surfaces/index.js';
import { readFileSync } from 'node:fs';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createRegistry, OperationError, SurfaceRefusal } from '../src/core/registry.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { forAllMasters, runStepsOnFont } from '../src/core/compose.js';
import { runCommand, commandRefusal, toolOfCommand } from '../src/agent/cli.js';
import { COMMANDS } from '../src/tools/commands.js';

test('every surface the design names has a manifest that says something valid about every capability', () => {
  assert.deepEqual(Object.keys(SURFACES).sort(), ['claude-code', 'mcp', 'node', 'web', 'webmcp']);
  assert.deepEqual(Object.keys(CAPABILITIES), ['storage', 'render', 'images', 'workers', 'export', 'gateway']);
  for (const s of Object.values(SURFACES)) assert.deepEqual(manifestProblems(s), [], s.name);
  // Headless surfaces read PNG only and draw nothing; the page reads every format.
  assert.equal(SURFACES.node.capabilities.images, 'png');
  assert.equal(SURFACES.web.capabilities.render, 'svg');
  assert.deepEqual(vocabularyProblems(JSON.parse(readFileSync(new URL('../src/surfaces/capabilities.json', import.meta.url), 'utf8')).capabilities), []);
  // Frozen all the way down: no caller changes what a surface has for the others.
  assert.throws(() => { 'use strict'; /** @type {any} */ (SURFACES.node.capabilities).images = 'all'; }, TypeError);
  assert.equal(SURFACES.node.capabilities.images, 'png');
});

test('a broken manifest is told what each capability needs, one problem per capability', () => {
  const problems = manifestProblems({ name: 'tv', capabilities: { storage: 'tape', render: 'svg', images: ['all'], workers: 'yes', export: true, smell: true } });
  assert.deepEqual(problems.map((p) => p.capability), [null, 'storage', 'images', 'workers', 'gateway', 'smell']);
  assert.match(problems[0].problem, /tv: give it a "description"/);
  assert.match(problems[1].problem, /tv: storage is "tape"; give it one of opfs, files, memory/);
  assert.match(problems[3].problem, /workers is "yes"; give it true or false/);
  assert.match(problems[4].problem, /says nothing about gateway; give it true or false/);
  assert.match(problems[5].problem, /smell is not a capability/);
  for (const capabilities of [undefined, [], 'all']) assert.match(manifestProblems({ name: 'x', description: 'X', capabilities }).at(-1)?.problem ?? '', /give it a "capabilities" object with a value for each of storage, render/);
  assert.match(manifestProblems({ description: 'X', capabilities: {} })[0].problem, /\(a manifest with no name\): give it a "name"/);
  assert.deepEqual(vocabularyProblems({ a: { flag: true }, b: { values: ['x', 'y'] }, c: { flag: true, values: ['x'] }, d: {}, e: { values: ['x|y'] } }), [
    'capability c: give it "flag": true, or "values" (names with no : or |), not both',
    'capability d: give it "flag": true, or "values" (names with no : or |), not both',
    'capability e: give it "flag": true, or "values" (names with no : or |), not both',
  ]);
});

test('a need is a flag or a valued capability with the values that serve, and a wrong one says what to write', () => {
  assert.equal(needProblem('workers'), null);
  assert.equal(needProblem('storage:opfs|files'), null);
  assert.match(needProblem('workers:yes') ?? '', /workers is a flag, so the need is "workers" alone/);
  assert.match(needProblem('images') ?? '', /images has values \(all, png\), so the need names the ones that serve, as in "images:all"/);
  assert.match(needProblem('images:jpeg') ?? '', /images has no value "jpeg" in "images:jpeg"; its values are all, png, joined by \| for more than one, as in "images:all\|png"/);
  // The name runs to the first colon: a second colon is a typo for |, never half read.
  assert.match(needProblem('images:all:png') ?? '', /no value "all:png"/);
  assert.match(needProblem('images:all|') ?? '', /no value ""/);
  assert.match(needProblem('images:') ?? '', /so the need names the ones that serve/);
  assert.throws(() => missingNeeds('node', ['images:png:all']), /no value "png:all"/);
  assert.match(needProblem('pixels') ?? '', /"pixels" is not a capability; the capabilities are storage, render/);
  assert.match(needProblem('toString') ?? '', /not a capability/, 'an inherited key is not a capability');
  assert.match(needProblem(3) ?? '', /a need is a capability name/);
});

test('missingNeeds lists what a surface lacks, and surfacesWith says where a need is met', () => {
  assert.deepEqual(missingNeeds('node', ['export', 'images:all', 'render:svg', 'workers']), ['images:all', 'render:svg', 'workers']);
  assert.deepEqual(missingNeeds('web', ['export', 'images:all', 'render:svg', 'workers']), []);
  assert.deepEqual(missingNeeds('mcp', ['storage:opfs|files']), []);
  assert.deepEqual(missingNeeds('node', ['storage:opfs|files']), ['storage:opfs|files']);
  assert.deepEqual(surfacesWith('images:all'), ['web', 'webmcp']);
  assert.deepEqual(surfacesWith('gateway'), ['web']);
  assert.throws(() => missingNeeds('moon', []), /"moon" is not a surface; the surfaces are claude-code, mcp, node, web, webmcp/);
  assert.throws(() => missingNeeds('node', ['pixels']), /not a capability/);
  assert.throws(() => missingNeeds('node', /** @type {any} */ ('workers')), /takes a list of needs, as \["images:all"\]/);
});

test('an op and a model tool declare needs beside their effects; none is declared today, and the op\'s show in describe', () => {
  for (const { name } of registry.list()) assert.deepEqual(registry.get(name).needs, [], name);
  const tools = createModelTools(registry);
  for (const name of tools.names()) assert.deepEqual(tools.needs(name), [], name);
  const r = createRegistry();
  r.define({ name: 'readPicture', run: () => ({ ok: true }), needs: ['images:all'] });
  r.define({ name: 'plainOp', run: () => ({ ok: true }) });
  assert.deepEqual(r.describe('readPicture').needs, ['images:all']);
  assert.equal('needs' in r.describe('plainOp'), false, 'an op with no needs describes as before');
  assert.throws(() => r.define({ name: 'stringNeeds', run: () => ({ ok: true }), needs: /** @type {any} */ ('workers') }), /needs is a list of surface capabilities, as \["images:all"\], not "workers"/);
  // The model's tool list is built from named fields only, so a need never reaches what the model sees.
  for (const d of tools.definitions()) assert.deepEqual(Object.keys(d), ['name', 'description', 'input_schema', 'eager_input_streaming'], d.name);
});

test('the tests run on the node surface, and only an entry point names another', () => {
  assert.equal(activeSurface().name, 'node');
  assert.throws(() => useSurface('moon'), /"moon" is not a surface; the surfaces are claude-code, mcp, node, web, webmcp/);
  assert.equal(activeSurface().name, 'node', 'a refused name leaves the surface as it was');
  const was = useSurface('web');
  try { assert.equal(was, 'node'); assert.equal(activeSurface().name, 'web'); } finally { useSurface(was); }
  assert.equal(refusal([]), null);
  assert.equal(refusal(['export']), null);
  // Where it runs means every need met, not only the ones this surface lacks: no surface has both a
  // gateway and files.
  const back = useSurface('web');
  try {
    assert.equal(refusal(['gateway', 'storage:files'])?.problem, 'needs storage:files, which the web surface does not have (its storage is opfs); no surface has that yet. describe("surface") says what this one has.');
    assert.match(refusal(['export', 'storage:files'])?.problem ?? '', /; it runs on claude-code, mcp\./);
  } finally { useSurface(back); }
});

test('an op the surface cannot serve is refused before it runs, saying what is missing and where it runs', () => {
  let ran = 0;
  const r = createRegistry({ gate: (_op, needs) => refusal(needs) });
  r.define({ name: 'readPicture', args: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] }, run: () => { ran += 1; return { ok: true }; }, needs: ['images:all', 'export'] });
  const layer = { paths: [], components: [], anchors: [], width: 500 };
  assert.throws(() => r.apply(layer, { op: 'readPicture', args: { n: 1 } }), SurfaceRefusal);
  /** @type {any} */
  let caught;
  try { r.apply(layer, { op: 'readPicture', args: {} }); } catch (e) { caught = e; }
  // Refused whole: the surface is asked before the arguments, and the op never ran.
  assert.ok(caught instanceof SurfaceRefusal && caught instanceof OperationError);
  assert.deepEqual(caught.missing, ['images:all']);
  assert.equal(caught.message, 'readPicture: needs images:all, which the node surface does not have (its images is png); it runs on web, webmcp. describe("surface") says what this one has.');
  assert.equal(ran, 0);
  const was = useSurface('web');
  try { assert.equal(r.apply(layer, { op: 'readPicture', args: { n: 1 } }).info.ok, true); } finally { useSurface(was); }
  assert.equal(ran, 1);
  // A font op is asked the same way, before its arguments.
  r.define({ name: 'fontPicture', scope: 'font', run: () => { ran += 1; return {}; }, needs: ['render:svg'] });
  assert.throws(() => r.apply(/** @type {any} */ ({ glyphs: {} }), { op: 'fontPicture', args: { bogus: 1 } }), (e) => e instanceof SurfaceRefusal && /fontPicture: needs render:svg/.test(e.message));
  assert.throws(() => r.admit('fontPicture'), SurfaceRefusal);
  assert.throws(() => r.admit('noSuchOp'), /unknown operation/);
  assert.equal(ran, 1);
  assert.doesNotThrow(() => createRegistry().define({ name: 'ungated', run: () => ({}), needs: ['workers'] })(/** @type {any} */ ({ paths: [] })), 'a registry with no gate refuses nothing');
});

test('every op\'s example on the node surface either runs or is refused up front, never failing midway', () => {
  const font = createSampleFont();
  const glyph = font.glyphs.n;
  const master = font.masters[0].id;
  const tally = { ran: 0, refused: 0 };
  for (const name of registry.names()) {
    const d = registry.get(name);
    const step = { op: name, args: structuredClone(d.example ?? {}) };
    try {
      if (d.scope === 'font') registry.apply(font, step, { font });
      else registry.apply(glyph.layers[master], step, { font, glyph, master });
      tally.ran += 1;
    } catch (e) {
      // A refusal is an OperationError: the op named, what is wrong, nothing changed. Anything else
      // (a TypeError, a missing platform API) is an op failing midway on this surface.
      assert.ok(e instanceof OperationError, `${name}: ${e instanceof Error ? `${e.name}: ${e.message}` : String(e)}`);
      if (missingNeeds('node', d.needs).length) assert.ok(e instanceof SurfaceRefusal, `${name} needs what node lacks, so the surface refuses it`);
      tally.refused += 1;
    }
  }
  assert.equal(tally.ran + tally.refused, registry.names().length);
  assert.ok(tally.ran > 30, `most examples run on the sample font (${tally.ran} ran)`);
});

test('a tool the surface cannot serve is refused before it runs, and nothing is recorded', async () => {
  const s = createSession({ font: createSampleFont() });
  const tools = createModelTools(registry, { needs: { metrics: ['workers'] } });
  assert.equal(tools.checkInput('metrics', {}), 'metrics: needs workers, which the node surface does not have (no workers); it runs on web, webmcp. describe("surface") says what this one has.');
  // The surface comes before the input: a refused tool is not asked to fix its arguments.
  assert.match(tools.checkInput('metrics', /** @type {any} */ ('x')) ?? '', /needs workers/);
  // A malformed need answers as a tool error; dispatch never throws.
  const broken = createModelTools(registry, { needs: { metrics: ['pixels'] } });
  assert.match((await broken.dispatch(s, 'metrics', {})).content, /"pixels" is not a capability/);
  // The command line asks the same: a line spelled as a tool needs what the tool needs.
  assert.equal(commandRefusal('metrics', tools)?.message, 'metrics: needs workers, which the node surface does not have (no workers); it runs on web, webmcp. describe("surface") says what this one has.');
  assert.ok(commandRefusal('metrics', tools) instanceof SurfaceRefusal);
  assert.equal(commandRefusal('metrics'), null);
  assert.equal(commandRefusal('gesture', tools), null, 'a command that is no tool has no needs');
  // Every tool is reached by its own spelling on the command line, including the lines cliLine writes
  // for it, so a replay of a gated call is gated too.
  const names = tools.names();
  const reached = new Set(COMMANDS.map((c) => toolOfCommand(c, names)).filter(Boolean));
  assert.deepEqual(names.filter((n) => !reached.has(n)), [], 'every tool has a command that spells it');
  for (const [cmd, tool] of [['status', 'context'], ['help', 'describe'], ['man', 'describe'], ['accept', 'commit'], ['commit', 'commit'], ['reject', 'commit'], ['undo', 'history'], ['redo', 'history'], ['save', 'project'], ['export', 'project'], ['restore', 'project'], ['writeskill', 'writeSkill'], ['skills', 'skill'], ['find', 'find']]) {
    assert.equal(toolOfCommand(cmd, names), tool, cmd);
  }
  const all = createModelTools(registry, { needs: Object.fromEntries(names.map((n) => [n, ['workers']])) });
  for (const c of COMMANDS) if (toolOfCommand(c, names)) assert.ok(commandRefusal(c, all), `${c} is refused when its tool needs workers`);
  const out = await tools.dispatch(s, 'metrics', {});
  assert.equal(out.isError, true);
  assert.equal(out.cli, null);
  assert.throws(() => tools.act(s, 'metrics', {}), /metrics: needs workers/);
  assert.equal(s.scriptText(), '', 'a refused call writes no line, not even a failed one');
  const was = useSurface('web');
  try { assert.equal(tools.checkInput('metrics', {}), null); } finally { useSurface(was); }
  assert.equal(createModelTools(registry).checkInput('metrics', {}), null, 'the stand-in is only for this table');
});

test('describe("surface") gives the agent the manifest of the surface it runs on', () => {
  const s = createSession({ font: createSampleFont() });
  const page = s.tools.describe('surface');
  assert.equal(page.surface, 'node');
  assert.deepEqual(page.capabilities, SURFACES.node.capabilities);
  assert.deepEqual(page.others, ['claude-code', 'mcp', 'web', 'webmcp']);
  assert.match(page.refuses, /refused before it starts/);
  assert.match(s.tools.describe().more, /describe\("surface"\)/);
  const was = useSurface('web');
  try { assert.equal(s.tools.describe('surfaces').surface, 'web'); } finally { useSurface(was); }
});

// Last, because it adds ops to the shared registry for the rest of this file.
test('the shared kernel asks the surface before an op with needs runs, on every path, and refuses it whole', async () => {
  let resolved = 0;
  registry.define({ name: 'surfaceProbe', masters: 'all', effects: { structural: true }, run: () => ({ ok: true }), resolveArgs: (_l, a) => { resolved += 1; return a; }, needs: ['render:svg'] });
  registry.define({ name: 'surfaceFontProbe', scope: 'font', run: () => ({}), needs: ['render:svg'] });
  const message = /surfaceProbe: needs render:svg, which the node surface does not have \(its render is none\); it runs on web, webmcp/;
  assert.throws(() => registry.apply({ paths: [], components: [], anchors: [], width: 0 }, { op: 'surfaceProbe', args: {} }), message);
  const font = createSampleFont();
  // Every master: refused before resolveArgs, and as the refusal itself, never "(in master …)" or a skipped master.
  for (const strict of [false, true]) {
    assert.throws(() => forAllMasters(registry, 'surfaceProbe')(font.glyphs.n, {}, { strict }), (e) => e instanceof SurfaceRefusal && message.test(e.message) && !/in master/.test(e.message));
  }
  assert.equal(resolved, 0);
  assert.throws(() => runStepsOnFont(registry, font, font.masters[0].id, [{ op: 'surfaceFontProbe', args: {} }]), (e) => e instanceof SurfaceRefusal);
  // A typed line reaches the same refusal and writes nothing in the script.
  const s = createSession({ font: createSampleFont() });
  await assert.rejects(runCommand(s, 'edit surfaceProbe'), message);
  assert.equal(s.scriptText(), '');
});
