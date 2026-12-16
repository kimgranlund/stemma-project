// Named parts in skeletons (src/core/parts.js, docs/design/glyph-creation.md "Parts"): a skeleton
// refers to a stem, a bar with its spur, an arch, a bowl, a diagonal leg, a diagonal, a closed round, an open round or the G's turn-in by name, and a change to
// the part, or to a value it uses, reaches every letter drawn with it at the next system redraw.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { inkRuns } from '../src/measure/ink.js';
import { BUILTIN_PARTS, SKELETON_NAMES, partProblem, expandParts } from '../src/core/parts.js';
import { comparison } from '../src/core/expr.js';
import { compileSkeleton } from '../src/draw/index.js';
import { flattenPath } from '../src/core/model.js';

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
  assert.throws(() => compileSkeleton(font, sk({ part: 'serif', x: 0 }), { glyph: 'H' }), /part serif, which this font does not have\. Parts: stem, bar, arch, bowl, leg, diagonal, round, arc, turnIn/);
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

// The bowl as it was before max: the turn is right - rr wherever that lands, so a bowl narrower than
// half its height starts its round left of the stem and comes back. Kept here as the negative control.
const FOLDING_BOWL = (() => {
  const rr = '((top) - (bottom))/2', mid = `((bottom) + ${rr})`, turn = `(right - ${rr})`;
  return { params: { top: 'H - roundStem/2', bottom: 'roundStem/2' }, required: ['x', 'right'], strokes: [{ points: [
    ['x', 'top'], [turn, 'top', 'smooth'], [`${turn} + k*${rr}`, 'top', 'o'], ['right', `${mid} + k*${rr}`, 'o'],
    ['right', mid, 'smooth'], ['right', `${mid} - k*${rr}`, 'o'], [`${turn} + k*${rr}`, 'bottom', 'o'], [turn, 'bottom', 'smooth'], ['x', 'bottom']], width: 'roundStem', cap: 'butt' }] };
})();

/** How many times a layer's contours cross themselves: proper crossings between the sides of each contour, flattened. @param {any} layer */
function selfCrossings(layer) {
  const cross = (/** @type {any} */ o, /** @type {any} */ a, /** @type {any} */ b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  let n = 0;
  for (const path of layer.paths) {
    const pts = flattenPath(path, 16);
    const seg = (/** @type {number} */ i) => [pts[i], pts[(i + 1) % pts.length]];
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const [a, b] = seg(i), [c, d] = seg(j);
      if (cross(a, b, c) * cross(a, b, d) < -1e-6 && cross(c, d, a) * cross(c, d, b) < -1e-6) n++;
    }
  }
  return n;
}

test('a bowl narrower than half its height is a half ellipse from the stem: it reaches right and does not fold back', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  // H 700 and roundStem 100, so the bowl is 600 tall between centre lines and 300 is half of it; this one is 200 wide.
  const narrow = (/** @type {string} */ part) => ({ case: 'upper', width: 'stem + counter', sides: ['straight', 'round'], strokes: [
    { part: 'stem', x: 'stem/2' }, { part, x: 'stem/2', right: 'W - roundStem/2' }] });
  await runCommand(s, `draw D --skeleton '${JSON.stringify(narrow('bowl'))}'`);
  /** What a sound narrow D shows, as a list of what is wrong. @param {string} g @returns {string[]} */
  const wrong = (g) => {
    const out = [], layer = s.font.glyphs[g].layers['m-light'];
    const mid = JSON.stringify(runsAt(s, g, 350)), low = JSON.stringify(runsAt(s, g, 50)), crossings = selfCrossings(layer);
    if (mid !== '[[50,150],[250,350]]') out.push(`ink at mid height is ${mid}`);
    if (!/^\[\[50,\d+\]\]$/.test(low)) out.push(`ink through the lower run is ${low}`);
    if (layer.width !== 390) out.push(`advance is ${layer.width}`);
    if (crossings) out.push(`the outline crosses itself ${crossings} times`);
    return out;
  };
  assert.deepEqual(wrong('D'), [], 'stem 50 to 150, the round\'s side 250 to 350 with its outer edge on W; one run from the stem along the baseline; no crossing');
  const layer = s.font.glyphs.D.layers['m-light'];
  // The round is a half ellipse: 200 wide and 300 tall on its centre line, so its inner edge at mid height is 100 from the stem's edge.
  const ys = [200, 250, 300].flatMap((x) => inkRuns(layer, { x }, s.font).flat());
  assert.ok(Math.min(...ys) >= -0.5 && Math.max(...ys) <= 700.5, `the bowl stays between the baseline and the cap height (${Math.min(...ys)} to ${Math.max(...ys)})`);
  const xs = layer.paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.x));
  assert.equal(Math.min(...xs), 50, 'nothing is left of the stem');
  assert.equal(Math.max(...xs), 350, 'the round reaches right');
  assert.deepEqual(layer.paths, s.font.glyphs.D.layers['m-bold'].paths, 'the same spec in both masters gives the same bowl');

  // Negative control: the bowl without the bound, same letter. It folds back, and the same checks say so.
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"foldingBowl":${JSON.stringify(FOLDING_BOWL)}}}}]`);
  await runCommand(s, `draw Eth --skeleton '${JSON.stringify(narrow('foldingBowl'))}'`);
  const bad = wrong('Eth');
  assert.ok(bad.some((w) => /crosses itself/.test(w)), `the unbounded bowl crosses itself (${bad.join('; ') || 'nothing found'})`);
  assert.ok(bad.length >= 2, `and its ink is not where a D's is (${bad.join('; ')})`);
});

test('a bowl narrow in one master and wide in another draws, with the same nodes in both', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  await runCommand(s, 'system set counter=400 --case upper --master Bold -- wide in Bold only');
  // Light: 200 wide, under half of 600, so the run from the stem to the round is empty. Bold: 400 wide, with a run of 100.
  const D = { case: 'upper', width: 'stem + counter', sides: ['straight', 'round'], strokes: [{ part: 'stem', x: 'stem/2' }, { part: 'bowl', x: 'stem/2', right: 'W - roundStem/2' }] };
  // The run is kept one unit long where it would be empty, so the stroke has nine points in both masters; the ends stay on the stem.
  const pts = compileSkeleton(s.font, D, { glyph: 'D' }).steps.filter((/** @type {any} */ st) => st.op === 'addStroke')[1].args.points;
  assert.deepEqual(pts.map((/** @type {any[]} */ p) => p[0]), [50, { Light: 51, Bold: 150 }, { Light: 162, Bold: 318 }, { Light: 250, Bold: 450 }, { Light: 250, Bold: 450 }, { Light: 250, Bold: 450 }, { Light: 162, Bold: 318 }, { Light: 51, Bold: 150 }, 50]);
  await runCommand(s, `draw D --skeleton '${JSON.stringify(D)}'`);
  const light = s.font.glyphs.D.layers['m-light'], bold = s.font.glyphs.D.layers['m-bold'];
  assert.deepEqual(light.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.type)), bold.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.type)), 'the masters have the same paths, point for point');
  assert.deepEqual(runsAt(s, 'D', 350), [[50, 150], [250, 350]], 'Light: the stem, and the round\'s side with its outer edge on W');
  assert.deepEqual(runsAt(s, 'D', 350, 'm-bold'), [[50, 150], [450, 550]], 'Bold: the same, 200 further out');
  assert.deepEqual([selfCrossings(light), selfCrossings(bold)], [0, 0], 'neither folds back');
  const xs = light.paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.x));
  assert.deepEqual([Math.min(...xs), Math.max(...xs)], [50, 350], 'Light stays between the stem and right');
  assert.deepEqual((await runCommand(s, 'check D')).warnings ?? [], [], 'and the checks find nothing in it');

  // Exactly half in one master only (300 wide in Light) is the same case.
  await runCommand(s, 'system set counter=300 --case upper --master Light -- exactly half');
  await runCommand(s, `draw Eth --skeleton '${JSON.stringify(D)}'`);
  assert.deepEqual(runsAt(s, 'Eth', 350), [[50, 150], [350, 450]]);

  // Mirrored, the kept run points the other way: the turn is one unit left of the stem's place in the box.
  const flipped = compileSkeleton(s.font, { ...D, strokes: [{ ...D.strokes[1], flip: 'mirror' }] }, { glyph: 'D' }).steps.filter((/** @type {any} */ st) => st.op === 'addStroke')[0].args.points;
  assert.deepEqual([flipped[0][0], flipped[1][0], flipped[7][0], flipped[8][0]], [{ Light: 350, Bold: 450 }, { Light: 349, Bold: 350 }, { Light: 349, Bold: 350 }, { Light: 350, Bold: 450 }]);

  // Negative control: the same points as a plain stroke, not a part, are left as written, and addStroke refuses them.
  const plain = { ...D, strokes: [{ points: pts.map((/** @type {any[]} */ p, /** @type {number} */ k) => [k === 1 || k === 7 ? 'max(50, W - 350)' : typeof p[0] === 'number' ? p[0] : `${p[0].Light} + (W - 300)*${(p[0].Bold - p[0].Light) / 200}`, typeof p[1] === 'number' ? p[1] : p[1].Light, ...p.slice(2)]), width: 'roundStem' }] };
  await runCommand(s, 'system set counter=200 --case upper --master Light -- narrow again');
  await assert.rejects(runCommand(s, `draw Thorn --skeleton '${JSON.stringify(plain)}'`), /two skeleton nodes in a row are at the same place/);
});

test('system redraw follows a bowl from narrow in every master to wide in one', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  const bowl = { case: 'upper', width: 'stem + counter', sides: ['straight', 'round'], strokes: [{ part: 'stem', x: 'stem/2' }, { part: 'bowl', x: 'stem/2', right: 'W - roundStem/2' }] };
  await runCommand(s, `draw D --skeleton '${JSON.stringify(bowl)}'`);
  await runCommand(s, `draw P --skeleton '${JSON.stringify(bowl)}'`);
  await runCommand(s, `draw H --skeleton '${JSON.stringify(H)}'`);
  // Narrow in both masters, the empty run's node is dropped in both: fourteen points round the bowl.
  assert.equal(s.font.glyphs.D.layers['m-bold'].paths[1].points.length, 14);
  await runCommand(s, 'system set counter=400 --case upper --master Bold -- wide in Bold only');
  const out = await runCommand(s, 'system redraw');
  assert.deepEqual(out.glyphs, ['D', 'P', 'H'], 'every letter is redrawn; none stops the others');
  for (const g of ['D', 'P']) {
    const [light, bold] = ['m-light', 'm-bold'].map((m) => s.font.glyphs[g].layers[m]);
    assert.deepEqual(light.paths.map((/** @type {any} */ p) => p.points.length), bold.paths.map((/** @type {any} */ p) => p.points.length), `${g}: the masters still match`);
    assert.deepEqual([runsAt(s, g, 350), runsAt(s, g, 350, 'm-bold')], [[[50, 150], [250, 350]], [[50, 150], [450, 550]]]);
  }
  assert.deepEqual(runsAt(s, 'H', 100, 'm-bold'), [[100, 200], [600, 700]], 'H follows the wider counter in Bold');
});

test('a bowl at or wider than half its height draws as it did without the bound', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"foldingBowl":${JSON.stringify(FOLDING_BOWL)}}}}]`);
  // Wider than half (the Create D), much wider, exactly half, a P's bowl above a bar, and mirrored.
  const cases = [
    { width: 'stem + counter + roundStem', args: {} }, { width: 'H*0.9', args: {} }, { width: 'stem/2 + (H - roundStem)/2 + roundStem/2', args: {} },
    { width: 'stem + counter + roundStem', args: { bottom: 'H*0.45' } }, { width: 'stem + counter + roundStem', args: { flip: 'mirror' } }];
  for (const [i, c] of cases.entries()) {
    const sk = (/** @type {string} */ part) => ({ case: 'upper', width: c.width, sides: ['straight', 'round'], strokes: [{ part: 'stem', x: 'stem/2' }, { part, x: 'stem/2', right: 'W - roundStem/2', ...c.args }] });
    const now = compileSkeleton(s.font, sk('bowl'), { glyph: 'D' }), was = compileSkeleton(s.font, sk('foldingBowl'), { glyph: 'D' });
    assert.deepEqual(now.steps, was.steps, `case ${i} (${c.width}): every coordinate in every master, to the last bit`);
  }
  // The comparison bites: narrower than half, the two differ.
  const sk = (/** @type {string} */ part) => ({ case: 'upper', width: 'stem + counter', sides: ['straight', 'round'], strokes: [{ part, x: 'stem/2', right: 'W - roundStem/2' }] });
  assert.notDeepEqual(compileSkeleton(s.font, sk('bowl'), { glyph: 'D' }).steps, compileSkeleton(s.font, sk('foldingBowl'), { glyph: 'D' }).steps);
});

test('a part may use max and min, and may not call an argument max', async () => {
  const clamp = { required: ['x', 'to'], strokes: [{ points: [['x', 'H/2'], ['max(x + stem, min(to, W))', 'H/2']], width: 'thin' }] };
  assert.equal(partProblem('clamp', clamp), null);
  assert.equal(partProblem('clamp', { ...clamp, params: { reach: 'max(stem, thin)*2' } }), null, 'in a default too');
  // Set in a font and drawn: the stroke ends at the larger of x + stem and the smaller of to and W.
  const s = fresh();
  await runCommand(s, SPEC);
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"clamp":${JSON.stringify(clamp)}}}}]`);
  const sk = (/** @type {string} */ to) => ({ case: 'upper', width: '400', sides: ['straight', 'straight'], strokes: [{ part: 'clamp', x: 0, to }] });
  await runCommand(s, `draw H --skeleton '${JSON.stringify(sk('max(W, 1e4)'))}'`);
  assert.deepEqual(runsAt(s, 'H', 350), [[50, 450]], 'to is past W, so the stroke stops at W');
  await runCommand(s, `draw H --replace --skeleton '${JSON.stringify(sk('min(20, stem)'))}'`);
  assert.deepEqual(runsAt(s, 'H', 350), [[50, 150]], 'to is short of a stem, so the stroke is a stem long');
  await assert.rejects(runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"bad":{"required":["max"],"strokes":[{"points":[[0,0],[1,0]],"width":"thin"}]}}}}]`), /argument max is a function/);
  assert.match(String(partProblem('p', { required: ['max'], strokes: [{ points: [[0, 0], ['max', 0]], width: 'thin' }] })), /argument max is a function of the expressions \(max, min\); call it something else/);
  assert.match(String(partProblem('p', { params: { min: 0 }, strokes: [{ points: [[0, 0], [1, 0]], width: 'thin' }] })), /argument min is a function/);
  assert.match(String(partProblem('p', { required: ['x'], strokes: [{ points: [[0, 0], ['max(x, )', 0]], width: 'thin' }] })), /points\[1\] x: "max\(x, \)" is not an expression/);
  assert.match(String(partProblem('p', { required: ['x'], strokes: [{ points: [[0, 0], ['max(x, y)', 0]], width: 'thin' }] })), /uses y, which is neither an argument/);
  assert.match(String(partProblem('p', { required: ['x'], strokes: [{ points: [[0, 0], ['pow(x, 2)', 0]], width: 'thin' }] })), /pow is not a function/);
});

test('diagonal draws V from two strokes between the baseline and the cap height, diag wide and cut level (#391)', async () => {
  const s = fresh();
  await runCommand(s, 'system set stem=100 thin=60 roundStem=110 diag=90 counter=200 sbStraight=50 sbRound=40 sbDiagonal=20 --case upper -- the piece');
  const V = { case: 'upper', width: 'counter + 2*diag', sides: ['diagonal', 'diagonal'], strokes: [
    { part: 'diagonal', from: 'W/2', to: 'diag/2' }, { part: 'diagonal', from: 'W/2', to: 'W - diag/2' }] };
  const r = /** @type {any} */ (await runCommand(s, `draw V --skeleton '${JSON.stringify(V)}'`));
  assert.deepEqual(r.parts, ['diagonal']);
  const g = s.font.glyphs.V;
  assert.equal(g.skeleton.skeleton.strokes[0].part, 'diagonal', 'the stored skeleton keeps the reference');
  // W is 380; the strokes run from (190, 0) to (45, 700) and (335, 700). A level cut is diag over the cosine of
  // the stroke's lean from upright wide, so each top end is that wide, centred on its to.
  const top = runsAt(s, 'V', 699.5);
  const want = 90 * Math.hypot(145, 700) / 700;
  assert.equal(top.length, 2);
  for (const [run, x] of [[top[0], 20 + 45], [top[1], 20 + 335]]) assert.ok(Math.abs((run[1] - run[0]) - want) < 1.5 && Math.abs((run[0] + run[1]) / 2 - x) < 2, `top end ${JSON.stringify(run)}, want ${want.toFixed(1)} wide about ${x}`);
  assert.equal(runsAt(s, 'V', 0.5).length, 1, 'the two meet at the baseline');
  assert.deepEqual((/** @type {any} */ (await runCommand(s, 'check V'))).warnings, []);
});

test('arc is the round with its right side cut at the terminals: same top, left and bottom, open on the right, mirror opens left (#391)', async () => {
  const s = fresh();
  await runCommand(s, 'system set stem=100 thin=60 roundStem=110 diag=90 counter=200 sbStraight=50 sbRound=40 --case upper -- the piece');
  const C = (/** @type {any} */ arc) => ({ case: 'upper', width: '2*roundStem + counter', sides: ['round', 'round'], strokes: [{ part: 'arc', ...arc }] });
  const O = { case: 'upper', width: '2*roundStem + counter', sides: ['round', 'round'], strokes: [{ part: 'round' }] };
  await runCommand(s, `draw O --skeleton '${JSON.stringify(O)}'`);
  const r = /** @type {any} */ (await runCommand(s, `draw C --skeleton '${JSON.stringify(C({}))}'`));
  assert.deepEqual(r.parts, ['arc']);
  // The left side and the thin top and bottom are the round's, to the unit.
  assert.deepEqual(runsAt(s, 'C', 350), [[40, 150]], 'open on the right at mid height');
  const cols = (/** @type {string} */ g, /** @type {number} */ x) => inkRuns(s.font.glyphs[g].layers['m-light'], { x }, s.font).map(([a, b]) => [Math.round(a), Math.round(b)]);
  for (const x of [60, 150, 250]) assert.deepEqual(cols('C', x), cols('O', x), `the column at x=${x}`);
  const L = s.font.glyphs.C.layers['m-light'];
  assert.equal(L.paths.length, 1, 'one open stroke outlined as one contour');
  // cut is how far along each right-hand quarter the stroke runs: at 1 it reaches the side, so just above and
  // below mid height the right side has ink; at the default 0.5 it does not.
  await runCommand(s, `draw C --replace --skeleton '${JSON.stringify(C({ cut: 1 }))}'`);
  assert.equal(runsAt(s, 'C', 380).length, 2, 'cut 1 reaches the right side');
  // A terminal cut at 0.5 lies on the round's own curve, so the arc's ink is centred where the O's is. It is
  // thinner there: a terminal's width eases from thin towards roundStem with the square of cut.
  await runCommand(s, `draw C --replace --skeleton '${JSON.stringify(C({ cut: 0.5 }))}'`);
  for (const y of [520, 600, 650]) {
    const c = runsAt(s, 'C', y), o = runsAt(s, 'O', y);
    assert.ok(c.every(([a, b]) => o.some(([p, q]) => Math.abs((a + b) / 2 - (p + q) / 2) <= 4 && b - a <= q - p + 1)), `at y=${y} the arc ${JSON.stringify(c)} is centred on the round ${JSON.stringify(o)}`);
  }
  // flip: 'mirror' opens it to the left.
  await runCommand(s, `draw C --replace --skeleton '${JSON.stringify({ ...C({}), strokes: [{ part: 'arc', flip: 'mirror' }] })}'`);
  assert.equal(runsAt(s, 'C', 350).length, 1);
  assert.ok(runsAt(s, 'C', 350)[0][0] > 200, 'the mirrored arc has its only side on the right');
  assert.deepEqual((/** @type {any} */ (await runCommand(s, 'check C O'))).warnings, []);
  // At a contrast of 4:1 the terminals still draw cleanly (a width growing with cut itself, not its square, did not).
  await runCommand(s, 'system set thin=30 roundStem=120 --case upper -- higher contrast');
  await runCommand(s, `draw C --replace --skeleton '${JSON.stringify(C({ cut: 0.5 }))}'`);
  assert.deepEqual((/** @type {any} */ (await runCommand(s, 'check C'))).warnings, [], 'clean at 4:1');
  // cut 0 is clamped, so the handles never have zero length.
  await runCommand(s, `draw C --replace --skeleton '${JSON.stringify(C({ cut: 0 }))}'`);
  assert.deepEqual((/** @type {any} */ (await runCommand(s, 'check C'))).warnings, []);
});

// Part limits (#405): a part states the arguments it draws cleanly for, and draw refuses a letter that
// breaks one, naming the part, the limit and the values, rather than building a fold-back.
const O = { case: 'upper', width: '2*roundStem + counter', sides: ['round', 'round'], strokes: [{ part: 'round' }] };
const changes = (/** @type {any} */ s) => JSON.stringify(s.font.glyphs);

test('a limit is one comparison: comparison splits it and refuses anything else', () => {
  assert.deepEqual(comparison('right - left > 2*roundStem'), { left: 'right - left', op: '>', right: '2*roundStem' });
  assert.deepEqual(comparison('max(a, b)>=c/2'), { left: 'max(a, b)', op: '>=', right: 'c/2' });
  assert.deepEqual(comparison('a <= b'), { left: 'a', op: '<=', right: 'b' });
  assert.match(String(comparison('a + b')), /compares nothing/);
  for (const bad of ['a = b', 'a == b', 'a => b', 'a != b']) assert.match(String(comparison(bad)), /is not a comparison here/, bad);
  assert.match(String(comparison('a < b < c')), /makes 2 comparisons/);
  assert.match(String(comparison('> b')), /needs a value on each side of >/);
});

test('partProblem checks limits like strokes: a list of comparisons in the arguments, the skeleton names and the named values', () => {
  const p = { required: ['x'], strokes: [{ points: [['x', 0], ['x', 'H']], width: 'stem' }] };
  assert.equal(partProblem('p', { ...p, limits: ['x > stem/2', 'x <= W'] }), null);
  assert.equal(partProblem('p', { ...p, limits: ['x > reach'] }, ['reach']), null, 'a named value');
  assert.match(String(partProblem('p', { ...p, limits: 'x > 0' })), /limits is a list of comparisons/);
  assert.match(String(partProblem('p', { ...p, limits: [3] })), /limits\[0\] is a comparison written as text/);
  assert.match(String(partProblem('p', { ...p, limits: ['x'] })), /limits\[0\]: "x" compares nothing/);
  assert.match(String(partProblem('p', { ...p, limits: ['x = 0'] })), /limits\[0\]: "x = 0" uses =/);
  assert.match(String(partProblem('p', { ...p, limits: ['x > (stem'] })), /limits\[0\]: "\(stem" is not an expression/);
  assert.match(String(partProblem('p', { ...p, limits: ['x > reach'] })), /limits\[0\] uses reach, which is neither an argument \(x\)/);
  assert.match(String(partProblem('p', { ...p, limit: ['x > 0'] })), /has no field limit; it takes concept, params, required, limits and strokes/);
  assert.deepEqual([BUILTIN_PARTS.round.limits, BUILTIN_PARTS.arc.limits, BUILTIN_PARTS.bowl.limits],
    [['right - left > 2*roundStem', 'top - bottom > 2*thin'], ['right - left > 2*roundStem', 'top - bottom > 2*thin'], ['right - x > roundStem/2']]);
});

test('setSystem stores a part with limits, refuses a bad one, and refuses dropping a named value a limit uses', async () => {
  const s = fresh();
  const set = (/** @type {any} */ parts) => runCommand(s, `edit [{"op":"setSystem","args":{"parts":${JSON.stringify(parts)}}}]`);
  const post = { required: ['x'], limits: ['x > reach'], strokes: [{ points: [['x', 0], ['x', 'H']], width: 'stem' }] };
  await assert.rejects(set({ post }), /limits\[0\] uses reach/);
  await runCommand(s, 'system name reach=stem --case upper');
  await set({ post });
  assert.deepEqual(s.font.settings.font.system.parts.post.limits, ['x > reach']);
  await assert.rejects(runCommand(s, 'edit [{"op":"setSystem","args":{"case":"upper","names":{"reach":null}}}]'), /limits\[0\] uses reach/);
  const shown = /** @type {any} */ (await runCommand(s, 'system show --case upper'));
  assert.deepEqual([shown.parts.post.limits, shown.parts.round.limits, shown.parts.stem.limits], [['x > reach'], BUILTIN_PARTS.round.limits, undefined]);
});

test('draw refuses a round too narrow in one master, naming the part, the limit, the master and the values; it is strict', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  // Bold: counter 0, so W = 200 = 2*roundStem: a zero counter, refused since the limit is strict.
  await runCommand(s, 'system set counter=0 --case upper --master Bold -- no counter in Bold');
  const before = changes(s);
  await assert.rejects(runCommand(s, `draw O --skeleton '${JSON.stringify(O)}'`),
    (/** @type {Error} */ err) => {
      assert.match(err.message, /draw: strokes\[0\] \(part round\) needs right - left > 2\*roundStem; in Bold right - left is 200 and 2\*roundStem is 200 \(right 200, left 0, roundStem 100\)\. Change the part's arguments/);
      assert.doesNotMatch(err.message, /in Light/, 'Light, 400 wide, keeps its limit and is not named');
      return true;
    });
  assert.equal(changes(s), before, 'nothing was drawn');
  // One unit more and it draws, with a counter in both masters.
  await runCommand(s, 'system set counter=1 --case upper --master Bold -- a hair of counter');
  await runCommand(s, `draw O --skeleton '${JSON.stringify(O)}'`);
  assert.equal(runsAt(s, 'O', 350, 'm-bold').length, 2, 'Bold: two sides with a counter between');
  // The height limit, with every broken limit of a reference reported, values to a thousandth.
  const flat = { ...O, strokes: [{ part: 'round', top: '2*thin - os - 0.04', right: '2*roundStem' }] };
  await assert.rejects(runCommand(s, `draw Q --skeleton '${JSON.stringify(flat)}'`),
    /needs right - left > 2\*roundStem; in Light right - left is 200 .*; in Bold .*; strokes\[0\] \(part round\) needs top - bottom > 2\*thin; in Light top - bottom is 159\.96 and 2\*thin is 160/);
});

test('arc and bowl refuse their fold-backs too, and a mirrored part checks the same arguments', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  const C = { case: 'upper', width: 'roundStem*1.5', sides: ['round', 'round'], strokes: [{ part: 'arc', cut: 0.5 }] };
  await assert.rejects(runCommand(s, `draw C --skeleton '${JSON.stringify(C)}'`), /strokes\[0\] \(part arc\) needs right - left > 2\*roundStem; in Light right - left is 150/);
  // A bowl reaching only half a round stem past the stem's centre line: its inner edge crosses the stem.
  const D = { case: 'upper', width: 'stem + counter', sides: ['straight', 'round'], strokes: [{ part: 'stem', x: 'stem/2' }, { part: 'bowl', x: 'stem/2', right: 'stem/2 + roundStem/2' }] };
  await assert.rejects(runCommand(s, `draw D --skeleton '${JSON.stringify(D)}'`), /strokes\[1\] \(part bowl\) needs right - x > roundStem\/2; in Light right - x is 50 and roundStem\/2 is 50 \(right 100, x 50, roundStem 100\)/);
  const mirrored = { ...D, strokes: [D.strokes[0], { ...D.strokes[1], flip: 'mirror' }] };
  await assert.rejects(runCommand(s, `draw D --skeleton '${JSON.stringify(mirrored)}'`), /part bowl\) needs right - x > roundStem\/2/);
  assert.equal(s.font.glyphs.C ?? s.font.glyphs.D, undefined, 'neither was drawn');
});

test('a limit that cannot be evaluated names the reference and the limit; a miss under a thousandth prints whole', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  const post = { required: ['x'], params: { d: 0 }, limits: ['x/d > 1'], strokes: [{ points: [['x', 0], ['x', 'H']], width: 'stem', cap: 'horizontal' }] };
  const near = { required: ['x'], limits: ['x > 1000'], strokes: [{ points: [['x', 0], ['x', 'H']], width: 'stem', cap: 'horizontal' }] };
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":${JSON.stringify({ post, near })}}}]`);
  await assert.rejects(runCommand(s, `draw I --skeleton '${JSON.stringify({ ...I, strokes: [{ part: 'post', x: 'stem/2' }] })}'`), /strokes\[0\] \(part post\), its limit x\/d > 1: division by zero/);
  await assert.rejects(runCommand(s, `draw I --skeleton '${JSON.stringify({ ...I, strokes: [{ part: 'near', x: '999.9999' }] })}'`), /in Light x is 999\.9999 and 1000 is 1000 \(x 999\.9999\)/);
});

test('negative control: a font round without limits draws the same narrow O that the built-in one refuses', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  await runCommand(s, 'system set counter=0 --case upper -- no counter');
  await assert.rejects(runCommand(s, `draw O --skeleton '${JSON.stringify(O)}'`), /part round\) needs right - left > 2\*roundStem/);
  const { limits, ...unlimited } = BUILTIN_PARTS.round;
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"round":${JSON.stringify(unlimited)}}}}] -- a round with no limits`);
  await runCommand(s, `draw O --skeleton '${JSON.stringify(O)}'`);
  assert.ok(s.font.glyphs.O, 'the font\'s own part replaces the built-in one, limits and all');
});

test('system redraw names every letter a heavier spec value breaks, and redraws none of them', async () => {
  const s = fresh();
  await runCommand(s, SPEC);
  await runCommand(s, `draw O --skeleton '${JSON.stringify(O)}'`);
  await runCommand(s, `draw Q --skeleton '${JSON.stringify(O)}'`);
  await runCommand(s, `draw H --skeleton '${JSON.stringify(H)}'`);
  const before = changes(s);
  // O and Q are 2*roundStem + counter wide: with no counter in the spec, their rounds have none either.
  await runCommand(s, 'system set counter=0 --case upper -- no counter');
  await assert.rejects(runCommand(s, 'system redraw'), (/** @type {Error} */ err) => {
    assert.match(err.message, /system redraw: 2 letters do not draw, so nothing was redrawn\. O: draw: strokes\[0\] \(part round\) needs right - left > 2\*roundStem.* \| Q: draw: strokes\[0\] \(part round\)/);
    assert.doesNotMatch(err.message, /H:/);
    return true;
  });
  assert.equal(changes(s), before, 'no letter changed, H included');
});
