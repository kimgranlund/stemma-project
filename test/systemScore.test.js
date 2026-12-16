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

test('poolLetter reports a tie as no agreed structure when the copies share no system facet', () => {
  const r = poolLetter([{ height: 7, width: 4, 'stem 1': 1 }, { height: 7, width: 4, 'diagonal 1 width': 1 }], null);
  assert.equal(r.structure, 'no agreed structure');
  assert.equal(r.groups.length, 2);
});

// A round copy and a stem copy tie, but a round's sides are its stems (#454, review): put under one
// reading, they share stem 1, stem 2 and counter 1, and those are pooled.
test('poolLetter pools a tie between a round copy and a stem copy under the stem names', () => {
  const r = /** @type {any} */ (poolLetter([{ height: 4, width: 3, 'stem 1': 1, 'stem 2': 1.2, 'counter 1': 1 }, { height: 4, 'width to height': 0.8, 'side 1': 1.1, 'side 2': 1.1, counter: 1.2 }], null));
  assert.match(r.structure, /^shared by all 2 copies/);
  assert.deepEqual(r.facets.map((/** @type {any} */ f) => f.facet).sort(), ['counter 1', 'stem 1', 'stem 2']);
});

// Tied copies' bars pair by height, not by number (#454, review). Copy A reads a bottom bar (0.08,
// thick) and a top one (0.9); copy B only the top one, which it numbers bar 1. By number, A's bottom
// bar pooled with B's top bar into a bar at 0.49 that no copy shows; by height the top bars pool and
// A's bottom bar is disputed, so a drawing with exactly the top bar matches.
test('poolLetter pairs tied copies\' bars by height, so a bar only one copy has is disputed', () => {
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  const a = { ...stems, 'bar 1 height': 0.08, 'bar 1 length': 2, 'bar 1 thickness': 1.4, 'bar 2 height': 0.9, 'bar 2 length': 2.6, 'bar 2 thickness': 0.8 };
  const b = { ...stems, 'bar 1 height': 0.9, 'bar 1 length': 2.6, 'bar 1 thickness': 0.8, 'width to height': 0.75 };
  const drawn = { ...stems, 'bar 1 height': 0.9, 'bar 1 length': 2.6, 'bar 1 thickness': 0.8 };
  const r = /** @type {any} */ (poolLetter([a, b], drawn));
  const height = r.facets.filter((/** @type {any} */ f) => / height$/.test(f.facet)).map((/** @type {any} */ f) => f.piece);
  assert.deepEqual(height, [0.9], 'one bar pooled, at the top');
  assert.ok(r.disputed.includes('bar 1 thickness'), JSON.stringify(r.disputed));
  assert.deepEqual(r.off, []);
  assert.equal(r.structureDiffers, undefined);
});

// Copies with the same bar count pair their bars by height too (#454, review round 2). Two copies
// read a top bar (0.9) and one a bottom bar (0.1), each as bar 1. By number the three shared a
// structure and pooled one bar over both heights; by height the two top bars are the majority and
// the copy with the bottom bar is an outlier.
test('poolLetter pairs bars by height in a majority too, so copies with one bar each at the top and bottom do not pool', () => {
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  const top = { ...stems, 'bar 1 height': 0.9, 'bar 1 length': 2.6, 'bar 1 thickness': 0.9 };
  const bottom = { ...stems, 'bar 1 height': 0.1, 'bar 1 length': 2, 'bar 1 thickness': 1.4 };
  const r = /** @type {any} */ (poolLetter([bottom, top, top], top));
  assert.equal(r.structure, 'agreed by 2 of 3');
  assert.deepEqual(r.facets.filter((/** @type {any} */ f) => / height$/.test(f.facet)).map((/** @type {any} */ f) => [f.facet, f.piece, f.spread]), [['bar 2 height', 0.9, 0]]);
  assert.deepEqual(r.off, []);
  assert.deepEqual(r.outliers.map((/** @type {any} */ o) => o.copy), [1]);
  // The pooled bar is the second place, above the bottom copy's, in either order (round 3, note 3).
  assert.deepEqual(/** @type {any} */ (poolLetter([top, top, bottom], top)).facets.map((/** @type {any} */ f) => f.facet), r.facets.map((/** @type {any} */ f) => f.facet));
  // Two copies, one bar each at the top and the bottom: a tie, each bar disputed, none pooled.
  const two = /** @type {any} */ (poolLetter([bottom, top], top));
  assert.deepEqual(two.facets.filter((/** @type {any} */ f) => /^bar /.test(f.facet)), []);
  assert.equal(two.disputed.length, 6);
});

// Bars pair in order, and the pool does not depend on the order the copies come in (#454, review
// round 3). Nearest-first pairing crossed close bars: with copies at 0.45/0.60 and 0.54/0.68, 0.54
// took 0.60 and 0.68 took 0.45, so both pooled bars mixed a thin and a thick one. In order, the
// bottom bars pool (0.495, thickness 1) and the top bars pool (0.64, thickness 2), either way round.
test('poolLetter pairs close bars in order, bottom with bottom, whichever copy comes first', () => {
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  const a = { ...stems, 'bar 1 height': 0.45, 'bar 1 length': 2, 'bar 1 thickness': 1, 'bar 2 height': 0.6, 'bar 2 length': 2, 'bar 2 thickness': 2 };
  const b = { ...stems, 'bar 1 height': 0.54, 'bar 1 length': 2, 'bar 1 thickness': 1, 'bar 2 height': 0.68, 'bar 2 length': 2, 'bar 2 thickness': 2 };
  for (const copies of [[a, b], [b, a]]) {
    const r = /** @type {any} */ (poolLetter(copies, a));
    const bars = r.facets.filter((/** @type {any} */ f) => /^bar /.test(f.facet)).map((/** @type {any} */ f) => [f.facet, f.piece, f.spread]);
    assert.deepEqual(bars, [['bar 1 height', 0.495, 0.09], ['bar 1 length', 2, 0], ['bar 1 thickness', 1, 0], ['bar 2 height', 0.64, 0.08], ['bar 2 length', 2, 0], ['bar 2 thickness', 2, 0]]);
    assert.deepEqual(r.off, []);
  }
  // One bar each, at 0.5, 0.1, 0.9 and 0.9: the two top bars are the majority whatever the order;
  // the bars at 0.1 and 0.5 pair with nothing and with each other never, so neither joins it.
  const one = (/** @type {number} */ h, /** @type {number} */ t) => ({ ...stems, 'bar 1 height': h, 'bar 1 length': 2, 'bar 1 thickness': t });
  const set = [one(0.5, 1), one(0.1, 1.4), one(0.9, 0.9), one(0.9, 0.9)];
  for (const copies of permutations(set)) {
    const r = /** @type {any} */ (poolLetter(copies, null));
    assert.equal(r.structure, 'agreed by 2 of 4');
    assert.deepEqual(r.facets.filter((/** @type {any} */ f) => /^bar /.test(f.facet)).map((/** @type {any} */ f) => [f.facet, f.piece]), [['bar 3 height', 0.9], ['bar 3 length', 2], ['bar 3 thickness', 0.9]]);
  }
});

// Of the in-order pairings with the most pairs, the one with the least total gap wins (#454, review
// round 4, note 2). A copy with one bar at 0.5 beside a copy with bars at 0.45 and 0.6 pairs with
// 0.45 (0.05 apart), not 0.6 (0.1 apart): bar 1 pools at 0.475 and the 0.6 bar is disputed. One
// at 0.57 pairs with 0.6 (0.03 apart), not 0.45: bar 2 pools at 0.585 and the 0.45 bar is disputed.
test('poolLetter pairs a lone bar with the nearer of two in-order places', () => {
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  const one = (/** @type {number} */ h) => ({ ...stems, 'bar 1 height': h, 'bar 1 length': 2, 'bar 1 thickness': 1.5 });
  const two = { ...stems, 'bar 1 height': 0.45, 'bar 1 length': 2, 'bar 1 thickness': 1, 'bar 2 height': 0.6, 'bar 2 length': 2, 'bar 2 thickness': 2 };
  for (const [h, n, at] of /** @type {[number, number, number][]} */ ([[0.5, 1, 0.475], [0.57, 2, 0.585]])) {
    for (const copies of [[one(h), two], [two, one(h)]]) {
      const r = /** @type {any} */ (poolLetter(copies, null));
      assert.deepEqual(r.facets.filter((/** @type {any} */ f) => /^bar /.test(f.facet)).map((/** @type {any} */ f) => [f.facet, f.piece]), [[`bar ${n} height`, at], [`bar ${n} length`, 2], [`bar ${n} thickness`, n === 1 ? 1.25 : 1.75]], `a lone bar at ${h}`);
      assert.deepEqual(r.disputed, [1, 2].filter((k) => k !== n).flatMap((k) => [`bar ${k} height`, `bar ${k} length`, `bar ${k} thickness`]));
    }
  }
});

// The drawing's bars pair with the pooled places first, each at its pooled height (#454, review
// round 4, notes 1 and 3). Copies at 0.9, 0.9 and 0.6 pool the top bar; the 0.6 copy is outvoted
// but sets a place. A drawn bar at 0.74 is nearer that place than the pooled 0.9, yet it is the
// piece's top bar drawn low: it is charged on its height alone, as one at 0.76 is, not as a bar
// the piece lacks. Copies at 0.5, 0.7 and 0.7 pool one bar at 0.7 on a place the 0.5 copy set: a
// drawn bar at 0.9 is within the gap of the pooled height, not of the setter's. Drawn bars near no
// place each keep a number of their own.
test('poolLetter pairs the drawing\'s bars with pooled places first, at their pooled heights', () => {
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  const one = (/** @type {number} */ h) => ({ ...stems, 'bar 1 height': h, 'bar 1 length': 2, 'bar 1 thickness': 1 });
  for (const h of [0.74, 0.76]) {
    const r = /** @type {any} */ (poolLetter([one(0.9), one(0.9), one(0.6)], one(h)));
    assert.equal(r.structureDiffers, undefined, `drawn at ${h}`);
    assert.deepEqual(r.off, ['bar 2 height'], `drawn at ${h}`);
  }
  const low = /** @type {any} */ (poolLetter([one(0.5), one(0.7), one(0.7)], one(0.9)));
  assert.equal(low.structureDiffers, undefined);
  assert.deepEqual(low.facets.find((/** @type {any} */ f) => f.facet === 'bar 1 height'), { facet: 'bar 1 height', kind: 'per letter', piece: 0.7, spread: 0.2, drawn: 0.9, off: 0.2, within: false });
  const drawn = { ...stems, 'bar 1 height': 0.2, 'bar 1 thickness': 1, 'bar 2 height': 0.8, 'bar 2 thickness': 1 };
  assert.deepEqual(/** @type {any} */ (poolLetter([stems, stems], drawn)).structureDiffers, { onlyInPiece: [], onlyInDrawing: ['bar 1 height', 'bar 1 thickness', 'bar 2 height', 'bar 2 thickness'] });
});

/** Every order of a list. @template T @param {T[]} xs @returns {T[][]} */
function permutations(xs) {
  return xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

// The same property over many random pieces: copies with up to four bars each, at heights and
// thicknesses drawn from a seeded generator, some only a few hundredths apart, pool to exactly the
// same result in every order they are given in (copy numbers mapped back to the first order).
test('poolLetter pools the same whatever order the copies come in, over random bar sets', () => {
  let seed = 454;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = (/** @type {number[]} */ xs) => xs[Math.floor(rand() * xs.length)];
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  for (let run = 0; run < 300; run++) {
    const heights = [0.08, 0.1, 0.3, 0.45, 0.5, 0.54, 0.6, 0.68, 0.88, 0.9, 0.92];
    const copies = Array.from({ length: 2 + Math.floor(rand() * 4) }, () => {
      const hs = [...new Set(Array.from({ length: Math.floor(rand() * 5) }, () => pick(heights)))].sort((x, y) => x - y);
      /** @type {Record<string, number>} */
      const f = { ...stems };
      hs.forEach((h, i) => { f[`bar ${i + 1} height`] = h; f[`bar ${i + 1} thickness`] = pick([0.8, 1, 1.4, 2]); });
      return f;
    });
    const drawn = copies[Math.floor(rand() * copies.length)];
    /** @param {number[]} order */
    const pooled = (order) => {
      const r = /** @type {any} */ (poolLetter(order.map((i) => copies[i]), drawn));
      const back = (/** @type {number} */ c) => order[c - 1] + 1;
      return JSON.stringify({ ...r,
        ...(r.groups ? { groups: r.groups.map((/** @type {any} */ g) => ({ ...g, copies: g.copies.map(back).sort() })) } : {}),
        ...(r.outliers ? { outliers: r.outliers.map((/** @type {any} */ o) => ({ ...o, copy: back(o.copy) })).sort((/** @type {any} */ x, /** @type {any} */ y) => x.copy - y.copy) } : {}) });
    };
    const first = pooled(copies.map((_, i) => i));
    for (let k = 0; k < 6; k++) {
      const order = copies.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      assert.equal(pooled(order), first, `copies ${JSON.stringify(copies)} in order ${order}`);
    }
  }
});

// A lone top bar is not a lone bottom bar (#454, review): bars more than a quarter of the height
// apart do not pair, so each is a part only one side has.
test('poolLetter does not pair a drawing\'s bottom bar with the piece\'s top bar', () => {
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  const r = /** @type {any} */ (poolLetter([{ ...stems, 'bar 1 height': 0.9, 'bar 1 length': 2.6, 'bar 1 thickness': 0.9 }], { ...stems, 'bar 1 height': 0.1, 'bar 1 length': 2.6, 'bar 1 thickness': 0.9 }));
  assert.deepEqual(r.structureDiffers, { onlyInPiece: ['bar 1 height', 'bar 1 length', 'bar 1 thickness'], onlyInDrawing: ['bar 2 height', 'bar 2 length', 'bar 2 thickness'] });
});

// The m of Happy (#454): make's m reads a bar on each arch, me's one, so the two copies tie. Both
// show three stems, two counters and bar 1; those are pooled, and bar 2 is disputed, not charged.
test('poolLetter pools what tied copies share: an m with and without bar 2', () => {
  const both = { height: 5.4, width: 5, 'stem 1': 1, 'stem 2': 1, 'stem 3': 1, 'counter 1': 0.45, 'counter 2': 0.45, 'bar 1 height': 0.89, 'bar 1 length': 3.2, 'bar 1 thickness': 1 };
  const make = { ...both, 'bar 2 height': 0.91, 'bar 2 length': 3, 'bar 2 thickness': 1 };
  const drawn = { ...both, 'counter 1': 1.4, 'counter 2': 1.4 };
  const r = /** @type {any} */ (poolLetter([make, both], drawn));
  assert.match(r.structure, /^shared by all 2 copies/);
  assert.deepEqual(r.disputed, ['bar 2 height', 'bar 2 length', 'bar 2 thickness']);
  assert.deepEqual(r.facets.map((/** @type {any} */ f) => f.facet).sort(), Object.keys(both).filter((k) => k !== 'height').sort());
  assert.equal(r.structureDiffers, undefined, 'the drawing has no bar 2, which only one copy shows');
  assert.deepEqual(r.off, ['counter 1', 'counter 2']);
});

// The o of Happy (#454): the brush o reads as stems with its top bar, the drawn o as a round. A
// round's sides are its stems and its counter is counter 1; only those are scored.
test('poolLetter scores a round drawing against stem copies on the facets both readings name', () => {
  const piece = { height: 4.1, width: 3, 'stem 1': 1.12, 'stem 2': 1.06, 'counter 1': 0.48, 'bar 1 height': 0.89, 'bar 1 length': 2.66, 'bar 1 thickness': 0.9 };
  const drawn = { height: 4.4, 'width to height': 0.79, 'side 1': 1.07, 'side 2': 1.07, counter: 1.23 };
  const r = /** @type {any} */ (poolLetter([piece], drawn));
  assert.equal(r.structureDiffers, undefined);
  assert.deepEqual(r.reading.scoredOn.sort(), ['counter 1', 'stem 1', 'stem 2']);
  assert.deepEqual({ piece: r.reading.piece, drawing: r.reading.drawing }, { piece: 'stems', drawing: 'round' });
  assert.deepEqual(r.off, ['counter 1']);
  // The other way round: a round piece and a drawing read as stems with bars.
  const back = /** @type {any} */ (poolLetter([drawn], piece));
  assert.deepEqual(back.reading.scoredOn.sort(), ['counter', 'side 1', 'side 2']);
  assert.equal(back.structureDiffers, undefined);
});

// Bars are numbered from the bottom, so a piece that reads only an o's top bar calls it bar 1. The
// drawing's bars are paired with the piece's by height: its top bar is scored against the piece's,
// and its bottom bar is the part only the drawing has (#454, review).
test('poolLetter pairs the drawing\'s bars with the piece\'s by height, not by number', () => {
  const stems = { height: 4, width: 3, 'stem 1': 1, 'stem 2': 1, 'counter 1': 1 };
  const piece = { ...stems, 'bar 1 height': 0.9, 'bar 1 length': 2.6, 'bar 1 thickness': 0.9 };
  const drawn = { ...stems, 'bar 1 height': 0.08, 'bar 1 length': 2, 'bar 1 thickness': 1.3, 'bar 2 height': 0.92, 'bar 2 length': 2.6, 'bar 2 thickness': 0.9 };
  const r = /** @type {any} */ (poolLetter([piece], drawn));
  const bar = r.facets.filter((/** @type {any} */ f) => /^bar 1 /.test(f.facet));
  assert.deepEqual(bar.map((/** @type {any} */ f) => f.drawn), [0.92, 2.6, 0.9]);
  assert.deepEqual(r.structureDiffers, { onlyInPiece: [], onlyInDrawing: ['bar 2 height', 'bar 2 length', 'bar 2 thickness'] });
});

// A bar two of three copies show is the piece's: a drawing without it is charged for it (#454,
// review: tie pooling must not reach a majority).
test('poolLetter still charges a drawing for a bar two of three copies show', () => {
  const stems = { height: 7, width: 4, 'stem 1': 1, 'stem 2': 1, 'counter 1': 2.4 };
  const barred = { ...stems, 'bar 1 height': 0.54, 'bar 1 length': 2.4, 'bar 1 thickness': 0.8 };
  const r = /** @type {any} */ (poolLetter([barred, barred, stems], stems));
  assert.equal(r.structure, 'agreed by 2 of 3');
  assert.deepEqual(r.structureDiffers, { onlyInPiece: ['bar 1 height', 'bar 1 length', 'bar 1 thickness'], onlyInDrawing: [] });
});
