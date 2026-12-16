// system fit (src/agent/systemFit.js) on synthetic lettering pieces with known true values
// (docs/design/lettering-seeds.md, Decisions, "system fit on synthetic pieces"): what the fit
// recovers, what the held-out verdict says, and where it cannot recover a value yet. Each piece is
// built from rectangles, slabs and circular bands, never from the drawing code, and rendered like a
// scan; the spec starts away from the truth and the letters are drawn from skeletons or recipes.
// Where the fit cannot recover something, the test asserts what it does today and says why.
// Runtimes measured on Node 22, one run: 0.2 to 6.6 s a test, 40 s the file (26 s before the plateau walk of issue #381); rendering the piece is a part of each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { renderPNG, slab, counterclockwise, arcBand, ring } from './fixtures/referenceShapes.js';

/** @typedef {number[][][]} Contours */
const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => counterclockwise([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const shift = (/** @type {Contours} */ cs, /** @type {number} */ dx) => cs.map((c) => c.map(([x, y]) => [x + dx, y]));

// The capitals, in font units with a 100 stem: c is the counter, t the thin, d the diagonal's width.
const H = (/** @type {number} */ c, /** @type {number} */ t, bar = true) => [rect(0, 0, 100, 700), rect(100 + c, 0, 200 + c, 700), ...(bar ? [rect(100, 380 - t / 2, 100 + c, 380 + t / 2)] : [])];
const E = (/** @type {number} */ t, mid = true) => [rect(0, 0, 100, 700), rect(100, 700 - t, 400, 700), ...(mid ? [rect(100, 380 - t / 2, 350, 380 + t / 2)] : []), rect(100, 0, 400, t)];
const F = (/** @type {number} */ t) => [rect(0, 0, 100, 700), rect(100, 700 - t, 400, 700), rect(100, 380 - t / 2, 350, 380 + t / 2)];
const L = (/** @type {number} */ t) => [rect(0, 0, 100, 700), rect(100, 0, 400, t)];
const T = (/** @type {number} */ t) => [rect(170, 0, 270, 700), rect(0, 700 - t, 440, 700)];
const N = (/** @type {number} */ c, /** @type {number} */ d) => [rect(0, 0, 100, 700), rect(180 + c, 0, 280 + c, 700), slab(50, 700, 230 + c, 0, d)];

const stemAt = (/** @type {string} */ x) => ({ points: [[x, 0], [x, 'H']], width: 'stem', cap: 'horizontal' });
const bar = (/** @type {number | string} */ y, /** @type {number | string} */ a, /** @type {string} */ b) => ({ points: [[a, y], [b, y]], width: 'thin', cap: 'butt' });
// counter answers to H and N (their widths count it), thin to every bar, diag to N alone.
const CAPITALS = /** @type {Record<string, any>} */ ({
  H: { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), stemAt('W - stem/2'), bar(380, 'stem', 'W - stem')] },
  E: { case: 'upper', width: '400', sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), bar('H - thin/2', 'stem', 'W'), bar(380, 'stem', 'W - 50'), bar('thin/2', 'stem', 'W')] },
  F: { case: 'upper', width: '400', sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), bar('H - thin/2', 'stem', 'W'), bar(380, 'stem', 'W - 50')] },
  L: { case: 'upper', width: '400', sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), bar('thin/2', 'stem', 'W')] },
  T: { case: 'upper', width: '440', sides: ['straight', 'straight'], strokes: [stemAt('W/2'), bar('H - thin/2', 0, 'W')] },
  N: { case: 'upper', width: '2*stem + counter + 80', sides: ['straight', 'straight'], strokes: [stemAt('stem/2'), stemAt('W - stem/2'), { points: [['stem/2', 'H'], ['W - stem/2', 0]], width: 'diag', cap: 'horizontal' }] },
});
const START = 'system set stem=100 thin=100 diag=100 counter=180 sbStraight=100 --case upper -- the spec before the fit';
const only = (/** @type {string} */ letters) => Object.fromEntries([...letters].map((g) => [g, CAPITALS[g]]));

/**
 * A piece and a session with its letters drawn: the copies set side by side, one slot each, at k
 * pixels a unit (0.1 is a 10 px pen for a 100 stem).
 * @param {{ copies: [string, Contours][], setup: string[], skeletons?: Record<string, any>, draws?: string[], k?: number, slot?: number, pen?: number }} o
 */
async function build({ copies, setup, skeletons = {}, draws = [], k = 0.1, slot = 700, pen }) {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const ox = 20, top = 15, height = Math.ceil(700 * k) + 30, width = Math.ceil(ox + copies.length * slot * k + 20);
  const bytes = await renderPNG(copies.flatMap(([, cs], i) => shift(cs, i * slot)), { width, height, k, ox, oy: top + 700 * k });
  const att = await makeAttachment({ bytes, width, height, name: 'piece.png' });
  shelf.keep(att);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  for (const line of setup) await run(line);
  for (const [g, sk] of Object.entries(skeletons)) await run(`draw ${g} --replace --skeleton '${JSON.stringify(sk)}'`);
  for (const g of draws) await run(`draw ${g} --replace`);
  /** @type {Record<string, number[][]>} */
  const letters = {};
  copies.forEach(([g], i) => { (letters[g] ??= []).push([Math.round(ox + i * slot * k - 5), 2, Math.round(ox + (i + 1) * slot * k - 5), height - 2]); });
  const piece = { image: `sha256:${att.hash}`, ...(pen ? { pen } : {}), letters };
  const fit = async (kase = 'upper') => run(`system fit --case ${kase} --piece '${JSON.stringify(piece)}'`);
  return { session, run, piece, fit };
}
const near = (/** @type {number} */ got, /** @type {number} */ want, /** @type {number} */ tol, /** @type {string} */ what) => assert.ok(Math.abs(got - want) <= tol, `${what} ${got}, want ${want} ± ${tol}`);

// Piece 1. True thin 80, counter 240, diag 90; the spec starts at 100, 180, 100. Copies differ by a
// few units; one H's counter is 60 wider (a value outlier) and one E has no middle arm (a structure
// outlier). Measured: thin 81, counter 237, diag 94, held-out 0.38 → 0.05. About 6.6 s.
test('capitals with letterer\'s noise and two outliers: thin, counter and diag come back within 10 units, confirmed on held-out letters', async () => {
  const { run, piece, fit } = await build({
    pen: 10, setup: [START], skeletons: CAPITALS,
    copies: [['H', H(240, 80)], ['H', H(236, 84)], ['H', H(300, 80)], ['E', E(80)], ['E', E(84)], ['E', E(78, false)], ['F', F(80)], ['F', F(78)],
      ['L', L(80)], ['L', L(82)], ['T', T(80)], ['T', T(76)], ['N', N(240, 90)], ['N', N(244, 94)]],
  });
  const r = await fit();
  near(r.values.thin.to, 80, 10, 'thin');
  near(r.values.counter.to, 240, 10, 'counter');
  near(r.values.diag.to, 90, 10, 'diag');
  assert.deepEqual([r.values.thin.from, r.values.counter.from, r.values.diag.from], [100, 180, 100]);
  assert.deepEqual([...r.values.thin.answeredBy].sort(), ['E', 'F', 'H', 'L', 'T']);
  assert.deepEqual([...r.values.counter.answeredBy].sort(), ['H', 'N']);
  assert.equal(r.values.thin.judged, 'judged');
  assert.equal(r.values.counter.judged, 'judged');
  // Only N has a diagonal, so no held-out letter can test diag: the fit says so and the line carries a caution.
  assert.match(r.values.diag.judged, /^not judged: only N/);
  assert.match(r.caution, /no held-out letter tests diag/);
  assert.match(r.verdict, /^better on letters it did not see/);
  assert.ok(r.heldOut.before >= 0.3 && r.heldOut.after <= 0.1, JSON.stringify(r.heldOut));
  for (const [g, h] of Object.entries(r.heldOut.letters)) assert.ok(h.after < h.before, `${g} held out: ${JSON.stringify(h)}`);
  assert.match(r.line, /^system set thin=\d+ diag=\d+ counter=\d+ --case upper --master Light -- fit to H E F L T N of the piece$/);
  // The line, run and redrawn, leaves no system facet off.
  await run(r.line);
  await run(r.then);
  assert.deepEqual((await run(`system score --piece '${JSON.stringify(piece)}'`)).systemOff, []);
});

// Piece 2, the negative control: drawn at the starting spec, once exactly and once with copies a
// few units either side of it. The fit must offer no line. Measured: held-out 0.01 → 0.01 and
// 0.04 → 0.04, every value within 1 unit of where it started. About 4.3 s for the two.
test('negative control: a piece drawn at the starting spec gets no line, exact or with a few units of noise', async () => {
  const exact = /** @type {[string, Contours][]} */ ([['H', H(180, 100)], ['H', H(180, 100)], ['E', E(100)], ['E', E(100)], ['F', F(100)], ['L', L(100)], ['T', T(100)], ['N', N(180, 100)], ['N', N(180, 100)]]);
  const noisy = /** @type {[string, Contours][]} */ ([['H', H(180, 100)], ['H', H(184, 96)], ['H', H(176, 102)], ['E', E(100)], ['E', E(104)], ['F', F(100)], ['F', F(97)],
    ['L', L(100)], ['L', L(103)], ['T', T(100)], ['T', T(98)], ['N', N(180, 100)], ['N', N(184, 97)]]);
  for (const copies of [exact, noisy]) {
    const r = await (await build({ pen: 10, setup: [START], skeletons: CAPITALS, copies })).fit();
    assert.equal(r.line, null, 'no line is offered');
    assert.ok(!('then' in r) && !('caution' in r));
    assert.match(r.verdict, /^no better than the noise/);
    assert.match(r.note, /already fits/);
    assert.ok(r.heldOut.before <= 0.1 && r.heldOut.after <= 0.1, JSON.stringify(r.heldOut));
    for (const [k, v] of Object.entries(r.values)) near(v.to, v.from, 4, k);
  }
});

// Piece 3. n m h u from letter recipes over the built-in arch part (src/core/parts.js), stem 100,
// x-height 500, true counter 240 (copies ± 4), spec counter 180. The reader has no arch facet: it
// reads an arch letter as stems with a counter between them and the crown as a bar one pen thick.
// That is enough for counter (measured 237, held-out 0.53 → 0.10), and only counter: nothing in
// these letters answers to thin, so the crown's "bar thickness" seeds nothing, and the fit could
// not tell an arch whose crown is thinner, higher or squarer from this one. About 2.9 s.
const arch = (/** @type {number} */ l, /** @type {number} */ r, top = 500) => {
  const R = (r - l) / 2, spring = top - 50 - R;
  return [rect(l - 50, 0, l + 50, spring), rect(r - 50, 0, r + 50, spring), counterclockwise(arcBand(l + R, spring, R + 50, R - 50, 0, Math.PI, 16))];
};
const turned = (/** @type {Contours} */ cs, /** @type {number} */ W) => cs.map((c) => counterclockwise(c.map(([x, y]) => [W - x, 500 - y])));
const LOWER = {
  n: (/** @type {number} */ c) => arch(50, 150 + c),
  m: (/** @type {number} */ c) => [...arch(50, 150 + c), ...arch(150 + c, 250 + 2 * c)],
  h: (/** @type {number} */ c) => [...arch(50, 150 + c), rect(0, 0, 100, 700)],
  u: (/** @type {number} */ c) => turned(arch(50, 150 + c), 200 + c),
};
const RECIPES = {
  n: { case: 'lower', stems: 2, counters: 1, use: [{ part: 'arch', left: 's1', right: 's2' }] },
  m: { like: 'n', stems: 3, counters: 2, add: [{ part: 'arch', left: 's2', right: 's3' }] },
  h: { like: 'n', top: 'asc', add: [{ part: 'stem', x: 's1', top: 'asc' }] },
  u: { like: 'n', turn: true },
};
test('lowercase from arches: the fit reads n m h u as stems and a counter and recovers the counter, and has no facet for the arch itself', async () => {
  const { run, piece, fit } = await build({
    pen: 10, slot: 900, draws: ['n', 'm', 'h', 'u'],
    setup: [`edit [{"op":"setSystem","args":{"case":"lower","values":{"stem":100,"counter":180,"sbStraight":40},"letters":${JSON.stringify(RECIPES)}}}]`],
    copies: [['n', LOWER.n(240)], ['n', LOWER.n(244)], ['m', LOWER.m(240)], ['m', LOWER.m(236)], ['h', LOWER.h(240)], ['h', LOWER.h(242)], ['u', LOWER.u(240)], ['u', LOWER.u(238)]],
  });
  const read = await run(`reference {"action":"letter","image":"${piece.image}","region":${JSON.stringify(piece.letters.n[0])},"pen":10}`);
  assert.deepEqual(Object.keys(read.facets).filter((f) => !/^bar 1 /.test(f)), ['height', 'width', 'stem 1', 'stem 2', 'counter 1'], 'an n is two stems and a counter');
  assert.equal(read.facets['bar 1 thickness'], 1, 'and its crown reads as a bar one pen thick');
  const r = await fit('lower');
  assert.deepEqual(Object.keys(r.values), ['counter'], 'counter is the only value these letters answer to');
  assert.deepEqual([...r.values.counter.answeredBy].sort(), ['h', 'm', 'n', 'u']);
  assert.equal(r.values.counter.from, 180);
  near(r.values.counter.to, 240, 10, 'counter');
  assert.equal(r.values.counter.judged, 'judged');
  assert.match(r.verdict, /^better on letters it did not see/);
  assert.ok(r.heldOut.before >= 0.4 && r.heldOut.after <= 0.2, JSON.stringify(r.heldOut));
  assert.match(r.line, /^system set counter=\d+ --case lower --master Light -- fit to n m h u of the piece$/);
  assert.ok(!('caution' in r));
});

// Piece 4. A circular O and a D from the stem and bowl parts, true roundStem 120 (copies 120 and
// 124, 120 and 117), spec roundStem 100; counter 300 is true and stays. Both letters read as rounds
// (side 1, side 2, counter), so O and D each test the value fitted on the other. Measured:
// roundStem 124, held-out 0.86 → 0.24. About 1.9 s.
const O = (/** @type {number} */ rs) => ring(350, 350, 350, 350 - rs, 64);
const D = (/** @type {number} */ rs, /** @type {number} */ c) => {
  const turn = 100 + c + rs - 350;
  return [rect(0, 0, 100, 700), rect(50, 700 - rs, turn, 700), rect(50, 0, turn, rs), counterclockwise(arcBand(turn, 350, 350, 350 - rs, -Math.PI / 2, Math.PI / 2, 48))];
};
const half = '(H/2 - roundStem/2)';
const ROUNDS = {
  // A monoline circle: four smooth nodes with handles k of the radius, roundStem wide all round.
  O: { case: 'upper', width: '700', sides: ['round', 'round'], strokes: [{ closed: true, width: 'roundStem', points: [
    ['W/2', 'roundStem/2', 'smooth'], [`W/2 + k*${half}`, 'roundStem/2', 'o'], ['W - roundStem/2', `H/2 - k*${half}`, 'o'],
    ['W - roundStem/2', 'H/2', 'smooth'], ['W - roundStem/2', `H/2 + k*${half}`, 'o'], [`W/2 + k*${half}`, 'H - roundStem/2', 'o'],
    ['W/2', 'H - roundStem/2', 'smooth'], [`W/2 - k*${half}`, 'H - roundStem/2', 'o'], ['roundStem/2', `H/2 + k*${half}`, 'o'],
    ['roundStem/2', 'H/2', 'smooth'], ['roundStem/2', `H/2 - k*${half}`, 'o'], [`W/2 - k*${half}`, 'roundStem/2', 'o']] }] },
  D: { case: 'upper', width: 'stem + counter + roundStem', sides: ['straight', 'round'], strokes: [{ part: 'stem', x: 'stem/2' }, { part: 'bowl', x: 'stem/2', right: 'W - roundStem/2' }] },
};
const ROUND_START = 'system set stem=100 thin=100 roundStem=100 counter=300 sbStraight=100 --case upper -- the spec before the fit';
test('round letters: O and D recover a roundStem heavier than the stem, each confirming the other, and leave the counter alone', async () => {
  const { fit } = await build({ pen: 10, slot: 900, setup: [ROUND_START], skeletons: ROUNDS, copies: [['O', O(120)], ['O', O(124)], ['D', D(120, 300)], ['D', D(117, 304)]] });
  const r = await fit();
  assert.equal(r.values.roundStem.from, 100);
  near(r.values.roundStem.to, 120, 10, 'roundStem');
  assert.deepEqual([...r.values.roundStem.answeredBy].sort(), ['D', 'O']);
  assert.equal(r.values.roundStem.judged, 'judged');
  assert.equal(r.values.roundStem.seededFrom, 'the piece\'s pooled facet');
  near(r.values.counter.to, 300, 4, 'counter');
  assert.match(r.values.counter.judged, /^not judged: only D/);
  assert.match(r.verdict, /^better on letters it did not see/);
  assert.ok(r.heldOut.letters.O.after < r.heldOut.letters.O.before && r.heldOut.letters.D.after < r.heldOut.letters.D.before, JSON.stringify(r.heldOut));
  assert.match(r.line, /^system set roundStem=\d+ --case upper --master Light -- fit to O D of the piece$/);
});

// Found with piece 4 (issue #381). The reader calls a letter round only when its outer shape fills
// under 0.86 of its box (src/reference/letter.js, `round`). This D is stem + counter + roundStem wide:
// at roundStem 140 it is 540 wide and fills 0.861, so the piece's D reads as two stems and two bars,
// while the drawing at 100, 500 wide, reads as a round. No facet is shared and every candidate up to
// 130 costs the most a miss can (4): a plateau. The descent used to halve its step there and stop
// where it started, with a note that the spec already fits. It now walks on across the plateau,
// doubling its stride, finds 150 shares the piece's structure, and descends from there. Measured:
// roundStem 144 (copies 140 and 137), error 4 → 0.04. Since #454 a round and a stem reading are
// scored on what both name (sides as stems, the counter as counter 1), so the start is no plateau
// (0.53) and the fit still lands on 144, error 0.05. About 0.8 s.
test('a D that reads as a round when drawn and as stems and bars in the piece: both are scored on the stems and counter they share, and the fit finds the round stem', async () => {
  const { run, piece, fit } = await build({ pen: 10, slot: 900, setup: [ROUND_START], skeletons: { D: ROUNDS.D }, copies: [['D', D(140, 300)], ['D', D(137, 304)]] });
  const inPiece = (await run(`reference {"action":"letter","image":"${piece.image}","region":${JSON.stringify(piece.letters.D[0])},"pen":10}`)).facets;
  assert.ok('stem 2' in inPiece && !('side 2' in inPiece), 'the piece\'s D reads as stems and bars');
  const sc = await run(`system score --piece '${JSON.stringify(piece)}'`);
  assert.deepEqual([sc.letters.D.reading.piece, sc.letters.D.reading.drawing], ['stems', 'round'], 'the drawn D reads as a round');
  const r = await fit();
  assert.ok(r.error.before > 0.4 && r.error.before < 4, `error before ${r.error.before}: scored on the stems and counter both readings name, not 4`);
  assert.ok(r.error.after <= 0.5, `error after ${r.error.after}`);
  near(r.values.roundStem.to, 140, 10, 'roundStem');
  assert.match(r.line, /^system set roundStem=\d+ --case upper --master Light -- fit to D of the piece$/);
  assert.ok(!('structureDiffers' in r), 'at the values proposed the drawing and the piece agree');
});

// When nothing the fit moves can lower the error, it must not say the spec fits (issue #381). An H
// whose piece has no bar, at the spec's own counter: the drawing's bar is a facet only the drawing
// has, which no spec value takes away, so every candidate costs the same and no line is offered. The
// note says the spec does not fit and names the bar; a negative control above (piece 2) keeps
// "already fits" for a piece the spec does fit. About 0.2 s.
test('a fit stuck on a structure no value changes says the spec does not fit, and names what differs', async () => {
  const { fit } = await build({ pen: 10, setup: [START], skeletons: only('H'), copies: [['H', H(180, 100, false)], ['H', H(180, 100, false)]] });
  const r = await fit();
  assert.equal(r.line, null);
  assert.ok(r.error.after > 1, `error after ${r.error.after}`);
  assert.doesNotMatch(r.note, /already fits/);
  assert.match(r.note, /spec does not fit: the drawing and the piece differ in structure \(H has bar 1 [^)]*only in the drawing\)/);
  assert.ok(r.structureDiffers.H.onlyInDrawing.some((/** @type {string} */ f) => /^bar 1 /.test(f)), JSON.stringify(r.structureDiffers));
});

// The review of #381 found that a walk which took the first value to cross a structure threshold
// could take the wrong one: roundStem is tried before counter, so a D whose true counter is wide
// (340) and whose round stem is the spec's (100) came back roundStem 144, counter 288. Every flat value
// and direction is now walked and descended from, and the lowest wins, so key order does not decide.
// Measured: counter 338, roundStem 100, error 4 → 0.07. About 0.9 s.
test('a D whose counter, not its round stem, crosses the round threshold: the fit moves the counter', async () => {
  const { fit } = await build({ pen: 10, slot: 900, setup: [ROUND_START], skeletons: { D: ROUNDS.D }, copies: [['D', D(100, 340)], ['D', D(100, 344)]] });
  const r = await fit();
  near(r.values.counter.to, 342, 10, 'counter');
  near(r.values.roundStem.to, 100, 8, 'roundStem');
  assert.ok(r.error.after <= 0.3, `error after ${r.error.after}`);
});

// A walk ends at the bound, not at the first ripple: an N alone whose counter (520) is far from the
// spec (180) costs about the same, with small ripples, until the drawing's counter nears the piece's.
// Measured: counter 517, error 1.07 → 0.07. About 0.8 s.
test('a counter far from the spec across a rippled plateau: the walk reaches it', async () => {
  const { fit } = await build({ pen: 10, slot: 900, setup: [START], skeletons: only('N'), copies: [['N', N(520, 100)], ['N', N(516, 100)]] });
  const r = await fit();
  near(r.values.counter.to, 518, 12, 'counter');
});

// A mean over many letters can hide one that differs in structure: nine capitals at the spec, both
// H's drawn without their bar, keep the mean miss under 1 tolerance. The note must still name the
// bar rather than say the spec fits. Measured: error 0.55, unchanged. About 2.8 s.
test('a structure difference in one letter of many is named even when the mean miss is small', async () => {
  const copies = /** @type {[string, Contours][]} */ ([['H', H(180, 100, false)], ['H', H(180, 100, false)], ['E', E(100)], ['E', E(100)], ['F', F(100)], ['L', L(100)], ['T', T(100)], ['N', N(180, 100)], ['N', N(180, 100)]]);
  const r = await (await build({ pen: 10, setup: [START], skeletons: CAPITALS, copies })).fit();
  assert.ok(r.error.after <= 1, `error after ${r.error.after}`);
  assert.equal(r.line, null);
  assert.doesNotMatch(r.note, /already fits/);
  assert.match(r.note, /^the values fit as well as the fit can tell, but the drawing and the piece differ in structure \(H has bar 1 only in the drawing\)/);
});

// Piece 5. The capitals of piece 1 without noise at 6.5 px a pen, no pen given, copies 47.45 px
// apart so each lands on a different pixel phase. Measured: the copies' pens read H 7 7, E 6 6,
// F 6 6, L 6 7, T 6 7, N 7 7, the pooled pen 6.5, counter 236. thin comes back 92, not 80: an
// 80-unit bar is 5.2 px and reads as 6 whole pixels, 0.92 pen, in most copies, so at this size thin
// moves the right way and stops a pixel short. diag comes back 93 for the same reason. About 5.2 s.
const CLEAN = /** @type {Record<string, Contours>} */ ({ H: H(240, 80), E: E(80), F: F(80), L: L(80), T: T(80), N: N(240, 90) });
const twoEach = (/** @type {string} */ letters) => /** @type {[string, Contours][]} */ ([...letters].flatMap((g) => [[g, CLEAN[g]], [g, CLEAN[g]]]));
test('a 6.5 px pen, pooled: the pen and the counter come back; thin stops a pixel short of its true 80', async () => {
  const r = await (await build({ k: 0.065, slot: 730, setup: [START], skeletons: CAPITALS, copies: twoEach('HEFLTN') })).fit();
  assert.match(r.pen.from, /pooled over 12 copies/);
  near(r.pen.pixels, 6.5, 0.3, 'pen');
  near(r.values.counter.to, 240, 10, 'counter');
  assert.ok(r.values.thin.to < 100 && r.values.thin.to >= 85, `thin ${r.values.thin.to}: lighter than the spec, short of 80`);
  assert.ok(r.values.diag.to < 100 && r.values.diag.to >= 85, `diag ${r.values.diag.to}`);
  assert.match(r.verdict, /^better on letters it did not see/);
  assert.match(r.line, /counter=\d+/);
});

// The pooled pen of piece 5 lands on 6.5 because two biases cancel, not because stems average out.
// A 6.5 px stem reads 7 px at most pixel phases (the ink threshold sits under half coverage), and a
// two-stem letter takes the larger of its two stems, so H and N alone pool to 7. In the full piece E
// and F pull the pool down: with one stem their pen is the median of stem and bars, and the bars are
// thin. With H and N only the pen is 7, and the counter, read in a pen 8% too wide, comes back 212
// for a true 240. The verdict is still "better": every letter is read in the same pen, so held-out
// letters cannot see a wrong unit. About 3.2 s.
test('a 6.5 px pen pooled from two-stem letters alone reads 7, and the counter comes back 12% short with a "better" verdict', async () => {
  const r = await (await build({ k: 0.065, slot: 730, setup: [START], skeletons: only('HN'), copies: twoEach('HN') })).fit();
  assert.equal(r.pen.pixels, 7);
  assert.ok(r.values.counter.to >= 205 && r.values.counter.to <= 220, `counter ${r.values.counter.to}: short of 240 by the pen's error`);
  assert.match(r.verdict, /^better on letters it did not see/);
  // Given the true pen, the same piece gives the counter back.
  const given = await (await build({ k: 0.065, slot: 730, pen: 6.5, setup: [START], skeletons: only('HN'), copies: twoEach('HN') })).fit();
  near(given.values.counter.to, 240, 10, 'counter with the pen given');
});

// The same bias at 10 px, where stems are exact: piece 1 without its pen pools to under 10, because
// E and F (one stem, arms 8 px) read a pen of 8. The counter then comes back about 4% wide (249).
// About 5.0 s.
test('thin arms pull a pooled pen down: the clean capitals at 10 px pool to under 10 and the counter comes back wide', async () => {
  const r = await (await build({ setup: [START], skeletons: CAPITALS, copies: twoEach('HEFLTN') })).fit();
  assert.ok(r.pen.pixels < 9.9 && r.pen.pixels >= 9.4, `pen ${r.pen.pixels}`);
  assert.ok(r.values.counter.to > 243 && r.values.counter.to <= 255, `counter ${r.values.counter.to}`);
});

// Two copies cannot outvote each other. With two H's whose counters are 240 and 300 the pooled
// counter is their mean and the spread widens H's tolerance, so the fit proposes 268 although both
// N's say 240, and calls it better. Two H's of different structure (one has no bar) have no
// majority: they pool what both show, stems and counter, and the bar only one shows is not charged
// (#454). Before, H had no agreed structure and cost 4 whatever the values, so held-out H stayed at 4
// although the full fit was right. About 9 s for the two.
test('two copies that disagree: a value outlier drags the counter half way; a structure tie pools what both copies show', async () => {
  const rest = /** @type {[string, Contours][]} */ ([['E', E(80)], ['E', E(80)], ['N', N(240, 90)], ['N', N(240, 90)]]);
  const value = await (await build({ pen: 10, setup: [START], skeletons: only('HEN'), copies: [['H', H(240, 80)], ['H', H(300, 80)], ...rest] })).fit();
  assert.ok(value.values.counter.to >= 255 && value.values.counter.to <= 280, `counter ${value.values.counter.to}: between the two H's, not the 240 three copies show`);
  assert.match(value.verdict, /^better/);
  const tie = await (await build({ pen: 10, setup: [START], skeletons: only('HEN'), copies: [['H', H(240, 80)], ['H', H(240, 80, false)], ...rest] })).fit();
  near(tie.values.counter.to, 240, 10, 'counter');
  near(tie.values.thin.to, 80, 10, 'thin');
  assert.ok(tie.heldOut.letters.H.before < 4 && tie.heldOut.letters.H.after <= tie.heldOut.letters.H.before, JSON.stringify(tie.heldOut.letters.H));
  assert.equal(tie.structureDiffers?.H, undefined, 'the bar only one H shows is not charged');
});

// A bar two of three copies show is the piece's (#454, review): the tie rule does not reach a
// majority, so an H drawn without its bar is charged for it, held out or not. About 4 s.
test('a bar two of three copies show is still charged to a drawing that has none', async () => {
  const barless = { ...CAPITALS.H, strokes: CAPITALS.H.strokes.slice(0, 2) };
  const r = await (await build({ pen: 10, setup: [START], skeletons: { H: barless, N: CAPITALS.N }, copies: [['H', H(240, 80)], ['H', H(240, 80)], ['H', H(240, 80, false)], ['N', N(240, 90)], ['N', N(240, 90)]] })).fit();
  assert.ok(r.structureDiffers.H.onlyInPiece.includes('bar 1 thickness'), JSON.stringify(r.structureDiffers));
  assert.ok(r.heldOut.letters.H.before >= 2, `held-out H ${JSON.stringify(r.heldOut.letters.H)}: five bar facets at 4 each`);
});

// A value that breaks a letter's drawing (here a stroke as wide as counter − 120, which is no
// stroke under 120) cost 4 on one facet, so a fit could trade a letter it draws badly on many facets
// for none at all: Create's A H I R fit drew no R at counter 59 and took that as better (#454). It
// now costs 4 on every facet the piece pools for the letter. About 3 s.
test('breaking a letter\'s drawing costs as much as missing every facet the piece shows for it', async () => {
  const brittle = { case: 'upper', width: '400', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'counter - 120', cap: 'horizontal' }] };
  const r = await (await build({ pen: 10, setup: [START], skeletons: { H: CAPITALS.H, X: brittle }, copies: [['H', H(240, 80)], ['H', H(240, 80)], ['X', E(80)], ['X', E(80)]] })).fit();
  assert.ok(r.values.counter.to >= 200, `counter ${r.values.counter.to}: under 120 the X is not drawn at all`);
});

// The ink overlap draws every letter with the values before and after the fit. A letter the values
// before cannot draw (here the X, a stroke counter − 120 wide, at counter 100) has no ink to
// overlap: it is skipped, not a failure of the whole fit (#454, review). About 3 s.
test('the ink overlap skips a letter the values cannot draw', async () => {
  const brittle = { case: 'upper', width: '400', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'counter - 120', cap: 'horizontal' }] };
  const { run, fit } = await build({ pen: 10, setup: [START], skeletons: { H: CAPITALS.H, X: brittle }, copies: [['H', H(240, 80)], ['H', H(240, 80)], ['X', E(80)], ['X', E(80)]] });
  await run('system set counter=100 --case upper -- a counter the X cannot be drawn at, set after it was drawn');
  const r = await fit();
  assert.equal(r.failed, undefined, JSON.stringify(r.failed));
  assert.equal(typeof r.overlap.before, 'number', `overlap before ${r.overlap.before}: read on the H alone`);
});
