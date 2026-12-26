// system redraw n keeps what was changed by hand on n (src/agent/handKept.js, redrawInPlace.js; docs/design/glyph-creation.md, 26 December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, runToolLine } from '../src/agent/cli.js';
import { replayScript, readScriptHeader, KEEP_MARK, NEWEST_FORMAT, SEQ_FORMAT } from '../src/agent/scriptFile.js';
import { registry } from '../src/kernel/index.js';
import { SKELETONS } from '../src/draw/skeletons.js';
import { liveLayer, treatmentEnv } from '../src/treatments/index.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { bend, jointsOf } from '../src/agent/curveWarnings.js';

/** @param {{ enabled: boolean, grid: number }} [rounding] @returns {any} */
const start = (rounding = { enabled: true, grid: 1 }) => {
  const f = /** @type {any} */ (createSampleFont());
  return { ...f, settings: { ...f.settings, font: { ...f.settings?.font, rounding } } };
};
/** @param {{ enabled: boolean, grid: number }} [rounding] @returns {any} */
const fresh = (rounding) => createSession({ font: start(rounding), glyph: 'n' });
/** @param {any} s @param {...string} lines @returns {Promise<any>} the last line's result */
const run = async (s, ...lines) => { let r; for (const l of lines) r = await runCommand(s, l); return r; };
/** @param {any} s @param {string} g @param {string} [m] */
const layer = (s, g, m = 'm-light') => s.font.glyphs[g].layers[m];
/** @param {any} s @param {string} g @param {string} [m] @returns {any[]} */
const points = (s, g, m) => layer(s, g, m).paths.flatMap((/** @type {any} */ p) => p.points);
/** @param {any} s @param {string} g @param {string} id @param {string} [m] */
const at = (s, g, id, m) => { const p = points(s, g, m).find((q) => q.id === id); return [p.x, p.y]; };
/** @param {any} s @param {string} g */
const outline = (s, g) => JSON.stringify(Object.values(s.font.glyphs[g].layers).map((/** @type {any} */ l) => [l.width, l.paths]));
/** The two sidebearings and the width. @param {any} s @param {string} g @param {string} [m] */
const spacing = (s, g, m) => { const xs = points(s, g, m).map((p) => p.x), w = layer(s, g, m).width; return [Math.min(...xs), w - Math.max(...xs), w].map((v) => Math.round(v * 1000) / 1000); };
/** Move points in one master by hand. @param {any} s @param {string} glyph @param {string[]} ids @param {number} dx @param {number} dy @param {string} [master] */
const move = (s, glyph, ids, dx, dy, master = 'm-light') => {
  const pts = points(s, glyph, master), handle = (/** @type {string} */ id) => pts.find((p) => p.id === id).kind === 'handle';
  s.tools.edit(ids.map((id) => { const [x, y] = at(s, glyph, id, master); return handle(id) ? { op: 'moveHandle', glyph, master, args: { id, x: x + dx, y: y + dy } } : { op: 'moveNodes', glyph, master, args: { ids: [id], dx, dy } }; }), { why: 'By hand' });
};
/** The lowest node of a letter that no curve meets, or its first. @param {any} s @param {string} g */
const aNode = (s, g) => {
  for (const p of layer(s, g).paths) for (const [i, n] of p.points.entries()) if (n.kind === 'node' && [i - 1, (i + 1) % p.points.length].every((k) => p.points.at(k).kind === 'node')) return n.id;
  return points(s, g).find((p) => p.kind === 'node').id;
};

const CASE = (/** @type {string} */ g) => (g === g.toUpperCase() ? 'upper' : 'lower');

test('every built-in letter keeps a node moved by hand, in one master or both, and the rest is as a fresh drawing has it', async () => {
  const all = Object.keys(SKELETONS);
  assert.equal(all.length, 26);
  for (const rounding of [{ enabled: true, grid: 1 }, { enabled: true, grid: 10 }, { enabled: true, grid: 0.1 }, { enabled: false, grid: 1 }]) for (const [k, g] of all.entries()) {
    const [a, b] = [fresh(rounding), fresh(rounding)];
    for (const s of [a, b]) await run(s, `draw ${g}${s.font.glyphs[g] ? ' --replace' : ''}`);
    const id = aNode(a, g), masters = k % 2 ? ['m-light'] : ['m-light', 'm-bold'];
    const ids = points(a, g).map((p) => p.id);
    for (const m of masters) move(a, g, [id], 0, 20, m);
    for (const s of [a, b]) await run(s, `system set stem=80 thin=70 sbStraight=95 sbRound=50 --case ${CASE(g)} --master Light`);
    const r = await run(a, `system redraw ${g}`);
    await run(b, `system redraw ${g}`);
    assert.deepEqual([r.redrawn, r.corrected], [[g], [g]], g);
    assert.deepEqual(points(a, g).map((p) => p.id), ids, `${g} keeps its ids`);
    for (const m of ['m-light', 'm-bold']) {
      const [now, plain] = [points(a, g, m), points(b, g, m)], by = masters.includes(m) ? 20 : 0;
      const i = now.findIndex((p) => p.id === id), own = layer(a, g, m).paths.map((/** @type {any} */ p) => p.points).find((/** @type {any[]} */ p) => p.some((q) => q.id === id)), k = own.findIndex((/** @type {any} */ q) => q.id === id);
      const beside = new Set([own.at(k - 1), own[(k + 1) % own.length]].filter((p) => p.kind === 'handle').map((p) => p.id));
      for (const [j, p] of now.entries()) {
        if (beside.has(p.id)) continue;
        assert.ok(Math.abs(p.x - plain[j].x) < 5e-4 && Math.abs(p.y - plain[j].y - (j === i ? by : 0)) < 5e-4, `${g} ${m} ${p.id}: ${p.x},${p.y} for ${plain[j].x},${plain[j].y}`);
      }
      assert.ok(Math.abs(layer(a, g, m).width - layer(b, g, m).width) < 5e-4, `${g} ${m} width`);
    }
    const once = outline(a, g);
    assert.deepEqual((await run(a, `system redraw ${g}`)).unchanged, [g], `${g}: a second redraw has nothing to do`);
    assert.equal(outline(a, g), once);
  }
});

test('the correction stays through one redraw after another, there and back, undo, save and open', async () => {
  const s = fresh();
  await run(s, 'draw n --replace', 'draw H');
  const [n, h] = [aNode(s, 'n'), aNode(s, 'H')];
  move(s, 'n', [n], 6, -14);
  move(s, 'H', [h], 0, 9);
  // What the first redraw sets is kept with the letter, so "back" is a spec given in full.
  const back = ['system set stem=40 thin=40 roundStem=40 --case lower --master Light', 'system set stem=40 --case upper --master Light'];
  await run(s, ...back, 'system redraw n H');
  const hand = [outline(s, 'n'), outline(s, 'H')];
  await run(s, 'system set stem=90 thin=80 roundStem=90 --case lower --master Light', 'system set stem=90 --case upper --master Light', 'system redraw n H');
  assert.notEqual(outline(s, 'n'), hand[0]);
  const heavy = outline(s, 'n'), record = s.font.glyphs.n.skeleton;
  await run(s, 'undo');
  assert.equal(outline(s, 'n'), hand[0], 'one undo takes it back');
  await run(s, 'redo');
  assert.equal(outline(s, 'n'), heavy);
  assert.deepEqual(s.font.glyphs.n.skeleton, record);
  assert.deepEqual((await run(s, 'system redraw')).skipped.map((/** @type {any} */ x) => x.glyph), ['n', 'H'], 'both still count as edited');
  await run(s, ...back, 'system redraw n H');
  assert.deepEqual([outline(s, 'n'), outline(s, 'H')], hand, 'there and back is the letter by hand');

  const fs = createMemoryFS();
  await saveProject(fs, s.font);
  const t = /** @type {any} */ (createSession({ font: (await loadProject(fs)).font, glyph: 'n' }));
  assert.equal(outline(t, 'n'), hand[0]);
  await run(t, 'system set stem=90 thin=80 roundStem=90 --case lower --master Light');
  assert.deepEqual((await run(t, 'system redraw n')).corrected, ['n']);
  assert.equal(outline(t, 'n'), heavy, 'an opened font redraws the same');
});

/** n drawn with handles of these lengths, and one of them moved. @param {string} spec @param {string} id @param {number} dx @param {number} dy */
const nWith = async (spec, id, dx, dy) => {
  const s = fresh();
  if (spec) await run(s, `system set ${spec} --case lower --master Light`);
  await run(s, 'draw n --replace');
  move(s, 'n', [id], dx, dy);
  return s;
};
test('a handle is kept as it stands to its node: it never folds past it, and a short one is not blown up', async () => {
  // h33 moved to 6 units above its node, then a heavier stem: a plain sum put it below the node.
  const s = await nWith('', 'h33', 0, 0);
  const [x, y] = at(s, 'n', 'h33'), [, ny] = at(s, 'n', 'n34');
  move(s, 'n', ['h33'], 458 - x, ny + 6 - y);
  await run(s, 'system set stem=150 thin=140 --case lower --master Light', 'system redraw n');
  assert.ok(at(s, 'n', 'h33')[1] > at(s, 'n', 'n34')[1], `${at(s, 'n', 'h33')} above ${at(s, 'n', 'n34')}`);
  // h32 is 5 units long at a heavy spec and many times that at a light one.
  const t = await nWith('stem=150 thin=140', 'h32', 10, 0), plain = await nWith('stem=150 thin=140', 'h32', 0, 0);
  for (const u of [t, plain]) await run(u, 'system set stem=80 thin=40 --case lower --master Light', 'system redraw n');
  const [a, b] = [at(t, 'n', 'h32'), at(plain, 'n', 'h32')];
  assert.deepEqual([a[0] - b[0], a[1] - b[1]], [10, 0]);
});

test('a handle comes back as the hand left it after a redraw there and back, or the letter is refused', async () => {
  const [heavy, light] = ['stem=150 thin=140', 'stem=80 thin=40'].map((v) => `system set ${v} --case lower --master Light`);
  for (const [dx, dy] of [[10, 0], [0, 2], [0, -6]]) {
    const s = await nWith('stem=150 thin=140', 'h32', dx, dy), was = points(s, 'n');
    await run(s, light, 'system redraw n', heavy, 'system redraw n');
    for (const [i, p] of points(s, 'n').entries()) assert.ok(Math.abs(p.x - was[i].x) <= 1 && Math.abs(p.y - was[i].y) <= 1, `h32 ${dx},${dy}: ${p.id} at ${p.x},${p.y}, by hand ${was[i].x},${was[i].y}`);
  }
  // Both handles of a smooth node of m and of u are many times longer at one spec than at the other: they keep one turn, however often it is redrawn.
  // The grid rounds the turn of the short ones, which is two units at most on the long ones, and it does not add up.
  for (const [g, a, b] of [['m', light, heavy], ['u', light, heavy], ['m', heavy, light]]) for (const id of ['h9', 'h11']) for (const [dx, dy] of [[0, 8], [8, 0], [-5, 3]]) {
    const s = fresh();
    await run(s, a, `draw ${g}`);
    s.tools.edit([{ op: 'moveHandle', glyph: g, master: 'Light', allMasters: false, args: { id, dx, dy } }], { why: 'By hand' });
    const was = points(s, g);
    for (let k = 0; k < 4; k++) await run(s, b, `system redraw ${g}`, a, `system redraw ${g}`);
    for (const [i, p] of points(s, g).entries()) assert.ok(Math.abs(p.x - was[i].x) <= 2 && Math.abs(p.y - was[i].y) <= 2, `${g} ${id} ${dx},${dy}: ${p.id} at ${p.x},${p.y}, by hand ${was[i].x},${was[i].y}`);
  }
  // A handle put on its node comes back there: a length of nothing is the hand's, and folds over nothing.
  const none = await nWith('stem=150 thin=140', 'h32', 0, 0), [hx, hy] = at(none, 'n', 'h32'), [nx, ny] = at(none, 'n', 'n31');
  move(none, 'n', ['h32'], nx - hx, ny - hy);
  await run(none, light, 'system redraw n');
  assert.ok(Math.abs(at(none, 'n', 'h32')[0] - at(none, 'n', 'n31')[0]) > 20, 'the light one has its length less what the hand took');
  await run(none, heavy, 'system redraw n');
  assert.deepEqual(at(none, 'n', 'h32'), at(none, 'n', 'n31'));
  // 71 long shortened to 8, on a drawing where it is a few units long: there is no such handle.
  const s = await nWith('', 'h32', -63, 0), was = s.font.glyphs.n;
  await run(s, heavy);
  await assert.rejects(run(s, 'system redraw n'), /the curve at h32 in Light would fold over itself/);
  assert.equal(s.font.glyphs.n, was);
  // So is one of a node bent by hand, whose handles are each on their own.
  const o = fresh();
  await run(o, 'system set stem=40 thin=30 roundStem=40 --case lower --master Light', 'draw o --replace');
  const P = points(o, 'o'), k = P.findIndex((p) => p.id === 'h39'), by = P[k - 1].kind === 'node' ? P[k - 1] : P[(k + 1) % P.length];
  o.tools.edit([{ op: 'moveNodes', glyph: 'o', master: 'm-light', allMasters: false, args: { ids: ['h39'], dx: Math.round((by.x - P[k].x) * 0.9), dy: Math.round((by.y - P[k].y) * 0.9) } }], { why: 'By hand' });
  await run(o, 'system set stem=150 thin=140 roundStem=150 --case lower --master Light');
  await assert.rejects(run(o, 'system redraw o'), /the curve at h39 in Light would fold over itself/);
  // So is one with a line across its node, which no other handle gives a turn.
  const m = fresh();
  await run(m, 'draw m');
  move(m, 'm', ['h9'], 51, 0);
  await run(m, 'system set stem=150 thin=140 roundStem=150 --case lower --master Light');
  await assert.rejects(run(m, 'system redraw m'), /the curve at h9 in Light would fold over itself/);
});

test('a correction too small to show on the new drawing is said to be gone', async () => {
  const s = await nWith('', 'h32', 0, 1);
  const r = await run(s, 'system set stem=110 thin=110 roundStem=110 --case lower --master Light', 'system redraw n');
  assert.match(String(r.warnings), /correctionTooSmall: the correction of n h32 in Light/);
  const [t, plain] = [await nWith('', 'h32', 0, 20), fresh()];
  await run(plain, 'draw n --replace');
  for (const u of [t, plain]) assert.ok(!/correctionTooSmall/.test(String((await run(u, 'system set stem=110 thin=110 roundStem=110 --case lower --master Light', 'system redraw n')).warnings)));
});

test('a bend made by hand that the new drawing does not show is named, and one it shows is not', async () => {
  const bold = 'system set stem=150 thin=140 roundStem=150 --case lower --master Light';
  const bent = async (/** @type {boolean} */ by) => {
    const s = await nWith('stem=80 thin=40 roundStem=80', 'h30', 0, 0);
    if (by) s.tools.edit([{ op: 'moveNodes', glyph: 'n', master: 'm-light', allMasters: false, args: { ids: ['h30'], dx: 0, dy: 15 } }], { why: 'By hand' });
    else move(s, 'n', ['h30'], 0, 15);
    return s;
  };
  const s = await bent(true);
  assert.match(String((await run(s, bold, 'system redraw n')).warnings), /bendTooSmall: the bend made by hand at n n31 in Light is too slight to show/);
  assert.doesNotMatch(String((await run(await bent(false), bold, 'system redraw n')).warnings), /bendTooSmall/, 'both handles turned: no bend');
  assert.doesNotMatch(String((await run(await bent(true), 'system set stem=70 thin=40 roundStem=70 --case lower --master Light', 'system redraw n')).warnings), /bendTooSmall/, 'the bend is there still');
});

test('a curve that was smooth by hand is smooth on the new drawing; a corner stays one, and so does a type set by hand', async () => {
  let kept = 0;
  for (const g of ['n', 'h', 'O', 'u']) {
    const first = fresh();
    await run(first, `draw ${g} --replace`.replace(first.font.glyphs[g] ? '' : ' --replace', ''));
    for (const id of points(first, g).filter((p) => p.kind === 'node').map((p) => p.id)) {
      const s = fresh();
      await run(s, `draw ${g}${s.font.glyphs[g] ? ' --replace' : ''}`);
      move(s, g, [id], 9, 6);
      const then = jointsOf(layer(s, g));
      await run(s, `system set stem=60 roundStem=60 thin=50 --case ${CASE(g)} --master Light`);
      if (!(await run(s, `system redraw ${g}`).catch(() => null))) continue;
      kept++;
      for (const [node, j] of jointsOf(layer(s, g))) if (j.node.nodeType !== 'corner' && !bend(/** @type {any} */ (then.get(node)), 1)) assert.equal(bend(j, 1.5), 0, `${g} with ${id} moved: ${node} is bent`);
    }
  }
  assert.ok(kept > 40, `${kept} kept`);
  // The far end of a line moved: at another weight the line runs another way, and the handle across its node follows it.
  for (const [g, id, dx, dy] of /** @type {[string, string, number, number][]} */ ([['u', 'n13', 30, 0], ['u', 'n14', -30, 20], ['r', 'n10', 0, 30]])) {
    const s = fresh();
    await run(s, `draw ${g}`);
    move(s, g, [id], dx, dy);
    const then = jointsOf(layer(s, g));
    await run(s, 'system set stem=150 thin=140 roundStem=150 --case lower --master Light', `system redraw ${g}`);
    for (const [node, j] of jointsOf(layer(s, g))) if (j.node.nodeType !== 'corner' && !bend(/** @type {any} */ (then.get(node)), 1)) assert.equal(bend(j, 1.5), 0, `${g} with ${id} moved: ${node} is bent`);
  }
  // A corner made smooth by hand, which the new drawing has as a corner.
  const [thin, bold] = ['stem=40 thin=30 roundStem=40', 'stem=150 thin=140 roundStem=150'].map((v) => `system set ${v} --case lower --master Light`);
  const c = fresh();
  await run(c, thin, 'draw u');
  const turn = (/** @type {number} */ unit) => bend(/** @type {any} */ (jointsOf(layer(c, 'u')).get('n7')), unit);
  assert.ok(turn(1) > 0, 'drawn as a corner');
  c.tools.edit([{ op: 'setNodeType', glyph: 'u', args: { ids: ['n7'], type: 'smooth' }, master: 'm-light', allMasters: false }], { why: 'Smooth' });
  assert.equal(turn(1), 0);
  await run(c, bold, 'system redraw u');
  assert.equal(turn(1.5), 0);
  const s = fresh();
  await run(s, 'draw o --replace');
  const id = points(s, 'o').find((p) => p.kind === 'node').id;
  s.tools.edit([{ op: 'setNodeType', glyph: 'o', args: { ids: [id], type: 'corner' }, master: 'm-light' }], { why: 'Corner' });
  await run(s, 'system set roundStem=90 thin=80 --case lower --master Light', 'system redraw o');
  assert.equal(points(s, 'o').find((q) => q.id === id).nodeType, 'corner');
});

test('the spec spaces every letter: a letter made wider by hand gets a wider advance', async () => {
  const spec = 'system set stem=60 --case upper --master Light';
  // H 30 wider: the right stem and the bar's right end.
  const h = fresh();
  await run(h, 'draw H');
  const [, , w0] = spacing(h, 'H'), mid = w0 / 2;
  const right = points(h, 'H').filter((p) => p.x > mid).map((p) => p.id);
  assert.equal(right.length, 6);
  s30(h, 'H', right, 30);
  const wide = outline(h, 'H');
  await run(h, spec, 'system redraw H');
  assert.deepEqual(spacing(h, 'H').slice(0, 2), [80, 80]);
  await run(h, 'system set stem=40 --case upper --master Light', 'system redraw H');
  assert.equal(outline(h, 'H'), wide, "the hand's letter again");
  // I with its left edge moved out, and I spaced by hand with one point moved: both as the spec spaces them.
  for (const by of [(/** @type {any} */ s) => move(s, 'I', points(s, 'I').filter((p) => p.x < 100).map((p) => p.id), -10, 0), (/** @type {any} */ s) => { s.tools.edit([{ op: 'setSidebearings', glyph: 'I', master: 'm-light', args: { left: 90, right: 90 } }], { why: 'x' }); move(s, 'I', [points(s, 'I')[0].id], 0, 1); }]) {
    const s = fresh();
    await run(s, 'draw I');
    by(s);
    await run(s, 'system set sbStraight=100 --case upper --master Light');
    assert.deepEqual((await run(s, 'system redraw I')).corrected, ['I']);
    assert.deepEqual(spacing(s, 'I').slice(0, 2), [100, 100]);
  }
});
/** Move points sideways and widen the advance with them. @param {any} s @param {string} glyph @param {string[]} ids @param {number} dx */
const s30 = (s, glyph, ids, dx) => s.tools.edit([{ op: 'moveNodes', glyph, master: 'm-light', args: { ids, dx, dy: 0 } }, { op: 'setWidth', glyph, master: 'm-light', args: { width: layer(s, glyph).width + dx } }], { why: 'Wider by hand' });

test('what cannot be followed is refused with its reason and leaves the letter alone; --fresh draws over it', async () => {
  /** @type {[string, string, (s: any) => any, RegExp][]} */
  const cases = [
    ['another start node', 'H', (s) => s.tools.edit([{ op: 'setStartNode', glyph: 'H', args: { id: layer(s, 'H').paths[0].points[1].id } }], { why: 'x' }), /another order/],
    ['reversed', 'H', (s) => s.tools.edit([{ op: 'reversePath', glyph: 'H', args: { path: layer(s, 'H').paths[0].id } }], { why: 'x' }), /another order/],
    ['a path put back in its place', 'H', (s) => s.tools.edit([{ op: 'deletePath', glyph: 'H', args: { path: layer(s, 'H').paths.at(-1).id } }, { op: 'addPath', glyph: 'H', args: { points: [[200, 100], [500, 100], [500, 140], [200, 140]], closed: true } }], { why: 'x' }), /added, taken out/],
    ['two stems exchanged', 'H', (s) => { const [a, b, ...rest] = layer(s, 'H').paths.map((/** @type {any} */ p) => p.id); s.tools.edit([{ op: 'setPathOrder', glyph: 'H', args: { order: [b, a, ...rest] } }], { why: 'x' }); }, /another order/],
    ['a point added', 'H', (s) => { const p = layer(s, 'H').paths[0]; s.tools.edit([{ op: 'insertNode', glyph: 'H', args: { segment: p.points[0].id.replace('n', 's') } }], { why: 'x' }); }, /added, taken out/],
    ['a master added', 'H', async (s) => { move(s, 'H', [aNode(s, 'H')], 0, 9); s.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } }], { why: 'x' }); }, /Black was added after it was drawn/],
    ['an intermediate layer', 'H', (s) => { move(s, 'H', [aNode(s, 'H')], 0, 9); s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'H', master: 'Light', location: { wght: 500 }, copy: 'master' } }], { why: 'x' }); }, /intermediate or smart/],
    ['another grid', 'n', (s) => { move(s, 'n', [aNode(s, 'n')], 0, 9); return createSession({ font: { ...s.font, settings: { ...s.font.settings, font: { ...s.font.settings.font, rounding: { enabled: true, grid: 5 } } } }, glyph: 'n' }); }, /cannot be made again/],
    ['a curve set twice', 'O', async (s) => { move(s, 'O', [aNode(s, 'O')], 0, 9); await run(s, 'system set curve=0.6', 'system redraw O', 'system set curve=0.64'); }, /cannot be made again/],
    ['another terminal', 'L', async (s) => { move(s, 'L', [aNode(s, 'L')], 0, 9); await run(s, 'system set terminal=round'); }, /other points|cannot be made again/],
  ];
  for (const [name, g, edit, why] of cases) {
    let s = fresh();
    await run(s, `draw ${g}${s.font.glyphs[g] ? ' --replace' : ''}`);
    const other = await edit(s);
    if (other?.tools) s = other;
    await run(s, `system set stem=60 --case ${CASE(g)} --master Light`);
    const was = s.font.glyphs[g];
    await assert.rejects(run(s, `system redraw ${g}`), (/** @type {any} */ e) => { assert.match(e.message, why, name); assert.match(e.message, /--fresh would draw over/); return true; }, name);
    assert.equal(s.font.glyphs[g], was, `${name}: nothing changed`);
    const r = await run(s, `system redraw ${g} --fresh`);
    assert.deepEqual([r.redrawn, r.corrected], [[g], undefined], name);
  }
  // A file reader that gives ids anew gives them in order, whatever was turned: the outline tells.
  for (const op of [(/** @type {any} */ s) => ({ op: 'reversePath', args: { path: layer(s, 'H').paths[0].id } }), (/** @type {any} */ s) => ({ op: 'setStartNode', args: { id: layer(s, 'H').paths[0].points[2].id } }), (/** @type {any} */ s) => ({ op: 'setPathOrder', args: { order: layer(s, 'H').paths.map((/** @type {any} */ p) => p.id).reverse() } }),
    (/** @type {any} */ s) => ({ op: 'setPathOrder', args: { order: ((/** @type {any[]} */ [a, b, ...rest]) => [b, a, ...rest])(layer(s, 'H').paths.map((/** @type {any} */ p) => p.id)) } })]) {
    const s = fresh();
    await run(s, 'draw H');
    s.tools.edit([{ ...op(s), glyph: 'H' }], { why: 'x' });
    const H = s.font.glyphs.H, layers = Object.fromEntries(Object.entries(H.layers).map(([m, l]) => { let n = 0; return [m, { ...l, paths: l.paths.map((/** @type {any} */ p) => ({ ...p, id: `p${++n}`, points: p.points.map((/** @type {any} */ q) => ({ ...q, id: `n${++n}` })) })) }]; }));
    const t = createSession({ font: { ...s.font, glyphs: { ...s.font.glyphs, H: { ...H, layers } } }, glyph: 'n' });
    await assert.rejects(run(t, 'system redraw H'), /fit the drawing better in another order/);
  }
  // Several letters, one refusal; and what --fresh would lose, counted.
  const s = fresh();
  await run(s, 'draw H', 'draw L');
  for (const g of ['H', 'L']) move(s, g, [aNode(s, g)], 0, 9);
  await run(s, 'system set terminal=round');
  await assert.rejects(run(s, 'system redraw L'), /L: .*other points.*1 point in Light/);
  await assert.rejects(run(s, 'system redraw --fresh'), /needs the letters by name/);
  await assert.rejects(run(s, 'system show --fresh'), /belongs to system redraw/);
});

test('a live treatment stays on a corrected letter, and an anchor by a corrected left edge moves with it', async () => {
  const s = fresh();
  await run(s, 'draw V');
  s.tools.edit([{ op: 'addAnchor', glyph: 'V', args: { name: 'top', x: 100, y: 700 } }], { why: 'x' });
  const edge = () => Math.min(...points(s, 'V').map((p) => p.x)), anchor = () => layer(s, 'V').anchors[0].x;
  const lefts = points(s, 'V').filter((p) => p.x === edge()).map((p) => p.id);
  move(s, 'V', lefts, -12, 0);
  const off = anchor() - edge();
  for (const stem of [60, 90]) {
    await run(s, `system set diag=${stem} thin=${stem} sbDiagonal=${stem} --case upper --master Light`, 'system redraw V');
    assert.ok(Math.abs(anchor() - edge() - off) < 1e-6, `${anchor()} from ${edge()}, ${off} before`);
  }
  const h = fresh();
  await run(h, 'draw H');
  const corner = points(h, 'H')[0].id;
  await run(h, "apply inkTrap 'H / all >> corner[concave]' --depth 20");
  const traps = layer(h, 'H').treatments.length;
  move(h, 'H', [corner], 0, -8);
  await run(h, 'system set stem=70 --case upper --master Light', 'system redraw H');
  assert.deepEqual(liveLayer(layer(h, 'H'), treatmentEnv(h.font, 'm-light')).skipped, []);
  assert.ok(traps > 0 && layer(h, 'H').treatments.length === traps);
  // One the new drawing would leave without its crossing refuses the redraw.
  const t = fresh();
  const loose = { case: 'upper', width: '2*stem + counter', sides: ['straight', 'straight'], strokes: [{ points: [['stem/2', 0], ['stem/2', 'H']], width: 'stem', cap: 'horizontal' }, { points: [['stem/2 + spur', 'H/2'], ['stem/2 + spur + 200', 'H/2']], width: 'thin', cap: 'butt' }] };
  await run(t, 'system set spur=0 --case upper', `draw H --skeleton '${JSON.stringify(loose)}'`, "apply inkTrap 'H / all >> corner[concave]' --depth 10");
  move(t, 'H', [points(t, 'H')[0].id], 0, -8);
  await run(t, 'system set spur=200 --case upper');
  await assert.rejects(run(t, 'system redraw H'), /would stop its live treatment t\d+ in Light/);
  // --fresh draws the letter again, which takes the points from under them.
  await assert.rejects(run(h, 'system redraw H --fresh'), /live treatments .*bake or detach/);
});

test('a script replays a redraw as it ran: with the line before it the corrections stay, without it they are drawn over', async () => {
  const lines = ['draw I', 'draw H'];
  const edit = (/** @type {any} */ s, /** @type {string} */ g) => `edit [{"op":"moveNodes","glyph":"${g}","master":"Light","args":{"ids":["${points(s, g)[0].id}"],"dx":0,"dy":-20}}] -- By hand`;
  const spec = 'system set stem=100 --case upper';
  const reverse = (/** @type {any} */ s) => `edit [{"op":"reversePath","glyph":"H","args":{"path":"${layer(s, 'H').paths[0].id}"}}] -- Turned`;
  const replay = async (/** @type {string} */ text) => {
    const t = fresh(), r = await replayScript(text, { registry, run: (line, opts) => runCommand(t, line, opts) });
    assert.deepEqual(r.failures, []);
    return t;
  };
  /** @type {Record<string, (s: any) => Promise<any>>} */
  const ways = {
    typed: (s) => run(s, 'system redraw I'),
    sequence: (s) => run(s, 'system set counter=150 --case upper ; system redraw I ; check I'),
    command: (s) => run(s, 'command system redraw I'),
    agent: (s) => runToolLine(s, 'system redraw I', { by: 'agent' }),
    refused: async (s) => { await run(s, reverse(s)); await assert.rejects(run(s, 'system redraw I H')); },
    'refused as a plan': async (s) => { await run(s, reverse(s)); await assert.rejects(run(s, 'system redraw I H --plan')); },
    'refused in a sequence': async (s) => { await run(s, reverse(s)); await assert.rejects(run(s, 'system redraw I ; system redraw H ; system set stem=70 --case upper')); },
  };
  for (const [way, act] of Object.entries(ways)) {
    const s = fresh();
    await run(s, ...lines);
    await run(s, edit(s, 'I'), spec);
    await act(s);
    const file = await s.scriptFile();
    assert.equal(readScriptHeader(file.text)?.format, NEWEST_FORMAT, way);
    assert.ok(file.text.includes(`${KEEP_MARK}\n`), way);
    const t = await replay(file.text);
    for (const g of ['I', 'H']) assert.equal(outline(t, g), outline(s, g), `${way}: ${g}`);
    const again = await replay((await t.scriptFile()).text);
    for (const g of ['I', 'H']) assert.equal(outline(again, g), outline(s, g), `${way}: ${g}, saved again`);
    const kept = await replay(file.committed);
    for (const g of ['I', 'H']) assert.equal(outline(kept, g), outline(s, g), `${way}: ${g}, from the committed copy`);
    // The committed copy never runs a refused act again, so its line goes too.
    if (way === 'refused' || way === 'refused as a plan') assert.ok(!file.committed.includes(KEEP_MARK) && readScriptHeader(file.committed)?.format !== NEWEST_FORMAT);
  }

  // Saved before corrections were kept: the act has no such line, and it drew over them.
  const s = fresh();
  await run(s, ...lines);
  await run(s, edit(s, 'I'), spec, 'system redraw I --fresh');
  const { text } = await s.scriptFile();
  assert.ok(!text.includes(KEEP_MARK) && Number(readScriptHeader(text)?.format) < SEQ_FORMAT, 'a --fresh redraw needs no line');
  const old = await replay(text.replace('system redraw I --fresh', 'system redraw I'));
  assert.equal(outline(old, 'I').replace(/"[a-z]\d+"/g, ''), outline(s, 'I').replace(/"[a-z]\d+"/g, ''));
  // Another comment between the line and an act ends it.
  const marked = await replay(text.replace('system redraw I --fresh', `${KEEP_MARK}\n# a note\nsystem redraw I`));
  assert.equal(outline(marked, 'I').replace(/"[a-z]\d+"/g, ''), outline(s, 'I').replace(/"[a-z]\d+"/g, ''));
  // The line counts in a replay alone, before the act it stands before; a plan writes none.
  const live = fresh();
  await run(live, 'draw I');
  await run(live, edit(live, 'I'), spec, 'system redraw I --plan');
  live.tools.system('redraw', { glyphs: ['I'], plan: true });
  await run(live, 'draw O');
  assert.ok(!(await live.scriptFile()).text.includes(KEEP_MARK), 'a plan keeps nothing, for itself or the act after it');
});

test('an open proposal on a corrected point still means that point after the redraw', async () => {
  const s = fresh();
  await run(s, 'draw H');
  const id = aNode(s, 'H');
  move(s, 'H', [id], 0, 9);
  const p = s.tools.edit([{ op: 'moveNodes', glyph: 'H', master: 'm-light', args: { ids: [id], dx: 0, dy: 5 } }], { why: 'Later', propose: true });
  await run(s, 'system set stem=70 --case upper --master Light', 'system redraw H');
  const [, y] = at(s, 'H', id);
  s.tools.commit(p.id ?? p.proposal, { byPerson: true });
  assert.equal(at(s, 'H', id)[1], y + 5);
});
