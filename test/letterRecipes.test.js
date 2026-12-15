// Letter recipes (src/core/letterRecipes.js, docs/design/lettering-seeds.md "Letters as a system"): a letter
// as parts at named positions and as a relation to another letter, so one change reaches every letter
// built from it at the next system redraw.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { inkRuns } from '../src/measure/ink.js';
import { compileRecipe, recipeProblem, recipeMatrix, resolveRecipe } from '../src/core/letterRecipes.js';

const LETTERS = {
  n: { case: 'lower', stems: 2, counters: 1, use: [{ part: 'arch', left: 's1', right: 's2' }] },
  m: { like: 'n', stems: 3, counters: 2, add: [{ part: 'arch', left: 's2', right: 's3' }] },
  h: { like: 'n', top: 'asc', add: [{ part: 'stem', x: 's1', top: 'asc' }] },
  u: { like: 'n', turn: true, extra: 'spur', add: [{ part: 'stem', x: 's2', top: 'H*0.4' }] },
};
const fresh = async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, `edit [{"op":"setSystem","args":{"case":"lower","values":{"stem":100,"counter":60,"spur":80,"sbStraight":40},"letters":${JSON.stringify(LETTERS)}}}]`);
  for (const g of Object.keys(LETTERS)) await runCommand(s, `draw ${g} --replace`);
  return s;
};
/** Ink runs across a glyph at height y, rounded. @param {any} s @param {string} g @param {number} y @param {string} [master] */
const runsAt = (s, g, y, master = 'm-light') => inkRuns(s.font.glyphs[g].layers[master], { y }, s.font).map(([a, b]) => [Math.round(a), Math.round(b)]);

test('a recipe compiles to a skeleton of part references, with positions written out and the width counted', () => {
  const sk = compileRecipe('m', LETTERS);
  assert.equal(sk.case, 'lower');
  assert.equal(sk.width, '3*stem + 2*counter');
  assert.equal(sk.recipe, 'm');
  assert.deepEqual(sk.strokes.map((/** @type {any} */ st) => st.part), ['arch', 'arch']);
  assert.equal(sk.strokes[1].left, '(stem/2 + 1*(stem + counter))', 's2 is one stem and one counter past s1');
  assert.deepEqual(resolveRecipe('m', LETTERS).chain, ['n']);
});

test('letters drawn from recipes stand where their counts say: stems a counter apart, the m one stem and counter wider', async () => {
  const s = await fresh();
  // At mid x-height the n shows two stems 100 wide with a 60 counter, the m three.
  const n = runsAt(s, 'n', 150), m = runsAt(s, 'm', 150);
  assert.equal(n.length, 2); assert.equal(m.length, 3);
  assert.equal(n[0][1] - n[0][0], 100); assert.equal(n[1][0] - n[0][1], 60);
  assert.equal(m[2][0] - m[1][1], 60);
  // h is n with a stem to the ascender: ink above the x-height on the left only.
  assert.equal(runsAt(s, 'h', 600).length, 1);
  // u is n turned: its bowl is at the bottom, so at mid height both legs, and near the baseline one run.
  assert.equal(runsAt(s, 'u', 150).length, 2);
  assert.equal(runsAt(s, 'u', 20).length, 1);
});

test('one change to the counter widens each letter by its own count of counters, at the next system redraw', async () => {
  const s = await fresh();
  const before = Object.fromEntries(['n', 'm', 'h', 'u'].map((g) => [g, s.font.glyphs[g].layers['m-light'].width]));
  await runCommand(s, 'system set counter=90 --case lower');
  const r = await runCommand(s, 'system redraw');
  assert.deepEqual([...r.redrawn].sort(), ['h', 'm', 'n', 'u']);
  for (const g of ['n', 'h', 'u']) assert.equal(s.font.glyphs[g].layers['m-light'].width - before[g], 30, `${g} has one counter`);
  assert.equal(s.font.glyphs.m.layers['m-light'].width - before.m, 60, 'm has two');
});

test('a change to the letter a recipe is like reaches it: giving n a taller arch moves m, h and u', async () => {
  const s = await fresh();
  await runCommand(s, `edit [{"op":"setSystem","args":{"letters":{"n":${JSON.stringify({ ...LETTERS.n, use: [{ part: 'arch', left: 's1', right: 's2', top: 'H + 40' }] })}}}}]`);
  await runCommand(s, 'system redraw');
  for (const g of ['n', 'm', 'h']) assert.equal(runsAt(s, g, 520).length > 0, true, `${g}'s arch reaches 40 past the x-height`);
  assert.equal(runsAt(s, 'u', -20).length > 0, true, 'u, n turned, reaches 40 below the baseline');
});

test('system show lists the letter-by-part matrix', async () => {
  const s = await fresh();
  const r = await runCommand(s, 'system show --case lower');
  assert.deepEqual(r.letters.m, { like: 'n', chain: ['n'], parts: { arch: 2 }, bespoke: 0, flip: null });
  assert.equal(r.letters.u.flip, 'turn');
  assert.deepEqual(recipeMatrix({ x: { like: 'y' }, y: { like: 'x' } }).x, { error: 'recipes go round in a circle: x like y like x' });
});

test('a recipe that cannot be one is refused when it is set, with what to write instead', async () => {
  assert.match(recipeProblem('n', { case: 'lower', use: [{ part: 'arch', left: 'q1', right: 's2' }] }) ?? '', /uses q1; expressions use/);
  assert.match(recipeProblem('n', { case: 'lower', use: [{ x: 's1' }] }) ?? '', /names a part/);
  assert.match(recipeProblem('n', { like: 'o', colour: 'red' }) ?? '', /no field colour/);
  assert.match(recipeProblem('n', { use: [{ part: 'stem', x: 's1' }] }) ?? '', /give case/);
  assert.match(recipeProblem('n', { case: 'lower', width: 'W*0.5', use: [{ part: 'stem', x: 's1' }] }) ?? '', /cannot use W/);
  assert.match(recipeProblem('n', { case: 'lower', width: 0.8, use: [{ part: 'stem', x: 's1' }] }) ?? '', /expression in units/, 'a ratio of the height is refused: recipes count their width');
});

test('recipes are compiled when they are set, so a broken chain, part or drop is refused then and not at a redraw', async () => {
  const s = await fresh();
  const set = (letters) => runCommand(s, `edit [{"op":"setSystem","args":{"letters":${JSON.stringify(letters)}}}]`);
  await assert.rejects(set({ q: { like: 'z' } }), /letter q: there is no recipe for z/);
  await assert.rejects(set({ x: { like: 'y' }, y: { like: 'x' } }), /go round in a circle/);
  await assert.rejects(set({ m2: { like: 'n', with: { 'arch@3.top': 'H' } } }), /uses only 1 arch/);
  await assert.rejects(set({ v: { case: 'lower', use: [{ part: 'wedge', x: 's1' }] } }), /part wedge, which this font does not have/);
  await assert.rejects(set({ v: { case: 'lower', use: [{ part: 'stem', x: 's1', height: 'H' }] } }), /has no argument height/);
  await assert.rejects(set({ n: null }), /letter [mhu]: there is no recipe for n/, 'n cannot be dropped while m, h and u are like it');
  await assert.rejects(set({ t: { case: 'lower', strokes: [{ points: [['s1', 0], ['s1', 'H']], width: 'stem' }] }, t2: { like: 't', turn: true } }), /turn flips parts only/);
});

test('flips compose axis by axis: b mirrored is d, d turned is p, p mirrored is q', () => {
  const L = { b: { case: 'lower', stems: 2, counters: 1, use: [{ part: 'stem', x: 's1', top: 'asc' }, { part: 'bowl', x: 's1', right: 's2' }] },
    d: { like: 'b', mirror: true }, p: { like: 'd', turn: true }, q: { like: 'p', mirror: true } };
  const flips = (g) => compileRecipe(g, L).strokes.map((st) => st.flip ?? null);
  assert.deepEqual(flips('d'), ['mirror', 'mirror']);
  assert.deepEqual(flips('p'), ['both', 'both'], 'mirror then turn is top to bottom: the stem stays on the left');
  assert.deepEqual(flips('q'), ['turn', 'turn'], 'then mirror again is half a turn: the stem goes to the right');
});

test('positions are written out in plain strokes too', () => {
  const sk = compileRecipe('t', { t: { case: 'lower', stems: 1, counters: 0, strokes: [{ points: [['s1', 'base'], ['s1', 'H']], width: 'stem', cap: 'horizontal' }] } });
  assert.deepEqual(sk.strokes[0].points, [['(stem/2)', '0'], ['(stem/2)', 'H']]);
  assert.equal(sk.strokes[0].cap, 'horizontal');
});

test('drawn, b d p q put the stem where the letter has it: left up, right up, left down, right down', async () => {
  const s = await fresh();
  const L = { b: { case: 'lower', stems: 2, counters: 1, use: [{ part: 'stem', x: 's1', top: 'asc' }, { part: 'bowl', x: 's1', right: 's2' }] },
    d: { like: 'b', mirror: true }, p: { like: 'd', turn: true }, q: { like: 'p', mirror: true } };
  await runCommand(s, `edit [{"op":"setSystem","args":{"letters":${JSON.stringify(L)}}}]`);
  for (const g of Object.keys(L)) await runCommand(s, `draw ${g}${s.font.glyphs[g] ? ' --replace' : ''}`);
  /** The middle of the one run of ink at y, as a share of the advance. @param {string} g @param {number} y */
  const at = (g, y) => { const r = runsAt(s, g, y); assert.equal(r.length, 1, `${g} at ${y}: ${JSON.stringify(r)}`); return (r[0][0] + r[0][1]) / 2 / s.font.glyphs[g].layers['m-light'].width; };
  assert.ok(at('b', 600) < 0.5, 'b: stem up on the left');
  assert.ok(at('d', 600) > 0.5, 'd: stem up on the right');
  assert.ok(at('p', -100) < 0.5, 'p: stem down on the left');
  assert.ok(at('q', -100) > 0.5, 'q: stem down on the right');
  for (const g of ['p', 'q']) assert.equal(runsAt(s, g, 600).length, 0, `${g} has nothing above the x-height`);
});

test('a flip over a part already flipped in a narrower box, a flip on a plain stroke, and like "toString" are refused', async () => {
  assert.throws(() => compileRecipe('uu', { ...LETTERS, uu: { like: 'u', turn: true } }), /already flipped in a box/);
  assert.match(recipeProblem('t', { case: 'lower', strokes: [{ points: [['s1', 0], ['s1', 'H']], width: 'stem', flip: 'turn' }] }) ?? '', /takes no flip or box/);
  assert.match(recipeProblem('t', { case: 'lower', use: [{ part: 'stem', x: 's1', box: 'W' }] }) ?? '', /takes no flip or box/);
  assert.throws(() => compileRecipe('t', { t: { like: 'toString' } }), /there is no recipe for toString/);
});

test('recipes use the font\'s named values of their case, and dropping one a recipe uses is refused', async () => {
  const s = await fresh();
  await runCommand(s, 'system name archTop="H + 40" --case lower -- a taller arch, by name');
  await runCommand(s, `edit [{"op":"setSystem","args":{"letters":{"n":${JSON.stringify({ ...LETTERS.n, use: [{ part: 'arch', left: 's1', right: 's2', top: 'archTop' }] })}}}}]`);
  await runCommand(s, 'system redraw');
  for (const g of ['n', 'm', 'h']) assert.equal(runsAt(s, g, 520).length > 0, true, `${g}'s arch reaches archTop`);
  await assert.rejects(runCommand(s, 'edit [{"op":"setSystem","args":{"case":"lower","names":{"archTop":null}}}]'), /letter n: recipe n uses archTop, which is not a named value of lowercase/);
  await runCommand(s, 'system name capBar=H*0.5 --case upper');
  await assert.rejects(runCommand(s, 'edit [{"op":"setSystem","args":{"letters":{"r":{"case":"lower","use":[{"part":"stem","x":"s1","top":"capBar"}]}}}}]'), /uses capBar, which is not a named value of lowercase \(archTop\)/);
  assert.match(recipeProblem('n', { case: 'lower', use: [{ part: 'arch', left: 's1', right: 's2', top: 'archTop' }] }) ?? '', /uses archTop; .*it has none/);
  assert.equal(recipeProblem('n', { case: 'lower', use: [{ part: 'arch', left: 's1', right: 's2', top: 'archTop' }] }, ['archTop']), null);
});

test('a named value may not take a position word, which a recipe would write out in its place', async () => {
  const s = await fresh();
  for (const w of ['s2', 'left', 'desc']) await assert.rejects(runCommand(s, `system name ${w}=100 --case lower`), new RegExp(`named value ${w} is a position letter recipes use`));
});

test('flip boxes are compared by value, not by how they are written', () => {
  // n's box is its width as written; x, n mirrored and counted, has the same box written another way.
  const L = { n: { case: 'lower', width: 'counter + 2*stem', use: [{ part: 'arch', left: 's1', right: 's2' }] },
    x: { like: 'n', mirror: true, stems: 2, counters: 1 }, y: { like: 'x', mirror: true }, z: { like: 'w', mirror: true },
    w: { like: 'n', mirror: true, stems: 3, counters: 1 } };
  assert.deepEqual(compileRecipe('y', L).strokes.map((st) => st.flip ?? null), [null], 'mirrored twice in one box is unflipped');
  assert.throws(() => compileRecipe('z', L), /already flipped in a box of counter \+ 2\*stem, in a box of 3\*stem \+ 1\*counter/);
  // A named width is the same box as what it names.
  const named = { lower: { regular: '2*stem + counter' } };
  const N = { n: { case: 'lower', width: 'regular', use: [{ part: 'arch', left: 's1', right: 's2' }] }, x: { like: 'n', mirror: true, stems: 2, counters: 1 }, y: { like: 'x', mirror: true } };
  assert.deepEqual(compileRecipe('y', N, named).strokes.map((st) => st.flip ?? null), [null]);
});

test('the name check reads only expressions: point types, joins and 1e3 are not names', () => {
  const t = { case: 'lower', stems: 2, counters: 1, strokes: [{ points: [['s1', 'base'], ['s1', 'H*0.6', 'smooth'], ['s1', 'H', 'o'], ['s2', 'H', 'o'], ['s2', 'H*0.6', 'smooth'], ['s2', '1e3', 'corner']], width: 'stem', cap: 'horizontal', join: 'round' }] };
  assert.equal(compileRecipe('n', { n: t }).strokes[0].join, 'round');
  assert.equal(compileRecipe('o', { o: { case: 'lower', use: [{ part: 'stem', x: 's1', top: '1e3' }] } }).strokes[0].top, '1e3');
  assert.equal(recipeProblem('o', { case: 'lower', use: [{ part: 'stem', x: 's1', top: '1e3' }] }), null);
});

test('a named value that cannot be worked out does not make boxes that do not use it differ', () => {
  const L = { n: { case: 'lower', width: 'counter + 2*stem', use: [{ part: 'arch', left: 's1', right: 's2' }] }, x: { like: 'n', mirror: true, stems: 2, counters: 1 }, y: { like: 'x', mirror: true } };
  assert.deepEqual(compileRecipe('y', L, { lower: { bad: '1/(stem - stem)' } }).strokes.map((st) => st.flip ?? null), [null]);
});

test('a recipe may use max and min: positions inside a call are written out, and the call is not a name', async () => {
  const L = { b: { case: 'lower', stems: 2, counters: 1, use: [{ part: 'stem', x: 's1', top: 'asc' }, { part: 'bowl', x: 's1', right: 'max(s2, left + min(H/2, 1e3))', top: 'min(H, archTop) - roundStem/2' }] } };
  assert.equal(recipeProblem('b', L.b, ['archTop']), null);
  const sk = compileRecipe('b', L, { lower: { archTop: 'H - 20' } });
  assert.equal(sk.strokes[1].right, 'max((stem/2 + 1*(stem + counter)), (stem/2) + min(H/2, 1e3))', 'max and min stay; s2 and left are written out');
  assert.equal(sk.strokes[1].top, 'min(H, archTop) - roundStem/2');
  // Not a call, or not a function: refused as a name nothing has, when the recipe is checked and when it compiles.
  assert.match(String(recipeProblem('b', { case: 'lower', use: [{ part: 'stem', x: 'max' }] })), /use\[0\]\.x uses max/);
  assert.match(String(recipeProblem('b', { case: 'lower', use: [{ part: 'stem', x: 'pow(s1, 2)' }] })), /use\[0\]\.x uses pow/);
  assert.throws(() => compileRecipe('b', { b: { case: 'lower', use: [{ part: 'stem', x: 'min + 1' }] } }), /uses min, which is not a named value of lowercase/);
  // Set in a font and drawn: the bowl's side stands where the larger value puts it.
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, `edit [{"op":"setSystem","args":{"case":"lower","values":{"stem":100,"roundStem":100,"counter":300,"sbStraight":40,"sbRound":40},"names":{"archTop":"H - 20"},"letters":${JSON.stringify(L)}}}]`);
  await runCommand(s, 'draw b --replace');
  const H = s.font.masters[0].metrics?.xHeight ?? 500;
  assert.deepEqual(runsAt(s, 'b', (Math.min(H, H - 20)) / 2), [[40, 140], [440, 540]], 'the stem, then the bowl\'s side at s2 (400 on from s1), which is past left + H/2');
});

test('a box that calls max or min is the same box only when written the same', () => {
  // n has a box of w1; x is n mirrored in it, with a width of w2; y, x mirrored, flips n's arch again in a box of w2.
  const L = (/** @type {string} */ w1, /** @type {string} */ w2) => ({ n: { case: 'lower', width: w1, use: [{ part: 'arch', left: 's1', right: 's2' }] }, x: { like: 'n', mirror: true, width: w2 }, y: { like: 'x', mirror: true } });
  const same = (/** @type {string} */ w1, /** @type {string} */ w2, named = {}) => { try { compileRecipe('y', L(w1, w2), { lower: named }); return true; } catch (err) { assert.match(String(err), /already flipped in a box of/); return false; } };
  // Each pair agrees wherever the spec's values stand in one order, and differs in a font where they do not.
  for (const [w1, w2] of [['2*stem + counter', 'max(2*stem + counter, 600)'], ['counter', 'max(stem, counter)'], ['H', 'max(W, H)'], ['stem', 'min(stem, counter)'], ['xh', 'max(xh, 500)'],
    ['2*stem + counter', 'max(2*stem + counter, 3*stem)'], ['2*stem + counter', 'min(2*stem + counter, 2000)']]) {
    assert.equal(same(w1, w2), false, `${w1} and ${w2} are not one box`);
    assert.equal(same(w2, w1), false, `${w2} and ${w1} are not one box`);
  }
  // Through a named value too: regular is a max, so it is not the box it happens to equal at the probes.
  assert.equal(same('2*stem + counter', 'regular', { regular: 'max(2*stem + counter, 600)' }), false);
  assert.equal(same('regular', 'wide', { regular: 'max(2*stem + counter, 600)', wide: 'regular' }), false, 'by text, so even a name for the same value differs');
  // Written the same, spaces aside, a box with a function is one box; and plain arithmetic is still compared by value.
  assert.equal(same('max(2*stem + counter, 600)', 'max( 2*stem+counter,600 )'), true);
  assert.equal(same('regular', 'regular', { regular: 'max(2*stem + counter, 600)' }), true);
  assert.equal(same('counter + 2*stem', '2*stem + counter'), true);
  assert.equal(same('regular', 'counter + stem*2', { regular: '2*stem + counter', floor: 'max(stem, 50)' }), true, 'a named value with a function that neither box reaches changes nothing');
  assert.equal(same('2*stem + counter', '2*stem + counter + 1'), false);
});
