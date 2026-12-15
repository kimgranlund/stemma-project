// Named parts in skeletons (src/core/parts.js, docs/design/glyph-creation.md "Parts"): a skeleton
// refers to a stem, a bar with its spur, an arch, a bowl or the G's turn-in by name, and a change to
// the part, or to a value it uses, reaches every letter drawn with it at the next system redraw.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { inkRuns } from '../src/measure/ink.js';
import { BUILTIN_PARTS, SKELETON_NAMES, partProblem, expandParts } from '../src/core/parts.js';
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
  assert.throws(() => compileSkeleton(font, sk({ part: 'serif', x: 0 }), { glyph: 'H' }), /part serif, which this font does not have\. Parts: stem, bar, arch, bowl, turnIn/);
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

  // Known limit: masters must agree on which side of half the bowl is. Narrow in Light only, the straight run is
  // empty there and not in Bold, so the node cannot be dropped, and addStroke refuses it (as it did at exactly half).
  await runCommand(s, 'system set counter=400 --case upper --master Bold -- wide in Bold only');
  await assert.rejects(runCommand(s, `draw Thorn --skeleton '${JSON.stringify(narrow('bowl'))}'`), /two skeleton nodes in a row are at the same place/);
  await runCommand(s, 'system set counter=200 --case upper --master Bold -- as before');

  // Negative control: the bowl without the bound, same letter. It folds back, and the same checks say so.
  await runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"foldingBowl":${JSON.stringify(FOLDING_BOWL)}}}}]`);
  await runCommand(s, `draw Eth --skeleton '${JSON.stringify(narrow('foldingBowl'))}'`);
  const bad = wrong('Eth');
  assert.ok(bad.some((w) => /crosses itself/.test(w)), `the unbounded bowl crosses itself (${bad.join('; ') || 'nothing found'})`);
  assert.ok(bad.length >= 2, `and its ink is not where a D's is (${bad.join('; ')})`);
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
