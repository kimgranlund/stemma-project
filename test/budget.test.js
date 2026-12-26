// W6: interactive work on the glyph in view fits the 4 ms frame budget. Each live
// feature adds its budget case here (ink traps, serifs, line-fills, inlines, corner components, round
// corners and chamfers, smart components); the browser smoke measures the full frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { registry } from '../src/kernel/index.js';
import { runCommand } from '../src/agent/cli.js';
import { profileFont } from './helpers.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createProjectStore } from '../src/store/store.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject } from '../src/store/project.js';
import { modelFont } from './fixtures/modelFont.js';
import { componentPaths, findPoint, makeLayer } from '../src/core/model.js';
import { componentsAt } from '../src/core/interpolate.js';
import { inline } from '../src/treatments/inline.js';
import { checkCompatibility } from '../src/core/checks.js';

const BUDGET_MS = 4;
// 2026-12-21 (#737, which stays open): flow strands on the ring with two bars took 4.0 to 4.7 ms a frame on 2 of 47 CI
// runs (the other 45, 1.88 to 3.70 ms; about 0.8 ms here). The #737 change made it about 8% cheaper, which leaves such a
// run near 4.3 ms. That frame, and flow strands in a later master whose path starts elsewhere (#727), which read the
// skeleton twice, are held to 6 ms until CI's slowest run of each is under 3.5 ms. So is an inline on the ring that crosses
// itself: 2.42 to 4.05 ms on nine CI runs of 22 December 2026.
// Every other frame keeps 4, the later master that follows the first (#683, 4.37 and 4.65 ms on two runs) included.
const HELD_MS = 6;
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

/**
 * Hold a frame to its limit, and print its time whether or not it passes, so that CI's log shows how close each comes (#737).
 * @param {{ diagnostic: (message: string) => void }} t @param {string} what @param {number} ms the median @param {number} [budget]
 */
function inside(t, what, ms, budget = BUDGET_MS) {
  t.diagnostic(`${what} took ${ms.toFixed(2)} ms a frame, held to ${budget} ms`);
  assert.ok(ms < budget, `${what} took ${ms.toFixed(2)} ms a frame (median), over the ${budget} ms budget`);
}

test('a drag frame on a glyph with live ink traps redraws the treated outline inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await s.tools.apply('inkTrap', 'n / all >> corner[concave][turnAngle>=80]', { depth: '0.5stem' });
  const master = s.state.master;
  assert.ok(s.layer.treatments?.length, 'the n carries live traps');
  // What a drag does each frame: one op on the layer, then the live outline of the result.
  const ms = frameMedian(s.layer, (i) => ({ op: 'moveNodes', args: { ids: ['n2'], dx: i % 2 ? -1 : 1, dy: 0 } }), (layer) => assert.ok(s.live(layer, master).layer.paths.length));
  inside(t, 'live ink traps', ms);
});

test('a drag frame on a glyph with live round corners and chamfers redraws the treated outline inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await s.tools.apply('roundCorner', 'n / all >> corner[convex]', { radius: '0.25stem' });
  await s.tools.apply('chamfer', 'n / all >> corner[concave]', { length: 5 });
  const master = s.state.master;
  assert.equal(s.layer.treatments?.length, 8, 'the n carries six round corners and two chamfers');
  const ms = frameMedian(s.layer, (i) => ({ op: 'moveNodes', args: { ids: ['n2'], dx: i % 2 ? -1 : 1, dy: 0 } }), (layer) => assert.equal(s.live(layer, master).applied.length, 8));
  inside(t, 'live round corners and chamfers', ms);
});

/**
 * The median time of measure(prepare(frame)) over 60 frames, after 20 to warm up (a real drag
 * runs hundreds, so the first, unoptimised ones say little). Only measure is timed.
 * @template T @param {(frame: number) => T} prepare @param {(x: T) => void} measure
 */
function medianFrame(prepare, measure) {
  const times = [];
  for (let i = 0; i < 80; i++) {
    const x = prepare(i);
    const t0 = performance.now();
    measure(x);
    times.push(performance.now() - t0);
  }
  return median(times.slice(20));
}

/** A drag's frames: one op on the layer (or op(frame)), then what redraws, timed. */
function frameMedian(layer, op, redraw) {
  return medianFrame((i) => (layer = registry.apply(layer, typeof op === 'function' ? op(i) : op).layer), redraw);
}

/**
 * frameMedian for a node dragged on under an inline, which keeps its last twelve readings: 0.25 a frame, and it fails if a
 * step comes back to a place the drag was at, since that frame would be answered from what is kept (#737).
 * @param {any} layer @param {string} id @param {(layer: any) => void} redraw
 */
function onwardMedian(layer, id, redraw) {
  const place = () => { const { x, y } = /** @type {any} */ (findPoint(layer, id)).point; return `${x} ${y}`; };
  const been = new Set([place()]);
  return medianFrame(() => {
    layer = registry.apply(layer, { op: 'moveNodes', args: { ids: [id], dx: 0.25, dy: 0 } }).layer;
    const at = place();
    assert.ok(!been.has(at), `the drag came back to ${at}`);
    been.add(at);
    return layer;
  }, redraw);
}

test('a drag frame on a glyph with live serifs redraws the treated outline inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await s.tools.apply('serif');
  await runCommand(s, 'accept'); // the first serifs on an untagged glyph come as a proposal with its ending tags
  const master = s.state.master;
  assert.ok(s.layer.treatments?.some((t) => t.type === 'serif'), 'the n carries live serifs');
  // Back and forth, so the stem never collapses and both serifs stay placed on every frame.
  const ms = frameMedian(s.layer, (i) => ({ op: 'moveNodes', args: { ids: ['n2'], dx: i % 2 ? -1 : 1, dy: 0 } }), (layer) => s.live(layer, master));
  assert.equal(s.live(registry.apply(s.layer, { op: 'moveNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }).layer, master).applied.length, 2, 'both serifs are drawn on a moved frame');
  inside(t, 'live serifs', ms);
});

test('a drag frame on a glyph with live rounded endings redraws the treated outline inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await s.tools.apply('roundEnding');
  await runCommand(s, 'accept'); // the first endings on an untagged glyph come as a proposal with their ending tags
  const master = s.state.master;
  assert.ok(s.layer.treatments?.some((t) => t.type === 'roundEnding'), 'the n carries live rounded endings');
  // Back and forth, so the stem never collapses and both endings stay rounded on every frame.
  const ms = frameMedian(s.layer, (i) => ({ op: 'moveNodes', args: { ids: ['n2'], dx: i % 2 ? -1 : 1, dy: 0 } }), (layer) => assert.equal(s.live(layer, master).applied.length, 2));
  inside(t, 'live rounded endings', ms);
});

test('a drag frame on an o filled with live lines redraws the lines inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  await runCommand(s, 'apply fillLines * --count 8');
  const master = s.state.master;
  assert.ok(s.layer.treatments?.some((t) => t.type === 'fillLines'), 'the o carries live lines');
  const node = s.layer.paths[0].points.find((p) => p.kind === 'node').id;
  const ms = frameMedian(s.layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (layer) => assert.equal(s.live(layer, master).applied.length, 1));
  inside(t, 'live lines', ms);
});

test('a drag frame under live flow strands (#295) redraws them inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'edit createGlyph glyph=I width=300 -- New I');
  await runCommand(s, 'edit [{"op":"addPath","glyph":"I","args":{"points":[[50,0],[250,0],[190,700],[110,700]],"closed":true},"allMasters":true}] -- Stem');
  await runCommand(s, 'apply fillLines I --pattern flow --count 8 --weight 6');
  const master = s.state.master;
  const layer = s.font.glyphs.I.layers[master];
  assert.ok(layer.treatments?.some((t) => t.type === 'fillLines'), 'the I carries live strands');
  const node = layer.paths[0].points.find((p) => p.kind === 'node').id;
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'live strands', ms);
});

test('a drag frame under live flow strands through the n\'s junction (#295, slice 3) redraws them inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'apply fillLines n --pattern flow --count 6 --weight 4');
  const master = s.state.master;
  const layer = s.font.glyphs.n.layers[master];
  assert.equal(s.live(layer, master).applied.length, 1, 'the n carries live strands');
  const node = layer.paths[0].points.find((p) => p.kind === 'node').id;
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'live strands through a junction', ms);
});

test('a drag frame under live flow strands in a later master whose path starts elsewhere (#727) redraws them inside the budget', async (t) => {
  // The strands read the same from either start, so they draw, and each frame reads the skeleton once more to know it.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const moved = s.tools.edit([{ op: 'setStartNode', glyph: 'n', master: 'Bold', scope: 'this', args: { id: 'n3' } }], { why: 'Start' });
  if (moved.proposal) s.tools.commit(moved.proposal);
  await runCommand(s, 'apply fillLines n --pattern flow --count 6 --weight 4');
  const master = 'm-bold', layer = s.font.glyphs.n.layers[master];
  assert.equal(layer.paths[0].points[0].id, 'n3');
  assert.equal(s.live(layer, master).applied.length, 1, 'the n carries live strands');
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: ['n3'], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'live strands from another start', ms, HELD_MS);
});

test('a drag frame under live flow strands on many parts in a later master (#727), whose order is compared with the first\'s, redraws them inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, ...Array.from({ length: 36 }, (_, i) => ({ op: 'addPath', glyph: 'g', args: { points: [[0, 0], [30, 0], [30, 60], [0, 60]].map(([x, y]) => [x + (i % 6) * 80, y + Math.floor(i / 6) * 100]), closed: true }, allMasters: true }))], { why: 'Dashes' });
  await runCommand(s, 'apply fillLines g --pattern flow --count 2 --weight 4');
  const master = 'm-bold', layer = s.font.glyphs.g.layers[master];
  assert.equal(s.live(layer, master).applied.length, 1, 'the dashes carry live strands');
  const node = layer.paths[0].points[0].id;
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'live strands on 36 parts', ms);
});

test('a drag frame under live concentric lines in a later master (#727), whose order is compared with the first\'s, redraws them inside the budget', async (t) => {
  // An o over a bar and a dot: a part with a counter and two without, whose deepest points are searched for each frame.
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  s.tools.edit([[0, -160, 160, 120], [240, -160, 120, 120]].map(([x, y, w, h]) => ({ op: 'addPath', glyph: 'o', args: { points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }, allMasters: true })), { why: 'A bar and a dot' });
  await runCommand(s, 'apply fillLines o --pattern concentric --count 4 --weight 2');
  const master = 'm-bold', layer = s.font.glyphs.o.layers[master];
  assert.equal(s.live(layer, master).applied[0]?.contours, 24, 'the three parts carry four rings each');
  const node = layer.paths[0].points.find((/** @type {any} */ p) => p.kind === 'node').id;
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'live concentric lines', ms);
});

test('a drag frame on an o hatched with live lines (#499) redraws them inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'o' });
  await runCommand(s, 'apply fillLines o --pattern hatch --angle 30');
  const master = s.state.master;
  assert.equal(s.live(s.layer, master).applied[0].pattern, 'hatch', 'the o carries a live hatch');
  const node = s.layer.paths[0].points.find((p) => p.kind === 'node').id;
  const ms = frameMedian(s.layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (layer) => assert.equal(s.live(layer, master).applied.length, 1));
  inside(t, 'a live hatch', ms);
});

/**
 * A session whose zero is the traced envelope of the hatched zero in evals/images, hatched with
 * args. Traced as curves, the trace tool's default, it is 262 and 229 points (1,571 edges
 * flattened); as polygons, 183 and 147.
 * @param {string} args @param {'curves' | 'polygon'} mode
 */
async function hatchedTracedZero(args, mode = 'curves') {
  const { decodeImage, readReference, calibrate, traceReference } = await import('../src/reference/index.js');
  const r = readReference(await decodeImage(new Uint8Array(await readFile(fileURLToPath(new URL('../evals/images/hatched-zero.png', import.meta.url))))));
  const traced = traceReference(r, calibrate(r, { topUnits: 700, left: 0 }).placement, { mode });
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'edit createGlyph glyph=zero width=600 -- New zero');
  s.tools.edit(traced.paths.map((p) => ({ op: 'addPath', glyph: 'zero', args: { points: p.points, closed: true }, allMasters: true })));
  const applied = await runCommand(s, `apply fillLines zero --pattern hatch ${args}`);
  assert.equal(applied.applied, true, JSON.stringify(applied.skipped));
  return s;
}

test('a drag frame on a traced zero with a live hatch (#499), its stem measured every frame, redraws inside the budget', async (t) => {
  const s = await hatchedTracedZero('--angle 30');
  const master = s.state.master;
  const layer = s.font.glyphs.zero.layers[master];
  const facts = s.live(layer, master).applied[0];
  assert.ok(facts.stem > 0 && facts.lineCount > 20, `the zero is hatched by its stem (${JSON.stringify(facts)})`);
  const node = layer.paths[0].points.find((p) => p.kind === 'node').id;
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'a live hatch on a traced zero', ms);
});

test('a drag frame on a traced zero hatched near the 120-line cap (#499), in stems, redraws inside the budget', async (t) => {
  const s = await hatchedTracedZero('--angle 30 --step 0.055stem --weight 0.014stem');
  const master = s.state.master;
  const layer = s.font.glyphs.zero.layers[master];
  const facts = s.live(layer, master).applied[0];
  assert.ok(facts.lineCount > 100 && facts.lineCount <= 120, `${facts.lineCount} lines`);
  const node = layer.paths[0].points.find((p) => p.kind === 'node').id;
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: [node], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, `${facts.lineCount} live hatch lines on a traced zero`, ms);
});

test('a drag frame under a live inline on the n (#461) redraws it, its coverage and wall checks included, inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'apply inline n');
  const master = s.state.master;
  const layer = s.font.glyphs.n.layers[master];
  assert.equal(s.live(layer, master).applied.length, 1, 'the n carries a live inline');
  const node = layer.paths[0].points.find((p) => p.kind === 'node').id;
  const ms = onwardMedian(layer, node, (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'a live inline', ms);
});

test('a drag frame on a large ring with two bars, under a live inline or flow strands (#529), redraws inside the budget', async (t) => {
  // 400 by 900 with walls and bars of 80: the most outline the skeleton is read from here, with four junctions.
  const oval = (/** @type {number} */ rx, /** @type {number} */ ry) => {
    const a = 0.5523;
    return [[0, -1, 'smooth'], [a, -1, 'o'], [1, -a, 'o'], [1, 0, 'smooth'], [1, a, 'o'], [a, 1, 'o'], [0, 1, 'smooth'], [-a, 1, 'o'], [-1, a, 'o'], [-1, 0, 'smooth'], [-1, -a, 'o'], [-a, -1, 'o']]
      .map(([x, y, type]) => [300 + Number(x) * rx, 350 + Number(y) * ry, type]);
  };
  const [first, ...rest] = oval(120, 370);
  const bar = (/** @type {number} */ y) => [[140, y], [460, y], [460, y + 80], [140, y + 80]];
  const parts = [oval(200, 450), [first, ...rest.reverse()], bar(160), bar(460)];
  for (const [name, command] of [['a live inline', 'apply inline g'], ['live flow strands', 'apply fillLines g --pattern flow --count 6 --weight 4']]) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    s.tools.edit([
      { op: 'createGlyph', args: { glyph: 'g' } },
      ...parts.map((points) => ({ op: 'addPath', glyph: 'g', args: { points, closed: true } })),
      { op: 'removeOverlap', glyph: 'g', args: {} },
    ], { why: 'A ring with two bars' });
    await runCommand(s, command);
    const master = s.state.master, layer = s.font.glyphs.g.layers[master];
    assert.equal(layer.paths.length, 4, 'the ring and its three counters');
    assert.equal(s.live(layer, master).applied.length, 1, `the ring carries ${name}`);
    const node = layer.paths[0].points.find((/** @type {any} */ p) => p.kind === 'node').id;
    const ms = onwardMedian(layer, node, (l) => assert.equal(s.live(l, master).applied.length, 1));
    inside(t, `${name} on a ring with two bars`, ms, command.includes('flow') ? HELD_MS : BUDGET_MS);
  }
});

test('a drag frame on a ring that crosses itself, like an 8, under a live inline (#514), redraws inside the budget', async (t) => {
  // An hourglass 80 wide: level at 0 and 600, with two diagonals 400 across that cross at 200, 300.
  const parts = [[[-75, -40], [475, -40], [248, 300], [475, 640], [-75, 640], [152, 300]], [[75, 40], [200, 228], [325, 40]], [[75, 560], [325, 560], [200, 372]]];
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'g' } }, ...parts.map((points) => ({ op: 'addPath', glyph: 'g', args: { points, closed: true } }))], { why: 'An hourglass' });
  await runCommand(s, 'apply inline g');
  const master = s.state.master, layer = s.font.glyphs.g.layers[master];
  assert.equal(s.live(layer, master).applied.length, 1, 'the hourglass carries a live inline');
  const node = layer.paths[0].points[0].id;
  const ms = onwardMedian(layer, node, (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'a live inline on a ring that crosses itself', ms, HELD_MS);
});

test('a drag frame under a live inline run through its ends (#519), on the n and on a ring with a tab, in either master, redraws inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const ring = [[[0, 0], [500, 0], [500, 300], [700, 300], [700, 400], [500, 400], [500, 700], [0, 700]], [[100, 100], [100, 600], [400, 600], [400, 100]]];
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'ring' } }, ...ring.map((points) => ({ op: 'addPath', glyph: 'ring', args: { points, closed: true } }))], { why: 'A ring with a tab' });
  for (const g of ['n', 'ring']) {
    const r = await runCommand(s, `apply inline ${g} --end through`);
    assert.equal(r.applied, true, JSON.stringify(r.skipped));
    for (const m of s.font.masters) {
      const layer = s.font.glyphs[g].layers[m.id], node = layer.paths[0].points.find((p) => p.kind === 'node').id;
      const ms = onwardMedian(layer, node, (l) => assert.equal(s.live(l, m.id).applied.length, 1));
      inside(t, `an inline through the ends of the ${g} in ${m.name}`, ms);
    }
  }
});

test('a frame of a later master whose inline is read again to follow the first, or is refused after that (#683), stays inside the budget', (t) => {
  // A b with two notches, each so deep: where its foot meets its bowl, and in the top of the bowl. The refused one is read three times.
  const b = (/** @type {number} */ deep, top = 0) => [[[0, 0], [90 - deep / 4, 0], [90, deep], [200, -10], [340, -10], [340, 440], [250, 440], [230, 440 - top], [225, 440], [90, 440], [90, 700], [0, 700]], [[90, 90], [90, 350], [250, 350], [250, 80], [200, 80]]];
  const layer = (/** @type {number[][][]} */ loops, /** @type {string} */ id) => makeLayer('g', id, 500, loops.map((points) => ({ closed: true, points })));
  for (const [what, first, second, drawn] of /** @type {[string, number[][][], number[][][], boolean][]} */ ([['follows the first', b(14), b(0, 14), true], ['is refused', b(0, 30), b(14), false]])) {
    const layers = { Light: layer(first, 'Light'), Bold: layer(second, 'Bold') };
    const frame = (/** @type {number} */ i) => { const l = structuredClone(layers.Bold); l.paths[0].points[0].x -= i / 100; return l; };
    const ms = medianFrame(frame, (l) => assert.equal(!inline.plan(l, 'shape:*', { width: 12 }, { unitsPerEm: 1000, glyphs: { g: { name: 'b', layers: { ...layers, Bold: l } } }, master: { id: 'Bold', name: 'Bold' } }).reason, drawn, what));
    inside(t, `a later master that ${what}`, ms);
  }
});

test('a frame of a later master whose path starts elsewhere under an inline (#727) takes a few times one in step', (t) => {
  // Read twice, so held to a frame in step, taken in turn, and not to a time, which hangs on the machine. Two uprights through two bars: eight arms, four crossings and a counter.
  const sign = (/** @type {number} */ w) => {
    const [a, b, c, d] = [200 - w / 2, 200 + w / 2, 400 - w / 2, 400 + w / 2];
    return [[[a, 0], [b, 0], [b, a], [c, a], [c, 0], [d, 0], [d, a], [600, a], [600, b], [d, b], [d, c], [600, c], [600, d], [d, d], [d, 600], [c, 600], [c, d], [b, d], [b, 600], [a, 600], [a, d], [0, d], [0, c], [a, c], [a, b], [0, b], [0, a], [a, a]], [[b, b], [b, c], [c, c], [c, b]]];
  };
  const ring = (/** @type {number} */ w) => [1, -1].map((way) => Array.from({ length: 500 }, (_, i) => [Math.cos(i * Math.PI / 250), way * Math.sin(i * Math.PI / 250)].map((v) => 400 + v * (300 + way * w / 2))));
  const layer = (/** @type {string} */ id, /** @type {number[][][]} */ loops, k = 0) => makeLayer('g', id, 600, loops.map((points, i) => ({ closed: true, points: i ? points : [...points.slice(k), ...points.slice(0, k)] })));
  // Ten runs on a loaded Mac, 23 December 2026: 1.86 to 2.03 times for the sign, 1.67 to 1.86 for the ring, 13 when every start was tried in full.
  for (const [what, loops, k] of /** @type {[string, typeof sign, number][]} */ ([['a number sign', sign, 1], ['a ring of 500 nodes a side', ring, 250]])) {
    const Light = layer('Light', loops(50)), took = /** @type {number[][]} */ ([[], []]);
    for (let i = 0; i < 60; i++) for (const way of [0, 1]) {
      const Bold = layer('Bold', loops(80), way && k), env = { unitsPerEm: 1000, glyphs: { g: { name: 'g', layers: { Light, Bold } } }, master: { id: 'Bold', name: 'Bold' } };
      Bold.paths[0].points[0].x += (i + 1) / 100;
      const t0 = performance.now(), { reason } = inline.plan(Bold, 'shape:*', { width: 12 }, env);
      took[way].push(performance.now() - t0);
      assert.match(reason ?? 'draws', way ? /from another start node in Bold/ : /^draws$/);
    }
    const [step, moved] = took.map((times) => median(times.slice(20)));
    t.diagnostic(`an inline on ${what} that starts elsewhere took ${moved.toFixed(2)} ms a frame, ${(moved / step).toFixed(2)} times one in step, held to 3 times`);
    assert.ok(moved < 3 * step, `${what} that starts elsewhere took ${(moved / step).toFixed(2)} times a frame in step, over 3`);
  }
});

test('a frame of a width scrub under a live inline (#700), in the first master and the second, redraws inside the budget', async (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const end of ['stop', 'through']) {
    const r = await runCommand(s, `apply inline n --end ${end}`);
    assert.equal(r.applied, true, JSON.stringify(r.skipped));
    for (const m of s.font.masters) {
      const layer = s.font.glyphs.n.layers[m.id];
      // Every frame has a new width, so the first master's drawing is never one already kept.
      const frame = (/** @type {number} */ i) => { const l = structuredClone(layer); l.treatments[0].params.width = `${(0.1 + i * 0.0005).toFixed(4)}stem`; return l; };
      const ms = medianFrame(frame, (l) => assert.equal(s.live(l, m.id).applied.length, 1));
      inside(t, `a width scrub in ${m.name}, end ${end},`, ms);
    }
    s.tools.history('undo');
  }
});

test('a frame of a width scrub at the far corner of a 2×2 grid, and in the farthest of three masters, checks each source it blends from inside the budget (#700)', async (t) => {
  for (const grid of [true, false]) {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    const r = await runCommand(s, 'apply inline n --end through');
    assert.equal(r.applied, true, JSON.stringify(r.skipped));
    // The far corner blends with Bold and with Light Condensed, drawn anew on every frame; Black, with Bold.
    s.tools.edit(grid
      ? [{ op: 'addAxis', args: { tag: 'wdth', minimum: 50, default: 100, maximum: 100 } }, { op: 'addMaster', args: { name: 'LightCond', location: { wght: 300, wdth: 50 }, from: 'Light' } }, { op: 'addMaster', args: { name: 'BoldCond', location: { wght: 700, wdth: 50 }, from: 'Bold' } }]
      : [{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } }], { why: 'More masters' });
    const m = s.font.masters.at(-1), layer = s.font.glyphs.n.layers[m.id];
    const frame = (/** @type {number} */ i) => { const l = structuredClone(layer); l.treatments[0].params.width = `${(0.1 + i * 0.0005).toFixed(4)}stem`; return l; };
    const ms = medianFrame(frame, (l) => assert.equal(s.live(l, m.id).applied.length, 1));
    inside(t, `a width scrub in ${m.name}`, ms);
  }
});

test('a drag frame on a glyph with a live corner component redraws the fitted profile inside the budget', async (t) => {
  const s = createSession({ font: profileFont(), glyph: 'F' });
  const r = await s.tools.apply('cornerComponent', ['F/Light/p1/n2'], { source: '_corner.round', scaleX: 1.5, scaleY: 1 });
  assert.equal(r.corners, 1);
  const master = 'm-light';
  const layer = s.font.glyphs.F.layers[master];
  const ms = frameMedian(layer, (i) => ({ op: 'moveNodes', args: { ids: ['n2'], dx: i % 2 ? -1 : 1, dy: 0 } }), (l) => assert.equal(s.live(l, master).applied.length, 1));
  inside(t, 'a live corner component', ms);
});

test('a frame that drags a smart component redraws its placements and hit-tests them inside the budget', async (t) => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(fileURLToPath(new URL('fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url))), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const s = createSession({ font: r.font, glyph: 'm' });
  const master = s.font.masters[0].id;
  const { hitComponent } = await import('../src/canvas/hittest.js');
  // What a component drag does each frame: moveComponent on the layer, the drawn outline of the result, and the
  // hit test the next press reads; the m has three smart placements.
  const ms = frameMedian(s.font.glyphs.m.layers[master], (i) => ({ op: 'moveComponent', args: { id: 'c1', dx: i % 2 ? -1 : 1, dy: 0 } }),
    (layer) => { const drawn = s.live(layer, master).layer; assert.ok(drawn.paths.length); hitComponent(drawn, { x: 100, y: 200 }, 4); });
  inside(t, 'a component drag', ms);
});

test('a frame that slides a smart component\'s value redraws the interpolated part inside the budget', async (t) => {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(fileURLToPath(new URL('fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url))), fileName: 'GlyphsUnitTestSans3.glyphs' });
  const s = createSession({ font: r.font, glyph: 'h' });
  const master = s.font.masters[0].id;
  const stem = s.font.glyphs.h.layers[master].components.find((c) => c.base === '_part.stem');
  // What a slider does each frame: set the value, then draw the placements at it.
  const ms = medianFrame((i) => {
    s.tools.edit([{ op: 'setComponentValues', args: { id: stem.id, values: { height: 40 + (i % 40) } } }], { glyph: 'h', why: 'slide' });
    return s.font.glyphs.h.layers[master];
  }, (layer) => assert.ok(componentPaths(layer, s.font).length));
  inside(t, 'a smart component', ms);
});

test('checking that masters of 3,000 corners pair up (#525) fits the budget: four in step, or one from another start', (t) => {
  // A structural edit checks the glyph in view; corners alone give a search nothing to reject a start by.
  const corners = (wide) => Array.from({ length: 3000 }, (_, i) => {
    const a = (2 * Math.PI * i) / 3000, d = 200 + 60 * Math.sin(5 * a) + ((i * 7919) % 13);
    return { id: `n${i}`, kind: 'node', nodeType: 'corner', x: wide * d * Math.cos(a), y: d * Math.sin(a) };
  });
  const layer = (points) => ({ paths: [{ id: 'p0', closed: true, points }] });
  const light = layer(corners(1)), bold = corners(1.1);
  const moved = { light, bold: layer([...bold.slice(1500), ...bold.slice(0, 1500)]) };
  const inStep = { light, regular: layer(corners(1.05)), bold: layer(bold), black: layer(corners(1.2)) };
  for (const [name, layers, found] of /** @type {const} */ ([['four in step', inStep, 0], ['one from another start', moved, 1]])) {
    const ms = medianFrame(() => layers, (l) => assert.equal(checkCompatibility(l).length, found));
    inside(t, `checking masters of 3,000 corners, ${name},`, ms);
  }
});

// docs/design/originals.md, "What the first save costs": 3,000 glyphs in two masters with 48 points each. The limits are
// several times what this Mac takes, for a busy CI machine; they stop only a comparison that grows with the square of the font.
test('the first save of 3,000 glyphs finds what it would lose inside its budget, for files by Stemma and by another tool, and an import records it after the open', async (t) => {
  const font = modelFont(3000);
  for (const g of Object.values(font.glyphs)) for (const l of Object.values(g.layers)) {
    let k = 9000;
    l.paths = Array.from({ length: 2 }, (_, c) => ({ id: `p${++k}`, closed: true, points: Array.from({ length: 24 }, (_, i) => ({ id: `${i % 3 ? 'h' : 'n'}${++k}`, x: 10 * i + c, y: (i * 37) % 700, kind: i % 3 ? 'handle' : 'node', ...(i % 3 ? {} : { nodeType: 'corner' }) })) }));
    l.seq = k;
  }
  const fs = createMemoryFS();
  await saveProject(fs, font);
  const own = [...fs.files].filter(([p]) => !p.includes('/cache/'));
  const others = (/** @type {string} */ mine) => own.map(([p, d]) => [p, p.endsWith('.glif') ? new TextDecoder().decode(d).replace(/ identifier="[^"]*"/g, '').replace(/<key>com\.stemma\.glyphId<\/key>\s*<string>[^<]*<\/string>/, '').replace(/\t/g, '  ').replace('<outline>', `${mine}<outline>`) : d]);
  // An import's record is made after the open, so neither the open nor its reads take the time that the comparison does.
  const theirs = others('<!-- mine -->').filter(([p]) => p.includes('/sources/')), browser = createMemoryFS([], { copies: false }), of = createProjectStore(browser, { remember: true, locks: null });
  const timed = async (/** @type {string} */ what, /** @type {number} */ budget, /** @type {() => Promise<any>} */ run) => {
    const start = performance.now(), r = await run(), ms = Math.round(performance.now() - start);
    t.diagnostic(`${what} took ${ms} ms, held to ${budget} ms`);
    assert.ok(ms < budget, `${what} took ${ms} ms, over the ${budget} ms budget`);
    return r;
  };
  const inOriginals = () => [...browser.files.keys()].filter((p) => p.includes('/originals/'));
  const { projectId: brought } = await timed('bringing in the UFOs of another tool, a comment in every glyph,', 8000, () => of.importFiles({ files: theirs }));
  await timed('reading those files', 1000, () => of.readFiles({ projectId: brought, prefix: 'sources/' }));
  assert.deepEqual(inOriginals(), [], 'nothing is compared by then');
  await timed('the record of that import', 5000, () => of.recordImport({ projectId: brought }));
  const record = inOriginals().find((p) => p.endsWith('.json')) ?? '';
  assert.deepEqual([inOriginals().length, JSON.parse(new TextDecoder().decode(browser.files.get(record))).files.length], [2, 6000]);
  for (const [who, files, keeps, budget] of /** @type {[string, any[], number, number][]} */ ([['Stemma', own, 0, 1500], ['another tool', others(''), 0, 4000], ['another tool, a comment in every glyph', others('<!-- mine -->'), 6000, 5000]])) {
    const store = createProjectStore(createMemoryFS([], { copies: false }), { remember: true, locks: null });
    const { font: read, projectId } = await store.importFiles({ files });
    const { font: opened } = await store.load({ projectId });
    const name = Object.keys(read.glyphs)[5], g = opened.glyphs[name], id = opened.masters[0].id;
    const start = performance.now();
    const r = await store.save({ font: { ...opened, glyphs: { ...opened.glyphs, [name]: { ...g, layers: { ...g.layers, [id]: { ...g.layers[id], width: 777 } } } } } });
    const ms = performance.now() - start;
    assert.equal(r.originals?.files ?? 0, keeps, who);
    t.diagnostic(`the first save over files by ${who} took ${Math.round(ms)} ms, held to ${budget} ms`);
    assert.ok(ms < budget, `the first save over files by ${who} took ${Math.round(ms)} ms, over the ${budget} ms budget`);
  }
});

test('a composite whose base has two layers at one place draws inside the budget, its cause found again each frame (#934)', (t) => {
  const font = modelFont(3000), [light, bold] = font.masters.map((m) => m.id), [base, host] = Object.keys(font.glyphs);
  const location = Object.fromEntries(Object.keys({ ...font.masters[0].location, ...font.masters[1].location }).map((tag) => [tag, ((font.masters[0].location?.[tag] ?? 0) + (font.masters[1].location?.[tag] ?? 0)) / 2]));
  font.designspace = { ...font.designspace, intermediates: ['i1', 'i2'].map((id, k) => ({ id, name: `{mid} ${k}`, master: [light, bold][k], location })) };
  const own = structuredClone(font.glyphs[base].layers[light]);
  font.glyphs[base] = { ...font.glyphs[base], intermediates: { i1: own, i2: { ...own, masterId: bold } } };
  const layer = { ...structuredClone(font.glyphs[host].layers[light]), paths: [], components: [{ id: 'c1', base, transform: [1, 0, 0, 1, 0, 0] }] };
  // A new font object each time, as after an edit: nothing is answered from what the last frame kept.
  const ms = medianFrame(() => ({ ...font }), (f) => assert.equal(componentsAt(f, `${light}~i1`, layer).problems[0].kind, 'noModel'));
  inside(t, 'a composite with a base that cannot be placed', ms);
});

/**
 * A font of 6 glyphs and `families` times 3: a U and two accented letters bound to it. The first U has `users` of them.
 * @param {number} families @param {number} users
 */
function accentedFont(families, users) {
  const font = profileFont(), [light, bold] = font.masters.map((m) => m.id);
  const box = { closed: true, points: [[0, 0], [100, 0], [100, 100], [0, 100]] };
  const add = (/** @type {string} */ name, /** @type {any} */ parts) => {
    font.glyphs[name] = { name, unicodes: [], layers: Object.fromEntries([light, bold].map((m) => [m, { ...makeLayer(name, m, 400, parts.paths ?? []), anchors: structuredClone(parts.anchors ?? []), components: structuredClone(parts.components ?? []) }])) };
  };
  add('mark', { paths: [box], anchors: [{ id: 'a1', name: '_top', x: 50, y: 0 }] });
  add('alone', { paths: [box], anchors: [{ id: 'a1', name: 'top', x: 50, y: 100 }] });
  for (let i = 0; i < families; i++) {
    add(`U${i}`, { paths: [box], anchors: [{ id: 'a1', name: 'top', x: 50, y: 100 }] });
    for (let k = 0; k < (i ? 2 : users); k++) add(`U${i}.accent${k}`, { components: [{ id: 'c1', base: `U${i}`, transform: [1, 0, 0, 1, 0, 0] }, { id: 'c2', base: 'mark', transform: [1, 0, 0, 1, 0, 100], bind: { mode: 'live', anchor: 'top' } }] });
  }
  return font;
}

// 2026-12-25 (#991, which stays open): in 3,000 glyphs a nudge takes 2 to 3 ms on a quiet Mac and 4 to 5 on a busy one, with 100 accents as with none,
// where 100 took 98. What is left is each pass of an edit through the list of glyphs. CI can be six times slower, so those are held to 60, and 100
// accents to a few times what none cost in the same run: 1.3 to 1.5 times now, over 10 with the font looked through, or its list copied, for each accent.
test('a nudge of an anchor lands inside its limit with the accents bound to it (#970)', (t) => {
  const took = new Map();
  for (const [families, glyph, users, limit] of /** @type {[number, string, number, number][]} */ ([[100, 'U0', 2, BUDGET_MS], [100, 'alone', 0, BUDGET_MS], [1000, 'U0', 10, 60], [1000, 'U0', 100, 60], [1000, 'alone', 0, 60]])) {
    const s = createSession({ font: accentedFont(families, users || 2), glyph });
    const at = () => s.font.glyphs['U0.accent0'].layers[s.state.master].components[1].transform[4];
    const before = at();
    const ms = medianFrame((i) => [{ op: 'moveAnchor', args: { id: 'a1', dx: i % 2 ? -1 : 1, dy: 0 } }], (steps) => s.canvas.commitSteps(steps, 'Nudge'));
    s.canvas.commitSteps([{ op: 'moveAnchor', args: { id: 'a1', dx: 7, dy: 0 } }], 'Nudge');
    assert.equal(at() - before, users ? 7 : 0, 'the accent follows its own base only');
    inside(t, `a nudge of ${glyph} with ${users} accents in ${Object.keys(s.font.glyphs).length} glyphs`, ms, limit);
    if (families === 1000) took.set(users, ms);
  }
  const times = took.get(100) / took.get(0);
  assert.ok(times < 5, `100 accents cost ${times.toFixed(1)} times what none do`);
});

// An act on one glyph costs nothing for the glyphs it does not touch: not for those of the font, nor for those of the open proposals. Looking
// through the proposals' glyphs once an act makes this 6.4 times the act with none open (2026-12-26); now it is 1.0 to 1.1 times.
test('a point put in from the canvas costs the same under 40 proposals on 2,000 other glyphs (#1034)', (t) => {
  const s = createSession({ font: createSampleFont(), glyph: 'v' }), names = Array.from({ length: 2000 }, (_, i) => `g${i}`);
  s.tools.edit(names.map((glyph) => ({ op: 'createGlyph', args: { glyph } })), { why: 'Many' });
  s.state.glyph = 'v';
  const insert = () => medianFrame(() => [{ op: 'insertNode', args: { segment: 's2', at: { t: 0.5 } } }], (steps) => s.canvas.commitSteps(steps, 'Insert'));
  const alone = insert();
  // One is made by an edit; the others are copies of it, each with a list of glyphs of its own, since making 20 takes 8 s.
  const { proposal } = s.tools.edit(names.map((glyph) => ({ op: 'setWidth', glyph, args: { width: 600 } })), { why: 'Wait', propose: true });
  const made = /** @type {any} */ (s.state.proposals.get(proposal));
  for (let k = 1; k < 40; k++) s.state.proposals.set(`$copy${k}`, { ...made, id: `$copy${k}`, before: { ...made.before }, after: { ...made.after } });
  assert.equal(s.state.proposals.size, 40);
  const seq = s.layer.seq, under = insert();
  assert.ok(s.layer.seq > seq);
  inside(t, 'an insert under 40 open proposals on 2,000 glyphs', under, 60);
  assert.ok(under / alone < 3, `40 proposals cost ${(under / alone).toFixed(1)} times what none do`);
});
