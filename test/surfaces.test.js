// The surface manifests and needs (src/surfaces/, docs/design/foundation-gaps.md, "Surface manifest").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPABILITIES, SURFACES, needProblem, manifestProblems, vocabularyProblems, missingNeeds, surfacesWith } from '../src/surfaces/index.js';
import { readFileSync } from 'node:fs';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createRegistry } from '../src/core/registry.js';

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
