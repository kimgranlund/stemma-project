// Diagonals in reference letter (src/reference/diagonals.js, docs/design/reference-images.md item
// 10): N, V, W and Z read their diagonals' lean, width and travel, an O, C, G or S reads none, and a
// drawn N, V, W or Z scores within against a piece of the same letter and is flagged against a
// piece whose diagonals travel further. Shapes are in font units, cap height 700, pen 100.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { strokesOf } from '../src/reference/diagonals.js';
import { measureLetter, letterFacets } from '../src/reference/letter.js';
import { maskBounds } from '../src/reference/bitmap.js';
import { renderPNG, inkMask, ring, arcBand, slab, counterclockwise } from './fixtures/referenceShapes.js';

const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => counterclockwise([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const DEG = Math.PI / 180;
const lean = (/** @type {number} */ dx, /** @type {number} */ dy) => Math.atan2(dx, dy) / DEG;

/** @type {Record<string, { contours: number[][][], width: number, height?: number, diagonals: { lean: number, travel: number }[], stems: number }>} */
const LETTERS = {
  N: { contours: [rect(0, 0, 100, 700), rect(400, 0, 500, 700), slab(50, 700, 450, 0, 100)], width: 500, stems: 2, diagonals: [{ lean: -lean(400, 700), travel: 400 }] },
  // Create's proportions: a counter of 1.43 pens and 5.9 pens tall, so the diagonal is never apart from both stems.
  'narrow N': { contours: [rect(0, 0, 100, 590), rect(243, 0, 343, 590), slab(50, 590, 293, 0, 100)], width: 343, height: 590, stems: 2, diagonals: [{ lean: -lean(243, 590), travel: 243 }] },
  V: { contours: [slab(50, 700, 300, 0, 100), slab(300, 0, 550, 700, 100)], width: 600, stems: 0, diagonals: [{ lean: -lean(250, 700), travel: 250 }, { lean: lean(250, 700), travel: 250 }] },
  W: { contours: [slab(50, 700, 200, 0, 100), slab(200, 0, 375, 700, 100), slab(375, 700, 550, 0, 100), slab(550, 0, 700, 700, 100)], width: 750, stems: 0,
    diagonals: [{ lean: -lean(150, 700), travel: 150 }, { lean: lean(175, 700), travel: 175 }, { lean: -lean(175, 700), travel: 175 }, { lean: lean(150, 700), travel: 150 }] },
  Z: { contours: [rect(0, 600, 500, 700), rect(0, 0, 500, 100), slab(450, 600, 50, 100, 100)], width: 500, stems: 0, diagonals: [{ lean: lean(400, 500), travel: 400 * 700 / 500 }] },
};

const ROUNDS = {
  O: ring(300, 350, 350, 250),
  C: [arcBand(300, 350, 350, 250, 40 * DEG, 320 * DEG)],
  G: [arcBand(300, 350, 350, 250, 40 * DEG, 360 * DEG), rect(400, 250, 650, 330)],
  S: [arcBand(250, 525, 175, 85, 0, 270 * DEG), arcBand(250, 175, 175, 85, -90 * DEG, 180 * DEG)],
};

/** A letter's mask at k pixels a unit, and its ink box. */
function maskFor(/** @type {number[][][]} */ contours, /** @type {number} */ k) {
  const width = Math.ceil(800 * k) + 40, height = Math.ceil(700 * k) + 30;
  const mask = inkMask(contours, { width, height, k, ox: 20, oy: Math.ceil(700 * k) + 15 });
  return { mask, width, height, ink: /** @type {import('../src/reference/bitmap.js').PixelBox} */ (maskBounds(mask, width, { x0: 0, y0: 0, x1: width, y1: height })) };
}

for (const k of [0.1, 0.06]) {
  test(`N, V, W and Z read their diagonals' lean, width and travel, at ${Math.round(100 * k)} px a pen`, () => {
    for (const [name, L] of Object.entries(LETTERS)) {
      const { mask, width, ink } = maskFor(L.contours, k);
      const { stems, diagonals } = strokesOf(mask, width, ink);
      assert.equal(diagonals.length, L.diagonals.length, `${name}: ${JSON.stringify(diagonals.map((d) => d.lean))}`);
      if (name.includes('N')) assert.equal(stems.length, L.stems, `${name} stems`);
      diagonals.forEach((d, i) => {
        const want = L.diagonals[i];
        assert.ok(Math.abs(d.lean - want.lean) <= 2.5, `${name} diagonal ${i + 1} leans ${d.lean}°, want ${want.lean.toFixed(1)}°`);
        assert.ok(Math.abs(d.width / k - 100) <= 15, `${name} diagonal ${i + 1} is ${(d.width / k).toFixed(0)} units wide`);
        // Travel in pens: a quarter pen is the scoring tolerance.
        assert.ok(Math.abs(d.travel / k - want.travel) <= 25, `${name} diagonal ${i + 1} travels ${(d.travel / k).toFixed(0)} units, want ${want.travel.toFixed(0)}`);
      });
    }
  });

  test(`O, C, G and S read no diagonal, at ${Math.round(100 * k)} px a pen`, () => {
    for (const [name, contours] of Object.entries(ROUNDS)) {
      const { mask, width, ink } = maskFor(contours, k);
      assert.deepEqual(strokesOf(mask, width, ink).diagonals, [], name);
    }
  });
}

test('measureLetter gives an N two stems and one counter, and a V its pen from the diagonals', () => {
  const n = maskFor(LETTERS.N.contours, 0.1);
  const m = /** @type {any} */ (measureLetter(n.mask, n.width, 1, n.ink));
  assert.equal(m.stems.length, 2);
  assert.ok(Math.abs(m.counters[0].pens - 3) <= 0.15, `counter ${m.counters[0].pens}`);
  assert.equal(m.bars.length, 0, 'the diagonal is not a bar');
  assert.equal(m.diagonals.length, 1);
  const f = letterFacets(m);
  assert.ok(Math.abs(f['diagonal 1 width'] - 1) <= 0.15, `width ${f['diagonal 1 width']}`);
  assert.ok(Math.abs(f['diagonal 1 travel'] - 4) <= 0.25, `travel ${f['diagonal 1 travel']}`);
  const v = maskFor(LETTERS.V.contours, 0.1);
  const mv = /** @type {any} */ (measureLetter(v.mask, v.width, 1, v.ink));
  assert.ok(Math.abs(mv.pen.pixels - 10) <= 1, `pen ${mv.pen.pixels}`);
});

const SKELETONS = {
  N: { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [
    { points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['W - stem/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['stem/2', 'H'], ['W - stem/2', 0]], width: 'stem', cap: 'horizontal' }] },
  V: (/** @type {number} */ w) => ({ case: 'upper', width: String(w), sides: ['straight', 'straight'], strokes: [
    { points: [['stem/2', 'H'], ['W/2', 0]], width: 'stem', cap: 'horizontal' },
    { points: [['W/2', 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' }] }),
  W: { case: 'upper', width: '750', sides: ['straight', 'straight'], strokes: [
    { points: [['stem/2', 'H'], [200, 0]], width: 'stem', cap: 'horizontal' },
    { points: [[200, 0], [375, 'H']], width: 'stem', cap: 'horizontal' },
    { points: [[375, 'H'], [550, 0]], width: 'stem', cap: 'horizontal' },
    { points: [[550, 0], ['W - stem/2', 'H']], width: 'stem', cap: 'horizontal' }] },
  Z: { case: 'upper', width: '500', sides: ['straight', 'straight'], strokes: [
    { points: [[0, 'H - thin/2'], ['W', 'H - thin/2']], width: 'thin', cap: 'butt' },
    { points: [[0, 'thin/2'], ['W', 'thin/2']], width: 'thin', cap: 'butt' },
    { points: [['W - stem/2', 'H - thin'], ['stem/2', 'thin']], width: 'stem', cap: 'horizontal' }] },
};

async function scored(/** @type {string} */ glyph, /** @type {object} */ skeleton, /** @type {number[][][]} */ contours, /** @type {number} */ width) {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  const W = Math.ceil(width * 0.1) + 40;
  const bytes = await renderPNG(contours, { width: W, height: 100, k: 0.1, ox: 20, oy: 85 });
  const att = await makeAttachment({ bytes, width: W, height: 100, name: `${glyph}.png` });
  shelf.keep(att);
  await run(`edit [{"op":"setSystem","args":{"case":"upper","values":{"stem":100,"thin":100,"counter":300,"sbStraight":100},"terminal":"butt"}}] -- the piece's system`);
  await run(`draw ${glyph} --replace --skeleton '${JSON.stringify(skeleton)}'`);
  return run(`reference {"action":"letter","glyph":"${glyph}","against":{"image":"sha256:${att.hash}","region":[10,5,${W - 10},95],"pen":10}}`);
}

test('a drawn N, V, W and Z score within against a piece of the same letter, read in the piece\'s pen', async () => {
  for (const [glyph, sk] of Object.entries(SKELETONS)) {
    const L = LETTERS[glyph];
    const r = await scored(glyph, typeof sk === 'function' ? sk(600) : sk, L.contours, L.width);
    assert.ok(r.scored >= 3, `${glyph}: ${JSON.stringify(r)}`);
    assert.ok(r.rows.some((/** @type {{ facet: string }} */ x) => /^diagonal/.test(x.facet)), `${glyph} scores its diagonals`);
    assert.equal(r.matched, r.scored, `${glyph}: ${JSON.stringify(r.rows)}`);
  }
});

test('a V whose diagonals travel further than the piece\'s is flagged on its travel', async () => {
  const r = await scored('V', SKELETONS.V(800), LETTERS.V.contours, 800);
  const travel = r.rows.filter((/** @type {{ facet: string }} */ x) => / travel$/.test(x.facet));
  assert.equal(travel.length, 2);
  for (const t of travel) assert.ok(!t.within && t.off > 0.5, JSON.stringify(t));
});

test('at 5.5 to 7.5 px a pen, over pixel phases, rings, an S and a filled dot read no diagonal, and N, V, W, Z read the right count', () => {
  const ell = (/** @type {number} */ rx, /** @type {number} */ ry, /** @type {number} */ cx = 250, /** @type {number} */ cy = 350) => Array.from({ length: 120 }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / 120), cy + ry * Math.sin((2 * Math.PI * i) / 120)]);
  /** @type {Record<string, [number[][][], number]>} */
  const cases = {
    O: [[arcBand(350, 350, 350, 250, 0, 2 * Math.PI, 180)], 0],
    // A narrow O as one contour with a slit, so its counter stays open under the union fill.
    'narrow O': [[[...ell(250, 350), ...ell(150, 250).reverse()]], 0],
    S: [ROUNDS.S, 0],
    dot: [[ell(250, 350)], 0],
    N: [LETTERS.N.contours, 1], V: [LETTERS.V.contours, 2], W: [LETTERS.W.contours, 4], Z: [LETTERS.Z.contours, 1],
  };
  for (const [name, [contours, want]] of Object.entries(cases)) {
    const wrong = [];
    for (let k = 0.055; k <= 0.0751; k += 0.005) for (const ox of [5, 5.25, 5.5, 5.75]) for (const dy of [0, 0.5]) {
      const width = Math.ceil(900 * k) + 12, height = Math.ceil(700 * k) + 12;
      const mask = inkMask(contours, { width, height, k, ox, oy: height - 5 - dy });
      const ink = /** @type {import('../src/reference/bitmap.js').PixelBox} */ (maskBounds(mask, width, { x0: 0, y0: 0, x1: width, y1: height }));
      const n = strokesOf(mask, width, ink).diagonals.length;
      if (n !== want) wrong.push(`${(k * 100).toFixed(2)} px/${ox}/${dy}: ${n}`);
    }
    assert.deepEqual(wrong, [], `${name} should read ${want} diagonal${want === 1 ? '' : 's'}`);
  }
});

test('a slanted piece is named, not read as upright: an H sheared 12° and an N sheared 5°', () => {
  const shear = (/** @type {number[][][]} */ cs, /** @type {number} */ deg) => cs.map((c) => c.map(([x, y]) => [x + y * Math.tan(deg * DEG), y]));
  for (const [name, contours] of /** @type {[string, number[][][]][]} */ ([['H', shear([rect(0, 0, 100, 700), rect(400, 0, 500, 700), rect(100, 300, 400, 400)], 12)], ['N', shear(LETTERS.N.contours, 5)]])) {
    const { mask, width, ink } = maskFor(contours, 0.1);
    const m = /** @type {any} */ (measureLetter(mask, width, 1, ink));
    assert.match(m.warning ?? '', /slanted; .*deslant it first/, `${name}: ${JSON.stringify(m.warning)}`);
  }
  const { mask, width, ink } = maskFor(LETTERS.V.contours, 0.1);
  assert.equal(/** @type {any} */ (measureLetter(mask, width, 1, ink)).warning, undefined, 'a V leans both ways: not slanted');
});
