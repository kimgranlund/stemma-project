// The surface manifests and needs (src/surfaces/, docs/design/foundation-gaps.md, "Surface manifest").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAPABILITIES, SURFACES, needProblem, manifestProblems, missingNeeds, surfacesWith } from '../src/surfaces/index.js';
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
});

test('a need is a flag or a valued capability with the values that serve, and a wrong one says what to write', () => {
  assert.equal(needProblem('workers'), null);
  assert.equal(needProblem('storage:opfs|files'), null);
  assert.match(needProblem('workers:yes') ?? '', /workers is a flag, so the need is "workers" alone/);
  assert.match(needProblem('images') ?? '', /images has values \(all, png\), so the need names the ones that serve, as in "images:all"/);
  assert.match(needProblem('images:jpeg') ?? '', /images has no value jpeg; its values are all, png/);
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
  // The model's tool list carries no needs, so what the model sees is unchanged.
  assert.ok(tools.definitions().every((d) => !('needs' in d)));
});
