// What is kept with a drawn letter so a redraw can keep hand work after a master is added or the curve is set twice, and what a script
// saved before that still does (src/core/skeleton.js, src/agent/scriptFile.js; docs/design/glyph-creation.md, 26 December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { replayScript, readScriptHeader, WHOLE_MARK, KEEP_MARK, NEWEST_FORMAT, KEEP_FORMAT } from '../src/agent/scriptFile.js';
import { registry } from '../src/kernel/index.js';
import { SKELETONS } from '../src/draw/skeletons.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';

/** @returns {any} */
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });
/** @param {any} s @param {...string} lines @returns {Promise<any>} the last line's result */
const run = async (s, ...lines) => { let r; for (const l of lines) r = await runCommand(s, l); return r; };
/** @param {any} s @param {string} name */
const idOf = (s, name) => s.font.masters.find((/** @type {any} */ m) => m.name === name)?.id;
/** @param {any} s @param {string} g @param {string} m @returns {any[]} */
const points = (s, g, m) => s.font.glyphs[g].layers[idOf(s, m)].paths.flatMap((/** @type {any} */ p) => p.points);
/** @param {any} s @param {string} g @param {string} m */
const spots = (s, g, m) => points(s, g, m).map((p) => [p.x, p.y]);
/** Every layer's outline, its points by id. @param {any} s */
const outlines = (s) => JSON.stringify(Object.keys(s.font.glyphs).sort().map((n) => { const g = s.font.glyphs[n]; return [n, s.font.masters.map((/** @type {any} */ m) => [m.name, g.layers[m.id]]).concat(Object.entries(g.intermediates ?? {})).map(([m, l]) => [m, l.width, l.paths.map((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => [q.id, q.kind, q.x, q.y]))])]; }));
/** @param {string} name @param {number} wght @param {string} from @param {string} [more] */
const add = (name, wght, from, more = '') => `edit [{"op":"addMaster","args":{"name":"${name}","location":{"wght":${wght}},"from":"${from}"${more}}}] -- ${name}`;
/** @param {any} s @param {string} g @param {string} m @param {number} dy @param {number} [k] */
const nudge = (s, g, m, dy, k = 0) => run(s, `edit moveNodes ids=${points(s, g, m).filter((p) => p.kind === 'node')[k].id} dx=0 dy=${dy} --glyph ${g} --master ${m} -- By hand`);
/** @param {string} text @param {any} [t] */
const replay = async (text, t = fresh()) => { const r = await replayScript(text, { registry, run: (line, opts) => runCommand(t, line, opts) }); assert.deepEqual(r.failures, []); return t; };

test('a master added as a copy keeps the letters drawn: an untouched one follows its spec, a corrected one keeps the correction in every master', async () => {
  for (const g of Object.keys(SKELETONS)) {
    const [a, b] = [fresh(), fresh()], kase = g === g.toUpperCase() ? 'upper' : 'lower';
    for (const s of [a, b]) await run(s, `draw ${g}${s.font.glyphs[g] ? ' --replace' : ''}`);
    for (const m of ['Light', 'Bold']) await nudge(a, g, m, 9);
    for (const s of [a, b]) await run(s, add('Black', 900, 'Bold'), `system set stem=150 --case ${kase} --master Black`, `system set stem=60 --case ${kase} --master Light`);
    const ids = points(a, g, 'Black').map((p) => p.id);
    const plain = await run(b, 'system redraw');
    assert.deepEqual([plain.redrawn, plain.skipped], [[g], []], g);
    assert.match(plain.note, /sidebearings in Black are the spec's again/);
    const r = await run(a, `system redraw ${g}`);
    assert.deepEqual(r.corrected, [g]);
    assert.deepEqual(points(a, g, 'Black').map((p) => p.id), ids, g);
    for (const m of ['Light', 'Bold', 'Black']) {
      const off = spots(a, g, m).filter((p, i) => String(p) !== String(spots(b, g, m)[i]));
      assert.ok(off.length > 0 && off.length < spots(a, g, m).length, `${g}, ${m}: the correction and no more, ${off.length} points`);
    }
    assert.deepEqual([a, b].map((s) => s.font.glyphs[g].skeleton.copied), [undefined, undefined], 'a redraw writes a record of its own');
  }
});

test('the copy holds only what the donor held: a blend or an empty master has none, and an id used again starts clean', async () => {
  const s = fresh(), rec = () => s.font.glyphs.H.skeleton;
  await run(s, 'draw H', add('Black', 900, 'Bold'));
  const black = idOf(s, 'Black');
  assert.deepEqual([rec().values[black], rec().drawn[black], rec().copied], [rec().values['m-bold'], rec().drawn['m-bold'], [black]]);
  await run(s, add('Heavy', 1000, 'Black'));
  assert.deepEqual(rec().copied, [black, idOf(s, 'Heavy')], 'a copy of a copy');
  await run(s, 'undo');
  await run(s, 'edit [{"op":"deleteMaster","args":{"master":"Black"}}] -- Gone');
  assert.ok(!(black in rec().values) && !(black in rec().drawn) && !('copied' in rec()));
  await run(s, 'edit [{"op":"addMaster","args":{"name":"Black","location":{"wght":900},"copy":"empty"}}] -- Empty');
  assert.ok(!(idOf(s, 'Black') in rec().drawn) && !('copied' in rec()));
  await run(s, 'edit [{"op":"addMaster","args":{"name":"Semi","location":{"wght":600},"copy":"interpolate"}}] -- Blend');
  assert.ok(!(idOf(s, 'Semi') in rec().drawn) && !(idOf(s, 'Semi') in rec().values) && !('copied' in rec()), 'a blend is no drawing');
  await run(s, 'undo', 'edit [{"op":"addMaster","args":{"name":"Same","location":{"wght":600}}}] -- From the default master');
  assert.deepEqual([rec().copied, rec().drawn[idOf(s, 'Same')]], [[idOf(s, 'Same')], rec().drawn['m-light']]);
  await run(s, 'undo');
  const clean = rec();
  await run(s, 'edit [{"op":"deleteMaster","args":{"master":"Black"}}] -- Gone');
  assert.equal(rec(), clean, 'a record that holds nothing of the master is left as it is');
  // A letter whose donor was edited is an edited letter in the copy too, and a redraw by name keeps it.
  const e = fresh();
  await run(e, 'draw H');
  await nudge(e, 'H', 'Bold', 9);
  await run(e, add('Black', 900, 'Bold'));
  assert.deepEqual((await run(e, 'system redraw')).skipped, [{ glyph: 'H', masters: ['Bold', 'Black'], reason: 'edited since drawn' }]);
  // Other heights: the drawing it was corrected from cannot be made again, and --fresh draws over it.
  const h = fresh();
  await run(h, 'draw H', add('Tall', 900, 'Bold', ',"metrics":{"capHeight":760}'));
  await nudge(h, 'H', 'Light', 9);
  const was = outlines(h);
  await assert.rejects(run(h, 'system redraw H'), /cannot be made again/);
  assert.equal(outlines(h), was);
  assert.deepEqual((await run(h, 'system redraw H --fresh')).redrawn, ['H']);
});

test('a curve or a terminal set again and again keeps a correction, and an unmoved letter is no undo step', async () => {
  const s = fresh();
  await run(s, 'draw O', 'draw H');
  const plain = fresh();
  await run(plain, 'draw O');
  await nudge(s, 'O', 'Light', 9);
  for (const curve of [0.6, 0.64, 0.5]) {
    await run(s, `system set curve=${curve}`);
    await run(plain, `system set curve=${curve}`, 'system redraw O');
    if (curve === 0.64) continue; // set again before a redraw: the kept curve is neither the default nor the one now
    assert.deepEqual((await run(s, 'system redraw O')).corrected, ['O'], String(curve));
    assert.deepEqual(s.font.glyphs.O.skeleton.system, { curve });
    const off = spots(s, 'O', 'Light').filter((p, i) => String(p) !== String(spots(plain, 'O', 'Light')[i])).length;
    assert.ok(off > 0 && off <= 3, `${off} points off a plain O: the node and its handles`);
    assert.deepEqual(spots(s, 'O', 'Bold'), spots(plain, 'O', 'Bold'));
  }
  const H = s.font.glyphs.H;
  const r = await run(s, 'system redraw H');
  assert.deepEqual([r.unchanged, r.redrawn], [['H'], []]);
  assert.equal(s.font.glyphs.H, H);
  // A proposal accepted after the spec changed records what drew it, and a saved font gives the record back.
  const p = fresh();
  const { proposal } = await run(p, 'system set curve=0.6 terminal=round', 'draw O --propose');
  await run(p, 'system set curve=0.5 terminal=null', `accept ${proposal}`);
  assert.deepEqual(p.font.glyphs.O.skeleton.system, { curve: 0.6, terminal: 'round' });
  await run(p, 'draw H', add('Black', 900, 'Bold'));
  const fs = createMemoryFS();
  await saveProject(fs, p.font);
  const font = /** @type {any} */ ((await loadProject(fs)).font);
  for (const g of ['O', 'H']) assert.deepEqual(font.glyphs[g].skeleton, p.font.glyphs[g].skeleton, g);
  // It is draw's to say.
  await assert.rejects(run(s, `edit [{"op":"setSkeleton","args":{"glyph":"H","skeleton":${JSON.stringify(H.skeleton.skeleton)},"system":{"curve":0.7}}}] -- x`), /so is system/);
  for (const system of [{ curve: 'x' }, { terminal: 3 }, []]) assert.throws(() => s.tools.edit([{ op: 'setSkeleton', args: { glyph: 'H', skeleton: H.skeleton.skeleton, system } }], { why: 'x', toolSteps: true }), /system/);
});

test('a letter with a layer of its own is not drawn over without a word', async () => {
  const own = `edit [{"op":"addIntermediate","args":{"glyph":"H","master":"Light","location":{"wght":500},"copy":"master"}}] -- Between`;
  const smart = `edit [{"op":"addGlyphAxis","args":{"glyph":"H","name":"Height","min":0,"max":100}},{"op":"addSmartLayer","args":{"glyph":"H","location":{"Height":0}}}] -- Smart`;
  for (const [layer, line] of /** @type {[string[], string][]} */ ([[['Light~i1'], own], [['Light~s1', 'Bold~s1'], smart]])) {
    const s = fresh();
    await run(s, 'draw H', line, 'system set stem=60 --case upper --master Light');
    const was = s.font.glyphs.H;
    const r = await run(s, 'system redraw');
    assert.deepEqual([r.redrawn, r.skipped], [[], [{ glyph: 'H', masters: layer, reason: 'layers of its own, which only --fresh draws over' }]]);
    assert.doesNotMatch(r.note, /with its corrections kept/, 'naming it is refused');
    await assert.rejects(run(s, 'system redraw H'), /intermediate or smart layers.*--fresh would draw over/);
    assert.equal(s.font.glyphs.H, was);
    assert.deepEqual((await run(s, 'system redraw H --fresh')).redrawn, ['H']);
  }
});

test('a script saved before replays to the font it gave, the full copy and the committed one', async () => {
  const s = fresh();
  // As it was then: a master added left nothing with the letters. What a step left is taken out where it stands, so undo gives it back too.
  const before = async (/** @type {string} */ line) => {
    await run(s, line);
    for (const g of Object.values(s.font.glyphs)) for (const id of g.skeleton?.copied ?? []) { delete g.skeleton.values[id]; delete g.skeleton.drawn[id]; }
    for (const g of Object.values(s.font.glyphs)) if (g.skeleton) delete g.skeleton.copied;
  };
  await run(s, 'draw H', 'draw O', 'draw E', 'draw V', 'draw n --replace', 'draw u', 'draw o --replace');
  await nudge(s, 'H', 'Bold', 9);
  await before(add('Black', 900, 'Bold'));
  await run(s, 'system set stem=60 counter=190 --case upper --master Light');
  assert.equal((await run(s, 'system redraw')).skipped.length, 7);
  await assert.rejects(run(s, 'system redraw H'), /Black was added after it was drawn/);
  await run(s, 'system redraw O n --fresh', 'system set stem=170 --master Black --case upper', 'system redraw', 'draw I', 'system redraw E u --fresh', 'undo', 'system redraw V --fresh');
  await before(add('Heavy', 1000, 'Black'));
  await run(s, 'system set stem=70 --case upper --master Light', 'system redraw', 'edit [{"op":"deleteMaster","args":{"master":"Black"}}] -- Gone', 'system redraw', 'system redraw H --fresh');
  const file = await s.scriptFile();
  assert.ok(!file.text.includes(WHOLE_MARK) && file.text.includes(KEEP_MARK));
  assert.equal(readScriptHeader(file.text)?.format, KEEP_FORMAT);
  for (const [name, text] of Object.entries(file)) for (const bare of [false, true]) {
    // Before corrections were kept, a letter named was drawn over without the flag.
    const t = await replay(bare ? text.replaceAll(' --fresh', '') : text);
    assert.equal(outlines(t), outlines(s), `${name}${bare ? ', without --fresh' : ''}`);
    const again = await replay((await t.scriptFile()).text);
    assert.equal(outlines(again), outlines(s), `${name}, saved again`);
  }
});

test('a plain redraw saved before the curve was kept draws the letter afresh in the replay too, with the ids it gave', async () => {
  const s = fresh();
  await run(s, 'system set curve=0.6', 'draw O');
  const ids = points(s, 'O', 'Light').map((p) => p.id);
  delete s.font.glyphs.O.skeleton.system; // as it was then: draw kept no curve
  await run(s, 'system set curve=0.64', 'system redraw');
  assert.notDeepEqual(points(s, 'O', 'Light').map((p) => p.id), ids, 'drawn afresh');
  const file = await s.scriptFile();
  assert.ok(!file.text.includes(WHOLE_MARK));
  for (const text of Object.values(file)) assert.equal(outlines(await replay(text)), outlines(s));
});

test('a script saved now replays as it ran, whatever made the redraw read more, and says so with format 7', async () => {
  const layer = 'edit [{"op":"addIntermediate","args":{"glyph":"H","master":"Light","location":{"wght":500},"copy":"master"}}] -- Between';
  const lighter = 'system set stem=60 --case upper --master Light';
  /** Each: what stands before the act, the act, and whether it is refused. @type {Record<string, [(s: any) => Promise<any>, string, boolean]>} */
  const ways = {
    'a copied master': [(s) => run(s, 'draw H', add('Black', 900, 'Bold'), lighter), 'system redraw', false],
    'a copied master, corrected': [async (s) => { await run(s, 'draw H'); await nudge(s, 'H', 'Bold', 9); await run(s, add('Black', 900, 'Bold'), lighter); }, 'system redraw H', false],
    'a copied master, drawn over': [(s) => run(s, 'draw H', add('Black', 900, 'Bold'), 'system set stem=150 --case upper --master Black', 'draw I', 'system set stem=null --case upper --master Black'), 'system redraw H --fresh', false],
    'a copied master, in a sequence': [(s) => run(s, 'draw H', add('Black', 900, 'Bold')), `${lighter} ; system redraw ; check H`, false],
    'a kept curve': [async (s) => { await run(s, 'system set curve=0.6', 'draw O'); await nudge(s, 'O', 'Light', 9); await run(s, 'system set curve=0.64'); }, 'system redraw O', false],
    'a kept terminal': [async (s) => { await run(s, 'system set terminal=round', 'draw L'); await nudge(s, 'L', 'Light', 9); await run(s, 'system set terminal=butt'); }, 'system redraw L', true],
    'a layer of its own, skipped': [(s) => run(s, 'draw H', layer, lighter), 'system redraw', false],
    'a layer of its own, by name': [(s) => run(s, 'draw H', layer, lighter), 'system redraw H', true],
    'a layer of its own, as a plan': [(s) => run(s, 'draw H', layer, lighter), 'system redraw H --plan', true],
    'a letter that does not draw, as a plan': [async (s) => {
      await run(s, 'system set counter=150 --case upper', `edit [{"op":"setSystem","args":{"letters":{"Q":{"case":"upper","width":"counter*2.8","sides":["round","round"],"stems":0,"counters":1,"use":[{"part":"round","left":0,"right":"W"}]}}}}] -- Q`, 'draw Q', add('Black', 900, 'Bold'), 'system set roundStem=400 --case upper --master Light');
    }, 'system redraw --plan', true],
  };
  for (const [name, [before, act, refused]] of Object.entries(ways)) {
    const s = fresh();
    await before(s);
    if (refused) await assert.rejects(run(s, act), undefined, name); else await run(s, act);
    await run(s, 'draw T');
    const file = await s.scriptFile();
    assert.ok(file.text.includes(`${WHOLE_MARK}\n`), name);
    assert.equal(readScriptHeader(file.text)?.format, NEWEST_FORMAT, name);
    // The committed copy never runs a refused act again, so its line goes too.
    assert.equal(readScriptHeader(file.committed)?.format === NEWEST_FORMAT, !refused, name);
    for (const text of [file.text, file.committed]) {
      const t = await replay(text);
      assert.equal(outlines(t), outlines(s), name);
      assert.equal(outlines(await replay((await t.scriptFile()).text)), outlines(s), `${name}, saved again`);
    }
    // Without the line the act reads what it read before, so the line is what does it. Another terminal is other points, refused for one reason or the other.
    if (name !== 'a kept terminal') {
      const t = fresh(), without = file.text.split('\n').filter((l) => l !== WHOLE_MARK).join('\n');
      const r = await replayScript(without, { registry, run: (line, opts) => runCommand(t, line, opts) });
      assert.ok(r.failures.length > 0 || outlines(t) !== outlines(s), `${name}: the line matters`);
    }
  }
  // A stroke whose own cut the spec's terminal renames without moving a point: the default draws it too, with another cut, and the
  // act has no line. So the replay has to find the drawing the act found, here one that refuses the correction and draws the letter afresh.
  const Q = JSON.stringify({ case: 'upper', width: 'stem*4', sides: ['straight', 'straight'], strokes: [{ points: [[0, 300], ['W', 300]], width: 'thin', cap: 'vertical' }] });
  for (const hand of [true, false]) {
    const q = fresh();
    await run(q, 'system set terminal=butt', `draw Q --skeleton '${Q}'`);
    if (hand) await nudge(q, 'Q', 'Light', 7);
    await run(q, 'system set thin=30 --case upper --master Light');
    if (hand) await assert.rejects(run(q, 'system redraw Q'), /other points/); else await run(q, 'system redraw');
    await nudge(q, 'Q', 'Light', 3);
    const file = await q.scriptFile();
    assert.ok(!file.text.includes(WHOLE_MARK));
    for (const text of Object.values(file)) assert.equal(outlines(await replay(text)), outlines(q));
  }
  // The terminal taken back again: the kept one is neither the default nor today's, and the default draws the letter too, with the cuts
  // the new drawing has. That one is found, so the points stay and a correction is kept.
  for (const hand of [true, false]) {
    const q = fresh();
    await run(q, 'system set terminal=butt', `draw Q --skeleton '${Q}'`);
    const ids = points(q, 'Q', 'Light').map((p) => p.id);
    if (hand) await nudge(q, 'Q', 'Light', 7);
    await run(q, 'system set terminal=null');
    if (hand) await run(q, 'system set thin=30 --case upper --master Light');
    const r = await run(q, hand ? 'system redraw Q' : 'system redraw');
    assert.deepEqual([r.corrected, r.unchanged], hand ? [['Q'], undefined] : [undefined, ['Q']]);
    assert.deepEqual(points(q, 'Q', 'Light').map((p) => p.id), ids);
    for (const text of Object.values(await q.scriptFile())) assert.equal(outlines(await replay(text)), outlines(q));
  }
  // Another comment between the line and an act ends it.
  const c = fresh();
  await run(c, 'draw H', add('Black', 900, 'Bold'), lighter, 'system redraw');
  const ended = await replay((await c.scriptFile()).text.replace(WHOLE_MARK, `${WHOLE_MARK}\n# a note`));
  assert.notEqual(outlines(ended), outlines(c));
  // Nothing to read more of, no line; nor for a plan that runs.
  const s = fresh();
  await run(s, 'draw H', lighter, 'system redraw', add('Black', 900, 'Bold'), 'system redraw --plan', 'draw L');
  const { text } = await s.scriptFile();
  assert.ok(!text.includes(WHOLE_MARK));
});
