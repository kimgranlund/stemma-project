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
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await runCommand(s, 'edit [{"op":"setSystem","args":{"letters":{"m":{"like":"n","with":{"arch@3.top":"H"}}}}}]');
  assert.equal(r.applied, true, 'the shape is right; the missing n shows at draw');
  await assert.rejects(runCommand(s, 'draw m --replace'), /there is no recipe for n \(m like n\)/);
});
