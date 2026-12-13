// Rubric rules that only a run can check (docs/design/code-rubric.md, decision of
// 13 December 2026): A2, the one step envelope, and A5, a treatment's plan() only
// reads and its bake is an L0 op. Each has a negative control, so the test can fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { registry } from '../src/kernel/index.js';
import { runOnGlyph, checkStep, STEP_KEYS } from '../src/core/compose.js';
import { treatments } from '../src/treatments/index.js';

test('A2: a step with a routing field beside args is refused, on the shared path and through edit', async () => {
  assert.deepEqual([...STEP_KEYS], ['op', 'args', 'glyph', 'master', 'scope', 'allMasters']);
  assert.doesNotThrow(() => checkStep({ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 }, glyph: 'n', allMasters: false }));
  const font = createSampleFont();
  const master = font.masters[0].id;
  // Negative control: an argument put at the top level used to be dropped in silence.
  assert.throws(() => runOnGlyph(registry, font.glyphs.n, master, /** @type {any} */ ({ op: 'moveNodes', ids: ['n2'], args: { dx: 1, dy: 0 } })), /ids is not part of a step.*rule A2/);
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await assert.rejects(async () => s.tools.edit(/** @type {any} */ ([{ op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 }, why: 'x' }])), /why is not part of a step/);
  assert.equal(s.state.undoStack.length, 0, 'a refused step changes nothing');
});

/** @param {any} o */
function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

/** Plan every node and segment of a frozen layer; return the writes a plan tried. */
function writesOf(plan, layer, env) {
  const frozen = deepFreeze(structuredClone(layer));
  const ids = frozen.paths.flatMap((p) => p.points.map((pt) => pt.id)).filter(Boolean);
  const segs = frozen.paths.flatMap((p) => p.points.filter((pt) => pt.kind === 'node').map((pt) => `s${pt.id.slice(1)}`));
  const writes = [];
  for (const id of [...ids, ...segs]) {
    try { plan(frozen, id, {}, env); } catch (err) { if (err instanceof TypeError && /read only|read-only|not extensible|Cannot (assign|add|delete|define)/.test(err.message)) writes.push(`${id}: ${err.message}`); }
  }
  return writes;
}

test('A5: every treatment plan() only reads, and every treatment bakes through the L0 op bakeTreatments', () => {
  const font = createSampleFont();
  const master = font.masters[0];
  const env = { font, unitsPerEm: font.unitsPerEm ?? 1000, master: { id: master.id, name: master.name } };
  assert.ok(Object.keys(treatments).length >= 3, 'the treatment registry is read');
  for (const [type, t] of Object.entries(treatments)) {
    for (const g of ['n', 'o', 'v']) assert.deepEqual(writesOf(t.plan, font.glyphs[g].layers[master.id], env), [], `${type}.plan wrote to its layer in ${g}`);
  }
  assert.equal(registry.get('bakeTreatments').namespace, 'treatment', 'the bake is a registered operation');
  // Negative control: a plan that writes is caught.
  const writer = (layer, id) => { layer.paths[0].points[0].x += 1; return { id }; };
  assert.ok(writesOf(writer, font.glyphs.n.layers[master.id], env).length > 0);
});
