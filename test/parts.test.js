// Named parts in skeletons (src/core/parts.js, docs/design/glyph-creation.md "Parts"): a skeleton
// refers to a stem, a bar with its spur, an arch, a bowl, a diagonal leg, a closed round or the G's turn-in by name, and a change to
// the part, or to a value it uses, reaches every letter drawn with it at the next system redraw.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { inkRuns } from '../src/measure/ink.js';
import { BUILTIN_PARTS, SKELETON_NAMES, partProblem, expandParts } from '../src/core/parts.js';
import { compileSkeleton } from '../src/draw/index.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
const SPEC = 'system set stem=100 thin=80 roundStem=100 spur=50 counter=200 sbStraight=50 sbRound=40 --case upper -- the piece';
/** Ink runs across a glyph at height y in one master, rounded, as [start, end] pairs. @param {any} s @param {string} g @param {number} y @param {string} [master] */
const runsAt = (s, g, y, master = 'm-light') => inkRuns(s.font.glyphs[g].layers[master], { y }, s.font).map(([a, b]) => [Math.round(a), Math.round(b)]);

const H = { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [
  { part: 'stem', x: 'stem/2' }, { part: 'stem', x: 'W - stem/2' }, { part: 'bar', y: 'H*0.47', from: 'stem/2', to: 'W - stem/2', spurLeft: 1 }] };
const E = { case: 'upper', width: 'stem + counter*1.4', sides: ['straight', 'straight'], strokes: [
  { part: 'stem', x: 'stem/2' }, { part: 'bar', y: 'H - thin/2', from: 'stem/2', to: 'W' },
  { part: 'bar', y: 'H*0.54', from: 'stem/2', to: 'stem + counter*0.7', spurLeft: 1 }, { part: 'bar', y: 'thin/2', from: 'stem/2', to: 'W' }] };
const I = { case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }] };

test('the part names are the skeleton names draw evaluates, and every built-in part is a valid definition', () => {
  const sk = { case: 'upper', width: 1, sides: ['straight', 'straight'], strokes: [{ points: [[SKELETON_NAMES.filter((n) => n !== 'W').join(' + '), 0], [0, 'W']], width: 1 }] };
  assert.doesNotThrow(() => compileSkeleton(createSampleFont(), sk, { glyph: 'X' }), 'draw knows every name a part may use');
  for (const [name, def] of Object.entries(BUILTIN_PARTS)) assert.equal(partProblem(name, def), null, name);
});

test('a part is drawn in its own scope: arguments are evaluated in the skeleton\'s names, then the part\'s strokes', () => {
  const font = createSampleFont();
  const viaPart = compileSkeleton(font, { ...H, strokes: [H.strokes[2]] }, { glyph: 'H' });
  const plain = compileSkeleton(font, { ...H, strokes: [{ points: [['stem/2 - 1*(stem/2 + spur)', 'H*0.47'], ['W - stem/2 + 0*(stem/2 + spur)', 'H*0.47']], width: 'thin', cap: 'butt' }] }, { glyph: 'H' });
  assert.deepEqual(viaPart.steps, plain.steps, 'a bar part draws what the same stroke written out draws');
  assert.deepEqual(viaPart.parts, ['bar']);
  // An argument that uses W - x - (precedence) stays one value: the part sees the number, not the text.
  const r = compileSkeleton(font, { ...H, strokes: [{ part: 'stem', x: 'W - stem/2', top: 'H - 10' }] }, { glyph: 'H' });
  const pts = /** @type {any} */ (r.steps[0]).args.points;
  assert.ok(typeof pts[1][1] === 'number' ? pts[1][1] > 0 : Object.values(pts[1][1]).every((v) => /** @type {number} */ (v) > 0));
});

test('a bad reference says what to fix: unknown part, unknown or missing argument', () => {
  const font = createSampleFont();
  const sk = (/** @type {any} */ st) => ({ ...H, strokes: [st] });
  assert.throws(() => compileSkeleton(font, sk({ part: 'serif', x: 0 }), { glyph: 'H' }), /part serif, which this font does not have\. Parts: stem, bar, arch, bowl, leg, round, turnIn/);
  assert.throws(() => compileSkeleton(font, sk({ part: 'bar', y: 0, from: 0, to: 'W', spur: 1 }), { glyph: 'H' }), /has no argument spur; bar takes spurLeft, spurRight, y, from, to/);
  assert.throws(() => compileSkeleton(font, sk({ part: 'bar', y: 0, from: 0 }), { glyph: 'H' }), /needs to; bar takes/);
  assert.throws(() => compileSkeleton(font, sk({ part: 'stem', x: 'stme/2' }), { glyph: 'H' }), /part stem\), its stroke points\[0\] x: argument x: unknown name stme|argument x: unknown name stme/);
});

test('setSystem checks a part when it is set, not when a redraw reaches it', async () => {
  const s = fresh();
  const set = (/** @type {any} */ parts) => runCommand(s, `edit [{"op":"setSystem","args":{"parts":${JSON.stringify(parts)}}}]`);
  await assert.rejects(set({ bar: { required: ['y'], strokes: [{ points: [[0, 'y'], ['W', 'yy']], width: 'thin' }] } }), /uses yy, which is neither an argument \(y\), a skeleton name nor one of the font.s named values/);
  await assert.rejects(set({ bar: { required: ['stem'], strokes: [{ points: [[0, 0], [0, 1]], width: 'stem' }] } }), /argument stem is a skeleton name/);
  await assert.rejects(set({ bar: { strokes: [{ part: 'stem', x: 0 }] } }), /a part is drawn from strokes, not from other parts/);
  await assert.rejects(set({ 'my bar': { strokes: [{ points: [[0, 0], [0, 1]], width: 1 }] } }), /letters and digits/);
  assert.equal(s.font.settings?.font?.system?.parts, undefined, 'nothing was stored');
});

test('a spur set in the spec reaches every bar part at the next redraw, and nothing else', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  for (const [g, sk] of [['H', H], ['E', E], ['I', I]]) await runCommand(s, `draw ${g} --skeleton '${JSON.stringify(sk)}'`);
  const y = Math.round(700 * 0.47);
  // The sidebearing of 50 is read from the bar's end, so the left stem starts 50 + spur in.
  assert.equal(runsAt(s, 'H', y)[0][0], 50);
  assert.deepEqual(runsAt(s, 'H', 100)[0], [100, 200]);
  const shape = () => JSON.stringify(Object.values(s.font.glyphs.I.layers).map((/** @type {any} */ l) => [l.width, l.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.x, q.y]))]));
  const iBefore = shape();
  await runCommand(s, 'system set spur=20 --case upper -- shorter spurs');
  await runCommand(s, 'system redraw');
  assert.deepEqual(runsAt(s, 'H', 100)[0], [70, 170], 'H: the bar now runs 20 past the stem');
  const eMid = runsAt(s, 'E', Math.round(700 * 0.54));
  assert.equal(eMid[0][1] - eMid[0][0], 20 + 100 + 140, 'E: the middle arm runs 20 past its stem to 0.7 counter beyond it');
  assert.equal(shape(), iBefore, 'I uses no part that changed and is drawn as it was');
});

test('a part the font redefines reaches every letter that uses it; system show lists who uses what', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  for (const [g, sk] of [['H', H], ['E', E], ['I', I]]) await runCommand(s, `draw ${g} --skeleton '${JSON.stringify(sk)}'`);
  let shown = /** @type {any} */ (await runCommand(s, 'system show --case upper'));
  assert.deepEqual(shown.parts.bar, { from: 'built in', arguments: ['y', 'from', 'to', 'spurLeft=0', 'spurRight=0'], usedBy: ['H', 'E'] });
  assert.deepEqual(shown.parts.stem.usedBy, ['H', 'E']);
  // Bars as heavy as the stem: one change to the part, every bar follows.
  const bar = { ...BUILTIN_PARTS.bar, strokes: [{ ...BUILTIN_PARTS.bar.strokes[0], width: 'stem' }] };
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"bar":${JSON.stringify(bar)}}}}] -- bars as heavy as stems`);
  await runCommand(s, 'system redraw');
  const x = 300;
  const col = inkRuns(s.font.glyphs.H.layers['m-light'], { x }, s.font).map(([a, b]) => Math.round(b - a));
  assert.deepEqual(col, [100], 'H\'s bar is now 100 thick');
  const ecol = inkRuns(s.font.glyphs.E.layers['m-light'], { x: 200 }, s.font).map(([a, b]) => Math.round(b - a));
  assert.deepEqual(ecol, [100, 100, 100], 'every E arm is now 100 thick');
  shown = /** @type {any} */ (await runCommand(s, 'system show'));
  assert.equal(shown.parts.bar.from, "the font's, in place of the built-in one");
  // null puts the built-in one back.
  await runCommand(s, 'edit [{"op":"setSystem","args":{"parts":{"bar":null}}}]');
  assert.equal(s.font.settings.font.system.parts, undefined);
});

test('a part with an unknown cap, point type or a prototype name is refused', () => {
  const stroke = { points: [['x', 0], ['x', 'H']], width: 'stem' };
  assert.match(partProblem('p', { required: ['x'], strokes: [{ ...stroke, cap: 'flat' }] }) ?? '', /cap is one of butt/);
  assert.match(partProblem('p', { required: ['x'], strokes: [{ ...stroke, points: [['x', 0, 'curve'], ['x', 'H']] }] }) ?? '', /type "curve"/);
  assert.equal(partProblem('p', { required: ['x'], strokes: [{ ...stroke, cap: ['round', 'butt'] }] }), null);
  assert.throws(() => expandParts([{ part: 'constructor' }], BUILTIN_PARTS), /part constructor, which this font does not have/);
  assert.throws(() => compileSkeleton(createSampleFont(), { case: 'upper', width: 0.7, sides: ['straight', 'straight'], strokes: [null] }, { glyph: 'H' }), /strokes\[0\] is a stroke object/);
});

test('arch, bowl and turnIn draw the Create A, D and G parts', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  const A = { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [
    { part: 'arch', left: 'stem/2', right: 'W - stem/2' }, { part: 'bar', y: 'H*0.52', from: 'stem/2', to: 'W - stem/2', spurLeft: 1, spurRight: 1 }] };
  await runCommand(s, `draw A --skeleton '${JSON.stringify(A)}'`);
  // Legs to the baseline, a counter between them, a half round to the cap height.
  assert.deepEqual(runsAt(s, 'A', 100), [[100, 200], [400, 500]], 'the bar runs 50 past each leg');
  const top = inkRuns(s.font.glyphs.A.layers['m-light'], { x: 300 }, s.font).map(([a, b]) => [Math.round(a), Math.round(b)]);
  assert.deepEqual(top.at(-1), [600, 700], 'the crown is one stem thick and reaches the cap height');
  const D = { case: 'upper', width: 'stem + counter + roundStem', sides: ['straight', 'round'], strokes: [
    { part: 'stem', x: 'stem/2' }, { part: 'bowl', x: 'stem/2', right: 'W - roundStem/2' }] };
  await runCommand(s, `draw D --skeleton '${JSON.stringify(D)}'`);
  assert.deepEqual(runsAt(s, 'D', 350), [[50, 150], [350, 450]], 'stem, then the bowl\'s side, whose outer edge is W');
  // thin (80) is lighter than roundStem (100): the bowl's flat runs still sit on the baseline and the cap height.
  const ys = [160, 200, 250, 300, 350].flatMap((x) => inkRuns(s.font.glyphs.D.layers['m-light'], { x }, s.font).flat());
  const [lo, hi] = [Math.min(...ys), Math.max(...ys)];
  assert.ok(lo >= -0.5 && lo < 8 && hi <= 700.5 && hi > 692, `the bowl stays within the stem's 0 to 700 (it reaches ${lo} to ${hi})`);
  const G = { case: 'upper', width: 'H', sides: ['round', 'straight'], strokes: [
    { points: [['W - roundStem/2', 'H*0.8'], ['roundStem/2', 'H/2'], ['W - roundStem/2', 'H/2']], width: 'roundStem', cap: 'butt' },
    { part: 'turnIn', x: 'W - roundStem/2', to: 'W/2' }] };
  const r = /** @type {any} */ (await runCommand(s, `draw G --skeleton '${JSON.stringify(G)}'`));
  assert.deepEqual(r.parts, ['turnIn']);
  const g = runsAt(s, 'G', 350);
  assert.equal(g.at(-1)[1] - g.at(-1)[0] >= 350, true, 'the turn-in runs from the side in to the centre');
});

test('round and leg draw the Create O and R\'s leg: sides roundStem, top and bottom thin, overshoot os, a leg diag wide', async () => {
  const s = fresh();
  await runCommand(s, 'system set stem=100 thin=60 roundStem=110 diag=90 counter=200 sbStraight=50 sbRound=40 sbDiagonal=20 --case upper -- the piece');
  const O = { case: 'upper', width: '2*roundStem + counter', sides: ['round', 'round'], strokes: [{ part: 'round' }] };
  const r = /** @type {any} */ (await runCommand(s, `draw O --skeleton '${JSON.stringify(O)}'`));
  assert.deepEqual(r.parts, ['round']);
  // W is 420 with 40 each side: the sides are roundStem, the counter between them is the spec's.
  assert.deepEqual(runsAt(s, 'O', 350), [[40, 150], [350, 460]]);
  for (const [m, os] of [['m-light', 10], ['m-bold', 12]]) {
    const v = inkRuns(s.font.glyphs.O.layers[m], { x: 250 }, s.font).map(([a, b]) => [Math.round(a), Math.round(b)]);
    assert.deepEqual(v, [[-os, 60 - os], [640 + os, 700 + os]], `${m}: thin top and bottom, overshooting by the master's os`);
  }
  // A round between given edges: the bowl of a lowercase letter at the x-height, say.
  const inset = { ...O, strokes: [{ part: 'round', left: 'roundStem', right: 'W - 20', bottom: 0, top: 'H/2' }] };
  await runCommand(s, `draw O --replace --skeleton '${JSON.stringify(inset)}'`);
  // Spacing puts the ink 40 from the left again, so the round's 290-unit span starts there.
  const ys = inkRuns(s.font.glyphs.O.layers['m-light'], { x: 40 + 290 / 2 }, s.font).flat();
  assert.deepEqual(runsAt(s, 'O', 175), [[40, 150], [220, 330]], 'its sides are its outer edges, roundStem wide');
  assert.deepEqual([Math.round(Math.min(...ys)), Math.round(Math.max(...ys))], [0, 350], 'bottom and top are its outer edges');
  const R = { case: 'upper', width: 'stem + counter + roundStem', sides: ['straight', 'diagonal'], strokes: [
    { part: 'stem', x: 'stem/2' }, { part: 'bowl', x: 'stem/2', right: 'W - roundStem/2', bottom: 'H/2' }, { part: 'leg', x: 'stem + counter/2', y: 'H/2', to: 'W - diag/2' }] };
  const rr = /** @type {any} */ (await runCommand(s, `draw R --skeleton '${JSON.stringify(R)}'`));
  assert.deepEqual(rr.parts.sort(), ['bowl', 'leg', 'stem']);
  // The leg runs from (200, 350) to (365, 0) in the glyph, LSB 50 added: cut level on the baseline, its run
  // there diag over the sine of its slope wide.
  const [, leg] = inkRuns(s.font.glyphs.R.layers['m-light'], { y: 0.5 }, s.font);
  const want = 90 * Math.hypot(165, 350) / 350;
  assert.ok(Math.abs((leg[1] - leg[0]) - want) < 1.5 && Math.abs((leg[0] + leg[1]) / 2 - (50 + 365)) < 2, `leg at the baseline ${JSON.stringify(leg)}, want ${want.toFixed(1)} wide about 415`);
  assert.deepEqual((/** @type {any} */ (await runCommand(s, 'check O R'))).warnings, []);
});

test('a redraw of a glyph whose part the font no longer has is refused and names the part', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  const notch = { required: ['x'], strokes: [{ points: [['x', 0], ['x', 'H']], width: 'stem', cap: 'horizontal' }] };
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"notch":${JSON.stringify(notch)}}}}]`);
  await runCommand(s, `draw I --skeleton '${JSON.stringify({ ...I, strokes: [{ part: 'notch', x: 'stem/2' }] })}'`);
  await runCommand(s, 'edit [{"op":"setSystem","args":{"parts":{"notch":null}}}]');
  await assert.rejects(runCommand(s, 'system redraw'), /part notch, which this font does not have/);
});

test('expandParts keeps plain strokes and lists each part once', () => {
  const r = expandParts([{ points: [[0, 0], [1, 1]], width: 1 }, { part: 'stem', x: 1 }, { part: 'stem', x: 2 }], BUILTIN_PARTS);
  assert.equal(r.strokes.length, 3);
  assert.deepEqual(r.used, ['stem']);
  assert.deepEqual(r.strokes[2].scope, { bottom: 0, top: 'H', x: 2 });
});
