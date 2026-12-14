// The saved script's header (src/agent/scriptFile.js) and the op set's version it carries
// (registry.version and opVersions in src/core/registry.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/core/registry.js';
import { registry } from '../src/kernel/index.js';
import { scriptHeader, readScriptHeader, opsDrift, SCRIPT_FORMAT } from '../src/agent/scriptFile.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';

/** A registry with two ops, defined in the order given; nudge's dx schema can be swapped. */
function tiny(order = ['nudge', 'make'], dx = { type: 'number' }) {
  const r = createRegistry();
  const defs = {
    nudge: { name: 'nudgeThings', args: { type: 'object', properties: { dx } }, aliases: ['shoveThings'], run: () => {} },
    make: { name: 'makeThing', scope: /** @type {'font'} */ ('font'), args: { type: 'object', properties: { glyph: { type: 'string' } } }, run: () => {} },
  };
  for (const k of order) r.define(/** @type {any} */ (defs[k]));
  return r;
}

test('the op set\'s version is the same whatever order ops are defined in, and changes with an argument schema', () => {
  assert.equal(tiny(['nudge', 'make']).version(), tiny(['make', 'nudge']).version());
  assert.notEqual(tiny().version(), tiny(undefined, { type: 'integer' }).version());
  assert.match(registry.version(), /^[0-9a-f]{8}$/);
  // An old name counts as its op; an unknown name is left out.
  assert.deepEqual(Object.keys(tiny().opVersions(['shoveThings', 'nope'])), ['nudgeThings']);
  assert.equal(Object.keys(registry.opVersions()).length, registry.names().length);
});

test('a header reads back as written, and a script with one still replays', async () => {
  const text = scriptHeader({ registry, used: ['moveNodes', 'createGlyph'], project: '01JFPROJECT', from: 'sha256:abc' });
  const lines = text.split('\n');
  assert.equal(lines[0], `# stemma-script ${SCRIPT_FORMAT}`);
  assert.match(lines[1], new RegExp(`^# ops ${registry.version()} createGlyph=[0-9a-f]{8} moveNodes=[0-9a-f]{8}$`));
  const h = readScriptHeader(`${text}\nglyph n\nedit createGlyph glyph=K`);
  assert.deepEqual(h, { format: SCRIPT_FORMAT, ops: { version: registry.version(), used: registry.opVersions(['createGlyph', 'moveNodes']) }, font: '01JFPROJECT', from: 'sha256:abc' });
  // Header lines are comments: a script that starts with them replays.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const line of `${text}\nedit createGlyph glyph=K`.split('\n')) await runCommand(s, line, { record: false });
  assert.ok(s.font.glyphs.K);
  // No header: null. A newer format: refused, saying what to do.
  assert.equal(readScriptHeader('glyph n\nedit createGlyph glyph=K'), null);
  assert.throws(() => readScriptHeader(`# stemma-script ${SCRIPT_FORMAT + 1}`), /Update Stemma/);
});

test('opsDrift names the used ops whose arguments changed or that are gone, and only those', () => {
  const then = tiny();
  const header = readScriptHeader(scriptHeader({ registry: then, used: ['nudgeThings', 'makeThing'] }));
  assert.deepEqual(opsDrift(header, then), { same: true, changed: [], gone: [], warning: null });

  const changedDx = opsDrift(header, tiny(undefined, { type: 'integer' }));
  assert.deepEqual([changedDx.same, changedDx.changed, changedDx.gone], [false, ['nudgeThings'], []]);
  assert.match(changedDx.warning ?? '', /nudgeThings reads its arguments differently now/);

  const without = createRegistry();
  without.define(/** @type {any} */ ({ name: 'nudgeThings', args: { type: 'object', properties: { dx: { type: 'number' } } }, run: () => {} }));
  const gone = opsDrift(header, without);
  assert.deepEqual([gone.changed, gone.gone], [[], ['makeThing']]);
  assert.match(gone.warning ?? '', /makeThing is gone/);

  // An op the script did not use may change: the set differs, but nothing to warn about.
  const onlyMake = readScriptHeader(scriptHeader({ registry: then, used: ['makeThing'] }));
  const quiet = opsDrift(onlyMake, tiny(undefined, { type: 'integer' }));
  assert.deepEqual([quiet.same, quiet.changed, quiet.warning], [false, [], null]);
  // No header, or none with "# ops": nothing can be told.
  assert.deepEqual(opsDrift(null, then), { same: false, changed: [], gone: [], warning: null });
});
