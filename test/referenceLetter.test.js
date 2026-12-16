// reference letter (src/reference/letter.js, docs/design/reference-images.md): a letter measured
// in pens, on the piece and on the drawing, and the drawing scored against the piece facet by
// facet. A synthetic H stands in for the piece: stems 100, counter 180, a bar 100 thick at 380
// that runs 60 past the left stem, cap height 700, rendered with a pen of 10 px.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { measureLetter, letterFacets, scoreLetter } from '../src/reference/letter.js';
import { renderPNG, counterclockwise } from './fixtures/referenceShapes.js';

const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const PIECE_H = [rect(0, 0, 100, 700), rect(280, 0, 380, 700), rect(-60, 330, 380, 430)];
const REGION = [10, 5, 70, 95];

async function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const bytes = await renderPNG(PIECE_H, { width: 80, height: 100, k: 0.1, ox: 20, oy: 85 });
  const att = await makeAttachment({ bytes, width: 80, height: 100, name: 'h.png' });
  shelf.keep(att);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  return { session, run, image: `sha256:${att.hash}` };
}

const H_SKELETON = { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [
  { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['0 - spur', 380], ['W - stem/2', 380]], width: 'thin', cap: 'butt' }] };

const system = (/** @type {Record<string, number>} */ values) => `edit [{"op":"setSystem","args":{"case":"upper","values":${JSON.stringify({ stem: 100, thin: 100, sbStraight: 100, ...values })},"terminal":"butt"}}] -- the piece's system`;

test('reference letter reads the piece in pens: stems, counter, bar height and spur', async () => {
  const { run, image } = await setup();
  const m = await run(`reference {"action":"letter","image":"${image}","region":${JSON.stringify(REGION)}}`);
  assert.ok(Math.abs(m.pen.pixels - 10) <= 1, `pen ${m.pen.pixels} px`);
  assert.equal(m.stems.length, 2);
  for (const s of m.stems) assert.ok(Math.abs(s.width.pens - 1) <= 0.15, `stem ${s.width.pens}`);
  assert.ok(Math.abs(m.counters[0].pens - 1.8) <= 0.2, `counter ${m.counters[0].pens}`);
  assert.equal(m.bars.length, 1);
  assert.ok(Math.abs(m.bars[0].at - 380 / 700) <= 0.03, `bar at ${m.bars[0].at}`);
  assert.ok(Math.abs(m.bars[0].spur[0].pens - 0.6) <= 0.2, `left spur ${m.bars[0].spur[0].pens}`);
  assert.ok(m.bars[0].spur[1].pens <= 0.15, 'no spur on the right');
  assert.equal(m.round, null);
  assert.equal(m.facets['counter 1'], m.counters[0].pens);
});

test('reference letter scores a drawn H against the piece: right spec within, wrong counter flagged', async () => {
  const { run, image } = await setup();
  const against = JSON.stringify({ image, region: REGION });
  await run(system({ counter: 180, spur: 60 }));
  await run(`draw H --replace --skeleton '${JSON.stringify(H_SKELETON)}'`);
  let r = await run(`reference {"action":"letter","glyph":"H","against":${against}}`);
  assert.equal(r.matched, r.scored, JSON.stringify(r.rows));
  assert.ok(r.error < 1, `error ${r.error}`);
  await run(system({ counter: 300, spur: 60 }));
  await run(`draw H --replace --skeleton '${JSON.stringify(H_SKELETON)}'`);
  r = await run(`reference {"action":"letter","glyph":"H","against":${against}}`);
  const counter = r.rows.find((/** @type {{ facet: string }} */ x) => x.facet === 'counter 1');
  assert.equal(counter.within, false, 'a counter 120 units too wide is out');
  assert.ok(counter.off > 0.9);
});

test('scoreLetter keeps structure apart from numbers: a missing bar is listed, not scored', () => {
  const piece = { width: 4, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1.8, 'bar 1 height': 0.46 };
  const drawn = { width: 4.1, 'stem 1': 1, 'stem 2': 1.05, 'counter 1': 1.9 };
  const s = scoreLetter(drawn, piece);
  assert.equal(s.scored, 4);
  assert.equal(s.matched, 4);
  assert.deepEqual(s.missing, ['bar 1 height']);
  assert.deepEqual(s.extra, []);
});

test('measureLetter reads a ring as a round, not as stems and bars', () => {
  const W = 60, H = 60, mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const d = Math.hypot(x + 0.5 - 30, y + 0.5 - 30); if (d <= 28 && d >= 22) mask[y * W + x] = 1; }
  const m = measureLetter(mask, W, H, { x0: 0, y0: 0, x1: W, y1: H });
  assert.equal(m.round, 'circle');
  assert.ok(letterFacets(m)['side 1'] > 0);
});

/** A ring 60 px across, 6 px thick, with these extra pixels of ink in it. */
function ringWith(/** @type {[number, number][]} */ extra) {
  const W = 60, H = 60, mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const d = Math.hypot(x + 0.5 - 30, y + 0.5 - 30); if (d <= 28 && d >= 22) mask[y * W + x] = 1; }
  for (const [x, y] of extra) mask[y * W + x] = 1;
  return measureLetter(mask, W, H, { x0: 0, y0: 0, x1: W, y1: H });
}

// A dry-brush speck in the counter (#454): 1 px tall and 3 px wide, on the counter's centre column
// at about a quarter of the height. Its row runs on three times its thickness, so the twice-thickness
// test passes it, and before the column floor it was a third bar and the ring stopped being round.
test('measureLetter reads a ring with a 1 px speck in its counter as a round', () => {
  const m = ringWith([[29, 44], [30, 44], [31, 44]]);
  assert.equal(m.round, 'circle');
});

// The floor is a noise floor, not a size test: a whisker 2 px tall and 4 px wide is still a bar.
test('measureLetter still reads a 2 px whisker in a ring\'s counter as a bar, the column floor\'s limit', () => {
  const m = ringWith([28, 29, 30, 31].flatMap((x) => /** @type {[number, number][]} */ ([[x, 44], [x, 45]])));
  assert.equal(m.round, null);
  assert.equal(/** @type {any} */ (m).bars.length, 3);
});

test('reference letter refuses region and glyph without against, instead of reading one and ignoring the other', async () => {
  const { run, image } = await setup();
  await assert.rejects(run(`reference {"action":"letter","glyph":"H","image":"${image}","region":${JSON.stringify(REGION)}}`), /against/);
});

test('measureLetter reads one bar across three stems even when one segment sits a pixel higher', () => {
  // Three stems 6 px wide with two counters; the bar is 9 px thick, its right segment one pixel higher.
  const W = 60, H = 80, mask = new Uint8Array(W * H);
  const fill = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[y * W + x] = 1; };
  fill(0, 0, 6, H); fill(27, 0, 33, H); fill(54, 0, 60, H);
  fill(6, 30, 27, 39); fill(33, 29, 54, 38);
  const m = measureLetter(mask, W, H, { x0: 0, y0: 0, x1: W, y1: H });
  assert.equal(m.bars?.length, 1, JSON.stringify(m.bars));
});

const N_SKELETON = { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [
  { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['stem/2', 'H'], ['W - stem/2', 0]], width: 'stem', cap: 'horizontal' }] };

test('a diagonal does not skew the pen: a drawn N reads its stems as one pen', async () => {
  const { run } = await setup();
  await run(system({ counter: 180 }));
  await run(`draw N --replace --skeleton '${JSON.stringify(N_SKELETON)}'`);
  const m = await run('reference {"action":"letter","glyph":"N"}');
  assert.ok(Math.abs(m.pen.units - 100) <= 2, `pen ${m.pen.units} units`);
  assert.ok(Math.abs(m.width.pens - 3.8) <= 0.1, `width ${m.width.pens} pens`);
});

test('an N scored against a render of the same N, with no pen given, is within on every facet', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  // The piece: stems 100, counter 180, a diagonal 100 wide from top left to bottom right, rendered at 10 px a pen.
  const d = 100 / Math.sin(Math.atan2(700, 280)) / 2;
  // All three contours run the same way, so where the diagonal overlaps a stem the ink adds up rather than cancelling.
  const piece = [rect(0, 0, 100, 700), rect(280, 0, 380, 700), [[50 - d, 700], [50 + d, 700], [330 + d, 0], [330 - d, 0]]].map(counterclockwise);
  const bytes = await renderPNG(piece, { width: 80, height: 100, k: 0.1, ox: 20, oy: 85 });
  const att = await makeAttachment({ bytes, width: 80, height: 100, name: 'n.png' });
  shelf.keep(att);
  await run(system({ counter: 180 }));
  await run(`draw N --replace --skeleton '${JSON.stringify(N_SKELETON)}'`);
  const r = await run(`reference {"action":"letter","glyph":"N","against":{"image":"sha256:${att.hash}","region":${JSON.stringify(REGION)}}}`);
  assert.equal(r.matched, r.scored, JSON.stringify(r.rows));
});

test('a Z keeps its pen: one stem run (the diagonal) and two bars read the bars\' width', () => {
  const W = 110, H = 100, pen = 10, mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const bar = y < pen || y >= H - pen;
    // The diagonal from top right to bottom left, 10 px wide measured square to it.
    const t = y / H, cx = (W - pen / 2) - t * (W - pen), half = (pen / 2) / Math.sin(Math.atan2(H, W - pen));
    if (bar || Math.abs(x + 0.5 - cx) <= half) mask[y * W + x] = 1;
  }
  const m = measureLetter(mask, W, H, { x0: 0, y0: 0, x1: W, y1: H });
  assert.ok(Math.abs((m.pen?.pixels ?? 0) - pen) <= 0.5, `pen ${m.pen?.pixels}`);
});

test('an E reads the same pen from its stem and its arms', () => {
  const W = 50, H = 100, mask = new Uint8Array(W * H);
  const fill = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[y * W + x] = 1; };
  fill(0, 0, 10, H); fill(10, 0, 50, 10); fill(10, 45, 40, 55); fill(10, 90, 50, 100);
  const m = measureLetter(mask, W, H, { x0: 0, y0: 0, x1: W, y1: H });
  assert.equal(m.pen?.pixels, 10);
  assert.equal(m.bars?.length, 3);
});
