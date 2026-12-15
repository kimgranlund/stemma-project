// Type quality of an outline (src/measure/quality.js, #339): every built-in letter passes every row,
// and each row fails the flaw it names, on a drawing made to have only that flaw.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { outlineQuality } from '../src/measure/quality.js';
import { SKELETONS as BUILTIN_SKELETONS } from '../src/draw/skeletons.js';

let seq = 0;
const node = (/** @type {number} */ x, /** @type {number} */ y, type = 'corner') => ({ id: `n${++seq}`, x, y, kind: 'node', nodeType: type });
const handle = (/** @type {number} */ x, /** @type {number} */ y) => ({ id: `h${++seq}`, x, y, kind: 'handle' });
const layer = (/** @type {any[][]} */ ...paths) => ({ width: 600, paths: paths.map((points) => ({ id: `p${++seq}`, closed: true, points })) });
/** A rectangle, counterclockwise from its bottom left, as an outer path is drawn. */
const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => [node(x0, y0), node(x1, y0), node(x1, y1), node(x0, y1)];
const K = 0.5523;
/** A circle with smooth nodes at its four extremes, counterclockwise from the bottom. */
const circle = (/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ r) => [
  node(cx, cy - r, 'smooth'), handle(cx + K * r, cy - r), handle(cx + r, cy - K * r),
  node(cx + r, cy, 'smooth'), handle(cx + r, cy + K * r), handle(cx + K * r, cy + r),
  node(cx, cy + r, 'smooth'), handle(cx - K * r, cy + r), handle(cx - r, cy + K * r),
  node(cx - r, cy, 'smooth'), handle(cx - r, cy - K * r), handle(cx - K * r, cy - r),
];
const failing = (/** @type {any} */ l, opts = {}) => outlineQuality(l, opts).failing;
const row = (/** @type {any} */ l, /** @type {string} */ check, opts = {}) => outlineQuality(l, opts).rows.find((r) => r.check === check);

test('every built-in letter, drawn in both masters, passes every quality row', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const letters = Object.keys(BUILTIN_SKELETONS);
  assert.ok(letters.length >= 20, `${letters.length} built-in letters`);
  for (const g of letters) {
    await runCommand(s, `draw ${g}${s.font.glyphs[g] ? ' --replace' : ''}`);
    for (const m of Object.keys(s.font.glyphs[g].layers)) assert.deepEqual(failing(s.font.glyphs[g].layers[m]), [], `${g} in ${m}`);
  }
});

test('the stems of the built-in n, h, m and u are judged in both masters, not skipped', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  for (const g of ['n', 'h', 'm', 'u']) {
    await runCommand(s, `draw ${g}${s.font.glyphs[g] ? ' --replace' : ''}`);
    for (const m of Object.keys(s.font.glyphs[g].layers)) assert.equal(row(s.font.glyphs[g].layers[m], 'stems')?.pass, true, `${g} in ${m}: ${JSON.stringify(row(s.font.glyphs[g].layers[m], 'stems'))}`);
  }
});

test('a short arch stem 30 units heavier than its ascender stem fails, and names its nodes; 40 beside 41 passes', () => {
  const tall = rect(0, 0, 110, 750), arch = rect(300, 0, 440, 300);
  const r = row(layer(tall, arch), 'stems');
  assert.equal(r?.pass, false);
  assert.ok(r?.at.length && r.at.every((id) => arch.some((p) => p.id === id) || tall.some((p) => p.id === id)), JSON.stringify(r));
  assert.equal(row(layer(rect(0, 0, 40, 700), rect(300, 0, 341, 700)), 'stems')?.pass, true, 'one unit apart is rounding');
});

test('two matching stems pass; one stem 25% heavier fails stems; one stem is not judged', () => {
  assert.equal(row(layer(rect(0, 0, 80, 700), rect(300, 0, 380, 700)), 'stems')?.pass, true);
  const heavy = row(layer(rect(0, 0, 80, 700), rect(300, 0, 400, 700)), 'stems');
  assert.equal(heavy?.pass, false);
  assert.equal(heavy?.value, 0.222, '(100 - 80) / 90');
  assert.equal(row(layer(rect(0, 0, 80, 700)), 'stems')?.pass, null);
});

test('a node on a straight line, or a smooth node mid-curve that is no extreme or inflection, is over the node budget', () => {
  assert.deepEqual(failing(layer(rect(0, 0, 80, 700))), []);
  const extra = node(80, 350);
  const r = row(layer([node(0, 0), node(80, 0), extra, node(80, 700), node(0, 700)]), 'nodes');
  assert.deepEqual(r?.at, [extra.id]);
  // A circle's bottom-right quarter split exactly at t = 0.5: the new node is smooth but no extreme.
  const c = circle(300, 300, 200);
  const [p0, p1, p2, p3] = [c[0], c[1], c[2], c[3]];
  const mid = (/** @type {any} */ a, /** @type {any} */ b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const a1 = mid(p0, p1), b = mid(p1, p2), c2 = mid(p2, p3), a2 = mid(a1, b), b1 = mid(b, c2), m = mid(a2, b1);
  const split = node(m.x, m.y, 'smooth');
  const cut = [c[0], handle(a1.x, a1.y), handle(a2.x, a2.y), split, handle(b1.x, b1.y), handle(c2.x, c2.y), ...c.slice(3)];
  assert.deepEqual(failing(layer(c)), [], 'the circle alone is clean');
  assert.deepEqual(row(layer(cut), 'nodes')?.at, [split.id]);
  assert.deepEqual(row(layer(cut), 'extremes')?.pass, true, 'the split keeps the extremes');
});

test('a smooth node whose handles are not in line is a kink: smoothness fails at that node', () => {
  const c = circle(300, 300, 200);
  c[4] = handle(c[4].x + 40, c[4].y); // the right extreme's outgoing handle swings out
  const r = row(layer(c), 'smoothness');
  assert.equal(r?.pass, false);
  assert.deepEqual(r?.at, [c[3].id]);
});

test('a curve with an extreme inside it, and a handle past its triangle, fail extremes and handles', () => {
  // A quarter from the bottom to the right extreme whose handles overshoot downwards and outwards.
  const bulge = [node(0, 0), node(300, 0, 'smooth'), handle(500, -120), handle(560, 160), node(400, 300, 'smooth'), node(0, 300)];
  const f = failing(layer(bulge));
  assert.ok(f.includes('extremes'), f.join(', '));
  const past = [node(0, 0), node(300, 0), handle(300, 420), handle(100, 300), node(0, 300)];
  assert.equal(row(layer(past), 'handles')?.pass, false);
});

test('a short step in an edge between corners that turn opposite ways is a notch; a long one is not', () => {
  const step = (/** @type {number} */ depth) => [node(0, 0), node(80, 0), node(80, 700), node(0, 700), node(0, 360), node(depth, 360), node(depth, 340), node(0, 340)];
  const r = row(layer(step(8)), 'notches', { stem: 80 });
  assert.equal(r?.pass, false);
  assert.equal(r?.value, 4, 'both corners of each short edge of the step');
  assert.equal(row(layer(step(8)), 'notches', { stem: 20 })?.pass, true, 'under a quarter of a 20-unit stem it is 5 units: an 8-unit step is drawn on purpose');
});

test('a node where a curve runs on straight (zero curvature on one side) is an inflection, not an extra node', () => {
  // A curve that ends running straight along a slant (its last two handles in line with the node), then a
  // curve that bends on from there: no extreme at the node, and zero curvature on its incoming side.
  const mid = node(200, 300, 'smooth');
  const s = [node(0, 0), handle(160, 180), handle(180, 240), mid, handle(220, 360), handle(400, 500), node(400, 600), node(0, 600)];
  assert.ok(!row(layer(s), 'nodes')?.at.includes(mid.id), JSON.stringify(row(layer(s), 'nodes')));
});

test('a smooth node with short handles rounded to whole units is not a kink', () => {
  // Handles 15 and 40 units long, each rounded off its line by under a unit: about 3.5 degrees of turn.
  const n0 = node(100, 100, 'smooth');
  const s = [node(0, 0), handle(40, 30), handle(89, 89), n0, handle(111, 110), handle(150, 200), node(200, 200), node(0, 200)];
  assert.ok(!row(layer(s), 'smoothness')?.at.includes(n0.id), JSON.stringify(row(layer(s), 'smoothness')));
  const bent = [node(0, 0), handle(40, 30), handle(80, 80), n0, handle(130, 105), handle(150, 200), node(200, 200), node(0, 200)];
  assert.ok(row(layer(bent), 'smoothness')?.at.includes(n0.id), 'a real kink still fails');
});
