// A slanted lettering piece is read upright before system fit compares it (#427,
// docs/design/lettering-seeds.md): its lean is read from the straight strokes its letters share,
// each copy is sheared upright (uprightBox), and the fit then reads stems where it read diagonals.
// The piece is test/systemFit.test.js's H E N pair at 10 px a pen, sheared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createImageShelf, makeAttachment } from '../src/agent/images.js';
import { readFileSync } from 'node:fs';
import { uprightBox, pieceSlant } from '../src/reference/index.js';
import { measureLetter } from '../src/reference/letter.js';
import { maskBounds } from '../src/reference/bitmap.js';
import { renderPNG, slab, counterclockwise, inkMask } from './fixtures/referenceShapes.js';

const rect = (/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1) => counterclockwise([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const shift = (/** @type {number[][][]} */ cs, /** @type {number} */ dx) => cs.map((c) => c.map(([x, y]) => [x + dx, y]));
/** Sheared by `deg` degrees, right lean positive: x moves by y·tan. */
const shear = (/** @type {number[][][]} */ cs, /** @type {number} */ deg) => cs.map((c) => c.map(([x, y]) => [x + y * Math.tan((deg * Math.PI) / 180), y]));
const H = [rect(0, 0, 100, 700), rect(320, 0, 420, 700), rect(100, 340, 320, 420)];
const E = [rect(0, 0, 100, 700), rect(100, 620, 400, 700), rect(100, 340, 350, 420), rect(100, 0, 400, 80)];
const N = [rect(0, 0, 100, 700), rect(400, 0, 500, 700), slab(50, 700, 450, 0, 90)];
const AT = [0, 700, 1400, 2100, 2800, 3500];
const LETTERS = [H, H, E, E, N, N];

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

/** The H E N piece sheared by `deg`, drawn at the starting spec, with each copy's box widened for the lean. */
async function setup(deg) {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const lean = 70 * Math.tan((deg * Math.PI) / 180); // pixels the top moves at 10 units a pixel
  const width = 20 + 4200 / 10 + 20 + Math.ceil(Math.abs(lean));
  const ox = 20 + Math.max(0, -lean);
  const contours = LETTERS.flatMap((l, i) => shear(shift(l, AT[i]), deg));
  const bytes = await renderPNG(contours, { width, height: 100, k: 0.1, ox, oy: 85 });
  const att = await makeAttachment({ bytes, width, height: 100, name: 'piece.png' });
  shelf.keep(att);
  // Each box holds its copy with 2 px to spare, and none of its neighbours, leaning either way.
  const region = (/** @type {number} */ i) => [ox + AT[i] / 10 - 2 + Math.min(0, lean), 5, ox + AT[i] / 10 + 52 + Math.max(0, lean), 95];
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  await run('system set stem=100 thin=100 diag=100 counter=180 sbStraight=100 --case upper -- the spec before the fit');
  for (const [g, sk] of Object.entries(SKELETONS)) await run(`draw ${g} --replace --skeleton '${JSON.stringify(sk)}'`);
  const piece = { image: `sha256:${att.hash}`, pen: 10, letters: { H: [region(0), region(1)], E: [region(2), region(3)], N: [region(4), region(5)] } };
  return { run, piece };
}

test('uprightBox stands a sheared stem up at its width across, and loses no ink of a T in a tight box, either way it leans', async () => {
  const T = [counterclockwise([[0, 620], [400, 620], [400, 700], [0, 700]]), counterclockwise([[160, 0], [240, 0], [240, 620], [160, 620]])];
  for (const deg of [12, 18, -12]) {
    const lean = 70 * Math.tan((deg * Math.PI) / 180), width = 80 + Math.ceil(Math.abs(lean)), ox = 20 + Math.max(0, -lean);
    const geo = { width, height: 100, k: 0.1, ox, oy: 85 };
    const mask = inkMask(shear(T, deg), geo);
    const box = { x0: 0, y0: 0, x1: width, y1: 100 };
    const count = (/** @type {Uint8Array} */ m) => m.reduce((n, v) => n + (v ? 1 : 0), 0);
    const up = uprightBox(mask, width, box, deg);
    assert.equal(count(up.mask), count(mask), `${deg}°: every ink pixel is kept`);
    // Upright again, the stem's run across is 8 px on every row below the bar.
    const runs = [];
    for (let y = 30; y < 80; y++) { let n = 0; for (let x = 0; x < up.width; x++) n += up.mask[y * up.width + x] ? 1 : 0; runs.push(n); }
    assert.ok(runs.every((n) => Math.abs(n - 8) <= 1), `${deg}°: stem runs ${[...new Set(runs)]}`);
  }
});

test('pieceSlant: a lean two letters share, never a diagonal of one letter, never past 25 degrees', () => {
  const S = (/** @type {[string, number][]} */ xs) => pieceSlant(xs.map(([glyph, lean]) => ({ glyph, lean })));
  assert.equal(S([['H', 0], ['H', 0], ['A', 18], ['A', -18], ['N', 0], ['N', 0], ['N', -40]]).degrees, 0, 'upright, with diagonals');
  assert.equal(S([['H', 12.2], ['H', 11.8], ['E', 12], ['N', 12.4], ['N', 12], ['N', -30]]).degrees, 12, 'sheared 12');
  assert.equal(S([['H', 5.1], ['E', 4.9], ['N', 5], ['N', 5.2]]).degrees, 5.1, 'a lean under a diagonal\'s, read as between');
  assert.equal(S([['Z', 26.6], ['Z', 26.6], ['X', 28], ['X', -28]]).degrees, 0, 'Z and X diagonals are past 25 degrees');
  assert.equal(S([['H', 0], ['H', 0], ['Z', 20], ['Z', 20], ['Z', 20]]).degrees, 0, 'a diagonal in one letter only');
  assert.equal(S([['H', -12], ['E', -12.3], ['N', -11.8]]).degrees, -12, 'a left lean');
  // The legs of an A or a V lean apart, so neither letter votes: upright beside an H, and no slant from them alone when sheared.
  assert.equal(S([['H', 0], ['H', 0], ['A', 19.7], ['A', -19.7], ['V', 19.7], ['V', -19.7]]).degrees, 0, 'upright H A V');
  assert.equal(S([['A', 31.7], ['A', -7.7], ['V', 31.7], ['V', -7.7]]).degrees, 0, 'A and V sheared 12: no letter shares a lean');
  assert.equal(S([['N', 12], ['N', 12.3], ['N', -28], ['n', 11.8], ['n', 12.1]]).degrees, 12.1, 'an N votes with its stems, not its diagonal');
  assert.match(S([['H', 27], ['E', 27], ['N', 27.2]]).why, /under 25 degrees/, 'a run past 25 degrees says so');
  assert.equal(S([]).degrees, 0);
});

// Brush stems spread a few degrees (#455): Happy's n, u and m lean 14 to 21.5 and no three of a
// letter's strokes share 3 degrees, so on main no letter voted. Each letter now votes its axis.
test('pieceSlant: brush letters whose stems spread vote their median axis, one vote a letter', () => {
  const S = (/** @type {[string, number][]} */ xs) => pieceSlant(xs.map(([glyph, lean]) => ({ glyph, lean })));
  const happy = S([['n', 15], ['n', 19], ['u', 16], ['u', 20], ['m', 14], ['m', 18], ['m', 21.5]]);
  assert.ok(Math.abs(happy.degrees - 18) <= 0.5, JSON.stringify(happy));
  assert.equal(happy.letters, 3);
  // An M's arms leave the axis on both sides and drop out as a pair; so do a K's arm and leg.
  assert.ok(Math.abs(S([['M', 19], ['M', 19.4], ['M', 31], ['M', 7], ['l', 19]]).degrees - 19) <= 0.3, 'M beside l');
  assert.equal(S([['K', 19], ['K', -11], ['K', 59], ['l', 19]]).degrees, 19, 'K beside l');
  // A K with only its stem and leg read cannot say which is its axis: it abstains, and the H alone sets nothing.
  assert.equal(S([['K', 19], ['K', -11], ['H', 0], ['H', 0]]).degrees, 0, 'K stem and leg beside an H');
  assert.equal(S([['K', 19], ['K', -11], ['H', 0], ['H', 0]]).letters, 1);
  // Upright letters with arms or legs read upright.
  assert.equal(S([['M', 0], ['M', 0], ['M', 20], ['M', -20], ['W', 15], ['W', -15], ['W', 15], ['W', -15], ['X', 28], ['X', -28], ['Y', 30], ['Y', -30], ['Y', 0]]).degrees, 0, 'upright M W X Y');
  // An A's and a V's legs at plus and minus 5 never vote, beside a slanted l or alone.
  assert.equal(S([['A', 5], ['A', -5], ['V', 5], ['V', -5]]).degrees, 0, 'A and V legs at 5');
  assert.equal(S([['A', 5], ['A', -5], ['V', 5], ['V', -5]]).letters, 0);
});

// Each part of a letter's vote, held on its own (#455, Fable's PR review: each could change and the
// tests above stayed green). Every case pairs the letter with an l, so a vote sets the slant only
// when the letter casts one.
test('pieceSlant: a letter\'s vote, rule by rule', () => {
  const S = (/** @type {[string, number][]} */ xs) => pieceSlant(xs.map(([glyph, lean]) => ({ glyph, lean })));
  // (a) all strokes on one side within 8 degrees: [12, 20] votes 16, though no 4-degree band holds a majority.
  assert.equal(S([['n', 12], ['n', 20], ['l', 16]]).degrees, 16, 'rule (a)');
  // (b)'s band is 4 degrees either side: 15 and 18.8 share it, the 40 is left out, and the n votes 16.9.
  assert.equal(S([['n', 15], ['n', 18.8], ['n', 40], ['l', 17]]).letters, 2, 'rule (b) band of 4 degrees');
  // ... and no wider: 15 and 19.5 are 4.5 apart, so neither band holds a majority and the n abstains.
  assert.equal(S([['n', 15], ['n', 19.5], ['n', 40], ['l', 17]]).letters, 1, 'rule (b) band no wider than 4 degrees');
  // (b)'s tie goes to the candidate nearer upright: 6 and 9 each hold three of four, the n votes 6.
  assert.equal(S([['n', 3], ['n', 6], ['n', 9], ['n', 12], ['l', 6]]).degrees, 6, 'rule (b) tie nearer upright');
  // Strokes are set aside by stroke, not by value: of [0, 0, 10, 25] one 0 pairs with the 25, and
  // the rest [0, 10] has no majority, so the letter abstains.
  assert.equal(S([['n', 0], ['n', 0], ['n', 10], ['n', 25], ['l', 10]]).letters, 1, 'set aside by index');
});

// The m of Happy's "me", its own ink (the largest run of its gold in its box, 2 px to spare), as
// scripts/lettering-fit.mjs isolates it. Sheared upright at 18.1 to 18.4 degrees its middle stem
// read as one -8.1 degree diagonal, and the reader then dropped all three stems for the none
// strokesOf finds upright, so the m lost its structure 0.2 degrees from the slant #455 reads (#455,
// Fable's plan review). Read from 17.5 to 20.5 in steps of 0.1 degree, it keeps three stems.
test('the brush m of "me" reads three stems at every slant from 17.5 to 20.5 degrees', () => {
  const rows = /** @type {string[]} */ (JSON.parse(readFileSync(new URL('./fixtures/lettering/me-m.json', import.meta.url), 'utf8')).rows);
  const w = rows[0].length, h = rows.length, mask = new Uint8Array(w * h);
  rows.forEach((r, y) => [...r].forEach((c, x) => { if (c === '#') mask[y * w + x] = 1; }));
  const lost = [];
  for (let k = 175; k <= 205; k++) {
    const up = uprightBox(mask, w, { x0: 0, y0: 0, x1: w, y1: h }, k / 10);
    const m = /** @type {any} */ (measureLetter(up.mask, up.width, up.height, { x0: 0, y0: 0, x1: up.width, y1: up.height }));
    if (m.stems?.length !== 3 || m.diagonals) lost.push(`${k / 10}°: ${m.stems?.length ?? 0} stems${m.diagonals ? `, diagonals ${m.diagonals.map((/** @type {any} */ d) => d.lean)}` : ''}`);
  }
  assert.deepEqual(lost, []);
});

// The leaning-stem rule must not reach a condensed V, A or W standing all but upright (#455, Fable's
// PR review). A diagonal under about 16 degrees stays inside its own row run, and the edge reader can
// miss a leg, so "some row-run stem holds no diagonal" read these as 2, 3 or 4 stems. Held diagonals
// must be a strict minority of the row-run stems: each reads no stem and keeps a diagonal, as before.
test('a condensed V, A and W leaning half a degree still read diagonals, not stems', () => {
  const H = 700;
  const shapes = {
    V: (/** @type {number} */ W, /** @type {number} */ p) => [slab(p / 2, H, W / 2, 0, p), slab(W / 2, 0, W - p / 2, H, p)],
    A: (/** @type {number} */ W, /** @type {number} */ p) => [slab(p / 2, 0, W / 2, H, p), slab(W / 2, H, W - p / 2, 0, p), rect(W * 0.2, 200, W * 0.8, 200 + p * 0.8)],
    W: (/** @type {number} */ W, /** @type {number} */ p) => [slab(p / 2, H, W / 4, 0, p), slab(W / 4, 0, W / 2, H, p), slab(W / 2, H, 3 * W / 4, 0, p), slab(3 * W / 4, 0, W - p / 2, H, p)],
  };
  /** @type {[keyof shapes, number, number][]} letter, pen in units, width in pens; at 0.1 px a unit */
  const cases = [['V', 100, 3], ['A', 70, 4], ['W', 100, 5.5], ['W', 140, 4.5]];
  const wrong = [];
  for (const [name, pen, pens] of cases) for (const lean of [-0.5, 0.5]) {
    const t = Math.tan((lean * Math.PI) / 180), k = 0.1;
    const cs = shapes[name](pen * pens, pen).map((c) => c.map(([x, y]) => [x + y * t + 60, y]));
    const width = Math.ceil((pen * pens + 200) * k) + 40, height = Math.ceil(H * k) + 30;
    const mask = inkMask(cs, { width, height, k, ox: 20, oy: Math.ceil(H * k) + 15 });
    const m = /** @type {any} */ (measureLetter(mask, width, 1, /** @type {any} */ (maskBounds(mask, width, { x0: 0, y0: 0, x1: width, y1: height }))));
    if (m.stems.length || !m.diagonals?.length) wrong.push(`${name} ${pens} pens of ${pen} at ${lean}°: ${m.stems.length} stems, ${m.diagonals?.length ?? 0} diagonals`);
  }
  assert.deepEqual(wrong, []);
});

// Nor an N, whose diagonal stays inside the third row run it makes (#455, Fable's second review):
// an N 3.35 to 3.8 pens wide near upright read three stems and no diagonal. An m's row-run stems
// stand apart in most rows; an N's diagonal shows as a third run in under half of them.
test('an N 3.5 pens wide leaning 1 degree still reads two stems and a diagonal', () => {
  const H = 700, pen = 100, W = 3.5 * pen, k = 0.05, t = Math.tan(Math.PI / 180);
  const cs = [rect(0, 0, pen, H), rect(W - pen, 0, W, H), slab(pen / 2, H, W - pen / 2, 0, pen)].map((c) => c.map(([x, y]) => [x + y * t + 60, y]));
  const width = Math.ceil((W + 200) * k) + 40, height = Math.ceil(H * k) + 30;
  const mask = inkMask(cs, { width, height, k, ox: 20, oy: Math.ceil(H * k) + 15 });
  const m = /** @type {any} */ (measureLetter(mask, width, 1, /** @type {any} */ (maskBounds(mask, width, { x0: 0, y0: 0, x1: width, y1: height }))));
  assert.deepEqual([m.stems.length, m.diagonals?.length ?? 0], [2, 1]);
});

test('system fit on a piece sheared 12 degrees reads its lean and the same values as upright; on main it read diagonals', async () => {
  const { run, piece } = await setup(12);
  const r = await run(`system fit --piece '${JSON.stringify(piece)}'`);
  assert.ok(Math.abs(r.slant.degrees - 12) <= 1, JSON.stringify(r.slant));
  assert.ok(Math.abs(r.values.counter.to - 220) <= 12, `counter ${r.values.counter.to}`);
  assert.ok(Math.abs(r.values.thin.to - 80) <= 12, `thin ${r.values.thin.to}`);
  assert.match(r.verdict, /^better on letters it did not see/);
  assert.ok(!r.structureDiffers, JSON.stringify(r.structureDiffers));
  assert.ok(r.overlap.after > 0.6, `overlap is read upright too: ${JSON.stringify(r.overlap)}`);
  // Given as 0, the piece is read as it stands: its stems are diagonals and the structure differs.
  const flat = await run(`system fit --piece '${JSON.stringify({ ...piece, slant: 0 })}'`);
  assert.equal(flat.slant.from, 'given');
  assert.ok(flat.structureDiffers, 'read as it stands, the sheared stems are diagonals');
});

test('system fit reads a small lean (5 degrees) and a left lean (-12) upright too', async () => {
  for (const deg of [5, -12]) {
    const { run, piece } = await setup(deg);
    const r = await run(`system fit --piece '${JSON.stringify(piece)}'`);
    assert.ok(Math.abs(r.slant.degrees - deg) <= 1, `${deg}: ${JSON.stringify(r.slant)}`);
    assert.ok(Math.abs(r.values.counter.to - 220) <= 12, `${deg}: counter ${r.values.counter.to}`);
    assert.ok(!r.structureDiffers, `${deg}: ${JSON.stringify(r.structureDiffers)}`);
  }
});

test('an upright H A V piece reads upright: the A and V legs share an angle but neither letter leans', async () => {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const shelf = createImageShelf();
  session.useImages(shelf);
  const A = [slab(50, 0, 300, 700, 100), slab(550, 0, 300, 700, 100), rect(150, 200, 450, 280)];
  const V = [slab(50, 700, 300, 0, 100), slab(550, 700, 300, 0, 100)];
  const seq = [H, H, A, A, V, V];
  const bytes = await renderPNG(seq.flatMap((l, i) => shift(l, i * 800)), { width: 40 + seq.length * 80, height: 100, k: 0.1, ox: 20, oy: 85 });
  const att = await makeAttachment({ bytes, width: 40 + seq.length * 80, height: 100, name: 'hav.png' });
  shelf.keep(att);
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  await run('system set stem=100 thin=100 diag=100 counter=180 sbStraight=100 --case upper -- the spec before the fit');
  const diag = (/** @type {number[][]} */ ...legs) => legs.map((pts) => ({ points: pts, width: 'diag', cap: 'horizontal' }));
  await run(`draw H --replace --skeleton '${JSON.stringify(SKELETONS.H)}'`);
  await run(`draw A --replace --skeleton '${JSON.stringify({ case: 'upper', width: '600', sides: ['diagonal', 'diagonal'], strokes: [...diag([[50, 0], [300, 'H']], [[550, 0], [300, 'H']]), { points: [[150, 240], [450, 240]], width: 'thin', cap: 'butt' }] })}'`);
  await run(`draw V --replace --skeleton '${JSON.stringify({ case: 'upper', width: '600', sides: ['diagonal', 'diagonal'], strokes: diag([[50, 'H'], [300, 0]], [[550, 'H'], [300, 0]]) })}'`);
  const box = (/** @type {number} */ i) => [20 + i * 80 - 4, 5, 20 + i * 80 + 68, 95];
  const piece = { image: `sha256:${att.hash}`, pen: 10, letters: { H: [box(0), box(1)], A: [box(2), box(3)], V: [box(4), box(5)] } };
  const r = await run(`system fit --piece '${JSON.stringify(piece)}'`);
  assert.equal(r.slant.degrees, 0, JSON.stringify(r.slant));
  assert.ok(!r.structureDiffers, JSON.stringify(r.structureDiffers));
  assert.ok(r.error.after < 0.2, JSON.stringify(r.error));
  const sc = await run(`system score --piece '${JSON.stringify(piece)}'`);
  assert.equal(sc.slant.degrees, 0, 'score reads, and says, the same slant');
});

test('an upright piece reads upright, and a slant past 45 degrees is refused', async () => {
  const { run, piece } = await setup(0);
  const r = await run(`system fit --piece '${JSON.stringify(piece)}'`);
  assert.equal(r.slant.degrees, 0);
  await assert.rejects(run(`system fit --piece '${JSON.stringify({ ...piece, slant: 50 })}'`), /under 45/);
});
