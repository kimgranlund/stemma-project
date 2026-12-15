// A lettering system written wholly as recipes (src/core/letterRecipes.js): the Create capitals
// (E F H I L T A D R O) and the Happy lowercase (m n h u o a p), in the spec the fit loop reached on
// the Create piece (docs/design/lettering-seeds.md). The fixture is test/fixtures/lettering/create-happy.json.
// Every letter draws clean from its recipe; the letter-by-part matrix shows every letter is parts only
// (R's leg and the rounds O and o since the leg and round parts, issue #382); and one change to a value or a named height reaches every letter that uses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { inkRuns } from '../src/measure/ink.js';

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/lettering/create-happy.json', import.meta.url), 'utf8'));
const LETTERS = Object.keys(FIXTURE.letters);

async function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const run = async (/** @type {string} */ line) => runCommand(session, line);
  for (const kase of ['upper', 'lower']) {
    const args = { case: kase, values: FIXTURE.values, ...(FIXTURE.names[kase] ? { names: FIXTURE.names[kase] } : {}) };
    await run(`edit ${JSON.stringify([{ op: 'setSystem', args }])}`);
  }
  await run(`edit ${JSON.stringify([{ op: 'setSystem', args: { letters: FIXTURE.letters } }])}`);
  for (const g of LETTERS) await run(`draw ${g} --replace`);
  return { session, run };
}

const layer = (/** @type {any} */ session, /** @type {string} */ g) => session.font.glyphs[g].layers['m-light'];
const width = (/** @type {any} */ session, /** @type {string} */ g) => layer(session, g).width;
/** The runs of ink a vertical line at x crosses in a glyph's Light layer, rounded to the unit. */
const column = (/** @type {any} */ session, /** @type {string} */ g, /** @type {number} */ x) =>
  inkRuns(layer(session, g), { x }, session.font).map(([p, q]) => [Math.round(p), Math.round(q)]);

test('every letter of the set draws from its recipe, in every master, with a clean check', async () => {
  const { session, run } = await setup();
  for (const g of LETTERS) {
    for (const m of ['m-light', 'm-bold']) assert.ok(session.font.glyphs[g].layers[m].paths.length, `${g} has paths in ${m}`);
    const c = await run(`check ${g}`);
    assert.deepEqual(c.warnings, [], `${g}: ${JSON.stringify(c.warnings)}`);
  }
});

test('the letter-by-part matrix: every letter is parts only, and the relations are kept', async () => {
  const { run } = await setup();
  const { letters } = await run('system show');
  const bespoke = LETTERS.filter((g) => letters[g].bespoke);
  assert.deepEqual(bespoke, [], 'no letter has a stroke of its own');
  assert.deepEqual(letters.R.parts, { stem: 1, bowl: 1, leg: 1 });
  assert.deepEqual(letters.O.parts, { round: 1 });
  assert.deepEqual(letters.o.chain, ['O']);
  assert.deepEqual(letters.E.chain, ['F']);
  assert.deepEqual(letters.a.chain, ['p', 'D']);
  assert.equal(letters.u.flip, 'turn');
  assert.equal(letters.a.flip, 'mirror');
  assert.deepEqual(letters.m.parts, { arch: 2 });
  for (const g of LETTERS) assert.ok(!('error' in letters[g]), `${g}: ${letters[g].error}`);
});

test('a wider counter widens each letter by its count of counters, capitals and lowercase alike', async () => {
  const { session, run } = await setup();
  const before = Object.fromEntries(LETTERS.map((g) => [g, width(session, g)]));
  await run('system set counter=191 --case upper -- wider capitals');
  await run('system set counter=191 --case lower -- wider lowercase');
  await run('system redraw');
  // counters in each recipe, after like: H A F E L 1, T D R O 2, I 0; n h u 1, m 2, p a 1.5, o 1.
  const counts = { I: 0, H: 1, F: 1, E: 1, L: 1, T: 2, A: 1, D: 2, R: 2, O: 2, n: 1, m: 2, h: 1, u: 1, o: 1, p: 1.5, a: 1.5 };
  // R's leg ends on a horizontal cut, which is wider the flatter the leg runs, so a wider R gains a unit more.
  for (const g of LETTERS) {
    const grew = width(session, g) - before[g], want = 30 * counts[/** @type {keyof typeof counts} */ (g)];
    assert.ok(Math.abs(grew - want) <= (g === 'R' ? 1 : 0), `${g} grew ${grew}, expected ${want}`);
  }
});

test('one named bar height moves the bars of H, F and E and the foot of R\'s bowl together, and leaves L and A\'s crossbar', async () => {
  const { session, run } = await setup();
  const sb = FIXTURE.values.sbStraight, stem = FIXTURE.values.stem;
  const x = sb + stem + 40; // inside the first counter, clear of the stems
  const was = { H: column(session, 'H', x), F: column(session, 'F', x), E: column(session, 'E', x), L: column(session, 'L', x), R: column(session, 'R', x), A: column(session, 'A', x) };
  await run('system name barHeight="H/2 + 60" --case upper -- a higher bar');
  await run('system redraw');
  const now = { H: column(session, 'H', x), F: column(session, 'F', x), E: column(session, 'E', x), L: column(session, 'L', x), R: column(session, 'R', x), A: column(session, 'A', x) };
  // H's only run, F's lower and E's middle run are the bar at barHeight.
  const moved = (/** @type {number[]} */ [p, q], /** @type {number[]} */ [r, s]) => [r - p, s - q];
  assert.deepEqual(moved(was.H[0], now.H[0]), [60, 60]);
  assert.deepEqual(moved(was.F[0], now.F[0]), [60, 60]);
  assert.deepEqual(moved(was.E[1], now.E[1]), [60, 60]);
  assert.deepEqual(now.H[0], now.E[1], 'H\'s bar and E\'s middle arm are one height');
  assert.deepEqual(now.L, was.L, 'L has no bar at barHeight');
  assert.deepEqual(moved(was.R[0], now.R[0]), [60, 60], 'the foot of R\'s bowl sits at barHeight');
  assert.deepEqual(now.R.at(-1), was.R.at(-1), 'R\'s bowl keeps its top');
  assert.deepEqual(now.A, was.A, 'A\'s crossbar has a name of its own');
});

/** The lowest and highest y of a glyph's Light outline, on- and off-curve points together. */
const extent = (/** @type {any} */ session, /** @type {string} */ g) => {
  const ys = layer(session, g).paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.y));
  return [Math.min(...ys), Math.max(...ys)];
};
/** The width of a glyph's Light outline. */
const body = (/** @type {any} */ session, /** @type {string} */ g) => {
  const xs = layer(session, g).paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.x));
  return Math.max(...xs) - Math.min(...xs);
};

test('the relations draw the shapes they name: p descends, a and u stand on the baseline, h reaches the ascender, o is n-sized', async () => {
  const { session } = await setup();
  const [nLow, nHigh] = extent(session, 'n');
  assert.ok(extent(session, 'p')[0] < -100, `p descends: ${extent(session, 'p')}`);
  assert.ok(Math.abs(extent(session, 'a')[0]) <= 1, `a stands on the baseline: ${extent(session, 'a')}`);
  assert.ok(extent(session, 'u')[0] >= nLow - 20, `u stays on the baseline: ${extent(session, 'u')}`);
  assert.ok(extent(session, 'h')[1] > nHigh + 100, `h rises past the x-height: ${extent(session, 'h')} against n ${nHigh}`);
  assert.ok(Math.abs(body(session, 'o') / body(session, 'n') - 1) <= 0.1, `o ${body(session, 'o')} against n ${body(session, 'n')}`);
});
