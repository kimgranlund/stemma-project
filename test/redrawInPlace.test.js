// system redraw moves the points of a letter nobody edited (src/agent/redrawInPlace.js; docs/design/glyph-creation.md,
// 25 December 2026): the outline is the one a fresh drawing gives, and the ids stay only where they name the same places.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { drawSteps } from '../src/agent/editTools.js';
import { runStepsOnFont } from '../src/core/compose.js';
import { roundChangedLayers } from '../src/core/model.js';
import { editedSinceDrawn } from '../src/core/skeleton.js';
import { registry } from '../src/kernel/index.js';
import { SKELETONS } from '../src/draw/skeletons.js';
import { compileRecipe, recipesOf } from '../src/core/letterRecipes.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { setup } from './support/files.js';

/** @param {{ enabled: boolean, grid: number }} [rounding] @returns {any} */
const fresh = (rounding = { enabled: true, grid: 1 }) => {
  const f = /** @type {any} */ (createSampleFont());
  return createSession({ font: { ...f, settings: { ...f.settings, font: { ...f.settings?.font, rounding } } }, glyph: 'n' });
};
/** @param {any} s @param {string} letter @param {any} [sk] */
const draw = (s, letter, sk) => runCommand(s, `draw ${letter}${s.font.glyphs[letter] ? ' --replace' : ''}${sk ? ` --skeleton '${JSON.stringify(sk)}'` : ''}`);
/** Every point's id in every master. @param {any} s @param {string} g */
const ids = (s, g) => JSON.stringify(Object.values(s.font.glyphs[g].layers).map((/** @type {any} */ l) => l.paths.map((/** @type {any} */ p) => [p.id, p.points.map((/** @type {any} */ n) => n.id)])));
/** What a glyph draws in every master, without its ids. @param {any} s @param {any} g */
const drawing = (s, g) => s.font.masters.map((/** @type {any} */ m) => { const l = g.layers[m.id]; return [l.width, l.paths.map((/** @type {any} */ p) => [p.closed, p.points.map((/** @type {any} */ n) => [n.kind, n.nodeType, n.x, n.y])]), (l.anchors ?? []).map((/** @type {any} */ a) => [a.x, a.y])]; });

/** Redraw one letter and compare it with a fresh drawing: how it went. @param {any} s @param {string} letter @param {string} [flag] */
async function redraw(s, letter, flag = '') {
  const font = s.font, g = font.glyphs[letter], was = ids(s, letter), rec = g.skeleton;
  const from = rec.skeleton.recipe, recipes = recipesOf(font);
  const sk = from ? compileRecipe(from, recipes, font.settings?.font?.system?.names ?? {}) : rec.skeleton;
  const { steps } = drawSteps(font, letter, sk, { held: rec.values });
  let want = runStepsOnFont(registry, font, font.masters[0].id, steps, { defaultGlyph: letter }).font.glyphs[letter];
  const { rounding } = font.settings.font;
  if (rounding.enabled) want = roundChangedLayers(g, want, rounding.grid);
  const r = await runCommand(s, `system redraw ${letter}${flag}`);
  const now = s.font.glyphs[letter];
  assert.deepEqual(drawing(s, now), drawing(s, want), `${letter}: the outline, width and anchors a fresh drawing gives`);
  // An unchanged letter keeps the curve and terminal it was drawn with, which its hash proves are still its own.
  assert.deepEqual(now.skeleton, r.unchanged ? { ...want.skeleton, system: rec.system } : want.skeleton, `${letter}: the record of a fresh drawing`);
  assert.deepEqual(editedSinceDrawn(now, s.font), [], `${letter} counts as drawn`);
  return r.unchanged ? 'unchanged' : ids(s, letter) === was ? 'in place' : 'fresh';
}
/** @param {string[]} how */
const tally = (how) => Object.fromEntries(['in place', 'fresh', 'unchanged'].map((k) => [k, how.filter((h) => h === k).length]));

test('every built-in letter keeps its ids when a value of the spec changes, and draws what a fresh one does', async () => {
  const all = Object.keys(SKELETONS).length;
  assert.equal(all, 26);
  /** @type {[string, (c: string) => string | null, Record<string, number>][]} */
  const settings = [
    ['lighter', (c) => `system set stem=32 roundStem=36 --case ${c}`, { 'in place': 26, fresh: 0, unchanged: 0 }],
    ['heavier', (c) => `system set stem=90 roundStem=95 thin=60 --case ${c}`, { 'in place': 26, fresh: 0, unchanged: 0 }],
    ['spacing', (c) => `system set sbStraight=95 sbRound=33 sbDiagonal=5 --case ${c}`, { 'in place': 26, fresh: 0, unchanged: 0 }],
    ['wider', (c) => `system set factor=1.2 os=20 --case ${c}`, { 'in place': 26, fresh: 0, unchanged: 0 }],
    ['curve', () => 'system set curve=0.6', { 'in place': 2, fresh: 0, unchanged: 24 }],
    // A round end is more points than a cut one, so the letters with free ends are drawn afresh.
    ['terminal', () => 'system set terminal=round', { 'in place': 0, fresh: 8, unchanged: 18 }],
    ['nothing', () => null, { 'in place': 0, fresh: 0, unchanged: 26 }],
  ];
  for (const rounding of [{ enabled: true, grid: 1 }, { enabled: true, grid: 10 }, { enabled: true, grid: 0.1 }, { enabled: false, grid: 1 }]) {
    for (const [name, set, want] of settings) {
      const how = [];
      for (const [letter, sk] of Object.entries(SKELETONS)) {
        const s = fresh(rounding);
        await draw(s, letter);
        await runCommand(s, `edit addAnchor name=top x=300 y=700 --glyph ${letter} --every-master -- Anchor`);
        const line = set(/** @type {any} */ (sk).case);
        if (line) await runCommand(s, line);
        how.push(await redraw(s, letter));
      }
      assert.deepEqual(tally(how), want, `${name}, grid ${rounding.enabled ? rounding.grid : 'off'}`);
    }
  }
});

test('a letter drawn with round ends counts as drawn', async () => {
  // A commit keeps a handle level with its node, which the hash taken before it did not know: Z and z read as edited.
  for (const letter of ['Z', 'z']) {
    const s = fresh();
    await runCommand(s, 'system set terminal=round');
    await draw(s, letter);
    assert.deepEqual(editedSinceDrawn(s.font.glyphs[letter], s.font), [], letter);
  }
});

const upper = (/** @type {any[]} */ strokes) => ({ case: 'upper', width: 'counter + 2*stem', sides: ['straight', 'straight'], strokes });
const STEMS = [{ part: 'stem', x: 'stem/2' }, { part: 'stem', x: 'W - stem/2' }];

test('a letter from parts, names or a recipe keeps its ids for a value, and is drawn afresh when what draws it changed', async () => {
  const h = upper([...STEMS, { points: [['stem/2', 'barAt'], ['W - stem/2', 'barAt']], width: 'thin', cap: 'butt' }]);
  const s = fresh();
  await runCommand(s, 'system name barAt=H*0.5 --case upper');
  await draw(s, 'H', h);
  await draw(s, 'I');
  await runCommand(s, 'system set counter=300 --case upper');
  assert.equal(await redraw(s, 'H'), 'in place');
  await runCommand(s, 'system name barAt=H*0.6 --case upper');
  assert.equal(await redraw(s, 'H'), 'fresh', 'a named value it uses');
  await runCommand(s, 'system set stem=60 --case upper');
  assert.equal(await redraw(s, 'I'), 'in place', 'one that does not use the name');

  // The same bar redefined from its other end draws the same, with its corners in another order.
  const part = (/** @type {string} */ from, /** @type {string} */ to) => runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"cross":{"concept":"anatomy:bar","strokes":[{"points":[["${from}","H/2"],["${to}","H/2"]],"width":"thin","cap":"butt"}]}}}}] -- Bar`);
  await part('stem/2', 'W - stem/2');
  await draw(s, 'H', upper([...STEMS, { part: 'cross' }]));
  await part('W - stem/2', 'stem/2');
  assert.equal(await redraw(s, 'H'), 'fresh', 'a bar drawn from its other end');

  // The new height is the old one in Light alone: every master has to come out as it was drawn.
  const part2 = (/** @type {string} */ y) => runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"cross":{"concept":"anatomy:bar","strokes":[{"points":[["stem/2","${y}"],["W - stem/2","${y}"]],"width":"thin","cap":"butt"}]}}}}] -- Bar`);
  await part2('H/2');
  await runCommand(s, 'system redraw H');
  await part2('max(H/2, thin*4)');
  const light = JSON.stringify(s.font.glyphs.H.layers['m-light'].paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ n) => [n.x, n.y])));
  assert.equal(await redraw(s, 'H'), 'fresh', 'the bar changed in Bold alone');
  assert.equal(JSON.stringify(s.font.glyphs.H.layers['m-light'].paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ n) => [n.x, n.y]))), light);

  const r = fresh();
  await runCommand(r, 'system set stem=100 counter=60 sbStraight=40 --case lower');
  const arch = (/** @type {string} */ top) => runCommand(r, `edit [{"op":"setSystem","args":{"letters":{"n":{"case":"lower","stems":2,"counters":1,"use":[{"part":"arch","left":"s1","right":"s2","top":"${top}"}]}}}}] -- Recipe`);
  await arch('H + 40');
  await draw(r, 'n');
  await runCommand(r, 'system set counter=90 --case lower');
  assert.equal(await redraw(r, 'n'), 'in place');
  await arch('H + 80');
  assert.equal(await redraw(r, 'n'), 'fresh', 'the recipe changed');
});

test('like strokes swapped or turned, and a cut that changes ends, never keep the ids', async () => {
  // Two diagonals: X, each like the other.
  const d = (/** @type {string} */ a, /** @type {string} */ b) => ({ points: [[a, 0], [b, 'H']], width: 'diag', cap: 'horizontal' });
  const back = (/** @type {any} */ st) => ({ ...st, points: [...st.points].reverse() });
  const [one, two] = [d('diag', 'W - diag'), d('W - diag', 'diag')];
  for (const [what, strokes] of /** @type {[string, any[]][]} */ ([['swapped', [two, one]], ['swapped and turned', [back(two), back(one)]], ['turned', [back(one), back(two)]]])) {
    const s = fresh();
    const define = (/** @type {any[]} */ st) => runCommand(s, `edit [{"op":"setSystem","args":{"parts":{"cross":{"concept":"anatomy:diagonal","strokes":${JSON.stringify(st)}}}}}] -- Cross`);
    await define([one, two]);
    await draw(s, 'X', upper([{ part: 'cross' }]));
    await define(strokes);
    await runCommand(s, 'system set diag=70 --case upper');
    assert.equal(await redraw(s, 'X'), 'fresh', what);
  }

  // A square end goes on the end of the bar that is free, and spur moves the bar from one stem to the other. The
  // drawing with the old values is the same, so only the cuts tell.
  const s = fresh();
  await runCommand(s, 'system set terminal=square');
  await runCommand(s, 'system set spur=80 stem=60 thin=40 --case upper');
  const slide = { case: 'upper', width: 500, sides: ['straight', 'straight'], strokes: [
    { points: [[100, 0], [100, 'H']], width: 'stem', cap: 'horizontal' }, { points: [[400, 0], [400, 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['spur', 'H/2'], ['spur + 270', 'H/2']], width: 'thin', cap: 'butt' },
  ] };
  await draw(s, 'H', slide);
  const cuts = () => drawSteps(s.font, 'H', slide, { held: s.font.glyphs.H.skeleton.values }).compiled.steps.filter((/** @type {any} */ st) => st.op === 'addStroke').at(-1).args.cap;
  const old = JSON.stringify(cuts());
  const bar = s.font.glyphs.H.layers['m-light'].paths.at(-1).points;
  await runCommand(s, `propose [{"op":"moveNodes","glyph":"H","args":{"ids":["${bar[2].id}"],"dx":0,"dy":20}}] -- Raise a corner`);
  await runCommand(s, 'system set spur=150 --case upper');
  assert.notEqual(JSON.stringify(cuts()), old, 'the cuts changed ends');
  assert.equal(await redraw(s, 'H'), 'fresh');
  const id = [...s.state.proposals.keys()].at(-1);
  const was = s.font.glyphs.H;
  const { accepted, stale } = await runCommand(s, `accept ${id}`);
  assert.deepEqual([accepted, stale, s.font.glyphs.H === was], [[], ['H'], true], 'a proposal for the old corner is stale, not one for another corner');
});

test('curve and terminal are tried as they were and as they are, in every combination', async () => {
  // A C from an arc, drawn with round ends: then the curve is set, so the letter was drawn with the default curve and the terminal of now.
  const s = fresh();
  const arc = { case: 'upper', width: 500, sides: ['round', 'round'], strokes: [{ points: [['W - 60', 'H*0.8', 'corner'], ['W/2 + k*200', 'H', 'o'], ['W/2', 'H', 'smooth'], ['W/2 - k*250', 'H', 'o'], [0, 'H/2 + k*350', 'o'], [0, 'H/2', 'smooth']], width: 'roundStem', cap: 'butt' }] };
  await runCommand(s, 'system set terminal=round');
  await draw(s, 'C', arc);
  await runCommand(s, 'system set curve=0.6');
  assert.equal(await redraw(s, 'C'), 'in place', 'curve default, terminal now');
  const t = fresh();
  await runCommand(t, 'system set curve=0.6');
  await draw(t, 'C', arc);
  await runCommand(t, 'system set terminal=butt');
  await runCommand(t, 'system set roundStem=50 --case upper');
  assert.equal(await redraw(t, 'C'), 'in place', 'curve now, terminal default');
  // Drawn with its own cuts; the terminal set since does not reach the bar, whose ends the new value puts in the stems.
  const u = fresh();
  await runCommand(u, 'system set spur=150 stem=60 thin=40 --case upper');
  await draw(u, 'H', { case: 'upper', width: 500, sides: ['straight', 'straight'], strokes: [
    { points: [[100, 0], [100, 'H']], width: 'stem', cap: 'horizontal' }, { points: [[400, 0], [400, 'H']], width: 'stem', cap: 'horizontal' },
    { points: [['spur', 'H/2'], ['500 - spur', 'H/2']], width: 'thin', cap: 'butt' },
  ] });
  await runCommand(u, 'system set terminal=square');
  await runCommand(u, 'system set spur=110 --case upper');
  assert.equal(await redraw(u, 'H'), 'in place', 'terminal default, though one is set now');
});

test('a hand edit is still a hand edit: another start node, direction or path order is drawn afresh with --fresh', async () => {
  for (const edit of [
    (/** @type {any} */ l) => ({ op: 'setStartNode', args: { id: l.paths[0].points[1].id } }),
    (/** @type {any} */ l) => ({ op: 'reversePath', args: { path: l.paths[0].id } }),
  ]) {
    const s = fresh();
    await draw(s, 'H');
    const was = ids(s, 'H');
    s.tools.edit([{ ...edit(s.font.glyphs.H.layers['m-light']), glyph: 'H' }], { why: 'By hand' });
    assert.notEqual(ids(s, 'H') === was && editedSinceDrawn(s.font.glyphs.H, s.font)?.length === 0, true);
    await runCommand(s, 'system set stem=60 --case upper');
    assert.deepEqual((await runCommand(s, 'system redraw')).skipped.map((/** @type {any} */ x) => x.reason), ['edited since drawn']);
    assert.equal(await redraw(s, 'H', ' --fresh'), 'fresh');
  }
  // A bowl with room for its straight runs has more points than one without.
  const o = fresh();
  await runCommand(o, 'system set stem=100 thin=80 roundStem=100 counter=200 --case upper');
  await draw(o, 'D', { case: 'upper', width: 'stem + counter', sides: ['straight', 'round'], strokes: [{ part: 'stem', x: 'stem/2' }, { part: 'bowl', x: 'stem/2', right: 'W - roundStem/2' }] });
  await runCommand(o, 'system set counter=450 --case upper');
  assert.equal(await redraw(o, 'D'), 'fresh');
  // An intermediate layer holds a drawing of its own.
  const s = fresh();
  await draw(s, 'H');
  s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'H', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'x' });
  await runCommand(s, 'system set stem=60 --case upper');
  const points = Object.fromEntries(s.font.masters.map((/** @type {any} */ m) => [m.id, { width: 100, points: {} }]));
  assert.throws(() => runStepsOnFont(registry, s.font, 'm-light', [{ op: 'setDrawnOutline', args: { glyph: 'H', layers: points } }]), /intermediate or smart layers/);
  await assert.rejects(runCommand(s, 'system redraw H'), /intermediate or smart layers/);
  assert.equal(await redraw(s, 'H', ' --fresh'), 'fresh');
});

test('what a fresh drawing warns of is still said', async () => {
  const s = fresh();
  await draw(s, 'I');
  const font = structuredClone({ ...s.font });
  for (const v of Object.values(font.glyphs.I.skeleton.values)) /** @type {any} */ (v).sbStraight = -90;
  const t = createSession({ font, glyph: 'n' });
  assert.deepEqual((await runCommand(t, 'system redraw')).warnings, ['negativeWidth: the advance width is now -140', 'negativeWidth: the advance width is now -70']);
});

test('a master added as a blend has no hash, and its letters are drawn afresh with --fresh', async () => {
  const s = fresh();
  await draw(s, 'H');
  s.tools.edit([{ op: 'addMaster', args: { name: 'Semi', location: { wght: 600 }, copy: 'interpolate' } }], { why: 'x' });
  assert.deepEqual((await runCommand(s, 'system redraw')).skipped.map((/** @type {any} */ x) => x.reason), ['edited since drawn']);
  assert.equal(await redraw(s, 'H', ' --fresh'), 'fresh');
});

test('live treatments stay and still draw; a letter that would lose one is skipped and says which', async () => {
  const s = fresh();
  await draw(s, 'H');
  await runCommand(s, "apply inkTrap 'H / all >> corner[concave]' --depth 20");
  const traps = () => s.font.masters.map((/** @type {any} */ m) => { const l = s.font.glyphs.H.layers[m.id]; return liveLayer(l, treatmentEnv(s.font, m.id)).applied.length; });
  const had = traps();
  assert.ok(had[0] > 0);
  await runCommand(s, 'system set stem=48 --case upper');
  assert.deepEqual((await runCommand(s, 'system redraw')).redrawn, ['H']);
  assert.deepEqual(traps(), had);

  // One that did not draw before is no reason to leave the letter.
  const g = s.font.glyphs.H, light = g.layers['m-light'];
  const gone = { ...light, treatments: [...light.treatments, { id: 't99', type: 'inkTrap', target: { junction: 'nx98x99' }, params: { depth: 20 } }] };
  const w = createSession({ font: { ...s.font, glyphs: { ...s.font.glyphs, H: { ...g, layers: { ...g.layers, 'm-light': gone } } } }, glyph: 'n' });
  assert.equal(liveLayer(gone, treatmentEnv(w.font, 'm-light')).skipped[0].id, 't99');
  await runCommand(w, 'system set stem=52 --case upper');
  assert.deepEqual((await runCommand(w, 'system redraw')).redrawn, ['H']);

  // A bar moved off its stems leaves no crossing for the traps.
  const t = fresh();
  const loose = upper([{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }, { points: [['stem/2 + spur', 'H/2'], ['stem/2 + spur + 200', 'H/2']], width: 'thin', cap: 'butt' }]);
  await runCommand(t, 'system set spur=0 --case upper');
  await draw(t, 'H', loose);
  await runCommand(t, "apply inkTrap 'H / all >> corner[concave]' --depth 10");
  await runCommand(t, 'system set spur=200 --case upper');
  const before = t.font;
  const [skip] = (await runCommand(t, 'system redraw')).skipped;
  assert.deepEqual([skip.glyph, /^the redraw would stop t\d+ in Light \(.+\).* from drawing$/.test(skip.reason)], ['H', true], skip.reason);
  assert.equal(t.font, before);
  await assert.rejects(runCommand(t, 'system redraw H'), /live treatments .*would stop t\d+ .* from drawing; bake or detach/);
});

test('some letters in place and some afresh are one undo step, and an accent follows the anchor', async () => {
  const s = fresh();
  await draw(s, 'H');
  await draw(s, 'E');
  await runCommand(s, 'edit addAnchor name=top x=300 y=700 --glyph H --every-master -- Anchor');
  await runCommand(s, 'edit createGlyph glyph=acutecomb width=0 -- Accent');
  await runCommand(s, 'edit addRectangle x=0 y=720 width=40 height=80 --glyph acutecomb --every-master -- Mark');
  await runCommand(s, 'edit addAnchor name=_top x=20 y=700 --glyph acutecomb --every-master -- Anchor');
  await runCommand(s, 'edit createGlyph glyph=Hacute width=600 -- New');
  s.tools.edit([{ op: 'addComponent', glyph: 'Hacute', args: { base: 'H' } }, { op: 'addComponent', glyph: 'Hacute', args: { base: 'acutecomb', anchor: 'top', live: true } }], { why: 'Compose' });
  const mark = () => s.font.glyphs.Hacute.layers['m-light'].components[1].transform[4];
  const at = mark();
  await runCommand(s, 'system set terminal=round');
  await runCommand(s, 'system set sbStraight=95 --case upper --master Light');
  const before = s.font, depth = s.state.undoStack.length, [h, e] = [ids(s, 'H'), ids(s, 'E')];
  await runCommand(s, 'system redraw');
  assert.deepEqual([ids(s, 'H') === h, ids(s, 'E') === e], [true, false], 'H in place, E with round ends afresh');
  assert.equal(mark() - at, s.font.glyphs.H.layers['m-light'].anchors[0].x - 300);
  assert.notEqual(mark(), at);
  assert.equal(s.state.undoStack.length, depth + 1);
  await runCommand(s, 'undo');
  assert.equal(JSON.stringify(s.font.glyphs), JSON.stringify(before.glyphs));
  // Nothing to change is no step.
  await runCommand(s, 'system redraw');
  const steps = s.state.undoStack.length;
  const again = await runCommand(s, 'system redraw');
  assert.deepEqual([again.redrawn, again.unchanged, s.state.undoStack.length], [[], ['E', 'H'].sort((a, b) => Object.keys(s.font.glyphs).indexOf(a) - Object.keys(s.font.glyphs).indexOf(b)), steps]);
  assert.match(again.note, /already as the spec draws it/);
});

test('a letter that cannot be drawn again from its old values is drawn afresh, and refuses nothing', async () => {
  // A name that came to 30 and now takes 40 from a value that was 30: with the old values the bar has no width.
  const s = fresh();
  await runCommand(s, 'system set thin=30 --case upper');
  await runCommand(s, 'system name barW=thin --case upper');
  await draw(s, 'H', { case: 'upper', width: '3*stem', sides: ['straight', 'straight'], strokes: [{ width: 'stem', points: [[0, 0], [0, 'H']] }, { width: 'stem', points: [['2*stem', 0], ['2*stem', 'H']] }, { width: 'barW', points: [[0, 'H/2'], ['2*stem', 'H/2']] }] });
  await draw(s, 'E');
  await runCommand(s, 'system set thin=80 --case upper');
  await runCommand(s, 'system name barW=thin-40 --case upper');
  assert.equal(await redraw(s, 'H'), 'fresh');
  assert.equal(await redraw(s, 'E'), 'in place');
  // A width that has none at the default curve, which is tried too.
  const c = fresh();
  await runCommand(c, 'system set curve=0.6');
  await draw(c, 'I', { case: 'upper', width: 'stem', sides: ['straight', 'straight'], strokes: [{ width: '(k - 0.56)*1000', points: [[0, 0], [0, 'H']] }] });
  await runCommand(c, 'system set sbStraight=95 --case upper');
  assert.equal(await redraw(c, 'I'), 'in place');
});

test('a font saved and opened again has nothing to redraw, with a fine grid or none', async () => {
  for (const rounding of [{ enabled: true, grid: 0.1 }, { enabled: false, grid: 1 }]) {
    const rootFS = createMemoryFS(), { font } = fresh(rounding);
    const a = setup({ rootFS, font });
    for (const letter of Object.keys(SKELETONS)) await draw(a.session, letter);
    await a.run('save');
    const b = setup({ rootFS });
    await b.run(`open ${(await b.run('projects'))[0].id}`);
    assert.deepEqual(b.session.font.settings.font.rounding, rounding);
    const r = await runCommand(b.session, 'system redraw');
    assert.deepEqual([r.redrawn, r.unchanged.length, r.skipped, b.session.state.undoStack.length], [[], 26, [], 0]);
    // A small change is still one, and so is the smallest a value takes where nothing is rounded.
    for (const sb of [95, 95.2, ...(rounding.enabled ? [] : [95.201])]) {
      await runCommand(b.session, `system set sbStraight=${sb} --case upper`);
      assert.ok((await runCommand(b.session, 'system redraw')).redrawn.includes('H'), `${sb}`);
    }
  }
});

test('setDrawnOutline is system redraw\'s alone, asks for the review a fresh drawing would, and refuses what does not fit', async () => {
  const s = fresh();
  await draw(s, 'I');
  const g = s.font.glyphs.I;
  const layers = Object.fromEntries(Object.entries(g.layers).map(([id, l]) => [id, { width: /** @type {any} */ (l).width, points: Object.fromEntries(/** @type {any} */ (l).paths.flatMap((/** @type {any} */ p) => p.points).map((/** @type {any} */ n) => [n.id, [n.x, n.y, n.nodeType]])) }]));
  const step = (/** @type {any} */ l) => ({ op: 'setDrawnOutline', args: { glyph: 'I', layers: l } });
  assert.match(/** @type {any} */ (s.tools.describe('setDrawnOutline')).note, /Only system redraw/);
  for (const by of /** @type {const} */ (['person', 'agent', 'shell', 'mcp', 'web', 'ci'])) assert.throws(() => s.asCaller(by, () => s.tools.edit([step(layers)], { why: 'x' })), /^Error: setDrawnOutline: only system redraw runs it\. Run system redraw H/, by);
  const run = (/** @type {any} */ l, font = s.font) => runStepsOnFont(registry, font, 'm-light', [step(l)]).font.glyphs.I;
  assert.deepEqual(drawing(s, run(layers)), drawing(s, g));
  const [first] = Object.keys(layers['m-light'].points), light = layers['m-light'];
  const typed = run({ ...layers, 'm-light': { ...light, points: { ...light.points, [first]: [...light.points[first].slice(0, 2), 'smooth'] } } });
  assert.equal(typed.layers['m-light'].paths[0].points.find((/** @type {any} */ n) => n.id === first).nodeType, 'smooth');
  const bad = (/** @type {any} */ points, width = 100) => ({ ...layers, 'm-light': { width, points } });
  for (const [l, why] of /** @type {[any, RegExp][]} */ ([
    [{ 'm-light': light }, /m-bold left out/], [{ ...layers, 'm-x': light }, /no master m-x/],
    [bad(Object.fromEntries(Object.entries(light.points).slice(1))), /is left out/], [bad({ ...light.points, n999: [0, 0, 'corner'] }), /no point n999/],
    [bad({ ...light.points, [first]: [0, 0] }), /takes a type/], [bad({ ...light.points, [first]: [0, 0, 'round'] }), /takes a type/],
    [bad({ ...light.points, [first]: [0, null, 'corner'] }), /as numbers/], [bad(light.points, NaN), /must be a finite number/],
  ])) assert.throws(() => run(l), why);

  // A font that asks for review of addStroke asks for it here too.
  await runCommand(s, 'system set stem=60 --case upper');
  const listed = createSession({ font: { ...s.font, settings: { ...s.font.settings, agent: { ...s.font.settings.agent, alwaysPropose: ['addStroke'] } } }, glyph: 'I' });
  await assert.rejects(listed.asAgent(() => runCommand(listed, 'system redraw I')), /addStroke always asks for review, so it would be held as a proposal/);
});
