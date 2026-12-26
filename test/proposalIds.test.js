// An accept does not move a point because its id was given again (#1034, src/agent/seqFloor.js): a layer's counter does not fall below
// where an open proposal started, and an accept that cannot start there is refused, live and on replay (the "# seq" line).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup } from './support/files.js';
import { tempDir } from './support/tempDirs.js';
import { createNodeFS } from '../bin/host.mjs';
import { saveProject } from '../src/store/project.js';
import { runCommand } from '../src/agent/cli.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { registry } from '../src/kernel/index.js';
import { committedLine } from '../src/agent/scriptCommitted.js';
import { numbersIn, runStepsOnFont } from '../src/core/compose.js';
import { replayScript, readScriptHeader, SCRIPT_FORMAT, NEWEST_FORMAT } from '../src/agent/scriptFile.js';

/** @typedef {any} Any */
const BOTH = ['m-light', 'm-bold'];
const ins = (/** @type {number} */ t = 0.5, segment = 's2', more = {}) => ({ op: 'insertNode', glyph: 'v', args: { segment, at: { t } }, ...more });
const move = (/** @type {string} */ id, more = {}) => ({ op: 'moveNodes', glyph: 'v', args: { ids: [id], dx: 9, dy: 0 }, ...more });
const del = (/** @type {string} */ id) => ({ op: 'deleteNodes', glyph: 'v', args: { ids: [id] } });
const edit = (/** @type {Any} */ s, /** @type {Any[]} */ steps) => s.tools.edit(steps, { why: 'By hand' });
const propose = (/** @type {Any} */ s, /** @type {Any[]} */ steps) => s.tools.edit(steps, { why: 'Proposed', propose: true }).proposal;
/** Every point of v by layer and id. @param {Any} s */
const points = (s, name = 'v') => Object.fromEntries(BOTH.flatMap((m) => s.font.glyphs[name].layers[m].paths.flatMap((/** @type {Any} */ p) => p.points.map((/** @type {Any} */ q) => [`${m}/${q.id}`, `${q.x},${q.y}`]))));
const has = (/** @type {Any} */ s, /** @type {string} */ id) => BOTH.map((m) => `${m}/${id}` in points(s));
/** @param {Any} s @param {string} id @returns {string} the code of the refusal, 'stale' where it closed, or 'landed' */
const accept = (s, id) => {
  try { return s.tools.commit(id).undoLabel ? 'landed' : 'stale'; } catch (/** @type {Any} */ err) { return err.code ?? err.message; }
};
/** An accept that is refused, leaves every point where it is and the proposal open. @param {Any} s @param {string} id */
const refused = (s, id) => {
  const was = points(s);
  assert.equal(accept(s, id), 'stale-ids');
  assert.deepEqual(points(s), was);
  assert.ok(s.state.proposals.has(id));
};
const reopened = async (/** @type {Any} */ t) => {
  await t.run('save');
  const again = setup({ rootFS: t.rootFS });
  await again.run(`open ${(/** @type {Any} */ (await again.run('projects')))[0].id}`);
  return again;
};

test('a point made after a proposed one was deleted or undone gets another id, in this session and the next', async () => {
  for (const away of ['delete', 'undo']) for (const open of [false, true]) {
    let t = setup({});
    edit(t.session, [ins(0.3)]);
    assert.deepEqual(has(t.session, 'n9'), [true, true]);
    propose(t.session, [move('n9')]);
    if (away === 'undo') await t.run('undo'); else edit(t.session, [del('n9')]);
    if (open) t = await reopened(t);
    const s = /** @type {Any} */ (t.session);
    edit(s, [ins(0.7)]);
    assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]], `${away}, ${open}`);
    const was = points(s);
    assert.equal(accept(s, [...s.state.proposals.keys()].at(-1)), 'stale');
    assert.deepEqual(points(s), was);
  }
});

test('an edit that makes a point and moves it is refused once another point has the number, and lands after that one is undone', async () => {
  const t = setup({}), s = /** @type {Any} */ (t.session);
  const id = propose(s, [ins(0.3), move('n9')]);
  edit(s, [ins(0.7)]);
  refused(s, id);
  assert.throws(() => s.tools.commit(id), /^Error: \$p1 is stale: it makes points in v and then changes them, and points were made in v since it was proposed.*Undo that, or reject it.*\$p1 is still open\.$/s);
  await t.run('undo');
  const was = points(s);
  assert.equal(accept(s, id), 'landed');
  assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[true, true], [false, false]]);
  assert.deepEqual(Object.keys(was).filter((k) => was[k] !== points(s)[k]), [], 'no point that was there moved');
});

test('the same edit is found through a font step before it, a rename and a step that names no glyph', () => {
  const bare = [ins(0.3), move('n9')].map(({ glyph, ...st }) => st);
  for (const steps of [
    [{ op: 'setFamilyName', args: { familyName: 'Fam' } }, ...bare],
    [{ op: 'renameGlyph', args: { glyph: 'v', to: 'v.alt' } }, { ...ins(0.3), glyph: 'v.alt' }, { ...move('n9'), glyph: 'v.alt' }],
    bare,
  ]) {
    const s = /** @type {Any} */ (createSession({ font: createSampleFont(), glyph: 'v' }));
    const id = propose(s, steps);
    edit(s, [ins(0.7)]);
    refused(s, id);
  }
});

test('of two edits that each make and move a point, the second is refused and names what it waits for', () => {
  const s = /** @type {Any} */ (setup({}).session);
  const first = propose(s, [ins(0.3), move('n9')]), second = propose(s, [ins(0.7), move('n9')]);
  assert.equal(accept(s, second), 'landed');
  refused(s, first);
});

test('a proposal made above another one keeps the numbers it started from', async () => {
  const s = /** @type {Any} */ (setup({}).session);
  edit(s, [ins(0.3)]); // n9
  const later = propose(s, [ins(0.5, 's5')]); // starts above n9
  await runCommand(s, 'undo');
  assert.ok(s.state.proposals.has(later));
  const id = propose(s, [ins(0.7), move('n10')]); // lifted: makes n10
  assert.deepEqual(Object.keys(s.state.proposals.get(id).starts), [s.font.glyphs.v.id]);
  assert.ok(!('starts' in s.state.proposals.get(later)));
  edit(s, [{ op: 'setWidth', glyph: 'v', args: { width: 700 } }]);
  assert.equal(accept(s, id), 'landed');
  assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]]);
});

test('a proposal made above another one lands after a nudge, after the other is rejected, and from a file', async () => {
  for (const then of ['nudge', 'reject', 'file']) {
    let t = setup({});
    edit(t.session, [ins(0.3)]);
    const other = propose(t.session, [move('n9')]);
    await t.run('undo');
    const id = propose(t.session, [ins(0.7), move('n10')]);
    if (then === 'reject') await t.run(`reject ${other}`);
    if (then === 'file') t = await reopened(t);
    const s = /** @type {Any} */ (t.session);
    const mine = [...s.state.proposals.values()].find((/** @type {Any} */ p) => p.steps.length === 2);
    assert.ok(then === 'file' || mine.id === id);
    edit(s, [{ op: 'setWidth', glyph: 'v', args: { width: 700 } }]);
    assert.equal(accept(s, mine.id), 'landed', then);
    assert.deepEqual(has(s, 'n10'), [true, true], then);
  }
});

test('a proposal opened from its record runs from the counters it had, under a later proposal too', async () => {
  const font = createSampleFont(), s = /** @type {Any} */ (setup({ font }).session);
  edit(s, [ins(0.3)]);
  propose(s, [move('n9')]);
  // Made in another program on the font as it was, and read from the folder now (savedProposals.js reopenEdit).
  const p = s.state.proposals.get(s.tools.edit([ins(0.7), move('n9')], { why: 'From a file', propose: true, on: { font } }).proposal);
  assert.ok(!('starts' in p));
  assert.ok(p.after.v.layers['m-light'].paths[0].points.some((/** @type {Any} */ q) => q.id === 'n9'));
});

test('layers edited in step keep matching ids, and a layer the step leaves alone is the same object', async () => {
  const s = /** @type {Any} */ (setup({}).session);
  edit(s, [ins(0.3, 's2', { master: 'Light', allMasters: false })]);
  propose(s, [move('n9', { master: 'Light', allMasters: false })]);
  await runCommand(s, 'undo');
  edit(s, [ins(0.7)]);
  assert.deepEqual(has(s, 'n10'), [true, true], 'both layers rose level, so both were lifted');
  const one = /** @type {Any} */ (setup({}).session), bold = one.font.glyphs.v.layers['m-bold'];
  edit(one, [ins(0.3, 's2', { master: 'Light', allMasters: false })]);
  assert.equal(one.font.glyphs.v.layers['m-bold'], bold);
  edit(one, [ins(0.3, 's2', { master: 'Bold', allMasters: false })]);
  assert.deepEqual(has(one, 'n9'), [true, true]);
});

test('an old point that sits between other points is refused, and one whose neighbours only came or went is not', async () => {
  let t = /** @type {Any} */ (setup({}));
  await t.run('save');
  edit(t.session, [ins(0.5, 's2')]);
  await t.run('checkpoint c1');
  await t.run('undo');
  t = await reopened(t); // a checkpoint of an earlier session holds no number
  const s = t.session;
  edit(s, [ins(0.5, 's5')]);
  const id = propose(s, [move('n9')]);
  await t.run('restore c1');
  for (const p of [...s.state.proposals.values()]) if (p.id !== id) s.tools.commit(p.id, { byPerson: true });
  refused(s, id);
  assert.throws(() => s.tools.commit(id), /n9 in v sits between other points than when it was proposed/);
  const p1 = createSampleFont().glyphs.v.layers['m-light'].paths[0].id;
  for (const [name, steps] of Object.entries({
    'a point put in beside it': [ins(0.5, 's3')],
    'a neighbour deleted': [del('n4')],
    'the path reversed': [{ op: 'reversePath', glyph: 'v', args: { path: p1 } }],
    'an insert that is not named': [ins(0.2, 's6')],
  })) {
    const x = /** @type {Any} */ (setup({}).session), mine = propose(x, [move('n3')]);
    edit(x, steps);
    const was = points(x)['m-light/n3'];
    assert.equal(accept(x, mine), 'landed', name);
    assert.notEqual(points(x)['m-light/n3'], was, name);
  }
});

test('a point made after a checkpoint gets no number the checkpoint holds, so a restore cannot put another point under a proposal', async () => {
  const t = /** @type {Any} */ (setup({})), s = t.session;
  await t.run('save');
  edit(s, [ins(0.3)]);
  await t.run('checkpoint c1');
  await t.run('undo');
  edit(s, [ins(0.7)]);
  assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]], 'on the same segment, both layers in step');
  const id = propose(s, [move('n10')]);
  await t.run('restore c1');
  const was = points(s);
  assert.ok('m-light/n9' in was, 'the first point is back');
  assert.notEqual(accept(s, id), 'landed');
  assert.deepEqual(points(s), was);
  // The restore took a checkpoint of its own, which holds n10.
  edit(s, [ins(0.5, 's5')]);
  assert.deepEqual([has(s, 'n10'), has(s, 'n11')], [[false, false], [true, true]]);
});

test('numbers are held from when a checkpoint is asked for, and an accept keeps its own', async () => {
  const t = /** @type {Any} */ (setup({})), s = t.session;
  await t.run('save');
  edit(s, [ins(0.3)]);
  const saving = t.run('checkpoint c1');
  s.tools.history('undo');
  edit(s, [ins(0.7)]);
  await saving;
  assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]]);
  const id = propose(s, [ins(0.4, 's5'), move('n11')]);
  assert.equal(accept(s, id), 'landed', 'an edit proposed after the checkpoint starts above it');
  // A later checkpoint with a lower counter lets none go, and the folder read again (keepHandles) is the same project.
  const late = /** @type {Any} */ (setup({})), x = late.session;
  await late.run('save');
  edit(x, [ins(0.3)]);
  await late.run('checkpoint c1');
  await late.run('undo');
  const font = x.font;
  await late.run('checkpoint c2');
  x.loadFont(font, { keepHandles: true });
  edit(x, [ins(0.7)]);
  assert.deepEqual([has(x, 'n9'), has(x, 'n10')], [[false, false], [true, true]]);
  // A font opened anew starts from its own counters, though its glyphs have the same ids.
  x.loadFont(font);
  edit(x, [ins(0.7)]);
  assert.deepEqual(has(x, 'n9'), [true, true]);
});

test('an edit that would give its points other numbers than its preview did is refused, whichever way the accept runs it', () => {
  // The points stay level, but a curve changed by hand gets an extreme more, so the point the edit moves would be the extreme.
  const steps = [{ op: 'addExtremes', glyph: 'o', args: {} }, { op: 'insertNode', glyph: 'o', args: { segment: 'n2', at: { t: 0.5 } } }];
  // A name the edit gives the letter is not the one the proposal knows it by.
  const firsts = [[], [{ op: 'setFamilyName', args: { familyName: 'Fam' } }], [{ op: 'renameGlyph', args: { glyph: 'o', to: 'o.alt' } }]];
  for (const first of firsts) {
    const g = first[0]?.op === 'renameGlyph' ? 'o.alt' : 'o', s = /** @type {Any} */ (setup({}).session), seq = s.font.glyphs.o.layers['m-light'].seq;
    const seg = `s${s.font.glyphs.o.layers['m-light'].paths[0].points[3].id.slice(1)}`;
    steps[1].args.segment = seg;
    const now = steps.map((st) => ({ ...st, glyph: g }));
    const plan = s.tools.edit([...first, ...now], { why: 'Look', plan: true });
    assert.ok(plan);
    const made = `n${seq + 1}`;
    const id = propose(s, [...first, ...now, { op: 'moveNodes', glyph: g, args: { ids: [made], dx: 9, dy: 0 } }]);
    edit(s, [{ op: 'moveNodes', glyph: 'o', args: { ids: ['h3'], dx: 0, dy: -60 } }]);
    assert.equal(s.font.glyphs.o.layers['m-light'].seq, seq, 'a move takes no number');
    const was = points(s, 'o');
    assert.equal(accept(s, id), 'stale-ids', first[0]?.op ?? 'no font step first');
    assert.deepEqual(points(s, 'o'), was);
    assert.throws(() => s.tools.commit(id), /it gives them other numbers than its preview did/);
  }
});

test('an edit that waits for another proposal\'s numbers names it, and lands once that one is rejected', async () => {
  const s = /** @type {Any} */ (setup({}).session);
  const id = propose(s, [ins(0.3), move('n9')]);
  edit(s, [ins(0.7)]);
  const holder = propose(s, [move('n9')]);
  await runCommand(s, 'undo');
  edit(s, [{ op: 'setWidth', glyph: 'v', args: { width: 700 } }]);
  refused(s, id);
  assert.throws(() => s.tools.commit(id), new RegExp(`\\${holder} holds the numbers it would give them. Accept or reject \\${holder} first`));
  await runCommand(s, `reject ${holder}`);
  assert.equal(accept(s, id), 'landed');
});

test('a step on the font keeps a counter up too, and another glyph\'s ids are not read as this one\'s', async () => {
  const s = /** @type {Any} */ (setup({}).session);
  edit(s, [ins(0.3)]);
  propose(s, [move('n9')]);
  await runCommand(s, 'undo');
  const convert = (/** @type {string} */ g, name = `_part.${g}`) => ({ op: 'convertPathsToComponent', args: { glyph: g, paths: [s.font.glyphs[g].layers['m-light'].paths.at(-1).id], name } });
  // The same step with a step on the font before it, so the accept runs the whole edit again.
  const id = propose(s, [{ op: 'setFamilyName', args: { familyName: 'Fam' } }, ins(0.7), move('n10')]);
  edit(s, [{ op: 'setWidth', glyph: 'v', args: { width: 700 } }]);
  assert.equal(accept(s, id), 'landed');
  assert.deepEqual(has(s, 'n10'), [true, true]);
  const two = /** @type {Any} */ (setup({}).session);
  edit(two, [ins(0.3)]);
  propose(two, [move('n9')]);
  await runCommand(two, 'undo');
  edit(two, [convert('v')]);
  assert.deepEqual(two.font.glyphs.v.layers['m-light'].components.map((/** @type {Any} */ c) => c.id), ['c10']);
  const three = /** @type {Any} */ (setup({}).session), mixed = propose(three, [move('n3'), convert('o')]);
  assert.ok(numbersIn(convert('o').args)[0] > 8);
  edit(three, [ins(0.7)]);
  assert.equal(accept(three, mixed), 'landed');
});

const only = (/** @type {string} */ master) => ({ master, allMasters: false });
const ids = (/** @type {Any} */ s, /** @type {string} */ m) => Object.keys(points(s)).filter((k) => k.startsWith(`${m}/`)).map((k) => k.split('/')[1]);
/** Light alone gets n9 and n10, a waiting proposal names n10 in Light, and the last insert is undone: Light's floor is 10, and both layers stand lower. @param {Any} t */
async function apart(t) {
  await t.run(`edit ${JSON.stringify([ins(0.3, 's2', only('Light'))])} -- A`);
  await t.run(`edit ${JSON.stringify([ins(0.5, 's5', only('Light'))])} -- B`);
  await t.run(`propose ${JSON.stringify([move('n10', only('Light'))])} -- C`);
  await t.run('undo');
}

test('a layer that rose by itself earlier in the same edit has one start for the whole edit', async () => {
  const font = createSampleFont(), t = setup({ font }), s = /** @type {Any} */ (t.session);
  await apart(t);
  await t.run(`edit ${JSON.stringify([ins(0.3, 's2', only('Bold')), ins(0.5, 's6')])} -- D`);
  assert.deepEqual([ids(s, 'm-light').slice(-1), ids(s, 'm-bold').filter((i) => Number(i.slice(1)) > 8)].map((l) => l.length), [1, 2]);
  assert.ok(has(s, 'n11').every(Boolean), 'the point both layers got in one step has one id');
  const f = await s.scriptFile();
  assert.match(f.text, /^# seq \{"v":\{"m-light":10,"m-bold":9\}\}$/m);
  for (const text of [f.text, f.committed]) {
    const { s: again, failures } = await played(text, { font });
    assert.deepEqual([failures, points(again)], [[], points(s)]);
  }
});

test('a proposal that raised one layer in its second step leaves a point made since alone, and opens from a file', async () => {
  const steps = [ins(0.3, 's2', only('Bold')), ins(0.5, 's6'), move('n10', only('Bold'))];
  const t = setup({}), s = /** @type {Any} */ (t.session);
  await apart(t);
  edit(s, [ins(0.7, 's2', only('Bold'))]);
  await t.run('undo');
  const id = propose(s, steps);
  assert.deepEqual(s.state.proposals.get(id).starts, { [s.font.glyphs.v.id]: { 'm-light': 10, 'm-bold': 9 } });
  await t.run('redo');
  const hand = points(s)['m-bold/n9'];
  assert.ok(hand);
  assert.equal(accept(s, id), 'landed');
  assert.equal(points(s)['m-bold/n9'], hand);
  await t.run('undo');
  await t.run('undo');
  propose(s, steps);
  const again = /** @type {Any} */ ((await reopened(t)).session), mine = [...again.state.proposals.values()].find((/** @type {Any} */ p) => p.steps.length === 3);
  assert.ok(mine, 'it is not closed as one that no longer applies');
  edit(again, [{ op: 'setWidth', glyph: 'v', args: { width: 700 } }]);
  const shown = mine.after.v;
  assert.equal(accept(again, mine.id), 'landed');
  const drawn = (/** @type {Any} */ l) => l.paths.map((/** @type {Any} */ p) => p.points.map((/** @type {Any} */ q) => [q.id, Math.round(q.x), Math.round(q.y)]));
  for (const m of BOTH) assert.deepEqual(drawn(again.font.glyphs.v.layers[m]), drawn(shown.layers[m]), m);
});

test('a pick that cannot land does not use up a proposal whose other part is only refused for its ids', async () => {
  const font = createSampleFont(), t = setup({ font }), s = /** @type {Any} */ (t.session);
  const n5 = s.font.glyphs.o.layers['m-light'].paths[0].points.find((/** @type {Any} */ q) => q.kind === 'node' && q.id !== 'n2').id;
  const lines = [`propose ${JSON.stringify([ins(0.3), move('n9'), { op: 'moveNodes', glyph: 'o', args: { ids: [n5], dx: 9, dy: 0 } }])} -- A`,
    `edit ${JSON.stringify([ins(0.7)])} -- B`, `edit ${JSON.stringify([{ op: 'deleteNodes', glyph: 'o', args: { ids: [n5] } }])} -- C`];
  for (const line of lines) await t.run(line);
  await assert.rejects(async () => t.run('accept $p1 --glyphs o'), /still open/);
  assert.ok(s.state.proposals.has('$p1'));
  // As main saved it: refused, then the other part accepted.
  const old = await played(['# stemma-script 3', ...lines, '# failed (person): accept $p1 --glyphs o', 'accept $p1 --glyphs v'].join('\n'), { font });
  assert.deepEqual([old.failures, has(old.s, 'n10')], [[], [true, true]]);
});

test('a point in a master made since the proposal does not get a number it names', async () => {
  const t = setup({}), s = /** @type {Any} */ (t.session);
  edit(s, [ins(0.3)]);
  const id = propose(s, [move('n9', { allMasters: true })]);
  await t.run('undo');
  edit(s, [{ op: 'addMaster', args: { name: 'Medium', location: { wght: 400 } } }]);
  const made = s.font.masters.find((/** @type {Any} */ m) => m.name === 'Medium').id;
  edit(s, [ins(0.5, 's5', only(made))]);
  assert.equal(s.font.glyphs.v.layers[made].paths[0].points.some((/** @type {Any} */ q) => q.id === 'n9'), false);
  assert.equal(accept(s, id), 'stale');
});

test('an accept that would land as shown is run again where another open proposal holds its numbers', async () => {
  const s = /** @type {Any} */ (setup({}).session);
  const plain = propose(s, [ins(0.3)]);
  edit(s, [ins(0.7)]);
  const names = propose(s, [move('n9')]);
  await runCommand(s, 'undo');
  assert.equal(accept(s, plain), 'landed');
  assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]]);
  const was = points(s);
  assert.equal(accept(s, names), 'stale');
  assert.deepEqual(points(s), was);
});

test('an accept after a rename starts where its preview did, and a restore of whole glyphs is not read as naming ids', async () => {
  const t = setup({}), s = /** @type {Any} */ (t.session);
  edit(s, [ins(0.3)]);
  propose(s, [move('n9')]);
  await t.run('undo');
  const id = propose(s, [ins(0.7), move('n10')]);
  edit(s, [{ op: 'renameGlyph', args: { glyph: 'v', to: 'vee' } }]);
  assert.equal(accept(s, id), 'landed');
  assert.ok('m-light/n10' in points(s, 'vee'));
  const x = setup({}), y = /** @type {Any} */ (x.session);
  await x.run('save');
  edit(y, [ins(0.3), move('n9')]);
  const kept = y.font.glyphs.v;
  await x.run('undo');
  const held = y.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: { v: kept } } }, { op: 'setWidth', glyph: 'n', args: { width: 640 } }], { why: 'Held', propose: true }).proposal;
  edit(y, [{ op: 'setWidth', glyph: 'n', args: { width: 630 } }, ins(0.6)]);
  assert.notEqual(accept(y, held), 'stale-ids');
});

test('an accept starts each layer where its preview did, though the layers stand level now', async () => {
  const s = /** @type {Any} */ (setup({}).session);
  edit(s, [ins(0.3, 's2', only('Light'))]);
  const id = propose(s, [ins(0.7), move('n10', only('Light'))]); // Light n10, Bold n9
  await runCommand(s, 'undo');
  assert.equal(accept(s, id), 'landed');
  assert.deepEqual([ids(s, 'm-light').includes('n10'), ids(s, 'm-bold').includes('n9')], [true, true]);
});

test('a plan writes no counters into the script, and a "# seq" line is spent by one act', async () => {
  const t = setup({}), s = /** @type {Any} */ (t.session);
  edit(s, [ins(0.3)]);
  propose(s, [move('n9')]);
  await t.run('undo');
  s.tools.edit([ins(0.7)], { why: 'Look', plan: true });
  await t.run('edit setWidth width=640 -- Wider n');
  assert.doesNotMatch(s.scriptText(), /# seq/);
  for (const record of [true, false]) {
    const x = /** @type {Any} */ (createSession({ font: createSampleFont(), glyph: 'v' }));
    const run = (/** @type {string} */ line) => runCommand(x, line, { record, replay: true });
    await run('# seq {"v":{"m-light":21,"m-bold":21}}');
    await run(`gesture ${JSON.stringify([ins(0.3)])} -- Drag`);
    assert.ok(ids(x, 'm-light').includes('n22'), 'a gesture takes it too');
    await run('undo');
    await run(`edit ${JSON.stringify([ins(0.3)])} -- Again`);
    assert.ok(ids(x, 'm-light').includes('n9'), `record ${record}`);
  }
});

/** The steps, and how often a run went through them. @param {Any[]} steps */
const counted = (steps) => {
  const out = { steps: [...steps], runs: 0 };
  Object.defineProperty(out.steps, Symbol.iterator, { value: function* () { out.runs += 1; yield* steps; } });
  return out;
};

test('an edit of many glyphs under an open proposal is run twice, not once for each glyph', () => {
  const v = /** @type {Any} */ (createSampleFont().glyphs.v), names = Array.from({ length: 80 }, (_, i) => `g${i}`), font = createSampleFont();
  const many = { ...font, glyphs: Object.fromEntries(names.map((name) => [name, { ...v, id: name, name }])) };
  const floor = () => ({ 'm-light': 10, 'm-bold': 10 });
  const at = (/** @type {Any} */ r, /** @type {string} */ name) => r.font.glyphs[name].layers['m-light'].paths[0].points.map((/** @type {Any} */ q) => q.id);
  const plain = counted(names.map((glyph) => ({ ...ins(0.3), glyph })));
  const r = runStepsOnFont(registry, many, 'm-light', plain.steps, { allMasters: true, floor });
  assert.equal(plain.runs, 2);
  for (const name of names) assert.ok(at(r, name).includes('n11'), name);
  // Light rises alone to where Bold stands, and then with it, below Bold's floor: only a second run gives Light's first point the number the next step names.
  const uneven = { ...many, glyphs: Object.fromEntries(Object.entries(many.glyphs).map(([n, g]) => [n, { ...g, layers: { ...g.layers, 'm-bold': { ...g.layers['m-bold'], seq: 9 } } }])) };
  const named = counted(names.flatMap((glyph) => [{ ...ins(0.3, 's2', only('Light')), glyph }, { ...ins(0.5, 's5'), glyph }, { ...move('n10', only('Light')), glyph }]));
  const q = runStepsOnFont(registry, uneven, 'm-light', named.steps, { floor: () => ({ 'm-bold': 10 }), allMasters: true });
  assert.equal(named.runs, 2);
  for (const name of names) assert.ok(['n10', 'n11'].every((id) => at(q, name).includes(id)), name);
  // A step that cannot run is heard once, from the run that counts.
  const failed = /** @type {Any[]} */ ([]), steps = [{ ...ins(0.3), glyph: 'g0' }, { ...move('n40'), glyph: 'g0' }];
  runStepsOnFont(registry, many, 'm-light', steps, { floor, allMasters: true, onFail: (st) => { failed.push(st); } });
  assert.deepEqual(failed, [steps[1]]);
});

test('a counter a restore set back goes on from where the layer started', () => {
  const font = /** @type {Any} */ (createSampleFont()), old = { ...font.glyphs.v, id: 'gv' }, high = { ...old, layers: Object.fromEntries(BOTH.map((m) => [m, { ...old.layers[m], seq: 12 }])) };
  const seen = /** @type {Any} */ ({});
  const r = /** @type {Any} */ (runStepsOnFont(registry, { ...font, glyphs: { ...font.glyphs, v: high } }, 'm-light', [{ op: 'restoreGlyphs', args: { glyphs: { v: old } } }, ins(0.3)], { allMasters: true, floor: () => ({ 'm-light': 10, 'm-bold': 10 }), onLift: (_g, t, n) => { seen[t] = n; } }));
  assert.deepEqual(seen, { 'm-light': 12, 'm-bold': 12 });
  assert.ok(r.font.glyphs.v.layers['m-light'].paths[0].points.some((/** @type {Any} */ q) => q.id === 'n13'));
  // A font operation after it too.
  const c = /** @type {Any} */ (runStepsOnFont(registry, { ...font, glyphs: { ...font.glyphs, v: high } }, 'm-light', [{ op: 'restoreGlyphs', args: { glyphs: { v: old } } }, { op: 'convertPathsToComponent', args: { glyph: 'v', paths: [old.layers['m-light'].paths[0].id], name: '_part.v' } }], { allMasters: true, floor: () => ({ 'm-light': 10, 'm-bold': 10 }) }));
  assert.equal(c.font.glyphs.v.layers['m-light'].components[0].id, 'c13');
});

test('every step that names an id the proposal makes counts: not the last, or on the font', () => {
  const rect = (/** @type {number} */ x) => ({ op: 'addRectangle', glyph: 'v', args: { x, y: 0, width: 40, height: 90 } });
  const probe = /** @type {Any} */ (setup({}).session);
  edit(probe, [rect(10)]);
  const made = probe.font.glyphs.v.layers['m-light'].paths.at(-1).id;
  for (const last of [{ op: 'setWidth', glyph: 'v', args: { width: 640 } }, { op: 'convertPathsToComponent', args: { glyph: 'v', paths: [made], name: '_part.bar' } }]) {
    const s = /** @type {Any} */ (setup({}).session), moves = last.op === 'setWidth' ? [{ op: 'reversePath', glyph: 'v', args: { path: made } }] : [];
    const id = propose(s, [rect(10), ...moves, last]);
    edit(s, [rect(300)]);
    refused(s, id);
  }
});

test('every open proposal that shows a glyph counts, not only the last', async () => {
  for (const nameFirst of [true, false]) {
    const s = /** @type {Any} */ (setup({}).session), width = () => propose(s, [{ op: 'setWidth', glyph: 'v', args: { width: 640 } }]);
    edit(s, [ins(0.3)]);
    if (!nameFirst) await runCommand(s, 'undo');
    if (!nameFirst) width();
    if (!nameFirst) await runCommand(s, 'redo');
    propose(s, [move('n9')]);
    await runCommand(s, 'undo');
    if (nameFirst) width();
    edit(s, [ins(0.7)]);
    assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]], `named first: ${nameFirst}`);
  }
});

test('an accept that runs again reads its own proposal once, however many glyphs it is on', () => {
  const names = Array.from({ length: 40 }, (_, i) => `g${i}`), anchors = names.map((glyph) => ({ op: 'addAnchor', glyph, args: { name: 'top', x: 9, y: 9 } }));
  for (const font of [false, true]) {
    const s = /** @type {Any} */ (setup({}).session);
    edit(s, names.map((glyph) => ({ op: 'createGlyph', args: { glyph } })));
    const id = propose(s, [...(font ? [{ op: 'setFamilyName', args: { familyName: 'Q' } }] : []), ...anchors]), p = s.state.proposals.get(id);
    edit(s, names.map((glyph) => ({ op: 'setWidth', glyph, args: { width: 700 } })));
    let walks = 0;
    p.ranOn = new Proxy(p.ranOn, { get: (t, k) => { if (k === 'entries') walks += 1; if (k === 'flatMap' || k === Symbol.iterator) walks += 100; const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v; } });
    assert.equal(accept(s, id), 'landed');
    assert.equal(walks, 1, `with a font step: ${font}`);
  }
});

test('an edit goes through the glyphs of an open proposal once, however many it is on, and the next edit not at all', () => {
  const s = /** @type {Any} */ (setup({}).session), names = Array.from({ length: 40 }, (_, i) => `g${i}`);
  edit(s, names.map((glyph) => ({ op: 'createGlyph', args: { glyph } })));
  const p = s.state.proposals.get(propose(s, names.map((glyph) => ({ op: 'setWidth', glyph, args: { width: 700 } })))), before = p.before;
  let walks = 0;
  p.before = new Proxy(before, { ownKeys: (t) => { walks += 1; return Reflect.ownKeys(t); } });
  for (const name of ['top', 'bottom']) {
    edit(s, names.map((glyph) => ({ op: 'addAnchor', glyph, args: { name, x: 9, y: 9 } })));
    assert.equal(walks, 1, name);
  }
});

test('two glyphs that swap names in the edit each start from their own counters', () => {
  const font = /** @type {Any} */ (createSampleFont()), v = font.glyphs.v, at = (/** @type {string} */ id, /** @type {number} */ seq) => ({ ...v, id, name: id, layers: Object.fromEntries(BOTH.map((m) => [m, { ...v.layers[m], seq }])) });
  const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } }), seen = /** @type {Any} */ ({});
  const r = /** @type {Any} */ (runStepsOnFont(registry, { ...font, glyphs: { a1: at('a1', 8), b1: at('b1', 20) } }, 'm-light', [rename('a1', 'mid'), rename('b1', 'a1'), rename('mid', 'b1'), { ...ins(0.3), glyph: 'b1' }], { allMasters: true, floor: () => ({ 'm-light': 10, 'm-bold': 10 }), onLift: (gid, t, n) => { seen[`${gid} ${t}`] = n; } }));
  assert.deepEqual(seen, { 'a1 m-light': 10, 'a1 m-bold': 10 });
  assert.ok(r.font.glyphs.b1.layers['m-light'].paths[0].points.some((/** @type {Any} */ q) => q.id === 'n11'));
  assert.equal(r.font.glyphs.a1.layers['m-light'].seq, 20);
});

test('only layers that stood level before the step rise together, whichever comes first', () => {
  const font = /** @type {Any} */ (createSampleFont());
  for (const [a, b] of [BOTH, [...BOTH].reverse()]) {
    const v = { ...font.glyphs.v, id: 'gv', layers: { ...font.glyphs.v.layers, [b]: { ...font.glyphs.v.layers[b], seq: 9 } } }, seen = /** @type {Any} */ ({});
    runStepsOnFont(registry, { ...font, glyphs: { ...font.glyphs, v } }, 'm-light', [ins(0.3)], { allMasters: true, floor: () => ({ [a]: 9, [b]: 10 }), onLift: (_g, t, n) => { seen[t] = n; } });
    assert.deepEqual(seen, { [a]: 9, [b]: 10 });
  }
});

test('a restore and a new point in one edit settle, and the accept lands', async () => {
  const s = /** @type {Any} */ (setup({}).session), v = s.font.glyphs.v;
  const steps = [{ op: 'restoreGlyphs', args: { glyphs: { v } } }, ins(0.3)];
  const id = propose(s, steps);
  edit(s, [ins(0.7)]);
  propose(s, [move('n9')]);
  await runCommand(s, 'undo');
  assert.equal(accept(s, id), 'landed');
  assert.ok(ids(s, 'm-light').includes('n10') && !ids(s, 'm-light').includes('n9'));
});

test('the counters hold on an intermediate and a smart layer', async () => {
  const s = /** @type {Any} */ (setup({}).session);
  edit(s, [{ op: 'addIntermediate', args: { glyph: 'v', master: 'Light', location: { wght: 400 } } }]);
  const [iid] = Object.keys(s.font.glyphs.v.intermediates);
  const inter = () => s.font.glyphs.v.intermediates[iid].paths[0].points.map((/** @type {Any} */ q) => q.id);
  edit(s, [ins(0.3)]);
  propose(s, [move('n9')]);
  await runCommand(s, 'undo');
  edit(s, [ins(0.7)]);
  assert.ok(inter().includes('n10') && !inter().includes('n9'));
  const id = propose(s, [ins(0.2), move('n11')]);
  edit(s, [ins(0.5, 's5')]);
  refused(s, id);
  const x = /** @type {Any} */ (setup({}).session);
  edit(x, [{ op: 'addGlyphAxis', args: { glyph: 'v', name: 'Height', min: 0, max: 100 } }, { op: 'addSmartLayer', args: { glyph: 'v', location: { Height: 0 } } }]);
  const smart = () => Object.values(x.font.glyphs.v.smartLayers).flat().map((/** @type {Any} */ l) => l.paths[0].points.map((/** @type {Any} */ q) => q.id));
  edit(x, [ins(0.3)]);
  propose(x, [move('n9')]);
  await runCommand(x, 'undo');
  edit(x, [ins(0.7)]);
  assert.ok(smart().length && smart().every((l) => l.includes('n10') && !l.includes('n9')));
});

test('an old point lands where its path was opened at it since', () => {
  for (const at of ['n3', 'n4', 'n2']) {
    const s = /** @type {Any} */ (setup({}).session), id = propose(s, [move('n3')]);
    edit(s, [{ op: 'openPathAtNode', glyph: 'v', args: { id: at } }]);
    const was = points(s)['m-light/n3'];
    assert.equal(accept(s, id), 'landed', at);
    assert.notEqual(points(s)['m-light/n3'], was, at);
  }
});

test('only the numbers a layer counter gives are read as ids', () => {
  assert.deepEqual(numbersIn({ ids: ['n9', 'v/Bold/p2/n14'], order: ['c3'], map: { n7: 'n8' }, at: { a: 'nx3x12' } }), [9, 14, 3, 7, 8, 3, 12]);
  assert.deepEqual(numbersIn({ type: 'g2', treatment: 't2', name: 'n', text: 'n9 and n10' }), []);
  assert.deepEqual(numbersIn(undefined), []);
});

// ---- replays

/** @param {string} text @param {{ replay?: boolean, font?: Any }} [opts] replay false: the reader drops the option */
async function played(text, { replay = true, font = createSampleFont() } = {}) {
  const s = /** @type {Any} */ (createSession({ font, glyph: 'n' }));
  const r = await replayScript(text, { registry, run: (line, opts) => runCommand(s, line, { record: false, ...(replay ? opts : {}) }) });
  return { s, failures: r.failures };
}
/** The script without its "# seq" lines. @param {string} text */
const bare = (text) => text.split('\n').filter((l) => !l.startsWith('# seq ')).join('\n');

test('a session in which a counter was held up replays to the same font, and not without its "# seq" line', async () => {
  const font = createSampleFont(), t = setup({ font });
  for (const line of [`edit ${JSON.stringify([ins(0.3)])} -- A`, `propose ${JSON.stringify([move('n9')])} -- B`, 'undo', `edit ${JSON.stringify([ins(0.7)])} -- C`, 'reject $p2']) await t.run(line);
  assert.deepEqual(has(t.session, 'n10'), [true, true]);
  const f = await t.session.scriptFile();
  for (const text of [f.text, f.committed]) {
    assert.equal(readScriptHeader(text)?.format, NEWEST_FORMAT);
    assert.match(text, /^# seq \{"v":\{"m-light":9,"m-bold":9\}\}$/m);
    const { s, failures } = await played(text, { font });
    assert.deepEqual([failures, points(s)], [[], points(t.session)]);
    assert.deepEqual(has((await played(bare(text), { font })).s, 'n9'), [true, true], 'the control');
  }
});

test('a number held for a checkpoint is in the script, so it replays without the project', async () => {
  const font = createSampleFont(), t = setup({ font });
  await t.run('save');
  await t.run(`edit ${JSON.stringify([ins(0.3)])} -- A`);
  await t.run('checkpoint c1');
  await t.run('undo');
  await t.run(`edit ${JSON.stringify([ins(0.7)])} -- B`);
  const { text } = await t.session.scriptFile();
  assert.match(text, /^# seq \{"v":\{"m-light":9,"m-bold":9\}\}$/m);
  const { s } = await played(text, { font });
  assert.deepEqual(has(s, 'n10'), [true, true]);
  assert.deepEqual(points(s), points(t.session));
  assert.deepEqual(has((await played(bare(text), { font })).s, 'n9'), [true, true], 'the control');
});

test('a restore writes no "# seq" line, so a script with one replays past it', async () => {
  const font = createSampleFont(), t = /** @type {Any} */ (setup({ font }));
  for (const line of ['save', 'checkpoint c0', `edit ${JSON.stringify([ins(0.3)])} -- A`, 'checkpoint c1', 'edit deleteGlyph glyph=v -- D', 'restore c0', 'restore c1', 'edit setWidth width=701 --glyph n -- W']) await t.run(line);
  const f = await t.session.scriptFile();
  for (const text of [f.text, f.committed]) {
    assert.doesNotMatch(text, /# seq/);
    assert.equal(readScriptHeader(text)?.format, SCRIPT_FORMAT);
    const { s, failures } = await played(text, { font });
    assert.deepEqual([failures, s.font.glyphs.n.layers['m-light'].width], [[], 701]);
  }
});

test('a restore that waits holds the numbers it would bring back, of a checkpoint from an earlier session too', async () => {
  for (const other of [false, true]) {
    let t = /** @type {Any} */ (setup({}));
    await t.run('save');
    edit(t.session, [ins(0.3)]);
    await t.run('checkpoint c1');
    await t.run('undo');
    t = await reopened(t);
    const s = t.session;
    const first = other ? propose(s, [move('n3')]) : null, makes = propose(s, [ins(0.4, 's5'), move('n9')]);
    s.state.keptNumbers.clear();
    await t.files.restore({ checkpoint: 'c1', caller: 'mcp' });
    const held = [...s.state.proposals.values()].at(-1).id;
    s.state.keptNumbers.clear(); // the restore's own checkpoint holds what the font had, which is less
    assert.throws(() => s.tools.commit(makes), new RegExp(`\\${held} holds the numbers it would give them`));
    for (const p of [first, makes]) if (p) await runCommand(s, `reject ${p}`);
    edit(s, [ins(0.7)]);
    assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]]);
    const id = propose(s, [move('n10')]);
    await t.run('undo');
    s.tools.commit(held, { byPerson: true });
    const was = points(s);
    assert.ok('m-light/n9' in was, 'the restored point');
    assert.notEqual(accept(s, id), 'landed');
    assert.deepEqual(points(s), was);
  }
});

test('the higher of what a proposal and a checkpoint hold counts, and a refusal names the checkpoint', async () => {
  const t = /** @type {Any} */ (setup({})), s = t.session;
  await t.run('save');
  edit(s, [ins(0.3)]);
  propose(s, [move('n9')]);
  await t.run('undo');
  await t.run('checkpoint low');
  edit(s, [ins(0.7)]);
  assert.deepEqual([has(s, 'n9'), has(s, 'n10')], [[false, false], [true, true]]);
  const u = /** @type {Any} */ (setup({})), x = u.session;
  await u.run('save');
  const id = propose(x, [ins(0.3), move('n9')]);
  edit(x, [ins(0.7)]);
  await u.run('checkpoint c1');
  await u.run('undo');
  refused(x, id);
  assert.throws(() => x.tools.commit(id), /a checkpoint holds the numbers it would give them/);
});

test('an accept refused for its ids is refused on replay, and the committed copy leaves its line out with it', async () => {
  const font = createSampleFont(), t = setup({ font });
  await t.run(`propose ${JSON.stringify([ins(0.3), move('n9')])} -- A`);
  await t.run(`edit ${JSON.stringify([ins(0.7)])} -- B`);
  await assert.rejects(async () => t.run('accept $p1'), /still open/);
  const f = await t.session.scriptFile();
  assert.match(f.text, /^# seq .*\n# failed \(person\): accept \$p1$/m);
  assert.equal(readScriptHeader(f.text)?.format, NEWEST_FORMAT);
  const { s, failures } = await played(f.text, { font });
  assert.deepEqual([failures, points(s)], [[], points(t.session)]);
  assert.match((await played(bare(f.text), { font })).failures.join(), /ran on replay/, 'the control');
  assert.doesNotMatch(f.committed, /# seq/);
  assert.equal(readScriptHeader(f.committed)?.format, SCRIPT_FORMAT, 'each copy names the format its own lines need');
});

test('an act that fails after a counter was held up fails on replay too', async () => {
  const font = createSampleFont(), t = setup({ font });
  await t.run(`edit ${JSON.stringify([ins(0.3)])} -- A`);
  await t.run(`propose ${JSON.stringify([move('n9')])} -- B`);
  await t.run('undo');
  await assert.rejects(async () => t.run(`propose ${JSON.stringify([ins(0.7), move('n9')])} -- C`), /n9/);
  await t.run('propose setWidth width=640 -- D');
  await t.run('accept $p3');
  const f = await t.session.scriptFile();
  assert.match(f.text, /^# seq .*\n# failed \(person\): propose/m);
  const { s, failures } = await played(f.text, { font });
  assert.deepEqual([failures, points(s), s.font.glyphs.v.layers['m-light'].width], [[], points(t.session), t.session.font.glyphs.v.layers['m-light'].width]);
  assert.match((await played(bare(f.text), { font })).failures.join(), /ran on replay/, 'the control');
});

const OLD = [`propose ${JSON.stringify([ins(0.3), move('n9')])} -- A`, `edit ${JSON.stringify([ins(0.7)])} -- B`, 'accept $p1'];

test('a script saved before the check gives the font it gave; its lines with no header, or typed, are refused', async () => {
  const old = await played(['# stemma-script 3', ...OLD].join('\n'));
  assert.deepEqual([old.failures, has(old.s, 'n10')], [[], [true, true]]);
  assert.match((await played(OLD.join('\n'))).failures.join(), /still open/);
  assert.match((await played(['# stemma-script 3', ...OLD].join('\n'), { replay: false })).failures.join(), /still open/);
  // A header and a "# seq" line typed, or sent by a tool, turn nothing on.
  const t = setup({});
  for (const line of ['# stemma-script 5', ...OLD.slice(0, 2), '# seq {"v":{"m-light":8,"m-bold":8}}']) await t.run(line);
  await assert.rejects(async () => t.run('accept $p1'), /still open/);
  await t.run('# seq {"v":{"m-light":30,"m-bold":30}}');
  await t.run(`edit ${JSON.stringify([ins(0.2, 's6')])} -- C`);
  assert.deepEqual(has(t.session, 'n31'), [false, false]);
  await t.run('# seq any words');
  assert.doesNotMatch((await t.session.scriptFile()).text, /# seq \{"v":\{"m-light":30/);
});

test('a "# seq" line reaches its act through every way a line hands its caller on', async () => {
  const one = JSON.stringify([ins(0.3)]), LINE = '# seq {"v":{"m-light":21,"m-bold":21}}';
  for (const [name, act, marks = []] of /** @type {[string, string, string[]?][]} */ ([
    ['an edit', `edit ${one} -- x`],
    ['the first part of a sequence', `edit ${one} -- x ; status`],
    ['command LINE', `command edit ${one} -- x`],
    ['command LINE in a sequence', `command edit ${one} -- x ; status`],
    ['a pipeline stage', `edit ${one} | check -- x`],
    ['after a mark', `edit ${one} -- x`, ['# by agent']],
    ['a baked treatment', "apply roundCorner 'v / all >> corner[sharp]' --radius 5 --bake -- x"],
  ])) {
    const { s, failures } = await played(['# stemma-script 5', LINE, ...marks, act].join('\n'));
    assert.deepEqual(failures, [], name);
    const made = Object.keys(points(s)).filter((k) => !(k in points(setup({}).session))).map((k) => Number(/\d+$/.exec(k)?.[0]));
    assert.ok(made.length && Math.min(...made) >= 21, `${name}: ${made}`);
  }
});

test('another comment between a "# seq" line and an act ends it, and the committed copy keeps the line whole', async () => {
  const { s, failures } = await played(['# stemma-script 5', '# seq {"v":{"m-light":21,"m-bold":21}}', '# save (a project file step, not replayed)', `edit ${JSON.stringify([ins(0.3)])} -- x`].join('\n'));
  assert.deepEqual([failures, has(s, 'n9')], [[], [true, true]]);
  const line = '# seq {"/a/b/c":{"m-light":9}}';
  assert.equal(committedLine({ line, by: 'person' }), line);
});

test('a "# seq" line that cannot be read, or names a layer the font does not have, stops the replay', async () => {
  for (const [line, why] of [['# seq {"v":', /cannot be read/], ['# seq {"v":{"m-light":-1}}', /cannot be read/], ['# seq {"v":{"m-x":9}}', /v has no layer m-x/], ['# seq {"zz":{"m-light":9}}', /there is no glyph zz/]]) {
    assert.match((await played(['# stemma-script 5', line, 'status'].join('\n'))).failures.join(), /** @type {RegExp} */ (why));
  }
});

test('a replayed line and a typed one that overlap each go by their own rule', async () => {
  const s = /** @type {Any} */ (createSession({ font: createSampleFont(), glyph: 'n' }));
  for (const line of OLD.slice(0, 2)) await runCommand(s, line);
  const second = s.tools.edit([ins(0.4), move('n10')], { why: 'Second', propose: true }).proposal;
  edit(s, [ins(0.8, 's6')]);
  const [old, live] = await Promise.allSettled([runCommand(s, 'accept $p1', { replay: true }), runCommand(s, `accept ${second}`)]);
  assert.equal(old.status, 'fulfilled');
  assert.equal(live.status, 'rejected');
  assert.equal(s.whoNow().replay, false);
});

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;

test('the shell replays a script with its header, from a file or piped in, and runs lines without one live', async () => {
  const dir = await tempDir('stemma-ids-');
  await saveProject(createNodeFS(dir), createSampleFont());
  const folder = join(dir, 'StemmaTest.stemma'), file = join(dir, 'x.stemma-script');
  const run = (/** @type {string[]} */ args, input = '') => spawnSync(process.execPath, [BIN, folder, '--json', ...args], { encoding: 'utf8', input });
  const ways = async (/** @type {string[]} */ lines) => {
    await writeFile(file, lines.join('\n') + '\n');
    return [run(['--script', file]), run([], lines.join('\n') + '\n')].map((r) => r.status);
  };
  assert.deepEqual(await ways(['# stemma-script 3', ...OLD]), [0, 0], 'an old script runs as it ran');
  assert.deepEqual(await ways(OLD), [1, 1]);
  assert.equal(run(OLD.flatMap((l) => ['-e', l])).status, 1);
  // Started at 21 by its "# seq" line, the new point is n22, which the next line needs; a comment gives n9.
  const lifted = ['# seq {"v":{"m-light":21,"m-bold":21}}', `edit ${JSON.stringify([ins(0.3)])} -- x`, `edit ${JSON.stringify([move('n22')])} -- y`];
  assert.deepEqual(await ways(['# stemma-script 5', ...lifted]), [0, 0]);
  assert.deepEqual(await ways(lifted), [1, 1]);
});
