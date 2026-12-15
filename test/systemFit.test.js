// system fit (src/agent/systemFit.js): spec values proposed from a piece, judged on letters held
// out of the fit, never applied. The piece: two H's (counter 220, a bar 80 thick), two E's (arms
// 80 thick) and two N's (counter 300, a diagonal 90 wide), at 10 px a pen. The spec starts at
// counter 180, thin 100 and diag 100, and the N's width is written as 2*stem + counter + 80, so
// counter answers to both H and N.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { renderPNG, slab, counterclockwise } from './fixtures/referenceShapes.js';

const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => counterclockwise([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const shift = (/** @type {number[][][]} */ cs, /** @type {number} */ dx) => cs.map((c) => c.map(([x, y]) => [x + dx, y]));
const H = [rect(0, 0, 100, 700), rect(320, 0, 420, 700), rect(100, 340, 320, 420)];
const E = [rect(0, 0, 100, 700), rect(100, 620, 400, 700), rect(100, 340, 350, 420), rect(100, 0, 400, 80)];
const N = [rect(0, 0, 100, 700), rect(400, 0, 500, 700), slab(50, 700, 450, 0, 90)];
const AT = [0, 700, 1400, 2100, 2800, 3500];
const PIECE = [...shift(H, AT[0]), ...shift(H, AT[1]), ...shift(E, AT[2]), ...shift(E, AT[3]), ...shift(N, AT[4]), ...shift(N, AT[5])];
const region = (/** @type {number} */ i) => [20 + AT[i] / 10 - 5, 5, 20 + AT[i] / 10 + 65, 95];

const SKELETONS = {
  H: { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [
    { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['stem', 380], ['W - stem', 380]], width: 'thin', cap: 'butt' }] },
  E: { case: 'upper', width: '400', sides: ['straight', 'straight'], strokes: [
    { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['stem', 'H - thin/2'], ['W', 'H - thin/2']], width: 'thin', cap: 'butt' },
    { points: [['stem', 380], ['W - 50', 380]], width: 'thin', cap: 'butt' },
    { points: [['stem', 'thin/2'], ['W', 'thin/2']], width: 'thin', cap: 'butt' }] },
  N: { case: 'upper', width: '2*stem + counter + 80', sides: ['straight', 'straight'], strokes: [
    { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['stem/2', 'H'], ['W - stem/2', 0]], width: 'diag', cap: 'horizontal' }] },
};

async function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const width = 20 + 4200 / 10 + 20;
  const bytes = await renderPNG(PIECE, { width, height: 100, k: 0.1, ox: 20, oy: 85 });
  const att = await makeAttachment({ bytes, width, height: 100, name: 'piece.png' });
  shelf.keep(att);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  await run('system set stem=100 thin=100 diag=100 counter=180 sbStraight=100 --case upper -- the spec before the fit');
  for (const [g, sk] of Object.entries(SKELETONS)) await run(`draw ${g} --replace --skeleton '${JSON.stringify(sk)}'`);
  const piece = { image: `sha256:${att.hash}`, pen: 10, letters: { H: [region(0), region(1)], E: [region(2), region(3)], N: [region(4), region(5)] } };
  return { session, run, piece };
}

test('system fit proposes the piece\'s counter, thin and diagonal, judged on held-out letters, and changes nothing', async () => {
  const { session, run, piece } = await setup();
  const before = JSON.stringify(session.font);
  const undo = (await run('history')).undo.length;
  const r = await run(`system fit --piece '${JSON.stringify(piece)}'`);
  assert.equal(JSON.stringify(session.font), before, 'the font is unchanged');
  assert.equal((await run('history')).undo.length, undo, 'nothing went on the undo stack');
  assert.ok(Math.abs(r.values.counter.to - 220) <= 10, `counter ${r.values.counter.to}`);
  assert.ok(Math.abs(r.values.thin.to - 80) <= 10, `thin ${r.values.thin.to}`);
  assert.ok(Math.abs(r.values.diag.to - 90) <= 10, `diag ${r.values.diag.to}`);
  assert.equal(r.values.counter.judged, 'judged');
  assert.deepEqual(r.values.counter.answeredBy.sort(), ['H', 'N']);
  assert.match(r.values.diag.judged, /^not judged: only N/);
  assert.ok(!('stem' in r.values), 'stem is the unit, not fitted');
  assert.match(r.verdict, /^better on letters it did not see/);
  assert.ok(r.error.after < r.error.before, JSON.stringify(r.error));
  assert.equal(r.values.thin.from, 100, 'before is the spec as it stands');
  assert.equal(r.values.thin.seededFrom, 'the piece\'s pooled facet');
  assert.ok(r.overlap.after >= r.overlap.before, JSON.stringify(r.overlap));
  assert.match(r.line, /^system set .*counter=\d+.* --case upper --master Light -- fit to H E N of the piece$/);
  // The line, run and redrawn, gives a drawing the score finds within on every system facet.
  await run(r.line);
  await run(r.then);
  const sc = await run(`system score --piece '${JSON.stringify(piece)}'`);
  assert.deepEqual(sc.systemOff, []);
});

test('system fit refuses what it cannot fit, saying why', async () => {
  const { run, piece } = await setup();
  await assert.rejects(run(`system fit --piece '${JSON.stringify({ ...piece, letters: { O: [[0, 0, 10, 10]] } })}'`), /none of the piece's letters is drawn/);
  await assert.rejects(run(`system fit --case both --piece '${JSON.stringify(piece)}'`), /one case at a time/);
  await assert.rejects(run('system fit'), /--piece/);
});

test('a held-out letter never seeds the values it is judged on: thin that only H answers to is not confirmed by holding H out', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const width = 20 + 1400 / 10 + 20;
  const bytes = await renderPNG([...shift(H, 0), ...shift(N.map((c) => c), 700)].map(counterclockwise), { width, height: 100, k: 0.1, ox: 20, oy: 85 });
  const att = await makeAttachment({ bytes, width, height: 100, name: 'hn.png' });
  shelf.keep(att);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  await run('system set stem=100 thin=140 diag=90 counter=220 sbStraight=100 --case upper -- thin too heavy');
  await run(`draw H --replace --skeleton '${JSON.stringify(SKELETONS.H)}'`);
  await run(`draw N --replace --skeleton '${JSON.stringify(SKELETONS.N)}'`);
  const r = await run(`system fit --piece '${JSON.stringify({ image: `sha256:${att.hash}`, pen: 10, letters: { H: [region(0)], N: [region(1)] } })}'`);
  assert.deepEqual(r.values.thin.answeredBy, ['H']);
  assert.match(r.values.thin.judged, /^not judged/);
  assert.equal(r.heldOut.letters.H.after, r.heldOut.letters.H.before, 'fitted on N alone, thin stays as the spec has it');
  assert.doesNotMatch(r.verdict, /^better/);
  assert.ok(Math.abs(r.values.thin.to - 80) <= 10, `thin ${r.values.thin.to}`);
  assert.match(r.line, /thin=/);
  assert.ok(r.caution, 'the line comes with a caution');
});
