// system score (src/agent/systemTools.js, src/reference/pool.js): every copy of each letter in a
// piece pooled by structure and median, and the drawing scored against the pool facet by facet. A
// synthetic piece stands in: three H's (stems 100, counter 180, one copy's counter 40 units wider),
// a fourth H with no bar, two N's and a V that is not drawn, rendered at 10 px a pen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { poolLetter } from '../src/reference/pool.js';
import { renderPNG, slab, counterclockwise } from './fixtures/referenceShapes.js';

const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => counterclockwise([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const shift = (/** @type {number[][][]} */ cs, /** @type {number} */ dx) => cs.map((c) => c.map(([x, y]) => [x + dx, y]));
const H = (/** @type {number} */ counter, bar = true) => [rect(0, 0, 100, 700), rect(100 + counter, 0, 200 + counter, 700), ...(bar ? [rect(100, 330, 100 + counter, 430)] : [])];
const N = [rect(0, 0, 100, 700), rect(400, 0, 500, 700), slab(50, 700, 450, 0, 100)];
const V = [slab(50, 700, 300, 0, 100), slab(300, 0, 550, 700, 100)];

// Copies 700 units apart, each 70 px on the image; a region is the copy's 60 px wide slot plus margins.
const AT = [0, 700, 1400, 2100, 2800, 3500, 4200];
const PIECE = [...shift(H(180), AT[0]), ...shift(H(180), AT[1]), ...shift(H(220), AT[2]), ...shift(H(180, false), AT[3]), ...shift(N, AT[4]), ...shift(N, AT[5]), ...shift(V, AT[6])];
const region = (/** @type {number} */ i) => [20 + AT[i] / 10 - 5, 5, 20 + AT[i] / 10 + 65, 95];
const LETTERS = { H: [0, 1, 2, 3].map(region), N: [4, 5].map(region), V: [region(6)] };

const H_SKELETON = { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [
  { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['stem', 380], ['W - stem', 380]], width: 'thin', cap: 'butt' }] };
const N_SKELETON = { case: 'upper', width: '500', sides: ['straight', 'straight'], strokes: [
  { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
  { points: [['stem/2', 'H'], ['W - stem/2', 0]], width: 'stem', cap: 'horizontal' }] };

async function setup(/** @type {number} */ counter) {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const width = 20 + 4900 / 10 + 20;
  const bytes = await renderPNG(PIECE, { width, height: 100, k: 0.1, ox: 20, oy: 85 });
  const att = await makeAttachment({ bytes, width, height: 100, name: 'piece.png' });
  shelf.keep(att);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  await run(`system set stem=100 thin=100 counter=${counter} sbStraight=100 --case upper -- the piece's system`);
  await run(`draw H --replace --skeleton '${JSON.stringify(H_SKELETON)}'`);
  await run(`draw N --replace --skeleton '${JSON.stringify(N_SKELETON)}'`);
  return { session, run, piece: { image: `sha256:${att.hash}`, letters: LETTERS } };
}

test('system score pools each letter\'s copies: a pooled pen, the majority structure, an outlier copy, a varying facet', async () => {
  const { run, piece } = await setup(180);
  const r = await run(`system score --piece '${JSON.stringify(piece)}'`);
  assert.ok(Math.abs(r.pen.pixels - 10) <= 1, `pen ${r.pen.pixels}`);
  assert.match(r.pen.from, /pooled over 7 copies/);
  const h = r.letters.H;
  assert.equal(h.structure, 'agreed by 3 of 4');
  assert.deepEqual(h.outliers.map((/** @type {any} */ o) => o.copy), [4]);
  assert.ok(h.outliers[0].missing.some((/** @type {string} */ f) => /^bar 1/.test(f)), 'the copy with no bar is missing it');
  const facet = (/** @type {any} */ l, /** @type {string} */ name) => l.facets.find((/** @type {any} */ f) => f.facet === name);
  assert.equal(facet(h, 'counter 1').kind, 'varies', 'one copy\'s counter is 0.4 pen wider');
  assert.equal(facet(h, 'stem 1').kind, 'system');
  assert.equal(facet(h, 'width').kind, 'per letter');
  assert.equal(facet(h, 'bar 1 height').kind, 'per letter');
  assert.equal(h.matched, h.scored, JSON.stringify(h.facets));
  assert.ok(h.overlap.median >= 0.8, `overlap ${h.overlap.median}`);
  assert.equal(h.overlap.copies.length, 4);
  const n = r.letters.N;
  assert.equal(n.structure, 'agreed by 2 of 2');
  assert.equal(facet(n, 'diagonal 1 width').kind, 'system');
  assert.equal(facet(n, 'diagonal 1 travel').kind, 'per letter');
  assert.equal(n.matched, n.scored, JSON.stringify(n.facets));
  assert.equal(r.letters.V.drawn, false);
  assert.equal(r.letters.V.scored, 0);
  assert.ok(facet(r.letters.V, 'diagonal 1 width'), 'an undrawn letter is still pooled');
  assert.deepEqual(r.systemOff, []);
});

test('system score names a system facet the drawing misses beyond the copies\' spread, and changes nothing', async () => {
  const { session, run, piece } = await setup(180);
  // A thinner N diagonal: the drawing's 70-unit diagonal against the piece's 100.
  const thin = { ...N_SKELETON, strokes: N_SKELETON.strokes.map((st, i) => (i === 2 ? { ...st, width: '70' } : st)) };
  await run(`draw N --replace --skeleton '${JSON.stringify(thin)}'`);
  const before = session.font ? JSON.stringify(session.font) : null;
  const r = await run(`system score --piece '${JSON.stringify({ ...piece, pen: 10 })}'`);
  assert.equal(r.pen.from, 'given');
  assert.ok(r.systemOff.some((/** @type {string} */ x) => /^N diagonal 1 width: -0\.[23]/.test(x)), JSON.stringify(r.systemOff));
  assert.match(r.verdict, /N diagonal 1 width/);
  assert.equal(before, session.font ? JSON.stringify(session.font) : null, 'score changes nothing');
});

test('system score refuses a piece it cannot read, saying what to give', async () => {
  const { run } = await setup(180);
  await assert.rejects(run('system score'), /--piece/);
  await assert.rejects(run(`system score --piece '{"image":"sha256:${'0'.repeat(64)}"}'`), /letters/);
  await assert.rejects(run('system score --piece \'{"image":"x","letters":{"E":[[1,2,3]]}}\''), /boxes/);
  await assert.rejects(run('system set stem=100 --piece \'{}\''), /belongs to system score/);
});

test('poolLetter reports a tie between structures instead of picking one', () => {
  const r = poolLetter([{ height: 7, width: 4, 'stem 1': 1 }, { height: 7, width: 4, 'stem 1': 1, 'bar 1 height': 0.5 }], null);
  assert.equal(r.structure, 'no agreed structure');
  assert.equal(r.groups.length, 2);
});
