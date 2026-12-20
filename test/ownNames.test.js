// Names every JavaScript object has (constructor, toString): asking for a glyph or treatment by one is
// refused as any unknown name is, and no glyph may be given one (#701).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';

const tools = createModelTools(registry);
const NAMES = ['constructor', 'toString', 'hasOwnProperty'];
/** What a JavaScript engine says, in V8's and JavaScriptCore's words, rather than Stemma. */
const ENGINE = /Cannot (read|convert|set)|is not (a function|iterable|defined|an object)|native code/;

/** @param {string} name @returns {[string, any][]} calls that name the glyph */
const calls = (name) => [
  ['edit', { steps: [{ op: 'setWidth', glyph: name, args: { width: 500 } }], why: 'x' }],
  ['edit', { steps: [{ op: 'addComponent', args: { base: name } }], why: 'x' }],
  ['edit', { steps: [{ op: 'deleteGlyph', args: { glyph: name } }], why: 'x' }],
  ['edit', { steps: [{ op: 'renameGlyph', args: { glyph: name, to: 'other' } }], why: 'x' }],
  ['find', { selector: `${name} / all >> corner` }],
  ['metrics', { glyphs: [name] }],
  ['check', { glyphs: [name] }],
  ['uses', { glyph: name }],
  ['kerning', { glyphs: [name, 'o'] }],
  ['measure', { measure: 'length', target: `${name}/Light/p1/s1` }],
  ['anatomy', { glyph: name }],
  ['cuts', { glyph: name }],
  ['landmarks', { glyph: name }],
  ['interpolate', { glyph: name, at: ['wght=550'] }],
  ['tune', { targets: ['t1'], glyph: name, set: { depth: 1 }, why: 'x' }],
  ['view', { glyph: name }],
  ['apply', { treatment: name, target: 'n / all >> corner', why: 'x' }],
];

test('a glyph or treatment named like a property of every object is refused as any unknown name is (#701)', async () => {
  for (const name of NAMES) {
    for (const [tool, input] of calls(name)) {
      const said = `${tool} ${JSON.stringify(input)}`;
      const s = createSession({ font: createSampleFont(), glyph: 'n' });
      const r = await tools.dispatch(s, tool, input);
      assert.ok(r.isError, `${said} is refused`);
      assert.doesNotMatch(String(r.content), ENGINE, said);
      // The same words as for a name no object has.
      const plain = await tools.dispatch(createSession({ font: createSampleFont(), glyph: 'n' }), tool, JSON.parse(JSON.stringify(input).replaceAll(name, 'banana')));
      assert.equal(String(r.content).replaceAll(name, 'banana'), String(plain.content), said);
      assert.equal(s.state.undoStack.length, 0);
    }
  }
});

test('no glyph may be given a name every object has, and a name beside it is ordinary (#701)', async () => {
  for (const name of [...NAMES, '__proto__']) {
    for (const step of [{ op: 'createGlyph', args: { glyph: name } }, { op: 'renameGlyph', args: { glyph: 'o', to: name } }]) {
      const s = createSession({ font: createSampleFont(), glyph: 'n' });
      const r = await tools.dispatch(s, 'edit', { steps: [step], why: 'x' });
      assert.ok(r.isError && String(r.content).includes(`a glyph name cannot be ${name}`), `${step.op} ${name}: ${r.content}`);
      assert.deepEqual(Object.keys(s.font.glyphs), ['n', 'o', 'v']);
    }
  }
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.equal((await tools.dispatch(s, 'edit', { steps: [{ op: 'createGlyph', args: { glyph: 'constructor.alt' } }], why: 'x' })).isError, false);
  assert.ok(Object.hasOwn(s.font.glyphs, 'constructor.alt'));
});

test('a font that comes with a glyph named constructor can edit it, rename it away, delete it and undo (#701)', async () => {
  const font = /** @type {any} */ (createSampleFont());
  font.glyphs.constructor = { ...structuredClone(font.glyphs.n), name: 'constructor', id: 'gx' };
  for (const layer of Object.values(font.glyphs.constructor.layers)) layer.glyph = 'constructor';
  const s = createSession({ font, glyph: 'n' });
  const names = () => Object.keys(s.font.glyphs).join(' ');
  const edit = async (/** @type {any} */ step) => {
    const r = await tools.dispatch(s, 'edit', { steps: [step], why: step.op });
    assert.equal(r.isError, false, `${step.op}: ${r.content}`);
  };
  await edit({ op: 'setWidth', glyph: 'constructor', args: { width: 700 } });
  await edit({ op: 'renameGlyph', args: { glyph: 'constructor', to: 'ctor' } });
  assert.deepEqual([names(), s.font.glyphs.ctor.layers['m-light'].width], ['n o v ctor', 700]);
  s.tools.history('undo');
  assert.equal(names(), 'n o v constructor');
  await edit({ op: 'deleteGlyph', args: { glyph: 'constructor' } });
  assert.equal(names(), 'n o v');
  s.tools.history('undo');
  s.tools.history('undo');
  assert.equal(names(), 'n o v constructor');
  assert.deepEqual(s.font.glyphs.constructor.layers, font.glyphs.constructor.layers);
});
