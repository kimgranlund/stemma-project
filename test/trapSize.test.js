// An ink trap with no size of its own is the same size in every weight: a share of the thinnest stem its corner has in
// any master (src/treatments/inkTrap.js; docs/design/agent-tool-api.md, 25 December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { resolveLength } from '../src/treatments/inkTrap.js';
import { handleTask } from '../src/workers/tasks.js';
import { createWorkerPool } from '../src/workers/pool.js';
import { makeLayer } from '../src/core/model.js';
import { measureLayer } from '../src/measure/index.js';
import { teeFont } from './helpers.js';

// With settings, as a project has: drawn outlines are kept by them, so one that should change and does not shows.
const fresh = () => createSession({ font: /** @type {any} */ ({ ...teeFont(), settings: { font: {}, agent: {} } }), glyph: 'T' });
/** Each trap's stem, depth and aperture in a layer, to a tenth. @param {any} s @param {string} [target] */
const traps = (s, target = 'm-light', glyph = 'T') => {
  const [m, sub] = target.split('~'), g = s.font.glyphs[glyph];
  return liveLayer(sub ? g.intermediates[sub] : g.layers[m], treatmentEnv(s.font, target)).applied.map((/** @type {any} */ a) => [a.stem, a.depth, a.aperture].map((x) => Math.round(x * 10) / 10));
};
const JOINS = ['nx4x8', 'nx2x8'];

test('with no size given a trap is as large in Bold as in Light, whose own is what it always was', async () => {
  const s = fresh();
  const r = await s.tools.apply('inkTrap', JOINS);
  assert.deepEqual(traps(s), [[60, 36, 21], [60, 36, 21]]);
  assert.deepEqual(traps(s, 'm-bold'), [[110, 36, 21], [110, 36, 21]]);
  assert.deepEqual(s.font.glyphs.T.layers['m-bold'].treatments.map((/** @type {any} */ t) => t.params), [{}, {}], 'nothing is written in: the default stays live');
  assert.match(r.undoLabel, /^Ink traps at 0\.6 of the thinnest stem deep on 2 inside corners$/);
});

test('a share of the stem still means each master\'s own, and one length given leaves the other at the default', async () => {
  const s = fresh();
  await s.tools.apply('inkTrap', JOINS, { depth: '0.6stem' });
  assert.deepEqual([traps(s)[0], traps(s, 'm-bold')[0]], [[60, 36, 21], [110, 66, 21]]);
  await s.tools.apply('inkTrap', JOINS, { depth: { Light: '0.5thinstem', Bold: '0.5stem' }, aperture: 10 });
  assert.deepEqual([traps(s)[0], traps(s, 'm-bold')[0]], [[60, 30, 10], [110, 55, 10]]);
  // The font's own default wins, as before.
  const f = /** @type {any} */ (teeFont());
  const own = createSession({ font: { ...f, settings: { ...f.settings, font: { ...f.settings?.font, treatments: { inkTrap: { depth: '0.5stem' } } } } }, glyph: 'T' });
  await own.tools.apply('inkTrap', JOINS);
  assert.deepEqual([traps(own)[0][1], traps(own, 'm-bold')[0][1]], [30, 55]);
});

test('an edit of Light alone redraws the trap in Bold, and one of Bold leaves both', async () => {
  // The default, one length alone given, and a share of the thinnest given for one master.
  for (const [params, before, after] of /** @type {[any, number[], number[]][]} */ ([[{}, [36, 21], [24, 14]], [{ depth: 30 }, [30, 21], [30, 14]], [{ depth: { Light: 20, Bold: '0.5thinstem' }, aperture: 10 }, [30, 10], [20, 10]]])) {
    const s = fresh();
    await s.tools.apply('inkTrap', JOINS, params);
    const bold = () => traps(s, 'm-bold').map((t) => t.slice(1));
    assert.deepEqual(bold(), [before, before]);
    const widen = (/** @type {string} */ mid, /** @type {number} */ dx) => {
      const p = s.font.glyphs.T.layers[mid].paths[0].points, x = Math.max(...p.map((/** @type {any} */ n) => n.x));
      s.tools.edit([{ op: 'moveNodes', glyph: 'T', master: mid, args: { ids: p.filter((/** @type {any} */ n) => n.x === x).map((/** @type {any} */ n) => n.id), dx, dy: 0 }, allMasters: false }], { why: 'Stem' });
    };
    widen('m-bold', 20);
    assert.deepEqual(bold(), [before, before]);
    widen('m-light', -20);
    assert.deepEqual(bold(), [after, after]);
    await runCommand(s, 'undo');
    assert.deepEqual(bold(), [before, before]);
  }
});

test('baking gives the outlines the live traps drew, in every master', async () => {
  const s = fresh();
  await s.tools.apply('inkTrap', JOINS);
  const xy = (/** @type {any} */ l) => l.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ n) => [Math.round(n.x), Math.round(n.y)]));
  const drawn = ['m-light', 'm-bold'].map((m) => xy(liveLayer(s.font.glyphs.T.layers[m], treatmentEnv(s.font, m)).layer));
  await runCommand(s, 'edit bakeTreatments --glyph T -- Bake');
  assert.deepEqual(['m-light', 'm-bold'].map((m) => xy(s.font.glyphs.T.layers[m])), drawn);
});

test('an intermediate layer reads the masters too, and a corner that is not in another master is read here', async () => {
  const s = fresh();
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'T', master: 'Bold', location: { wght: 600 }, copy: 'master' } }], { why: 'x' });
  await s.tools.apply('inkTrap', JOINS);
  const [target] = Object.keys(s.font.glyphs.T.intermediates).map((i) => `m-bold~${i}`);
  assert.deepEqual(traps(s, target)[0], [110, 36, 21]);
  // One of Light, drawn heavier than Light itself, still gets Light's size.
  const heavy = fresh();
  heavy.tools.edit([{ op: 'addIntermediate', args: { glyph: 'T', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'x' });
  await heavy.tools.apply('inkTrap', JOINS);
  const h = heavy.font.glyphs.T, [iid] = Object.keys(h.intermediates), own = structuredClone(h.layers['m-bold']);
  const wide = { ...heavy.font, glyphs: { T: { ...h, intermediates: { [iid]: { ...own, masterId: 'm-light' } } } } };
  assert.deepEqual(traps({ font: wide }, `m-light~${iid}`)[0], [110, 36, 21]);
  // Light without its stem has no such corner: Bold's trap is drawn from Bold's own.
  const g = s.font.glyphs.T, light = g.layers['m-light'];
  const font = { ...s.font, glyphs: { ...s.font.glyphs, T: { ...g, intermediates: undefined, layers: { ...g.layers, 'm-light': { ...light, paths: light.paths.slice(0, 1) } } } } };
  assert.deepEqual(traps({ font }, 'm-bold')[0], [110, 66, 38.5]);
});

test('only an ink trap takes a share of the thinnest stem', () => {
  assert.throws(() => resolveLength('0.6thinstem', { stem: 40 }), /only an ink trap takes; use a share of the stem/);
  assert.equal(resolveLength('0.5 thinstem', { stem: 110, thinStem: () => 40 }), 20);
});

test('the dry run in a worker sees the other masters, so it skips what the drawing would and nothing else', async () => {
  const run = async (/** @type {any} */ params, /** @type {boolean} */ pooled) => {
    /** @type {string[]} */
    const tasks = [];
    const worker = () => {
      const w = /** @type {any} */ ({ terminate() {}, postMessage(/** @type {any} */ msg) { const { id, task } = structuredClone(msg); tasks.push(task.type); setTimeout(() => w.onmessage({ data: { id, ok: true, result: handleTask(task) } })); } });
      return w;
    };
    const s = createSession({ font: teeFont(), glyph: 'T', pool: pooled ? createWorkerPool({ size: 2, factory: worker }) : null });
    const r = await s.tools.apply('inkTrap', JOINS, params);
    assert.deepEqual(tasks, pooled ? ['treatmentDryRun'] : []);
    return { skipped: r.skipped, drawn: [traps(s), traps(s, 'm-bold')] };
  };
  // 1.5 of Light's 60 fits Bold's corner; 1.5 of its own 110 would cut through.
  for (const [Bold, depth] of /** @type {[string, number | null][]} */ ([['1.5thinstem', 90], ['1.5stem', null]])) {
    const pooled = await run({ depth: { Light: 10, Bold } }, true);
    assert.deepEqual(pooled, await run({ depth: { Light: 10, Bold } }, false));
    assert.deepEqual([pooled.skipped.length, pooled.drawn[1].map((t) => t[1])], depth ? [0, [depth, depth]] : [2, []], Bold);
  }
});

test('a master where the corner has turned to the outside has no say in the size, whatever ink stands near it', async () => {
  // An L: its inside corner is the fifth node. Beside it, a block.
  const L = (/** @type {number} */ stem, /** @type {[number, number]} */ corner) => ({ closed: true, points: /** @type {[number, number][]} */ ([[0, 0], [400, 0], [400, stem], corner, [stem, 700], [0, 700]]) });
  const block = { closed: true, points: /** @type {[number, number][]} */ ([[350, 150], [430, 150], [430, 650], [350, 650]]) };
  const fontOf = (/** @type {[number, number]} */ light) => /** @type {any} */ ({ ...teeFont(), glyphs: { L: { name: 'L', layers: { 'm-light': makeLayer('L', 'm-light', 500, [L(60, light), block]), 'm-bold': makeLayer('L', 'm-bold', 500, [L(110, [110, 110]), block]) } } } });
  const s = createSession({ font: fontOf([60, 60]), glyph: 'L' });
  const id = s.font.glyphs.L.layers['m-bold'].paths[0].points[3].id;
  await s.tools.apply('inkTrap', [id]);
  const bold = () => traps(s, 'm-bold', 'L').map((t) => t[1]);
  assert.deepEqual([traps(s, 'm-light', 'L').map((t) => t[1]), bold()], [[36], [36]]);
  s.tools.edit([{ op: 'moveNodes', glyph: 'L', master: 'm-light', allMasters: false, args: { ids: [id], dx: 270, dy: 340 } }], { why: 'Out' });
  assert.equal(measureLayer(s.font.glyphs.L.layers['m-light']).nodes.get(id)?.side, 'convex');
  assert.deepEqual(bold(), [66], 'Bold goes by its own stem');
});
