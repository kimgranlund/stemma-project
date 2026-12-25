import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { takenBack } from '../src/agent/takenBack.js';
import { settingsOf } from '../src/core/model.js';
import { createSession } from '../src/agent/session.js';
import { runCommand, parseArgs } from '../src/agent/cli.js';
import { setup } from './support/files.js';
import { registry } from '../src/kernel/index.js';
import { createModelTools } from '../src/tools/modelTools.js';

const fresh = () => createSession({ font: createSampleFont(), glyph: 'n' });

test('edit with propose returns a proposal and changes nothing until commit', () => {
  const s = fresh();
  const before = s.font.glyphs.n;
  const p = s.tools.edit([{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }], { why: 'Add a point in the middle of the shoulder', propose: true });
  assert.equal(s.font.glyphs.n, before);
  const c = s.tools.commit(p.proposal);
  assert.deepEqual(c.accepted, ['n']);
  assert.equal(s.font.glyphs.n.layers['m-bold'].paths[0].points.length, 23);
  assert.deepEqual(s.tools.history().undo, ['Add a point in the middle of the shoulder']);
  s.tools.history('undo');
  assert.equal(s.font.glyphs.n, before);
});

test('a proposal across glyphs is one undo step; partial accept works', () => {
  const s = fresh();
  const p = s.tools.edit([
    { op: 'nudgeNodes', args: { ids: ['n/Light/p1/n2'], dx: 5, dy: 0 } },
    { op: 'nudgeNodes', args: { ids: ['v/Light/p1/n2'], dx: 5, dy: 0 } },
  ], { why: 'Nudge both', propose: true });
  assert.deepEqual(p.glyphs, ['n', 'v']);
  const c = s.tools.commit(p.proposal, { exceptGlyphs: ['v'] });
  assert.deepEqual(c.accepted, ['n']);
  assert.equal(s.font.glyphs.v.layers['m-light'].paths[0].points[0].x, 228);
});

test('accepting a proposal leaves a later reorder alone, unless it orders glyphs itself', () => {
  const order = (/** @type {any} */ s) => Object.keys(s.font.glyphs);
  const sort = (/** @type {any} */ s, /** @type {string[]} */ names) => s.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: {}, order: names } }], { why: 'Sort' });
  const width = { op: 'setWidth', glyph: 'n', args: { width: 640 } };
  let s = fresh();
  const p = s.tools.edit([width], { propose: true }).proposal;
  sort(s, ['v', 'o', 'n']);
  assert.deepEqual(order(s), ['v', 'o', 'n'], 'a change of order alone lands');
  s.tools.commit(p);
  assert.equal(s.font.glyphs.n.layers['m-light'].width, 640);
  assert.deepEqual(order(s), ['v', 'o', 'n']);
  s.tools.history('undo');
  s.tools.history('undo');
  assert.deepEqual(order(s), ['n', 'o', 'v']);
  s.tools.history('redo');
  assert.deepEqual([order(s), s.tools.history().undo], [['v', 'o', 'n'], ['Sort']]);
  // A proposal to sort, or to add a glyph, is worked out again on the font as it is now.
  s = fresh();
  const made = s.tools.edit([{ op: 'createGlyph', args: { glyph: 'k' } }], { propose: true }).proposal;
  sort(s, ['v', 'o', 'n']);
  s.tools.commit(made);
  assert.deepEqual(order(s), ['v', 'o', 'n', 'k']);
  // An order that is the one already there is no step.
  s = fresh();
  sort(s, ['n', 'o', 'v']);
  assert.deepEqual(s.tools.history().undo, []);
});

test('a rename or a delete left out of an accept leaves its glyph where it is; half a rename is refused', () => {
  const name = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
  const drop = (/** @type {string} */ glyph) => ({ op: 'deleteGlyph', args: { glyph } });
  const width = (/** @type {string} */ glyph) => ({ op: 'setWidth', glyph, args: { width: 640 } });
  /** The order after part of a proposal is accepted, the glyphs by the letter they were, and the undo steps. */
  const accept = (/** @type {any[]} */ steps, /** @type {any} */ part) => {
    const s = fresh(), was = new Map(Object.entries(s.font.glyphs).map(([n, g]) => [g.id, n]));
    const p = s.tools.edit(steps, { propose: true }).proposal;
    try { s.tools.commit(p, part); } catch (err) {
      assert.deepEqual([err.code, s.state.proposals.has(p), Object.keys(s.font.glyphs), s.state.undoStack.length], ['atomic-group', true, ['n', 'o', 'v'], 0]);
      return err.message;
    }
    return [Object.entries(s.font.glyphs).map(([n, g]) => `${n}=${was.get(g.id)}`).join(' '), s.state.undoStack.length];
  };
  const swap = [name('n', 'tmp'), name('o', 'n'), name('tmp', 'o'), width('v')], chain = [name('n', 'en'), name('o', 'n'), width('v')];
  const same = 'n=n o=o v=v';
  for (const [steps, part, want] of /** @type {[any[], any, any][]} */ ([
    [[name('n', 'en'), width('o')], { glyphs: ['o'] }, [same, 1]],
    [[name('n', 'en'), width('o')], undefined, ['en=n o=o v=v', 1]],
    [[drop('o'), width('n')], { glyphs: ['n'] }, [same, 1]],
    [[drop('n'), width('v')], { glyphs: ['v'] }, [same, 1]],
    [[drop('o'), name('n', 'en')], { exceptGlyphs: ['o'] }, ['en=n o=o v=v', 1]],
    [[drop('n'), drop('o'), width('v')], { glyphs: ['v'] }, [same, 1]],
    [[drop('v'), name('n', 'en')], { exceptGlyphs: ['v'] }, ['en=n o=o v=v', 1]],
    [swap, { glyphs: ['v'] }, [same, 1]],
    [swap, { glyphs: ['n', 'o'] }, ['o=n n=o v=v', 1]],
    [chain, { glyphs: ['v'] }, [same, 1]],
  ])) assert.deepEqual(accept(steps, part), want, JSON.stringify([steps, part]));
  // A sort in the same proposal still sorts, the glyph whose rename is left out included.
  const sort = { op: 'restoreGlyphs', args: { glyphs: {}, order: ['v', 'o', 'n'] } };
  assert.deepEqual(accept([sort, name('n', 'en'), width('o')], { glyphs: ['o'] }), ['v=v o=o n=n', 1]);
  // Leaving out every glyph is refused; a sort alone shows none, so it lands whole.
  for (const [steps, part] of /** @type {[any[], any][]} */ ([[[drop('n')], ['n']], [swap.slice(0, 3), ['n', 'o']], [[sort, name('n', 'en')], ['n', 'en']]])) assert.match(accept(steps, { exceptGlyphs: part }), /was not accepted, because this selection leaves out every glyph it shows: pick at least one/);
  assert.deepEqual(accept([sort], { exceptGlyphs: ['n'] }), ['v=v o=o n=n', 1]);
  assert.match(accept([name('n', 'en'), width('o')], { glyphs: ['en'] }), /renames n to en: accept both names or leave both out/);
  assert.match(accept([name('n', 'en'), width('o')], { exceptGlyphs: ['en'] }), /renames n to en/);
  assert.match(accept(swap, { glyphs: ['n'] }), /renames n to o and o to n/);
});

test('a rename or a delete that changes kerning cannot be left out of an accept, and a proposal that no longer fits leaves no step', () => {
  const s = fresh();
  s.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -20 } }], { why: 'Kern' });
  const font = s.font;
  for (const step of [{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }, { op: 'deleteGlyph', args: { glyph: 'n' } }]) {
    const p = s.tools.edit([step, { op: 'setWidth', glyph: 'v', args: { width: 640 } }], { propose: true }).proposal;
    assert.throws(() => s.tools.commit(p, { glyphs: ['v'] }), /also changes the kerning of n(, en)?, which you left out/);
    assert.equal(s.font, font);
    s.tools.commit(p, { reject: true });
  }
  // The name goes to another glyph, or the kerning names a glyph the proposal makes.
  const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } }), wide = (/** @type {string} */ glyph) => ({ op: 'setWidth', glyph, args: { width: 640 } });
  const make = (/** @type {string} */ glyph) => ({ op: 'createGlyph', args: { glyph } }), kern = (/** @type {string} */ second) => ({ op: 'setKerningPair', args: { first: 'o', second, value: -9 } });
  for (const [steps, name] of /** @type {[any[], string][]} */ ([
    [[{ op: 'deleteGlyph', args: { glyph: 'o' } }, rename('v', 'o'), wide('n')], 'v|o'], [[{ op: 'deleteGlyph', args: { glyph: 'o' } }, make('o'), wide('n')], 'o'],
    [[rename('v', 'vee'), kern('vee'), wide('n')], 'vee'], [[make('k'), kern('k'), wide('n')], 'k'],
    [[{ op: 'setKerningGroup', args: { side: 'left', group: 'k', glyphs: ['v'] } }, rename('v', 'vee'), wide('n')], 'v'],
  ])) {
    const p = s.tools.edit(steps, { propose: true }).proposal;
    assert.throws(() => s.tools.commit(p, { glyphs: ['n'] }), new RegExp(`changes the kerning of (${name})`), JSON.stringify(steps));
    s.tools.commit(p, { reject: true });
  }
  assert.equal(s.font, font);
  // Two glyphs made, one left out: the other does not take its place.
  const two = fresh();
  two.tools.commit(two.tools.edit([make('k'), make('m'), { op: 'restoreGlyphs', args: { glyphs: {}, order: ['k', 'n', 'o', 'v', 'm'] } }], { propose: true }).proposal, { glyphs: ['m'] });
  assert.deepEqual(Object.keys(two.font.glyphs), ['n', 'o', 'v', 'm']);
  // v has no kerning, so its rename may be left out.
  const both = s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }, { op: 'renameGlyph', args: { glyph: 'v', to: 'vee' } }], { propose: true }).proposal;
  s.tools.commit(both, { glyphs: ['n', 'en'] });
  assert.deepEqual(Object.keys(s.font.glyphs), ['en', 'o', 'v']);
  assert.equal(s.tools.kerning(['en', 'o'], { master: 'Light' }).perMaster.Light.value, -20);
  const t = fresh();
  const gone = t.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: {}, order: ['v', 'o', 'n'] } }, { op: 'deleteGlyph', args: { glyph: 'v' } }], { propose: true }).proposal;
  t.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'v' } }], { why: 'Drop' });
  assert.deepEqual(t.tools.commit(gone).accepted, []);
  assert.deepEqual([Object.keys(t.font.glyphs), t.tools.history().undo], [['n', 'o'], ['Drop']]);
  const sorted = t.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: {}, order: ['o', 'n'] } }], { propose: true }).proposal;
  assert.deepEqual(t.tools.commit(sorted).changed, ['glyph order'], 'an accept that only sorts says so');
});

test('an accept follows a rename into a held sort, leaves no empty step, keeps a left-out plain edit of a kerned glyph, and caps its refusals (#731)', () => {
  // A sort held while n is renamed puts en where n was sorted to, not last.
  const s = fresh();
  const sort = s.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: {}, order: ['n', 'v', 'o'] } }], { propose: true }).proposal;
  s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }], { why: 'Name' });
  s.tools.commit(sort);
  assert.deepEqual(Object.keys(s.font.glyphs), ['en', 'v', 'o']);
  // Kerning set to the value it has copies the masters and changes nothing: no undo step.
  const k = fresh();
  k.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -20 } }], { why: 'Kern' });
  const steps = k.state.undoStack.length, font = k.font;
  const same = k.tools.commit(k.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -20 } }], { propose: true }).proposal);
  assert.deepEqual([same.accepted, same.changed, same.kerningChanged, k.state.undoStack.length, k.font], [[], [], false, steps, font]);
  // A plain edit of a kerned glyph may be left out: it gives its name to no other glyph, and the kerning lands whole.
  const plain = k.tools.edit([{ op: 'setWidth', glyph: 'n', args: { width: 640 } }, { op: 'setKerningPair', args: { first: 'n', second: 'o', value: -30 } }, { op: 'setWidth', glyph: 'v', args: { width: 650 } }], { propose: true }).proposal;
  const widthOf = (/** @type {string} */ g) => k.font.glyphs[g].layers['m-light'].width, nWas = widthOf('n');
  assert.deepEqual(k.tools.commit(plain, { glyphs: ['v'] }).accepted, ['v']);
  assert.deepEqual([widthOf('n'), widthOf('v'), k.tools.kerning(['n', 'o'], { master: 'Light' }).perMaster.Light.value], [nWas, 650, -30]);
  // 120 glyphs, each kerned with o: a refusal names 110 of them and counts the rest.
  const big = fresh();
  const n = big.font.glyphs.n, names = Array.from({ length: 120 }, (_, i) => `g${i}`);
  big.state.font = { ...big.font, glyphs: { ...big.font.glyphs, ...Object.fromEntries(names.map((g, i) => [g, { ...n, id: `gid${i}`, name: g, unicodes: [] }])) } };
  big.tools.edit(names.map((g) => ({ op: 'setKerningPair', args: { first: g, second: 'o', value: -5 } })), { why: 'Kern' });
  const gone = big.tools.edit([...names.map((glyph) => ({ op: 'deleteGlyph', args: { glyph } })), { op: 'setKerningPair', args: { first: 'v', second: 'o', value: -7 } }, { op: 'setWidth', glyph: 'v', args: { width: 650 } }], { propose: true }).proposal;
  assert.throws(() => big.tools.commit(gone, { glyphs: ['v'] }), (/** @type {any} */ e) => /changes the kerning of g0, g1, .*, g109 and 10 more, which you left out/.test(e.message) && !e.message.includes('g110'));
  big.tools.commit(gone, { reject: true });
  const moved = big.tools.edit(names.map((glyph) => ({ op: 'renameGlyph', args: { glyph, to: `h${glyph}` } })), { propose: true }).proposal;
  assert.throws(() => big.tools.commit(moved, { glyphs: names }), (/** @type {any} */ e) => /renames g0 to hg0, .*, g109 to hg109 and 10 more: accept both names/.test(e.message) && !e.message.includes('g110 to'));
  // Under the cap the renames are joined as before.
  assert.throws(() => big.tools.commit(moved, { glyphs: names.slice(0, 2) }), /renames g0 to hg0 and g1 to hg1: accept both names/);
});

test('a proposal rebases by stable id when the glyph changed meanwhile', () => {
  const s = fresh();
  const p = s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 0, dy: 10 } }], { propose: true });
  s.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n3'], dx: 7, dy: 0 } }], 'Nudge');
  const c = s.tools.commit(p.proposal);
  assert.deepEqual(c.accepted, ['n']);
  const pts = s.font.glyphs.n.layers['m-light'].paths[0].points;
  assert.equal(pts.find((x) => x.id === 'n2').y, 10);
  assert.equal(pts.find((x) => x.id === 'n3').x, 127);
});

test('canvas gestures and agent edits log the same step shape', () => {
  const s = fresh();
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n4'], dx: 1, dy: 0 } }], 'Move');
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n4'], dx: 1, dy: 0 } }]);
  const [g, a] = s.state.log;
  assert.deepEqual(g.steps, a.steps);
});

test('the CLI spells every tool', async () => {
  const s = fresh();
  const f = await runCommand(s, 'find all / all >> corner[concave][turnAngle>=80]');
  assert.equal(f.count, 4);
  const i = await runCommand(s, `inspect ${f.handle}`);
  assert.equal(i.items[0].side, 'concave');
  const e = await runCommand(s, 'edit insertNode segment=s7 at.arc=0.5 -- Middle of the shoulder');
  assert.equal(e.why, 'Middle of the shoulder');
  assert.equal(e.applied, true);
  assert.deepEqual(e.glyphs, ['n']);
  assert.equal((await runCommand(s, 'undo')).undo, 'Middle of the shoulder');
  const sel = await runCommand(s, 'select corner[convex]');
  assert.equal(sel.selected, 6);
  assert.ok((await runCommand(s, 'edit nudge dx=1 dy=0 --propose')).proposal);
  assert.ok((await runCommand(s, 'reject')).rejected);
  assert.ok((await runCommand(s, 'propose nudge dx=1 dy=0')).proposal);
  assert.ok((await runCommand(s, 'accept')).accepted);
  assert.equal((await runCommand(s, 'masters all')).allMasters, true);
  assert.equal((await runCommand(s, 'define light trap')).id, 'inkTrap');
  assert.equal((await runCommand(s, 'help moveHandle')).name, 'moveHandle');
  assert.equal((await runCommand(s, 'apply inkTrap $c1')).treatment, 'inkTrap');
  await assert.rejects(runCommand(s, 'apply offset $c1'), /is not built yet/);
  assert.match((await runCommand(s, 'render')).svg, /^<svg/);
});

test('parseArgs builds nested and list arguments from key=value', () => {
  assert.deepEqual(parseArgs('insertNode', ['segment=s7', 'at.arc=0.5']), { segment: 's7', at: { arc: 0.5 } });
  assert.deepEqual(parseArgs('setNodeType', ['ids=n2,n3', 'type=smooth']), { ids: ['n2', 'n3'], type: 'smooth' });
});

test('an agent edit applies directly as one undo step', () => {
  const s = fresh();
  const before = s.font.glyphs.n;
  const r = s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 3, dy: 0 } }], { why: 'Nudge the corner' });
  assert.equal(r.applied, true);
  assert.notEqual(s.font.glyphs.n, before);
  assert.equal(s.state.proposals.size, 0);
  assert.deepEqual(s.tools.history().undo, ['Nudge the corner']);
  s.tools.history('undo');
  assert.equal(s.font.glyphs.n, before);
});

test('the agent\'s edit over more glyphs than the review threshold becomes a proposal; the person\'s applies', () => {
  const font = createSampleFont();
  font.settings.agent.reviewThreshold = { glyphs: 2 };
  const s = createSession({ font, glyph: 'n' });
  const steps = ['n', 'o', 'v'].map((g) => ({ op: 'nudgeNodes', args: { ids: [`${g}/Light/p1/n2`], dx: 1, dy: 0 } }));
  const r = s.asAgent(() => s.tools.edit(steps, { why: 'Nudge three glyphs' }));
  assert.ok(r.proposal);
  assert.match(r.reason, /3 glyphs, more than 2/);
  assert.equal(s.tools.history().undo.length, 0);
  assert.deepEqual(s.tools.commit(r.proposal).accepted, ['n', 'o', 'v']);
  // The person's row in the caller policy is direct at any size (src/core/policy.js).
  const d = s.tools.edit(steps, { why: 'Nudge three glyphs again' });
  assert.equal(d.applied, true);
  assert.equal(d.proposal, undefined);
  assert.equal(s.tools.history().undo.at(-1), 'Nudge three glyphs again');
});

test('committed coordinates are rounded when rounding is on, and kept when off', () => {
  const s = fresh();
  s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 0.4, dy: 2.6 } }]);
  const p = s.font.glyphs.n.layers['m-light'].paths[0].points.find((x) => x.id === 'n2');
  assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y));
  assert.equal(p.y, 3);
  const font = createSampleFont();
  font.settings.font.rounding.enabled = false;
  const t = createSession({ font, glyph: 'n' });
  t.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 0, dy: 2.6 } }]);
  assert.equal(t.font.glyphs.n.layers['m-light'].paths[0].points.find((x) => x.id === 'n2').y, 2.6);
});

test('rounding leaves layers the edit did not touch alone', () => {
  const s = fresh();
  const bold = s.font.glyphs.n.layers['m-bold'];
  s.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 1, dy: 0 } }], 'Nudge');
  assert.equal(s.font.glyphs.n.layers['m-bold'], bold);
});

test('the opt-in all-masters mode moves a node in every master', () => {
  const s = fresh();
  const x0 = (mid) => s.font.glyphs.n.layers[mid].paths[0].points.find((p) => p.id === 'n2').x;
  const light = x0('m-light'), bold = x0('m-bold');
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], 'Move');
  assert.equal(x0('m-light'), light + 5);
  assert.equal(x0('m-bold'), bold);
  s.canvas.setAllMasters(true);
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], 'Move');
  assert.equal(x0('m-light'), light + 10);
  assert.equal(x0('m-bold'), bold + 5);
  assert.equal(s.tools.history().undo.at(-1), 'Move (all masters)');
});

test('operations listed in alwaysPropose become proposals at any size', () => {
  const font = createSampleFont();
  font.settings.agent.alwaysPropose = ['deleteNodes'];
  const s = createSession({ font, glyph: 'o' });
  const r = s.asAgent(() => s.tools.edit([{ op: 'deleteNodes', args: { ids: ['n5'] } }]));
  assert.ok(r.proposal);
  assert.match(r.reason, /deleteNodes always asks for review/);
  // The person's typed line runs it directly.
  assert.equal(s.tools.edit([{ op: 'deleteNodes', args: { ids: ['n5'] } }]).applied, true);
});

test('rounding snaps to the font grid', () => {
  const font = createSampleFont();
  font.settings.font.rounding.grid = 10;
  const s = createSession({ font, glyph: 'n' });
  s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }]);
  assert.equal(s.font.glyphs.n.layers['m-light'].paths[0].points.find((p) => p.id === 'n2').x, 80);
});

// ---- rounding moves only what the edit moved (an imported glyph keeps its off-grid points)

/** The sample font with every point of n shifted off the grid by .37 in both axes, and a fractional width. */
function offGridFont() {
  const font = createSampleFont();
  for (const layer of Object.values(font.glyphs.n.layers)) {
    for (const p of layer.paths[0].points) { p.x += 0.37; p.y += 0.37; }
    layer.width = 560.5;
  }
  return font;
}
const ptOf = (s, id, mid = 'm-light', g = 'n') => s.font.glyphs[g].layers[mid].paths[0].points.find((p) => p.id === id);

test('rounding on commit leaves off-grid points the edit did not move', () => {
  const s = createSession({ font: offGridFont(), glyph: 'n' });
  s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n3'], dx: 2.6, dy: 0 } }]);
  assert.deepEqual([ptOf(s, 'n3').x, ptOf(s, 'n3').y], [123, 0], 'the nudged node moved by a fraction, so it snaps');
  assert.deepEqual([ptOf(s, 'n2').x, ptOf(s, 'n2').y], [80.37, 0.37], 'an untouched node keeps its offset');
  assert.equal(ptOf(s, 'h5').x, 150.37);
  assert.equal(s.font.glyphs.n.layers['m-light'].width, 560.5, 'the width the edit did not change is kept');
});

test('a move by whole units keeps an off-grid point off the grid', () => {
  const s = createSession({ font: offGridFont(), glyph: 'n' });
  s.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n3'], dx: 1, dy: 0 } }], 'Nudge');
  assert.equal(ptOf(s, 'n3').x, 121.37);
  assert.equal(ptOf(s, 'n2').x, 80.37);
});

test('a new node is rounded, and its neighbours stay', () => {
  const s = createSession({ font: offGridFont(), glyph: 'n' });
  const ids = new Set(s.font.glyphs.n.layers['m-light'].paths[0].points.map((p) => p.id));
  s.tools.edit([{ op: 'insertNode', args: { segment: 's7', at: { arc: 0.5 } } }]);
  const pts = s.font.glyphs.n.layers['m-light'].paths[0].points;
  const added = pts.filter((p) => !ids.has(p.id));
  assert.ok(added.length > 0);
  for (const p of added) assert.ok(Number.isInteger(p.x) && Number.isInteger(p.y), `${p.id} at ${p.x},${p.y}`);
  assert.equal(ptOf(s, 'n2').x, 80.37);
});

test('setting the left sidebearing shifts an off-grid outline without reshaping it', () => {
  const s = createSession({ font: offGridFont(), glyph: 'n' });
  s.tools.edit([{ op: 'setSidebearings', args: { left: 60 } }]);
  const xs = s.font.glyphs.n.layers['m-light'].paths[0].points.map((p) => p.x);
  for (const x of xs) assert.ok(Math.abs((x % 1) - 0.37) < 1e-9, `x ${x} lost its .37`);
});

test('a renamed glyph is rounded against itself before the rename', () => {
  const s = createSession({ font: offGridFont(), glyph: 'n' });
  s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'n.alt' } }]);
  assert.equal(ptOf(s, 'n2', 'm-light', 'n.alt').x, 80.37);
  assert.equal(s.font.glyphs['n.alt'].layers['m-light'].width, 560.5);
});

test('an accepted proposal rounds only what it moved, after a rebase too', () => {
  const s = createSession({ font: offGridFont(), glyph: 'n' });
  const r = s.tools.edit([{ op: 'nudgeNodes', args: { ids: ['n3'], dx: 0.4, dy: 0 } }], { propose: true, why: 'Nudge' });
  s.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n7'], dx: 0.5, dy: 0 } }], 'Nudge');
  s.tools.commit(r.proposal);
  assert.equal(ptOf(s, 'n3').x, 121);
  assert.equal(ptOf(s, 'n7').x, 281, 'the gesture snapped its own point');
  assert.equal(ptOf(s, 'n2').x, 80.37);
});

test('an all-masters gesture leaves off-grid points alone in every master', () => {
  const s = createSession({ font: offGridFont(), glyph: 'n' });
  s.canvas.setAllMasters(true);
  s.canvas.commitSteps([{ op: 'moveNodes', args: { ids: ['n3'], dx: 0.5, dy: 0 } }], 'Move');
  for (const mid of ['m-light', 'm-bold']) {
    assert.ok(Number.isInteger(ptOf(s, 'n3', mid).x), mid);
    assert.equal(ptOf(s, 'n2', mid).x % 1 > 0.36, true, mid);
  }
});

// ---------------------------------------------------------------- project fields (issue #60)

const outlines = (font) => JSON.stringify(Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, Object.fromEntries(Object.entries(g.layers).map(([m, l]) => [m, [l.width, l.paths]]))])));

test('a family-only proposal shows one field and no outlines; rejecting it leaves nothing to undo or save', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const rev = s.font.rev;
  const p = s.tools.edit([{ op: 'setFamilyName', args: { familyName: 'Stemma Sans' } }], { propose: true, why: 'Rename the family' });
  assert.deepEqual(p.glyphs, []);
  assert.deepEqual(p.fields, [{ key: 'familyName', label: 'family name', before: 'Stemma Test', after: 'Stemma Sans' }]);
  assert.deepEqual(s.tools.context().proposals[0].fields, ['family name: "Stemma Test" → "Stemma Sans"']);
  s.tools.commit(p.proposal, { reject: true });
  assert.equal(s.font.familyName, 'Stemma Test');
  assert.equal(s.font.rev, rev, 'no new revision');
  assert.equal(s.state.undoStack.length, 0);
});

test('a family rename is one undo step that undoes and redoes after switching glyphs, and moves no outline', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const before = outlines(s.font);
  const rev = s.font.rev;
  const r = s.tools.edit([{ op: 'setFamilyName', args: { familyName: 'Stemma Sans' } }], { why: 'Rename the family' });
  assert.equal(r.applied, true);
  assert.equal(s.font.familyName, 'Stemma Sans');
  assert.equal(s.font.rev, rev + 1, 'one revision');
  s.canvas.setGlyph('o');
  assert.equal(s.tools.history('undo').undo, 'Rename the family');
  assert.equal(s.font.familyName, 'Stemma Test');
  s.canvas.setGlyph('v');
  s.tools.history('redo');
  assert.equal(s.font.familyName, 'Stemma Sans');
  assert.equal(outlines(s.font), before);
});

test('a mixed glyph, metric and family edit is one step: one revision, one undo, accepted only whole', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const font0 = s.font;
  const steps = [
    { op: 'moveNodes', args: { ids: ['n2'], dx: 10, dy: 0 }, glyph: 'n' },
    { op: 'setMaster', args: { master: 'Bold', metrics: { xHeight: 520 } } },
    { op: 'setFamilyName', args: { familyName: 'Stemma Sans' } },
  ];
  const p = s.tools.edit(steps, { propose: true, why: 'Mixed' });
  assert.deepEqual(p.fields.map((f) => f.key), ['familyName', 'masters/m-bold/metrics/xHeight']);
  assert.throws(() => s.tools.commit(p.proposal, { glyphs: ['n'] }), (e) => e.code === 'atomic-group' && /family name, Bold x-height/.test(e.message));
  const c = s.tools.commit(p.proposal);
  assert.deepEqual(c.accepted, ['n']);
  assert.equal(s.font.rev, font0.rev + 1);
  assert.equal(s.state.undoStack.length, 1);
  assert.equal(s.font.masters[1].metrics.xHeight, 520);
  s.tools.history('undo');
  assert.equal(s.font.familyName, 'Stemma Test');
  assert.equal(s.font.masters[1].metrics.xHeight, 500);
  assert.equal(outlines(s.font), outlines(font0));
  s.tools.history('redo');
  assert.equal(s.font.familyName, 'Stemma Sans');
  assert.equal(s.font.masters[1].metrics.xHeight, 520);
});

test('a proposal whose family name or metric changed since is refused, not re-run over the change', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const p = s.tools.edit([{ op: 'setFamilyName', args: { familyName: 'A' } }], { propose: true });
  s.tools.edit([{ op: 'setFamilyName', args: { familyName: 'C' } }]);
  assert.throws(() => s.tools.commit(p.proposal), (e) => e.code === 'stale-metadata' && /family name \(now "C"\)/.test(e.message));
  assert.equal(s.font.familyName, 'C');
  assert.ok(s.state.proposals.has(p.proposal), 'still open, so the person can reject it');
  s.tools.commit(p.proposal, { reject: true });
  // A metric: same rule.
  const m = s.tools.edit([{ op: 'setMaster', args: { master: 'Bold', metrics: { xHeight: 520 } } }], { propose: true });
  s.tools.edit([{ op: 'setMaster', args: { master: 'Bold', metrics: { xHeight: 510 } } }]);
  assert.throws(() => s.tools.commit(m.proposal), /stale: Bold x-height/);
  // Negative control: a change to something the proposal does not write lets it through.
  const q = s.tools.edit([{ op: 'setFamilyName', args: { familyName: 'D' } }], { propose: true });
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }]);
  s.tools.edit([{ op: 'setMaster', args: { master: 'Light', metrics: { xHeight: 480 } } }]);
  s.tools.commit(q.proposal);
  assert.equal(s.font.familyName, 'D');
});

test('a family name is never empty, and the field list keeps absent, null, [] and 0 apart', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  assert.throws(() => s.tools.edit([{ op: 'setFamilyName', args: { familyName: '  ' } }]), /at least one letter/);
  const { fieldChanges, fieldHash } = await import('../src/core/projectFields.js');
  const a = s.font;
  const z = s.tools.edit([{ op: 'setMaster', args: { master: 'Bold', zones: { xHeight: 0 } } }]);
  assert.deepEqual(z.fields, [{ key: 'masters/m-bold/zones/xHeight', label: 'Bold x-height zone', after: 0 }], 'absent before: no before key');
  assert.equal(fieldChanges(a, a).length, 0);
  // Through the field list and its JSON, absent, null, [] and 0 are four different befores.
  const at = (v) => ({ ...a, masters: a.masters.map((m) => (m.id === 'm-bold' ? { ...m, zones: v === undefined ? {} : { xHeight: v } } : m)) });
  const to = at(12);
  const befores = [undefined, null, [], 0].map((v) => JSON.stringify(fieldChanges(at(v), to)));
  assert.equal(new Set(befores).size, 4);
  assert.ok(!('before' in JSON.parse(befores[0])[0]), 'absent has no before');
  assert.deepEqual(new Set([fieldHash(undefined), fieldHash(null), fieldHash([]), fieldHash(0), fieldHash('')]).size, 5);
});

test('hand-edited review settings are read, never thrown on: a number in a string is taken, anything else is the default', () => {
  const nudge = (s) => ['n', 'o', 'v'].map((g) => ({ op: 'nudgeNodes', args: { ids: [`${g}/Light/p1/n2`], dx: 1, dy: 0 } }));
  const font = createSampleFont();
  font.settings.agent = { ...font.settings.agent, reviewThreshold: { glyphs: '2' }, alwaysPropose: null };
  const s = createSession({ font, glyph: 'n' });
  assert.deepEqual(settingsOf(s.font).agent.alwaysPropose, ['removeOverlap', 'export']);
  assert.match(s.asAgent(() => s.tools.edit(nudge(s), { why: 'Three' })).reason, /3 glyphs, more than 2/);
  assert.equal(s.tools.edit(nudge(s), { why: 'Three again' }).applied, true, 'the person\'s edit runs');
  for (const glyphs of [null, 'many', -1, '', true, false, [], '  ', [5], '0x10']) {
    const f = createSampleFont();
    f.settings.agent.reviewThreshold = { glyphs };
    assert.equal(settingsOf(f).agent.reviewThreshold.glyphs, 20, String(glyphs));
  }
});

/** What an accept returns, or what it would have undone of the designer's: then nothing changed and the proposal is open (#987). @template T @param {any} s @param {string} p @param {() => T} accept @returns {T | { undoes: string }} */
function orUndoes(s, p, accept) {
  const was = s.font;
  try { return accept(); } catch (/** @type {any} */ e) {
    if (e.code !== 'stale-glyphs') throw e;
    assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
    return { undoes: / is stale: (.*?) since it was proposed, and accepting it would undo that\. /.exec(e.message)?.[1] ?? e.message };
  }
}

test('an accept keeps apart the glyph that gave a name up and the one the proposal gives it to, after a rename meanwhile (#731)', () => {
  const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
  /** The glyphs as name=the name it had at first, after the proposal waits through a rename and is accepted. @param {any[]} steps @param {[string, string]} meanwhile */
  const land = (steps, meanwhile) => {
    const s = fresh(), first = new Map(Object.values(s.font.glyphs).map((/** @type {any} */ g) => [g.id, g.name]));
    const p = s.tools.edit(steps, { propose: true }).proposal;
    s.tools.edit([rename(...meanwhile)], { why: 'Meanwhile' });
    const r = orUndoes(s, p, () => s.tools.commit(p));
    if ('undoes' in r) return r.undoes;
    return [Object.entries(s.font.glyphs).map(([n, /** @type {any} */ g]) => `${n}=${first.get(g.id) ?? 'new'}`).join(' '), r.stale];
  };
  const sort = (/** @type {string[]} */ ...order) => ({ op: 'restoreGlyphs', args: { glyphs: {}, order } });
  // (a) o is deleted and n takes its name: the o renamed meanwhile goes, and the new o lands, sorted where o was put.
  assert.deepEqual(land([{ op: 'deleteGlyph', args: { glyph: 'o' } }, rename('n', 'o'), sort('v', 'o')], ['o', 'zero']), ['v=v o=n', []]);
  // (c) a rename of the glyph the designer has renamed would take that name back (#987).
  assert.equal(land([rename('o', 'oh'), rename('n', 'o')], ['o', 'zero']), 'the name of zero changed');
  // The same where another glyph gets the name it frees.
  assert.deepEqual(land([rename('o', 'oh'), { op: 'createGlyph', args: { glyph: 'o' } }, sort('o', 'oh', 'n', 'v')], ['o', 'zero']), 'the name of zero changed');
  // And where a batch rename frees the name, or gives it.
  const batch = (/** @type {string} */ glyph, /** @type {string} */ find, /** @type {string} */ replace) => ({ op: 'renameGlyphs', args: { glyphs: [glyph], find, replace } });
  assert.equal(land([batch('o', '', '.alt'), rename('n', 'o'), sort('o', 'v')], ['o', 'zero']), 'the name of zero changed');
  assert.deepEqual(land([batch('o', '', '.alt'), { op: 'createGlyph', args: { glyph: 'o' } }, sort('o', 'v')], ['o', 'zero']), 'the name of zero changed');
  assert.deepEqual(land([{ op: 'deleteGlyph', args: { glyph: 'o' } }, batch('n', 'n', 'o'), sort('o', 'v')], ['o', 'zero']), ['o=n v=v', []]);
  // Part of it accepted: a freed name stands for the glyph that had it and the one that gets it.
  const part = fresh(), nId = part.font.glyphs.n.id;
  const some = part.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'o' } }, rename('n', 'o'), { op: 'setWidth', glyph: 'v', args: { width: 640 } }], { propose: true }).proposal;
  part.tools.edit([rename('o', 'zero')], { why: 'Meanwhile' });
  assert.deepEqual(part.tools.commit(some, { exceptGlyphs: ['v'] }).accepted.sort(), ['n', 'o', 'zero']);
  assert.deepEqual(Object.entries(part.font.glyphs).map(([n, /** @type {any} */ g]) => [n, g.id === nId]), [['o', true], ['v', false]]);
  // A composite made meanwhile follows a rename that is accepted whole, though the proposal never saw it.
  const c = fresh(), named = c.tools.edit([rename('n', 'en')], { propose: true }).proposal;
  c.tools.edit([{ op: 'createGlyph', args: { glyph: 'nn' } }, { op: 'addComponent', glyph: 'nn', args: { base: 'n' } }], { why: 'Composite' });
  c.tools.commit(named);
  assert.deepEqual(c.font.glyphs.nn.layers['m-light'].components.map((/** @type {any} */ x) => x.base), ['en']);
  // (b) a restore of a glyph renamed meanwhile restores it under its new name.
  const s = fresh(), was = s.font.glyphs.n;
  s.tools.edit([{ op: 'setWidth', glyph: 'n', args: { width: 640 } }], { why: 'Wide' });
  const p = s.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: { n: was }, order: ['v', 'n', 'o'] } }], { propose: true }).proposal;
  s.tools.edit([rename('n', 'en')], { why: 'Name' });
  assert.deepEqual(s.tools.commit(p).accepted, ['en']);
  assert.deepEqual(Object.keys(s.font.glyphs), ['v', 'en', 'o']);
  assert.deepEqual([s.font.glyphs.en.id, s.font.glyphs.en.layers['m-light'].width], [was.id, was.layers['m-light'].width]);
});

test('an edit that changes nothing says so and gives no undo label; one that changes part of the project names only that (#731)', () => {
  const s = fresh();
  const kern = [{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -20 } }];
  assert.equal(s.tools.edit(kern, { why: 'Kern' }).undoLabel, 'Kern');
  const steps = s.state.undoStack.length, again = s.tools.edit(kern, { why: 'Kern again' });
  assert.deepEqual([again.applied, again.undoLabel, s.state.undoStack.length], [true, null, steps]);
  assert.match(again.warnings.join(), /noChange: .*no undo step was added/);
  const direct = fresh(), waited = fresh();
  const family = [{ op: 'restoreProject', args: { familyName: 'Other', masters: structuredClone(direct.font.masters) } }];
  const changes = direct.tools.edit(family).changes;
  assert.deepEqual(changes, ['familyName']);
  assert.deepEqual(waited.tools.commit(waited.tools.edit(family, { propose: true }).proposal).changed, changes);
});

test('a held step means the glyphs it was shown with, whichever operation gave or freed the name (#731)', () => {
  const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
  const batch = (/** @type {string[]} */ glyphs, /** @type {string} */ find, /** @type {string} */ replace) => ({ op: 'renameGlyphs', args: { glyphs, find, replace } });
  const restore = (/** @type {Record<string, any>} */ glyphs, /** @type {string[]} */ order) => ({ op: 'restoreGlyphs', args: { glyphs, ...(order ? { order } : {}) } });
  /** The glyphs as name=first name, and what the accept returned. @param {any[]} steps @param {[string, string][]} meanwhile @param {any} [s] @param {any} [part] */
  const land = (steps, meanwhile, s = fresh(), part = {}) => {
    const first = new Map(Object.values(s.font.glyphs).map((/** @type {any} */ g) => [g.id, g.name]));
    const p = s.tools.edit(steps, { propose: true }).proposal;
    for (const m of meanwhile) s.tools.edit([rename(...m)], { why: 'Meanwhile' });
    const r = orUndoes(s, p, () => s.tools.commit(p, part));
    if ('undoes' in r) return r.undoes;
    assert.deepEqual(r.stale, []);
    return Object.entries(s.font.glyphs).map(([n, /** @type {any} */ g]) => `${n}=${first.get(g.id) ?? 'new'}`).join(' ');
  };
  // A batch rename would take back the name the designer gave since, whether or not its find matches that one (#987).
  assert.equal(land([batch(['o', 'v'], 'o', 'oh')], [['o', 'zero']]), 'the name of zero changed');
  assert.equal(land([batch(['o'], 'o', 'oh')], [['o', 'zzz']]), 'the name of zzz changed');
  assert.equal(land([batch(['o'], '', '.alt'), { op: 'createGlyph', args: { char: 'o' } }, restore({}, ['o', 'v'])], [['o', 'zero']]), 'the name of zero changed');
  assert.equal(land([batch(['n'], 'n', 'en'), restore({}, ['v', 'en'])], [['n', 'x']]), 'the name of x changed');
  // A name the proposal deleted stays deleted: a later sort does not move the designer's glyph that took it.
  assert.equal(land([{ op: 'deleteGlyph', args: { glyph: 'n' } }, restore({}, ['n', 'o'])], [['n', 'zero'], ['v', 'n']]), 'o=o n=v');
  // A restore: null deletes the glyph under its new name; another glyph's record takes the name as it is.
  assert.equal(land([restore({ o: null }, ['v'])], [['o', 'zero']]), 'v=v n=n');
  const other = fresh(), mine = { ...structuredClone(other.font.glyphs.o), id: 'gid-other' };
  assert.equal(land([restore({ o: mine }, ['v', 'o'])], [['o', 'zero']], other), 'v=v o=new n=n zero=o');
  assert.equal(land([restore({ n: null }), restore({}, ['n', 'o'])], [['n', 'zero'], ['v', 'n']]), 'o=o n=v');
  // One renamed there and back would have its first name again. No glyph is lost in a batch whose find matches only the name given since.
  assert.equal(land([rename('o', 'oh'), rename('oh', 'o')], [['o', 'zero']]), 'the name of zero changed');
  assert.equal(land([batch(['n', 'o'], 'o', 'x')], [['n', 'no']]), 'no=n x=o v=v');
  assert.equal(land([batch(['n'], 'o', 'x')], [['n', 'no']]), 'no=n o=o v=v');
  // The glyph in view, not the font's first, is kept in view through a batch rename and a chain of renames.
  for (const steps of [[batch(['o'], 'o', 'oh')], [rename('o', 'x'), rename('x', 'oh')]]) {
    const s = createSession({ font: createSampleFont(), glyph: 'o' });
    land(steps, [['n', 'a']], s);
    assert.deepEqual([s.state.glyph, Object.keys(s.font.glyphs)[0]], ['oh', 'a']);
  }
  // What the proposal never showed is not made: here the o a range skipped, deleted meanwhile.
  const r = fresh(), range = r.tools.edit([{ op: 'createGlyphs', args: { chars: 'n-p' } }], { propose: true }).proposal;
  assert.ok(range);
  r.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'o' } }], { why: 'Meanwhile' });
  assert.deepEqual(r.tools.commit(range).accepted, ['p']);
  // A left-out glyph that the part needs is named as the proposal has it.
  const c = fresh(), held = c.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'o' } }, rename('n', 'o'), { op: 'addComponent', glyph: 'v', args: { base: 'o' } }], { propose: true }).proposal;
  c.tools.edit([rename('o', 'zero')], { why: 'Meanwhile' });
  assert.throws(() => c.tools.commit(held, { glyphs: ['v'] }), /Include o to keep the new component/);
});

test('a held restore goes stale rather than replace or delete a glyph that has taken the name since (#731)', () => {
  const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
  const restore = (/** @type {Record<string, any>} */ glyphs) => ({ op: 'restoreGlyphs', args: { glyphs } });
  const make = (/** @type {string} */ char) => ({ op: 'createGlyph', args: { char } });
  /** What the accept left stale, then the glyphs as name=first name; "as left" where the font is as the designer left it. @param {(record: any, glyphs: any) => any[]} steps @param {any[]} meanwhile @param {any} [part] */
  const land = (steps, meanwhile, part = {}) => {
    const s = fresh(), g = s.font.glyphs;
    const first = new Map([...Object.values(g).map((/** @type {any} */ x) => [x.id, x.name]), ['gid-other', 'record']]);
    const p = s.tools.edit(steps({ ...structuredClone(g.o), id: 'gid-other', unicodes: [] }, g), { propose: true }).proposal;
    for (const m of meanwhile) s.tools.edit([m], { why: 'Meanwhile' });
    const was = s.font.glyphs, { stale } = s.tools.commit(p, part);
    return `${stale.sort().join(' ')}: ${s.font.glyphs === was ? 'as left' : Object.entries(s.font.glyphs).map(([n, /** @type {any} */ x]) => `${n}=${first.get(x.id) ?? 'new'}`).sort().join(' ')}`;
  };
  const wide = (/** @type {any} */ g) => ({ ...structuredClone(g), note: 'As it was' });
  // A new name the designer gave v meanwhile; a null for a name no glyph had; and another glyph's record for v, whose name o has now.
  assert.equal(land((r) => [restore({ zz: r })], [rename('v', 'zz')]), 'zz: as left');
  assert.equal(land(() => [restore({ zz: null })], [rename('v', 'zz')]), 'zz: as left');
  assert.equal(land((r) => [restore({ v: r })], [rename('v', 'w'), rename('o', 'v')]), 'v w: as left');
  // Two records that now mean one name, whichever comes first; a record and a delete that do are the rename it showed.
  for (const flip of [false, true]) {
    const both = (/** @type {Record<string, any>} */ glyphs) => [restore(flip ? Object.fromEntries(Object.entries(glyphs).reverse()) : glyphs)];
    assert.equal(land((r, g) => both({ v: wide(g.v), w: r }), [rename('v', 'w')]), 'w: as left');
    assert.equal(land((r, g) => both({ x: structuredClone(g.v), v: null }), [rename('v', 'x')]), ': n=n o=o x=v');
    assert.equal(land((r, g) => [{ op: 'deleteGlyph', args: { glyph: 'v' } }, ...both({ v: structuredClone(g.v), w: r })], [rename('v', 'w')]), 'kerning w: as left');
  }
  assert.equal(land((r, g) => [restore({ w: r }), restore({ v: wide(g.v) })], [rename('v', 'w')]), 'w: as left');
  // A copy of v shown beside it: v is neither replaced under its new name, nor moved to the copy's, nor drawn over.
  const wider = { op: 'setWidth', glyph: 'v', args: { width: 700 } };
  assert.equal(land((r, g) => [restore({ zz: r, q: structuredClone(g.v) })], [wider, rename('v', 'zz')]), 'q zz: as left');
  assert.equal(land((r, g) => [restore({ zz: null, q: structuredClone(g.v) })], [rename('v', 'zz')]), 'q zz: as left');
  assert.equal(land((r, g) => [restore({ zz: structuredClone(g.v) })], [wider, rename('v', 'zz')]), 'zz: as left');
  assert.equal(land((r) => [restore({ x: r }), wider], [rename('v', 'x')]), 'x: as left');
  // The same record, put back by hand under a name the edit gives another glyph.
  assert.equal(land((r, g) => [restore({ q: structuredClone(g.v), zz: r })], [restore({ q: { ...structuredClone(fresh().font.glyphs.o), id: 'gid-other', unicodes: [] } })]), 'q zz: as left');
  assert.equal(land((r) => [restore({ zz: r }), restore({ o: null })], [rename('o', 'zz')]), 'zz: as left');
  assert.equal(land((r, g) => [{ op: 'deleteGlyph', args: { glyph: 'o' } }, restore({ zz: r, o: structuredClone(g.o) })], [rename('o', 'zz')]).split(':')[1], ' as left');
  // One glyph put back by two steps is one glyph, and a name the edit gave and then restored is its own.
  assert.equal(land((r, g) => [restore({ v: wide(g.v) }), wider, restore({ v: g.v })], [rename('v', 'w')]), ': n=n o=o w=v');
  assert.equal(land((r, g) => [restore({ v: wide(g.v) }), restore({ v: null })], [rename('v', 'w')]), ': n=n o=o');
  assert.equal(land((r) => [{ op: 'createGlyph', args: { glyph: 'zz' } }, restore({ zz: r }), wider], [rename('v', 'w')]), ': n=n o=o w=v zz=record');
  // A range keeps a glyph the designer made meanwhile, so it did not give the name.
  assert.equal(land((r) => [{ op: 'createGlyphs', args: { chars: 'A-C' } }, restore({ B: r })], [make('B')]), 'A B C: as left');
  assert.equal(land(() => [{ op: 'createGlyphs', args: { chars: 'A-C' } }], [make('B')]), ': A=new B=new C=new n=n o=o v=v');
  assert.equal(land((r, g) => [restore({ zz: structuredClone(g.v) }), wider], [rename('v', 'zz')]), 'zz: as left');
  // It lands where the name is free, where the edit itself frees it, and over the glyph it was shown with.
  assert.equal(land((r) => [restore({ zz: r })], [rename('v', 'w')]), ': n=n o=o w=v zz=record');
  assert.equal(land((r) => [{ op: 'deleteGlyph', args: { glyph: 'v' } }, restore({ zz: r })], [rename('v', 'zz')]), ': n=n o=o zz=record');
  assert.throws(() => land((r) => [rename('v', 'x'), restore({ zz: r })], [rename('v', 'zz')]), /is stale: the name of zz changed since/, 'the edit would give v another name (#987)');
  assert.equal(land((r) => [restore({ v: null }), restore({ zz: r })], [rename('v', 'zz')]), ': n=n o=o zz=record');
  assert.equal(land((r) => [{ op: 'createGlyphs', args: { chars: 'A-C' } }, restore({ B: r })], [rename('v', 'w')]), ': A=new B=record C=new n=n o=o w=v');
  assert.equal(land((r, g) => [restore({ v: r }), restore({ v: g.v }), restore({ n: wide(g.n) })], [rename('o', 'w')]), ': n=n v=v w=o');
  // A glyph the edit itself moved or made is not taken either, by a record or a delete of the name it freed.
  for (const none of [false, true]) {
    const back = (/** @type {any} */ g) => restore({ v: none ? null : structuredClone(g.v) }), since = [rename('v', 'zz')];
    assert.equal(land((r, g) => [rename('v', 'x'), rename('o', 'zz'), back(g)], since), 'kerning o v x zz: as left'.replace('v ', none ? '' : 'v '));
    assert.match(land((r, g) => [rename('v', 'x'), { op: 'createGlyph', args: { glyph: 'zz' } }, back(g)], since), /zz: as left$/);
  }
  // A waiting delete does not take a glyph that has the name since its own went.
  assert.equal(land(() => [{ op: 'deleteGlyph', args: { glyph: 'v' } }], [{ op: 'deleteGlyph', args: { glyph: 'v' } }, rename('o', 'v')]), 'kerning v: as left');
  // Names put back by hand meanwhile, one or two swapped, are where the records go. A part that leaves the taken name out lands.
  const plan = (/** @type {any[]} */ first, /** @type {(g: any) => any} */ records, /** @type {any[]} */ since) => {
    const s = fresh(), g = s.font.glyphs; for (const m of first) s.tools.edit([m]);
    const p = s.tools.edit([restore(records(g))], { propose: true }).proposal; for (const m of since) s.tools.edit([m]);
    const r = s.tools.commit(p); return [r.stale, ...['n', 'o', 'v'].map((n) => s.font.glyphs[n]?.id === g[n].id)];
  };
  assert.deepEqual(plan([rename('o', 'x1')], (g) => ({ x1: null, o: wide(g.o) }), [rename('x1', 'o')]), [[], true, true, true]);
  const swap = [rename('n', 't'), rename('o', 'n'), rename('t', 'o')];
  assert.deepEqual(plan(swap, (g) => ({ o: wide(g.o), n: wide(g.n) }), swap), [[], true, true, true]);
  assert.equal(land((r, g) => [restore({ zz: r, n: wide(g.n) })], [rename('v', 'zz')], { glyphs: ['n'] }), ': n=n o=o zz=v');
});

test('a held edit of two glyphs lands on each of them after the designer swaps or passes on their names (#731)', () => {
  const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
  const width = (/** @type {string} */ glyph, /** @type {number} */ w) => ({ op: 'setWidth', glyph, args: { width: w } });
  for (const meanwhile of [[['n', 'x'], ['o', 'n']], [['n', 'x'], ['o', 'n'], ['x', 'o']], [['n', 'x'], ['o', 'n'], ['v', 'o'], ['x', 'v']]]) {
    for (const restored of [false, true]) {
      const s = fresh(), { n, o } = s.font.glyphs;
      if (restored) s.tools.edit([width('n', 700), width('o', 710)]);
      const steps = restored ? [{ op: 'restoreGlyphs', args: { glyphs: { n, o } } }] : [width('n', 700), width('o', 710)];
      const p = s.tools.edit(steps, { propose: true }).proposal;
      for (const [a, b] of meanwhile) s.tools.edit([rename(a, b)]);
      assert.deepEqual(s.tools.commit(p).stale, []);
      const now = (/** @type {any} */ g) => /** @type {any} */ (Object.values(s.font.glyphs).find((/** @type {any} */ x) => x.id === g.id)).layers['m-light'].width;
      assert.deepEqual([now(n), now(o)], restored ? [n.layers['m-light'].width, o.layers['m-light'].width] : [700, 710]);
    }
  }
});

/** What an accept returns. can: the picks it is to be refused with, where nothing of the part can land; that refusal where a call expects none is thrown on. @param {any} s @param {string} p @param {any} part @param {string} [can] */
function landedOrStale(s, p, part, can) {
  try { const r = s.tools.commit(p, part); assert.equal(can, undefined, 'not refused'); return r; } catch (/** @type {any} */ e) {
    if (e.code !== 'stale-selection' || !can) throw e;
    assert.equal(e.message.match(/Pick from those that can \((.*)\), or reject it/)?.[1], can);
    assert.ok(s.state.proposals.has(p));
    return { accepted: [], stale: e.stale };
  }
}

/** A held edit after the designer's steps: what was accepted and stale, the glyphs as name=first name:width+bases, and the first master's kerning and groups. @param {any[] | ((glyphs: any) => any[])} steps @param {any[]} since @param {any} [part] @param {string} [can] as landedOrStale takes it */
function heldThenLanded(steps, since, part, can) {
  const s = fresh(), g = s.font.glyphs, first = new Map(Object.values(g).map((/** @type {any} */ x) => [x.id, x.name]));
  const p = s.tools.edit(typeof steps === 'function' ? steps(g) : steps, { propose: true }).proposal;
  for (const e of since) s.tools.edit([e], { why: 'Meanwhile' });
  const was = s.font, r = orUndoes(s, p, () => landedOrStale(s, p, part, can)), m = s.font.masters[0];
  if ('undoes' in r) return { ...r, accepted: '', stale: '', same: null, glyphs: '', kerning: {}, groups: {}, font: s.font, ids: g };
  const { accepted, stale } = r;
  const glyphs = Object.entries(s.font.glyphs).map(([n, /** @type {any} */ x]) => `${n}=${first.get(x.id) ?? 'new'}:${[x.layers['m-light'].width, ...(x.layers['m-light'].components ?? []).map((/** @type {any} */ c) => c.base)].join('+')}`).join(' ');
  return { accepted: accepted.sort().join(' '), stale: stale.sort().join(' '), same: s.font === was || s.font.glyphs === was.glyphs && s.font.masters === was.masters, glyphs, kerning: m.kerning ?? {}, groups: m.groups ?? {}, font: s.font, ids: g };
}
const heldSteps = {
  width: (/** @type {string} */ glyph, /** @type {number} */ w) => ({ op: 'setWidth', glyph, args: { width: w } }), rename: (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } }),
  drop: (/** @type {string} */ glyph) => ({ op: 'deleteGlyph', args: { glyph } }), kern: (/** @type {string} */ first, /** @type {string} */ second) => ({ op: 'setKerningPair', args: { first, second, value: -33 } }),
  group: (/** @type {string[]} */ ...glyphs) => ({ op: 'setKerningGroup', args: { glyphs, side: 'left', group: 'g' } }), place: (/** @type {string} */ glyph, /** @type {string} */ base) => ({ op: 'addComponent', glyph, args: { base } }),
  batch: (/** @type {string[]} */ ...glyphs) => ({ op: 'renameGlyphs', args: { glyphs, find: '', replace: '.alt' } }), sort: (/** @type {string[]} */ ...order) => ({ op: 'restoreGlyphs', args: { glyphs: {}, order } }),
  restore: (/** @type {Record<string, any>} */ glyphs) => ({ op: 'restoreGlyphs', args: { glyphs } }), range: { op: 'createGlyphs', args: { chars: 'A-C' } }, make: (/** @type {string} */ char) => ({ op: 'createGlyph', args: { char } }),
};

test('a held sort or restore leaves no kerning of a glyph the same edit deletes, whoever gets its name (#972)', () => {
  const { width, rename, drop, sort, restore } = heldSteps;
  const kerned = (/** @type {any} */ steps, /** @type {any[]} */ since = [width('o', 777)]) => {
    const s = fresh();
    for (const [first, second, value] of [['n', 'v', -33], ['o', 'n', -20], ['v', 'o', -10]]) s.tools.edit([{ op: 'setKerningPair', args: { first, second, value } }]);
    s.tools.edit([{ op: 'setKerningGroup', args: { glyphs: ['v', 'o'], side: 'left', group: 'g' } }]);
    const p = s.tools.edit(steps(s.font.glyphs), { propose: true }).proposal;
    for (const e of since) s.tools.edit([e]);
    const was = s.font;
    s.tools.commit(p);
    const { kerning, groups } = s.font.masters[0];
    s.tools.history('undo');
    assert.deepEqual([s.font.masters, Object.keys(s.font.glyphs)], [was.masters, Object.keys(was.glyphs)]);
    return [kerning, Object.values(groups).flat()];
  };
  const same = (/** @type {any} */ g) => restore({ v: structuredClone(g.v) }); // a record that changes no name
  for (const first of [() => sort('v', 'o', 'n'), same]) {
    assert.deepEqual(kerned((/** @type {any} */ g) => [first(g), rename('n', 'en'), drop('v')]), [{ o: { en: -20 } }, ['o']]);
    assert.deepEqual(kerned((/** @type {any} */ g) => [first(g), drop('v'), rename('o', 'v')]), [{ v: { n: -20 } }, ['v']]);
  }
  // Its name given on after a rename and the delete.
  assert.deepEqual(kerned(() => [sort('v', 'o', 'n'), rename('v', 'x'), drop('x'), rename('o', 'v')]), [{ v: { n: -20 } }, ['v']]);
  // Under another name before the delete, by a rename or by its record.
  assert.deepEqual(kerned(() => [sort('v', 'o', 'n'), rename('v', 'x'), drop('x')]), [{ o: { n: -20 } }, ['o']]);
  assert.deepEqual(kerned((/** @type {any} */ g) => [restore({ v: null, x: structuredClone(g.v) }), drop('x')]), [{ o: { n: -20 } }, ['o']]);
  // Renamed meanwhile, the glyph a record puts back is the one the edit deletes. One that renames it would take the designer's name back (#987).
  assert.deepEqual(kerned((/** @type {any} */ g) => [same(g), drop('v')], [rename('v', 'w')]), [{ o: { n: -20 } }, ['o']]);
  assert.throws(() => kerned((/** @type {any} */ g) => [same(g), rename('v', 'x')], [rename('v', 'w')]), /is stale: the name of w changed since/);
  assert.deepEqual(kerned((/** @type {any} */ g) => [same(g), rename('v', 'x')]), [{ n: { x: -33 }, o: { n: -20 }, x: { o: -10 } }, ['x', 'o']]);
});

test('a restore that puts a glyph back over one with its old name is refused while both are kerned, and lands once that one has another name (#972)', () => {
  const { rename, restore, make } = heldSteps, group = (/** @type {string} */ glyph, /** @type {string} */ name) => ({ op: 'setKerningGroup', args: { glyphs: [glyph], side: 'left', group: name } });
  const pair = (/** @type {string} */ first, /** @type {number} */ value) => ({ op: 'setKerningPair', args: { first, second: 'n', value } });
  for (const since of [[pair('x', -40), pair('v', -10)], [pair('v', -10), pair('x', -40)], [group('x', 'h'), group('v', 'h')], [group('x', 'h'), group('v', 'g')]]) for (const part of [undefined, { glyphs: ['v', 'x'] }]) {
    const s = fresh(), old = structuredClone(s.font.glyphs.v);
    for (const e of [rename('v', 'x'), make('v')]) s.tools.edit([e]);
    const p = s.tools.edit([restore({ v: old, x: null })], { propose: true }).proposal;
    for (const e of since) s.tools.edit([e]);
    const was = s.font;
    assert.throws(() => s.tools.commit(p, part), (/** @type {any} */ e) => e.code === 'atomic-group' && /also changes the kerning of v, and v is another glyph's name now\. Rename that glyph/.test(e.message), JSON.stringify(since));
    assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
    // With one of the two kerned there is nothing to choose between.
    s.tools.edit([rename('v', 'mine')]);
    s.tools.commit(p);
    const { kerning, groups } = s.font.masters[0];
    if (since[0].op === 'setKerningPair') assert.deepEqual([kerning.v, kerning.mine, kerning.x], [{ n: -40 }, { n: -10 }, undefined]);
    else assert.deepEqual(Object.values(groups).flat().sort(), ['mine', 'v']);
  }
});

test('a refusal tries only a few other picks, those left out and still there first (#731)', () => {
  const make = (/** @type {number} */ i) => ({ op: 'createGlyph', args: { glyph: `g${i}` } }), { width, drop, kern } = heldSteps;
  const s = fresh(), ten = Array.from({ length: 10 }, (_, i) => i);
  for (const i of ten) s.tools.edit([make(i)]);
  const held = (/** @type {any[]} */ more) => s.tools.edit([...ten.map((i) => width(`g${i}`, 300 + i)), ...more], { propose: true }).proposal;
  const none = held([kern('n', 'v')]), some = held([]), ids = held([{ op: 'moveNodes', glyph: 'o', args: { ids: ['n2'], dx: 5, dy: 0 } }]);
  for (const g of ['v', 'g0', 'g1', 'g2', 'g3', 'g4']) s.tools.edit([drop(g)]);
  s.tools.edit([{ op: 'createGlyph', args: { glyph: 'v' } }]);
  const was = s.font, { commit } = s.tools;
  let runs = 0;
  s.tools.commit = (/** @type {any} */ id, /** @type {any} */ opts) => { runs += 1; return commit(id, opts); };
  // The pair, which lands with any pick, names another glyph now: none can land, and not every one is tried.
  assert.throws(() => s.tools.commit(none, { glyphs: ['g9'] }), (/** @type {any} */ e) => e.code === 'stale-selection' && /No other pick that was tried can land; pick others, or reject it/.test(e.message));
  assert.equal(runs, 1 + 1 + 4, 'itself, those left out together, and four one by one');
  assert.throws(() => s.tools.commit(some, { glyphs: ['g0'] }), (/** @type {any} */ e) => e.code === 'stale-selection' && /Pick from those that can \(g5, g6, g7, g8(, g9)?\), or/.test(e.message));
  assert.equal(s.font, was);
  // Together they go stale, over point ids renamed in one: the first few still in the font are found, and not those that are gone.
  for (const g of ['g5', 'g6']) s.tools.edit([drop(g)]);
  s.tools.commit(s.tools.edit([{ op: 'renamePoints', glyph: 'o', args: { path: 'p1', map: { n2: 'n5', n5: 'n2' } } }], { propose: true }).proposal);
  assert.throws(() => s.tools.commit(ids, { glyphs: ['g5'] }), (/** @type {any} */ e) => e.code === 'stale-selection' && /Pick from those that can \(g7, g8, g9\), or/.test(e.message));
  assert.deepEqual([s.state.proposals.has(none), s.state.proposals.has(some)], [true, true]);
});

test('a held step goes stale, and changes nothing, where its glyph is gone and another has the name (#731)', () => {
  const { width, rename, drop, kern, group, place, batch, sort, restore, range, make } = heldSteps;
  const took = [drop('v'), rename('o', 'v')];
  for (const [steps, stale] of /** @type {[any[], string][]} */ ([
    [[width('v', 700)], 'v'], [[{ op: 'setWidth', glyph: 'v', args: { width: 700 } }, width('v', 710)], 'v'], [[rename('v', 'x')], 'kerning v x'], [[drop('v')], 'kerning v'],
    [[kern('v', 'n')], 'kerning'], [[kern('n', 'v')], 'kerning'], [[group('n', 'v')], 'kerning'], [[place('n', 'v')], 'n'], [[batch('n', 'v')], 'kerning n n.alt v v.alt'],
    [[{ op: 'setUnicodes', args: { glyph: 'v', unicodes: ['0056'] } }], 'v'], [[{ op: 'setMetricsKey', args: { glyph: 'n', side: 'left', key: { glyph: 'v' } } }], 'n'],
    [[{ op: 'setAlternates', args: { defaults: ['n'], alternates: ['v'] } }], 'n'],
  ])) {
    const r = heldThenLanded(steps, took);
    assert.deepEqual([r.accepted, r.stale, r.same], ['', stale, true], JSON.stringify(steps));
  }
  const swaps = { op: 'setDerivedStyle', args: { target: 'Light', recipe: { angle: 9, swaps: [['n', 'v']] } } };
  assert.equal(heldThenLanded([swaps], took).same, true);
  // A step that names no glyph means the one in view when it was proposed, or the one an earlier step made.
  const bare = { op: 'setWidth', args: { width: 700 } };
  assert.equal(heldThenLanded([bare, kern('o', 'o')], [drop('n'), rename('v', 'n')]).same, true);
  assert.equal(heldThenLanded([range, bare], [make('C')]).same, true);
  assert.match(heldThenLanded([rename('n', 'en'), bare], [rename('v', 'x')]).glyphs, /en=n:700/);
  // One made again under the name is another glyph too, and so is one the designer made where a range was to make it.
  assert.equal(heldThenLanded([place('n', 'v')], [drop('v'), make('v')]).stale, 'n');
  assert.equal(heldThenLanded([range, kern('B', 'n')], [make('B')]).same, true);
  assert.equal(heldThenLanded([range, kern('A', 'n')], [make('B')]).kerning.A.n, -33);
  // Glyph by glyph, the others land.
  const two = heldThenLanded([width('v', 700), width('n', 710)], took);
  assert.deepEqual([two.accepted, two.stale, two.glyphs], ['n', 'v', 'n=n:710 v=o:560']);
  // A sort passes over the gone glyph: the one with its name keeps its own place.
  const sorted = heldThenLanded([sort('v', 'n', 'o'), width('n', 710)], took);
  assert.deepEqual([sorted.stale, sorted.glyphs], ['', 'n=n:710 v=o:560']);
  // One the edit would put back stays deleted (#987).
  assert.equal(heldThenLanded((g) => [restore({ v: structuredClone(g.v) }), sort('v', 'o', 'n')], [drop('v')]).undoes, 'v was deleted');
  // What names the glyph by a name the edit gives it is that glyph.
  assert.equal(heldThenLanded((g) => [restore({ v: { ...structuredClone(g.v), note: 'Back' } }), kern('v', 'n')], [drop('v')]).undoes, 'v was deleted');
  assert.equal(heldThenLanded([restore({ v: null })], took).stale, 'v');
  assert.equal(heldThenLanded((g) => [restore({ v: structuredClone(g.v) })], took).undoes, 'v was deleted');
  assert.equal(heldThenLanded([restore({ v: null, o: null }), make('v'), kern('v', 'n')], took).kerning.v.n, -33);
  // One the step cannot run on either is listed once.
  assert.equal(heldThenLanded([{ op: 'moveNodes', glyph: 'v', args: { ids: ['n2'], dx: 5, dy: 0 } }], [drop('v'), make('v')]).stale, 'v');
  // With the name free it is as it was: a base left out is refused, and kerning a deleted glyph left behind can go.
  assert.throws(() => heldThenLanded([place('n', 'v')], [drop('v')]), /n uses v /);
  const k = fresh(); k.tools.edit([kern('v', 'n')]);
  const unkern = k.tools.edit([{ op: 'deleteKerningPair', args: { first: 'v', second: 'n' } }], { propose: true }).proposal;
  k.tools.edit([restore({ v: null })]);
  assert.deepEqual([k.tools.commit(unkern).stale, k.font.masters[0].kerning], [[], {}]);
  // Undone, the delete gives the same glyph back.
  const s = fresh(), p = s.tools.edit([width('v', 700)], { propose: true }).proposal;
  s.tools.edit([drop('v')]); s.tools.history('undo');
  assert.deepEqual(s.tools.commit(p).accepted, ['v']);
});

test('a part of a held edit lands without the glyph that is gone, and never on it (#731)', () => {
  const { width, rename, drop, kern, place, batch, restore, range, make } = heldSteps;
  const took = [drop('v'), rename('o', 'v')];
  // Left out, the gone glyph's own steps are left out: whether the edit is run glyph by glyph or whole, and whether or not its name is taken.
  for (const since of [took, [...took, rename('n', 'en')], [drop('v'), rename('n', 'en')]]) {
    for (const steps of [[width('v', 700), width('n', 710)], [drop('v'), width('n', 710)], [rename('v', 'x'), width('x', 700), width('n', 710)], [place('v', 'o'), width('n', 710)], [batch('v'), width('n', 710)], [drop('v'), make('v'), width('n', 710)]]) {
      const r = heldThenLanded(steps, since, { glyphs: ['n'] });
      assert.equal(r.stale, '', JSON.stringify([steps, since])); assert.match(r.glyphs, /=n:710/); assert.doesNotMatch(r.glyphs, /=o:(?!560)|x=/);
    }
  }
  assert.equal(heldThenLanded([rename('v', 'x'), width('n', 710)], [...took, rename('n', 'en')], { glyphs: ['n', 'x'] }, 'n (now en)').same, true, 'half of a rename that is left out');
  for (const half of ['v', 'v.alt']) assert.equal(heldThenLanded([batch('v', 'o')], took, { glyphs: [half, 'o', 'o.alt'] }).undoes, 'the name of v changed', `${half}: no pick lands, and one would once the later name is undone`);
  assert.equal(heldThenLanded([batch('v'), kern('v.alt', 'n'), width('n', 710)], [drop('v'), rename('o', 'v.alt')], { glyphs: ['n'] }).same, true);
  assert.equal(heldThenLanded([rename('v', 'x'), kern('x', 'n'), width('n', 710)], took, { glyphs: ['n'] }).same, true, 'the kerning lands whole, and x is not there');
  assert.equal(heldThenLanded((g) => [restore({ v: { ...structuredClone(g.v), note: 'Back' } }), width('o', 710)], took, { glyphs: ['o'] }).glyphs, 'n=n:560 v=o:710');
  assert.equal(heldThenLanded((g) => [restore({ o: { ...structuredClone(g.o), note: 'Back' }, n: structuredClone(g.v) })], [drop('n'), rename('o', 'n')], { glyphs: ['o'] }).accepted, 'n');
  // The same after a swap with no glyph gone, and a later step on the glyph left out is left out with it; its kerning is not.
  const swap = [rename('n', 't'), rename('o', 'n'), rename('t', 'o')], over = (/** @type {any} */ g) => restore({ o: { ...structuredClone(g.o), note: 'Back' }, n: structuredClone(g.v) });
  const kept = heldThenLanded((g) => [over(g), width('n', 800)], swap, { glyphs: ['o'] });
  assert.deepEqual([kept.accepted, kept.glyphs, kept.font.glyphs.n.note], ['n', 'o=n:560 n=o:560 v=v:500', 'Back']);
  assert.throws(() => heldThenLanded((g) => [over(g), kern('n', 'v')], swap, { glyphs: ['o'] }), /also changes the kerning of n, which you left out, and n is another glyph's name now/);
  assert.equal(heldThenLanded((g) => [restore({ n: structuredClone(g.n), o: structuredClone(g.o) }), kern('n', 'v')], swap, { glyphs: ['o'] }).kerning.o.v, -33, 'a record of its own does not');
  assert.equal(heldThenLanded([range, width('B', 700)], [make('B')], { glyphs: ['A'] }).accepted, 'A');
  assert.throws(() => heldThenLanded((g) => [restore({ v: structuredClone(g.v) }), place('n', 'v')], [drop('v')], { glyphs: ['n'] }), /Include v to keep/);
  const rec1 = (/** @type {any} */ g) => ({ ...structuredClone(g.v), id: 'r1', unicodes: [] });
  assert.equal(heldThenLanded((g) => [restore({ o: rec1(g) }), range], [rename('o', 'A'), { op: 'setUnicodes', args: { glyph: 'A', unicodes: ['0041'] } }], { glyphs: ['A', 'B', 'C'] }).accepted, 'B C');
  // A glyph the edit replaces is not taken by a part that leaves it out.
  assert.equal(heldThenLanded((g) => [restore({ v: { ...structuredClone(g.o), id: 'r1' }, n: { ...structuredClone(g.o), id: 'r2' } })], [rename('v', 't'), rename('n', 'v'), rename('t', 'n')], { exceptGlyphs: ['v'] }).same, true);
  // A placement whose base is left out is refused where another glyph has the base's name, now or since.
  const s = fresh(), rec = { ...structuredClone(s.font.glyphs.o), id: 'gid-other', unicodes: [] };
  const p = s.tools.edit([restore({ zz: rec }), place('n', 'zz')], { propose: true }).proposal;
  s.tools.edit([rename('v', 'zz')]);
  const font = s.font;
  assert.throws(() => s.tools.commit(p, { glyphs: ['n'] }), /n uses zz, .*Leave n out, or rename that glyph and pick zz too/);
  assert.equal(s.font, font);
  assert.throws(() => heldThenLanded([drop('o'), rename('v', 'o'), place('n', 'o')], [], { glyphs: ['n'] }), /n uses o .*leaves out/);
  assert.throws(() => heldThenLanded([make('k'), place('n', 'k')], [], { glyphs: ['n'] }), /n uses k \(\w+\) in Light and Bold, which/);
  assert.match(heldThenLanded([drop('o'), rename('v', 'o'), place('n', 'o')], []).glyphs, /n=n:560\+o o=v:500/);
  assert.match(heldThenLanded([place('n', 'v'), restore({ v: null })], [], { glyphs: ['n'] }).glyphs, /n=n:560\+v .*v=v/);
  assert.match(heldThenLanded([width('o', 700), place('n', 'o')], [], { glyphs: ['n'] }).glyphs, /n=n:560\+o o=o:560/);
});

test('a name picked from a held edit is the glyph the proposal shows, whoever has the name now (#731)', () => {
  const { width, rename, drop } = heldSteps, swap = [rename('n', 't'), rename('o', 'n'), rename('t', 'o')], both = [width('n', 700), width('o', 710)];
  assert.equal(heldThenLanded(both, swap, { glyphs: ['n'] }).glyphs, 'o=n:700 n=o:560 v=v:500');
  assert.equal(heldThenLanded(both, swap, { exceptGlyphs: ['n'] }).glyphs, 'o=n:560 n=o:710 v=v:500');
  // One the proposal does not show is the name a glyph of it has now.
  assert.equal(heldThenLanded(both, [rename('n', 'en')], { glyphs: ['en'] }).glyphs, 'en=n:700 o=o:560 v=v:500');
  assert.equal(heldThenLanded(both, [rename('n', 'en')], { exceptGlyphs: ['en'] }).glyphs, 'en=n:560 o=o:710 v=v:500');
  // So a pick does not land the delete of the glyph that has the name now.
  const r = heldThenLanded([drop('n'), width('v', 700)], [rename('v', 'w'), rename('n', 'v')], { glyphs: ['v'] });
  assert.deepEqual([r.accepted, r.glyphs], ['w', 'v=n:560 o=o:560 w=v:700']);
});

test('a record left out of a part touches no glyph the designer has renamed to its name since (#731)', () => {
  const { width, rename, drop, kern, restore, range, make } = heldSteps, anchor = { op: 'addAnchor', glyph: 'v', args: { name: 'mine', x: 100, y: 500 } };
  const held = (/** @type {any} */ g) => [restore({ zz: structuredClone(g.v) }), width('v', 690)];
  for (const part of [{ glyphs: ['v'] }, { exceptGlyphs: ['zz'] }]) {
    const r = heldThenLanded(held, [anchor, rename('v', 'zz')], part), { zz } = r.font.glyphs;
    assert.deepEqual([r.accepted, r.stale, r.glyphs], ['zz', '', 'n=n:560 o=o:560 zz=v:690']);
    assert.deepEqual(zz.layers['m-light'].anchors.map((/** @type {any} */ a) => a.name), ['mine']);
  }
  // Nor does a delete left out, and what the edit does later with the record's glyph stays with it.
  assert.equal(heldThenLanded((g) => [restore({ zz: structuredClone(g.v) }), restore({ zz: null }), width('n', 690)], [rename('v', 'zz')], { glyphs: ['n'] }).glyphs, 'n=n:690 o=o:560 zz=v:500');
  assert.equal(heldThenLanded((g) => [restore({ zz: { ...structuredClone(g.o), id: 'r1' } }), width('zz', 900), width('v', 690)], [rename('v', 'zz')], { glyphs: ['v'] }).glyphs, 'n=n:560 o=o:560 zz=v:690');
  // With the name free the record takes it, and a later one takes it from that; one a later step gives a name that is picked lands there alone.
  const rec = (/** @type {any} */ g, /** @type {string} */ id) => ({ ...structuredClone(g.o), id, unicodes: [] });
  assert.equal(heldThenLanded((g) => [rename('v', 'x'), restore({ x: rec(g, 'r1') })], [rename('n', 'en')], { glyphs: ['v'] }).glyphs, 'en=n:560 o=o:560');
  assert.equal(heldThenLanded((g) => [restore({ x: structuredClone(g.o), o: rec(g, 'r1') }), restore({ x: rec(g, 'r2') })], [width('v', 700)], { exceptGlyphs: ['x'] }).glyphs, 'n=n:560 o=new:560 v=v:700');
  assert.equal(heldThenLanded((g) => [restore({ n: rec(g, 'r1') }), rename('n', 'x')], [rename('v', 't'), rename('n', 'v'), rename('t', 'n')], { glyphs: ['x'] }).glyphs, 'v=n:560 o=o:560 n=v:500 x=new:560');
  // So it does where the designer's glyph of the first name is picked too, or another record of the edit goes there.
  const trade = [rename('n', 't'), rename('v', 'n'), rename('t', 'v')];
  assert.equal(heldThenLanded((g) => [restore({ x: rec(g, 'r1') }), rename('x', 'B'), width('v', 700)], [rename('v', 'x')], { glyphs: ['v', 'B'] }).glyphs, 'n=n:560 o=o:560 x=v:700 B=new:560');
  for (const by of [rename('v', 'B'), { op: 'renameGlyphs', args: { glyphs: ['v'], find: 'v', replace: 'B' } }]) {
    const r = heldThenLanded((g) => [restore({ n: structuredClone(g.n), v: rec(g, 'r1') }), width('v', 630), by, width('B', 640)], trade, { exceptGlyphs: ['v', 'n'] });
    assert.equal(r.glyphs, 'v=n:560 o=o:560 n=v:500 B=new:640');
  }
  assert.equal(heldThenLanded([restore({ v: null }), make('v'), width('n', 690)], [rename('o', 'w')], { glyphs: ['n'] }).glyphs, 'n=n:690 w=o:560 v=v:500', 'one still there is made again');
  // A glyph the range made in the proposal, and the designer since, is drawn on by no step, one left out included. A range left out whole is not run.
  const top = [range, { op: 'addAnchor', glyph: 'B', args: { name: 'top', x: 1, y: 2 } }, width('o', 690)], asB = [rename('o', 'B'), { op: 'setUnicodes', args: { glyph: 'B', unicodes: ['0042'] } }];
  assert.equal(heldThenLanded(top, asB, { glyphs: ['o', 'A'] }, 'o (now B), A, C').same, true);
  const { B } = heldThenLanded(top, asB, { glyphs: ['o'] }).font.glyphs;
  assert.deepEqual([B.layers['m-light'].width, B.layers['m-light'].anchors ?? []], [690, []]);
  assert.equal(heldThenLanded([range, kern('B', 'n'), width('B', 700)], [make('B')], { glyphs: ['A'] }).same, true);
  assert.equal(heldThenLanded((g) => [restore({ v: null, o: structuredClone(g.v) }), width('n', 690)], [drop('v'), rename('o', 'v')], { glyphs: ['n'] }).glyphs, 'n=n:690 v=o:560');
});

test('a part never lands, or says, a name that neither the font nor the held edit has (#731)', () => {
  const { width, rename, drop, kern, group, place, batch, restore, range, make } = heldSteps;
  const rec = (/** @type {any} */ g) => ({ ...structuredClone(g), id: `r-${g.name}`, unicodes: [] });
  const link = { op: 'setMetricsKey', args: { glyph: 'n', side: 'left', key: { glyph: 'x' } } }, rule = { op: 'setAlternates', args: { defaults: ['n'], alternates: ['x'] } };
  const { n, o, v } = fresh().font.glyphs, on = width('n', 610);
  /** What an accept does or says, each name in it checked. @param {any} steps @param {any[]} since @param {any} part @param {string} [can] as landedOrStale takes it */
  const tried = (steps, since, part, can) => {
    const s = fresh(), p = s.tools.edit(typeof steps === 'function' ? steps(s.font.glyphs) : steps, { propose: true }).proposal;
    for (const e of since) s.tools.edit([e], { why: 'Meanwhile' });
    const was = s.font;
    /** @type {any} */
    let r;
    try { r = landedOrStale(s, p, part, can); } catch (e) { r = { refused: /** @type {Error} */ (e).message, required: /** @type {any} */ (e).required }; }
    const said = JSON.stringify([r, s.font, s.state.undoStack.at(-1)]);
    assert.doesNotMatch(said, /\b(?:n|o|v|x|q|A)\.x\b/, JSON.stringify([steps, since, part]));
    if (r.refused) assert.equal(s.font, was);
    return r.refused ?? `${r.accepted}|${r.stale}`;
  };
  for (const since of [[make('x')], [rename('v', 'x')]]) {
    for (const part of [{ glyphs: ['n'] }, { exceptGlyphs: ['x'] }]) {
      // The kerning lands whole, so a pair or a group of a record left out is refused, one the edit deletes again included.
      for (const by of [kern('x', 'v'), kern('v', 'x'), group('x', 'n')]) {
        // The name is offered where it can be picked, which one the edit deletes again cannot: the same part lands without it after the rename.
        for (const after of [[], [restore({ x: null })]]) assert.match(tried([restore({ x: rec(o) }), by, ...after, on], since, part), after.length && part.glyphs ? /which you left out, and x is another glyph's name now\. Rename that glyph and accept this again, or reject the proposal\./
          : /also changes the kerning of x, which you left out, and x is another glyph's name now\. Rename that glyph and accept x too, or reject the proposal\./);
      }
      if (part.glyphs) for (const by of [kern('x', 'v'), kern('v', 'x'), group('x', 'n')]) assert.match(tried([restore({ x: rec(o) }), by, restore({ x: null }), on], [...since, rename('x', 'q')], part), /^n\|/);
      // Where a refusal after the rename says what lands without a glyph changed since, the rename is said; with nothing to land, it is not.
      if (part.glyphs) {
        const both = [restore({ x: rec(o) }), kern('x', 'v'), on, width('o', 690)], theirs = [...since, width('n', 700)], picked = { glyphs: ['n', 'o'] };
        assert.match(tried(both, theirs, picked), /Rename that glyph and accept x too, or reject/);
        assert.match(tried(both, [...theirs, rename('x', 'q')], { glyphs: ['n', 'o', 'x'] }), /the width of n changed since .* Accept it without n, undo the later change first/);
        assert.equal(tried(both, [...theirs, rename('x', 'q')], { glyphs: ['o', 'x'] }), 'o,x|');
        assert.match(tried([...both.slice(0, 2), restore({ x: null }), ...both.slice(2)], theirs, picked), /Rename that glyph and accept this again, or reject/);
      }
      // Where n has another width since, the rename gets no further.
      if (part.glyphs) assert.match(tried([restore({ x: rec(o) }), kern('x', 'v'), restore({ x: null }), on], [...since, width('n', 700)], part), /Reject the proposal and make the edit again\./);
      for (const by of [place('n', 'x'), link, rule]) assert.match(tried([restore({ x: rec(o) }), by, on], since, part), /n uses x, which this selection leaves out, and x is another glyph's name now\. Leave n out, or rename that glyph and pick x too\./);
      assert.equal(tried([restore({ x: rec(o) }), restore({ x: rec(v) }), on], since, part), 'n|');
    }
    // A rule or a link of a glyph that is left out too is left out with it.
    for (const by of [link, rule, place('n', 'x')]) assert.equal(tried([restore({ x: rec(o) }), by, width('o', 610)], since, { glyphs: ['o'] }), 'o|');
  }
  // One the edit deletes again is asked for only where what it shows still names it: a deleteGlyph takes the kerning with it.
  for (const by of [kern('x', 'v'), group('x', 'v'), link, rule]) assert.equal(tried([restore({ x: rec(o) }), by, drop('x'), on], [make('x')], { glyphs: ['n'] }), 'n|');
  const pair = heldThenLanded([restore({ x: rec(o) }), group('x', 'v'), drop('x'), on], [make('x')], { glyphs: ['n'] });
  assert.deepEqual(pair.groups, { 'public.kern2.g': ['v'] });
  // One renamed later is asked for by the name it is shown under, and a rule by the glyph that has it.
  assert.match(tried([restore({ x: rec(o) }), kern('x', 'v'), rename('x', 'q'), on], [make('x')], { glyphs: ['n'] }), /also changes the kerning of q, which/);
  assert.equal(tried([restore({ x: rec(o), q: rec(v) }), { op: 'setAlternates', args: { defaults: ['x'], alternates: ['q'] } }], [make('x')], { glyphs: ['q'] }), 'q|');
  assert.match(tried([restore({ x: rec(o) }), place('n', 'x'), restore({ x: null }), on], [make('x')], { glyphs: ['n'] }), /n uses x, which/, 'a component stays, with no base');
  assert.equal(tried([restore({ x: rec(o) }), group('x'), drop('x'), on], [make('x')], { glyphs: ['n'] }), 'n|');
  const s = fresh(), host = s.tools.edit([restore({ x: rec(o) }), place('n', 'x')], { propose: true }).proposal;
  for (const e of [make('x'), rename('n', 'en')]) s.tools.edit([e]);
  assert.throws(() => s.tools.commit(host, { glyphs: ['n'] }), (/** @type {any} */ e) => /n \(now en\) uses x, which/.test(e.message) && e.code === 'component-broken');
  // What it says to do works: the designer's glyph gets another name, and x is picked too.
  s.tools.edit([rename('x', 'mine')]);
  assert.deepEqual(s.tools.commit(host, { glyphs: ['n', 'x'] }).stale, []);
  assert.deepEqual(Object.keys(s.font.glyphs).sort(), ['en', 'mine', 'o', 'v', 'x']);
  assert.equal(heldThenLanded((g) => [restore({ v: structuredClone(g.v) }), kern('n', 'v'), on], [rename('o', 'w')], { glyphs: ['n'] }).kerning.n.v, -33, 'v is still the glyph it was shown as');
  // Kerning with a glyph whose making is left out with it does not land on a name no glyph has.
  const moved = [restore({ o: rec(n) }), restore({ v: rec(v), 'n.alt': rec(o) }), kern('v', 'n.alt'), restore({ 'n.alt': null }), rename('o', 'n.alt')];
  assert.match(tried(moved, [rename('n', 't'), rename('o', 'n'), rename('t', 'o')], { glyphs: ['v'] }), /also changes the kerning of n\.alt, which/);
  const noted = [rename('v', 't'), make('v'), kern('n', 'v'), restore({ v: null })];
  assert.equal(tried([width('v', 510), kern('n', 'o')], noted, { glyphs: ['v'] }), 't|', 'one that is picked is not one left out');
  // One made with nothing there to delete first, and renamed, is no record at all: it lands beside the designer's.
  assert.match(heldThenLanded([restore({ x: null }), make('x'), rename('x', 'B')], [rename('v', 'x')], { glyphs: ['B'] }).glyphs, /^n=n:560 o=o:560 x=v:500 B=new:/);
  // A host the edit deletes again keeps no component, so nothing is asked for.
  assert.equal(tried([restore({ x: rec(o) }), place('n', 'x'), drop('n'), width('v', 510)], [make('x')], { glyphs: ['n', 'v'] }), 'n,v|');
  // A kerning step before the record that is left out: refused where it is about the glyph the record replaces, now called o, and not where it is about the one that has its name.
  const traded = [rename('v', 't'), rename('o', 'v'), rename('t', 'o')];
  assert.match(tried([group('v', 'o'), restore({ v: rec(o) }), on], traded, { glyphs: ['n'] }), /also changes the kerning of v \(now o\), which you left out, and v is another/);
  assert.equal(heldThenLanded([kern('n', 'o'), restore({ v: rec(o) }), on], traded, { glyphs: ['n'] }).kerning.n.v, -33);
  // A later step that is dropped with the record left out would have taken the kerning of the glyph under it away: whatever that step is, the
  // kerning would stay on that glyph, which has another name now.
  const ungroup = { op: 'setKerningGroup', args: { glyphs: ['o'], side: 'left', group: null } }, unpair = { op: 'deleteKerningPair', args: { first: 'o', second: 'v' } };
  for (const first of [group('o'), kern('o', 'v')]) {
    for (const back of [drop('o'), rename('o', 'B'), batch('o'), restore({ o: null }), first.op === 'setKerningGroup' ? ungroup : unpair]) {
      for (const since of [[rename('n', 't'), rename('o', 'n'), rename('t', 'o')], [rename('o', 'q'), rename('n', 'o')]]) {
        const says = tried([first, restore({ o: rec(n) }), back, width('v', 700)], since, { glyphs: ['v'] });
        assert.match(says, /also changes the kerning of o \(now [nq]\), which you left out, and o is another glyph's name now\. Reject the proposal and make the edit again/, JSON.stringify([first, back, since]));
      }
    }
    // The same with the name free: a part is refused, one with the record too, and the whole is stale.
    const held = [first, restore({ o: rec(n) }), width('v', 700)], renamed = [rename('o', 'q')];
    assert.match(tried(held, renamed, { glyphs: ['v'] }), /also changes the kerning of o \(now q\), which you left out: reject the proposal and make the edit again/);
    assert.match(tried(held, renamed, { glyphs: ['v', 'o'] }), /also changes the kerning of o \(now q\): reject the proposal and make the edit again/);
    assert.equal(tried(held, renamed, undefined), '|q,o,v,kerning');
  }
  // The kerning follows v to the name n, where the edit draws another glyph: that one was not shown with it, or with the group s beside its pair.
  const swapped = [rename('n', 't'), rename('v', 'n'), rename('t', 'v')], inS = { op: 'setKerningGroup', args: { glyphs: ['v'], side: 'left', group: 's' } };
  for (const steps of [[group('v'), restore({ v: rec(o), n: rec(o) })], [inS, restore({ v: rec(o), n: rec(o) }), group('v'), kern('v', 'n')]]) {
    assert.match(tried([...steps, width('o', 640)], swapped, { glyphs: ['n', 'v', 'o'] }), /also changes the kerning of n \(now v\), and n is another glyph's name now\. Reject the proposal and make the edit again/);
    assert.match(tried([...steps, width('o', 640)], swapped, undefined), /^\|.*kerning$/);
  }
  // A pair goes with either of its glyphs, so one lost with a glyph the edit deletes is no change to the other. One the designer added included.
  assert.equal(tried([width('o', 700), drop('v')], [rename('v', 't'), rename('o', 'v'), rename('t', 'o'), kern('v', 'o')], undefined), 'v,o|');
  assert.equal(tried([drop('o'), restore({ v: rec(n), o: rec(o) })], [kern('n', 'o'), rename('v', 't'), rename('o', 'v'), rename('t', 'o')], undefined), 'v,o|');
  // So is a pair the designer made with a glyph the edit renames.
  assert.equal(tried([heldSteps.batch('n'), heldSteps.sort('n.alt', 'o')], [kern('v', 'n')], undefined), 'n,n.alt|');
  // And so is one with a glyph the edit draws over: the pair stays under that name.
  assert.equal(tried((/** @type {any} */ g) => [restore({ v: structuredClone(g.o), o: rec(n) }), kern('v', 'v'), { op: 'setGlyphProperties', args: { glyph: 'n', note: 'k' } }], [kern('n', 'o'), rename('n', 'q')], undefined), 'q,o,v|');
  // The designer's kerning goes with its glyph through the edit's own renames, and a group the designer put a renamed glyph in is no change of the edit's.
  assert.equal(tried([rename('o', 'x'), rename('n', 'o')], [kern('v', 'n')], undefined), 'n,o,x|');
  assert.equal(tried([kern('o', 'v'), width('n', 700)], [rename('o', 'q'), { op: 'setKerningGroup', args: { glyphs: ['q'], side: 'right', group: 'h' } }], { glyphs: ['n'] }), 'n|');
  // The record is drawn over by the glyph's own again, which it shows changed but not kerned.
  assert.match(tried((/** @type {any} */ g) => [kern('o', 'v'), restore({ o: rec(n) }), unpair, restore({ o: { ...structuredClone(g.o), note: 'own' } }), width('v', 700)], [rename('o', 'q'), rename('n', 'o')], { glyphs: ['v'] }), /kerning of o \(now q\), which you left out/);
  // A restore that puts the kerning back whole takes that of a glyph it draws again away, as it showed.
  const cleared = { op: 'restoreProject', args: { masters: createSampleFont().masters } }, had = fresh();
  had.tools.edit([kern('n', 'v')]);
  const p = had.tools.edit([cleared, restore({ x: rec(o), n: rec(o) }), width('o', 640)], { propose: true }).proposal;
  had.tools.edit([rename('n', 'q')]);
  assert.deepEqual([had.tools.commit(p, { glyphs: ['o', 'x'] }).stale, !!had.font.glyphs.q, had.font.masters[0].kerning], [[], true, undefined]);
  // Kerning the proposal showed on the glyph goes with it to its new name, and a kerning step that is dropped with nothing left behind asks for nothing.
  assert.equal(tried([group('o'), width('v', 700)], [rename('o', 'q')], { glyphs: ['v'] }), 'v|');
  assert.equal(tried([restore({ o: rec(n) }), kern('o', 'v'), drop('o'), width('v', 700)], [rename('n', 't'), rename('o', 'n'), rename('t', 'o')], { glyphs: ['v'] }), 'v|');
  // B is left out because the range's A is the designer's now, and no glyph has the name B: picking it too lands.
  for (const [by, says] of /** @type {[any, RegExp][]} */ ([[kern('B', 'n'), /also changes the kerning of B, which you left out: accept it too, or reject/], [place('n', 'B'), /n uses B, which this selection leaves out\. Include B, or revise/]])) {
    const range = [{ op: 'createGlyphs', args: { chars: 'A-B' } }, by, on];
    assert.match(tried(range, [make('A')], { glyphs: ['n'] }), says);
    assert.match(tried(range, [make('A')], { glyphs: ['n', 'B'] }), /^(n,B|B,n)\|$/);
  }
  // A step that names no glyph stays with the one left out.
  assert.equal(tried([drop('n'), range, { op: 'setWidth', args: { width: 700 } }], [make('A')], { glyphs: ['n'] }), 'n|');
  // A step that also draws in a picked glyph is not left out with the new one.
  assert.match(tried([{ op: 'convertPathsToComponent', args: { glyph: 'n', paths: ['p1'], name: 'x' } }, on], [make('x')], { glyphs: ['n'] }), /^\|n/);
  // One made and renamed lands under the later name, and what the edit does then with the first name is not about it.
  const all = { op: 'renameGlyphs', args: { glyphs: ['x'], find: 'x', replace: 'B' } };
  for (const by of [rename('x', 'B'), all]) assert.match(heldThenLanded([restore({ x: rec(o) }), by, restore({ x: null })], [make('x')], { glyphs: ['B'] }).glyphs, / B=new:560/);
  const aside = [rename('v', 't'), rename('n', 'v'), rename('t', 'n')];
  assert.match(tried([restore({ v: null }), make('v'), rename('v', 'B')], aside, { glyphs: ['B'] }), /^\|B/, 'a glyph an operation makes is not made under the later one');
  assert.match(heldThenLanded([restore({ x: rec(v) }), drop('o'), rename('x', 'o')], [make('x')], { glyphs: ['o'] }).glyphs, / o=new:500/);
  // Two records under one name, the first a glyph's own: the last one counts. The deleted v is not put back (#987).
  const said = '$p1 is stale: v was deleted since it was proposed, and accepting it would undo that. Accept it without v, undo the later change first, or reject the proposal and make the edit again on the font as it is now. Nothing changed; $p1 is still open.';
  for (const [part, want] of /** @type {[any, string][]} */ ([[{ glyphs: ['o'] }, 'o|'], [{ exceptGlyphs: ['v'] }, 'o|'], [{ glyphs: ['o', 'v'] }, ''], [{}, '']])) {
    assert.equal(tried((/** @type {any} */ g) => [restore({ o: rec(g.n), v: structuredClone(g.o) }), restore({ v: structuredClone(g.v) })], [drop('v'), rename('n', 'v')], part), want || said);
  }
  // A copy of a glyph that is gone since is a new glyph, as it was shown.
  assert.match(heldThenLanded((g) => [restore({ n: structuredClone(g.n), o: structuredClone(g.n) }), width('v', 510)], [drop('n'), rename('v', 'n')], { glyphs: ['o'] }).glyphs, /^o=new:560 n=v:500$/);
  assert.equal(heldThenLanded((g) => [restore({ v: { ...structuredClone(g.v), note: 'Back' } })], [drop('v')]).undoes, 'v was deleted', 'its own record would give it back');
  assert.equal(heldThenLanded((g) => [restore({ v: rec(g.o), x: structuredClone(g.v) })], [drop('v')]).undoes, 'v was deleted', 'so would one that moves it');
  // A glyph left out is not made where the picked one goes.
  const gone = heldThenLanded([drop('v'), { op: 'createGlyph', args: { glyph: 'q' } }, restore({ q: rec(o) })], [rename('v', 'q')], { exceptGlyphs: ['n', 'q'] });
  assert.deepEqual([gone.accepted, gone.glyphs], ['q', 'n=n:560 o=o:560']);
  // One made and renamed takes the kerning of its first name along: left behind, it is refused as it is in a font nobody changed.
  const k = (/** @type {any[]} */ since) => {
    const s = fresh(); s.tools.edit([kern('n', 'o')]);
    const p = s.tools.edit([restore({ n: rec(o) }), rename('n', 'x')], { propose: true }).proposal;
    for (const e of since) s.tools.edit([e]);
    assert.throws(() => s.tools.commit(p, { glyphs: ['x'] }), /also changes the kerning of n, which you left out/);
  };
  k([]); k([rename('v', 't'), rename('n', 'v'), rename('t', 'n')]);
});

test('a held restore does not give the kerning of a glyph left out to another that has its name since (#731)', async () => {
  const { rename, kern, make } = heldSteps;
  /** A restore that brings x and its kerning back and sets n, held for the agent, and the designer's step meanwhile. @param {any} since @param {string[]} [before] @param {string} [pair] */
  const held = async (since, before = [], pair = 'first=x second=o') => {
    const { session: s, run } = setup();
    for (const line of ['edit createGlyph glyph=x', `edit setKerningPair ${pair} value=-33`, 'edit setWidth width=640 --glyph n', 'checkpoint base', 'edit setWidth width=560 --glyph n', 'edit deleteGlyph glyph=x', ...before]) await run(line);
    s.state.font = { ...s.font, settings: { ...s.font.settings, agent: { ...s.font.settings?.agent, alwaysPropose: ['restoreProject', 'restoreGlyphs'] } } };
    await s.asCaller('agent', () => run('restore base'));
    const p = /** @type {string} */ ([...s.state.proposals.keys()].pop());
    assert.deepEqual([s.state.proposals.get(p).steps.map((/** @type {any} */ e) => e.op), Object.keys(s.state.proposals.get(p).after)], [['restoreProject', 'restoreGlyphs'], ['n', 'x']]);
    for (const e of since) s.tools.edit([e]);
    return { s, p };
  };
  for (const since of [[make('x')], [rename('v', 'x')]]) {
    for (const part of [{ glyphs: ['n'] }, { exceptGlyphs: ['x'] }]) {
      const { s, p } = await held(since), was = s.font;
      assert.throws(() => s.tools.commit(p, part), /also changes the kerning of x, which you left out, and x is another glyph's name now\. Rename that glyph and accept x too, or reject the proposal\. Nothing changed/);
      assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
      s.tools.edit([rename('x', 'mine')]);
      assert.deepEqual(s.tools.commit(p, { glyphs: ['n', 'x'] }).stale, []);
      assert.deepEqual([s.font.masters[0].kerning, s.font.glyphs.n.layers['m-light'].width, !!s.font.glyphs.mine], [{ x: { o: -33 } }, 640, true]);
    }
  }
  // For a glyph the restore draws again, which has another name now, the kerning goes to that name and not to the new x.
  const own = await held([rename('x', 'old'), make('x')], ['undo', 'edit setWidth width=700 --glyph x', 'edit deleteKerningPair first=x second=o']);
  assert.deepEqual(own.s.tools.commit(own.p, { glyphs: ['n'] }).accepted, ['n']);
  assert.deepEqual(own.s.font.masters[0].kerning, { old: { o: -33 } }, 'a part without it lands the kerning whole');
  own.s.tools.history('undo');
  // The second glyph of a pair counts as the first does, and where nobody took the name the pick it asks for lands.
  const second = await held([make('x')], [], 'first=o second=x');
  assert.throws(() => second.s.tools.commit(second.p, { glyphs: ['n'] }), /kerning of x, which you left out, and x is another/);
  const still = await held([heldSteps.width('v', 510)]);
  assert.throws(() => still.s.tools.commit(still.p, { glyphs: ['n'] }), /also changes the kerning of x, which you left out: accept it too, or reject/);
  // A pair with another value, or in the Bold alone, is a change to it.
  const other = await held([make('x'), { op: 'setKerningPair', args: { first: 'x', second: 'o', value: -7 } }]);
  assert.throws(() => other.s.tools.commit(other.p, { glyphs: ['n'] }), /kerning of x, which you left out, and x is another/);
  const bold = await held([make('x')], [], 'first=x second=o --master Bold');
  assert.ok(!bold.s.state.proposals.get(bold.p).masters.after[0].kerning?.x && bold.s.state.proposals.get(bold.p).masters.after[1].kerning.x);
  assert.throws(() => bold.s.tools.commit(bold.p, { glyphs: ['n'] }), /kerning of x, which you left out, and x is another/);
  // Kerning the glyph there has already is no change to it, and neither is a restore that brings none back.
  const same = await held([make('x'), kern('x', 'o')]);
  assert.deepEqual(same.s.tools.commit(same.p, { glyphs: ['n'] }).accepted, ['n']);
});

test('a held restore puts kerning, groups and swaps back on the glyphs that had them, whatever they are called now (#731)', async () => {
  const { rename, drop, kern, group, make, width } = heldSteps;
  const unkern = { op: 'deleteKerningPair', args: { first: 'n', second: 'o' } }, ungroup = { op: 'setKerningGroup', args: { glyphs: ['n', 'o'], side: 'left', group: null } };
  const swaps = { op: 'setDerivedStyle', args: { target: 'Light', recipe: { angle: 9, swaps: [['n', 'v']] } } };
  /** The first master's kerning and groups, and the swaps, after a held restore of a checkpoint. @param {any[]} saved @param {any[]} changed @param {any[]} since @param {any} [part] */
  const back = async (saved, changed, since, part) => {
    const { session: s, run } = setup();
    for (const e of saved) s.tools.edit([e]);
    await run('checkpoint base');
    for (const e of changed) s.tools.edit([e]);
    s.state.font = { ...s.font, settings: { ...s.font.settings, agent: { ...s.font.settings?.agent, alwaysPropose: ['restoreProject', 'restoreGlyphs'] } } };
    await s.asCaller('agent', () => run('restore base'));
    const p = /** @type {string} */ ([...s.state.proposals.keys()].pop());
    for (const e of since) s.tools.edit([e]);
    const r = orUndoes(s, p, () => s.tools.commit(p, part));
    if ('undoes' in r) return r.undoes;
    assert.deepEqual(r.stale, []);
    const [{ kerning = {}, groups = {} }] = s.font.masters;
    return [kerning, groups, .../** @type {any[]} */ (Object.values(s.font.settings.font.derivedStyles ?? {})).map((r) => r.swaps)];
  };
  // o is not shown: only n and v are. The pair used to land under o, a name no glyph had, and oh lost its kerning.
  const more = [unkern, width('v', 600), width('n', 600)];
  assert.deepEqual(await back([kern('n', 'o')], more, [rename('o', 'oh')]), [{ n: { oh: -33 } }, {}]);
  assert.deepEqual(await back([kern('n', 'o')], more, [rename('o', 'oh'), make('o')]), [{ n: { oh: -33 } }, {}], 'and not on a new glyph with its old name');
  assert.deepEqual(await back([group('n', 'o')], [ungroup, width('v', 600)], [rename('o', 'oh')]), [{}, { 'public.kern2.g': ['n', 'oh'] }]);
  // One it shows, picked or left out.
  for (const part of [undefined, { glyphs: ['n'] }, { glyphs: ['v'] }]) assert.deepEqual(await back([kern('n', 'o')], more, [rename('n', 'en')], part), [{ en: { o: -33 } }, {}]);
  // A pair the restore leaves as it is no longer makes it stale.
  assert.deepEqual(await back([kern('n', 'o'), kern('v', 'n')], [{ op: 'deleteKerningPair', args: { first: 'v', second: 'n' } }], [rename('o', 'oh')]), [{ n: { oh: -33 }, v: { n: -33 } }, {}]);
  // A glyph gone since takes its pairs with it, and one that has its name now gets none. One the restore shows is not put back (#987).
  for (const since of [[drop('o')], [drop('o'), rename('v', 'o')]]) assert.deepEqual(await back([kern('n', 'o'), group('n', 'o')], [unkern], since), [{}, { 'public.kern2.g': ['n'] }]);
  assert.deepEqual(await back([kern('n', 'o')], [width('o', 600), drop('o')], [rename('n', 'en')]), [{ en: { o: -33 } }, {}]);
  assert.deepEqual(await back([kern('n', 'v')], [{ op: 'deleteKerningPair', args: { first: 'n', second: 'v' } }, width('v', 600)], [drop('v')]), 'v was deleted');
  // The checkpoint's n is the glyph it draws there again, not the one that had the name when it was proposed.
  assert.deepEqual(await back([kern('n', 'v')], [{ op: 'deleteKerningPair', args: { first: 'n', second: 'v' } }, rename('n', 't'), rename('o', 'n'), rename('t', 'o')], [rename('n', 'q')]), [{ n: { v: -33 } }, {}]);
  assert.deepEqual(await back([swaps, kern('n', 'o')], [unkern], [rename('v', 'vee')]), [{ n: { o: -33 } }, {}, [['n', 'vee']]]);
});

/** A checkpoint's restore held for the agent, and the designer's steps after it. @param {any[]} saved @param {any[]} changed since the checkpoint @param {any[]} since */
async function heldRestore(saved, changed, since) {
  const { session: s, run } = setup();
  for (const e of saved) s.tools.edit([e]);
  await run('checkpoint base');
  for (const e of changed) s.tools.edit([e]);
  s.state.font = { ...s.font, settings: { ...s.font.settings, agent: { ...s.font.settings?.agent, alwaysPropose: ['restoreProject', 'restoreGlyphs'] } } };
  await s.asCaller('agent', () => run('restore base'));
  const p = /** @type {string} */ ([...s.state.proposals.keys()].pop());
  for (const e of since) s.tools.edit([e]);
  return { s, p };
}

test('a held restore that follows a rename keeps the pair the designer made meanwhile, whole or in part, and undo gives it back (#731, #972)', async () => {
  const { width, rename, make, kern } = heldSteps, un = (/** @type {string} */ first, /** @type {string} */ second) => ({ op: 'deleteKerningPair', args: { first, second } });
  const own = [[make('x'), kern('x', 'o'), width('n', 640)], [width('n', 560), width('x', 700), un('x', 'o')]], mine = (/** @type {string} */ first, /** @type {string} */ second) => ({ op: 'setKerningPair', args: { first, second, value: -77 } });
  for (const [saved, changed, since, part, want] of /** @type {[any[], any[], any[], any, any][]} */ ([
    // The restore adds v n alone.
    [[kern('n', 'o'), kern('v', 'n')], [un('v', 'n')], [rename('o', 'oh'), mine('v', 'v')], undefined, { n: { oh: -33 }, v: { v: -77, n: -33 } }],
    // Its n is the glyph called en now, not the one that has taken the name.
    [[kern('n', 'o')], [un('n', 'o')], [rename('n', 'en'), rename('v', 'n'), mine('n', 'n')], undefined, { n: { n: -77 }, en: { o: -33 } }],
    // It draws x again, which is old now, and the pair is on the new x or on old.
    [...own, [rename('x', 'old'), make('x'), mine('x', 'o')], { glyphs: ['n'] }, { x: { o: -77 }, old: { o: -33 } }],
    [...own, [rename('x', 'old'), make('x'), mine('old', 'v')], { glyphs: ['n'] }, { old: { v: -77, o: -33 } }],
  ])) {
    const { s, p } = await heldRestore(saved, changed, since), was = s.font.masters;
    assert.deepEqual(s.tools.commit(p, part).stale, []);
    assert.deepEqual(s.font.masters[0].kerning, want);
    s.tools.history('undo');
    assert.deepEqual(s.font.masters, was);
  }
});

test('a refused accept says to rename a glyph, or to pick others, only where that gets it further (#1005)', async () => {
  const { rename, make, drop, width, kern } = heldSteps, says = (/** @type {any} */ s, /** @type {string} */ p, /** @type {any} */ part) => { try { return s.tools.commit(p, part); } catch (e) { return /** @type {Error} */ (e).message; } };
  // A restore gives x its old name v back, which a new glyph has. A pair of the two goes stray once that one is renamed, so the rename is not asked for.
  const swap = [rename('v', 'x'), make('v')];
  for (const [since, part] of /** @type {[any[], any][]} */ ([[[kern('x', 'v')], { exceptGlyphs: ['x'] }], [[kern('v', 'x')], {}], [[kern('v', 'x')], { glyphs: ['v'] }]])) {
    const { s, p } = await heldRestore([], swap, since), was = s.font, said = says(s, p, part);
    assert.match(said, /also changes the kerning of v, and v is another glyph's name now\. Reject the proposal and make the edit again\. Nothing changed/, JSON.stringify([since, part]));
    assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
  }
  // With another pair it is, and works; so does one that asks for another pick after it, and one left out by the only name given.
  for (const [saved, changed, since, part, name, then] of /** @type {[any[], any[], any[], any, string, any][]} */ ([
    [[kern('n', 'o')], [drop('n'), width('v', 531)], [rename('o', 'n'), kern('v', 'v')], { glyphs: ['v'] }, 'n', { glyphs: ['v', 'n'] }],
    [[drop('n')], [rename('v', 'q')], [make('v'), kern('v', 'q')], { glyphs: ['v'] }, 'v', { glyphs: ['v', 'q'] }],
    [[kern('n', 'o')], [drop('n'), width('v', 531)], [rename('o', 'n'), kern('v', 'v')], { exceptGlyphs: ['n'] }, 'n', {}],
  ])) {
    const { s, p } = await heldRestore(saved, changed, since), said = says(s, p, part);
    assert.match(said, new RegExp(`${name} is another glyph's name now\\. Rename that glyph and accept ${name} too`), JSON.stringify([changed, since, part]));
    s.tools.edit([rename(name, 'mine')]);
    assert.ok(s.tools.commit(p, then).undoLabel);
  }
  // A pick that needs another beside it is offered with it where the two land, and not at all where they do not.
  const held = (/** @type {any[]} */ steps, /** @type {any[]} */ since, /** @type {any[]} */ first = []) => { const s = fresh(); for (const e of first) s.tools.edit([e]); const p = s.tools.edit(steps, { propose: true }).proposal; for (const e of since) s.tools.edit([e]); return { s, p }; };
  const two = held([rename('n', 'x'), drop('v')], [drop('v')]);
  assert.match(says(two.s, two.p, { glyphs: ['n', 'v', 'x'] }), /Pick from those that can \(n with x\), or reject it/);
  assert.deepEqual(two.s.tools.commit(two.p, { glyphs: ['n', 'x'] }).accepted.sort(), ['n', 'x']);
  // One picked glyph is gone since as well: the refusal after the rename says which of the others land.
  const made = fresh(); made.tools.edit([make('x')]);
  const restoring = [heldSteps.restore({ x: made.font.glyphs.x }), kern('x', 'n'), width('o', 640), width('v', 640)];
  for (const part of [{ glyphs: ['o', 'v'] }, { exceptGlyphs: ['x', 'n'] }]) {
    const { s, p } = held(restoring, [make('x'), drop('v')]);
    assert.match(says(s, p, part), /x is another glyph's name now\. Rename that glyph and accept x too/, JSON.stringify(part));
    s.tools.edit([rename('x', 'mine')]);
    assert.match(says(s, p, { glyphs: ['o', 'v', 'x'] }), /Pick from those that can \(o with x/);
    assert.ok(s.tools.commit(p, { glyphs: ['o', 'x'] }).undoLabel);
  }
  // With only x left out, "accept x too" would be the whole edit, which closes with nothing landed.
  const all = held(restoring, [make('x'), drop('v')]);
  assert.match(says(all.s, all.p, { exceptGlyphs: ['x'] }), /x is another glyph's name now\. Reject the proposal/);
  // An x that the edit deletes again cannot be picked, so the same accept is tried without the glyph that is gone.
  const again = held([restoring[0], kern('x', 'n'), heldSteps.restore({ x: null }), width('o', 640), width('v', 640)], [make('x'), drop('v')]);
  assert.match(says(again.s, again.p, { glyphs: ['o', 'v'] }), /x is another glyph's name now\. Rename that glyph and accept this again/);
  again.s.tools.edit([rename('x', 'mine')]);
  assert.match(says(again.s, again.p, { glyphs: ['o', 'v'] }), /Pick from those that can \(o\)/);
  assert.ok(again.s.tools.commit(again.p, { glyphs: ['o'] }).undoLabel);
  // A picked name that a glyph gets is gone with that glyph.
  const newly = held([restoring[0], kern('x', 'n'), width('v', 640), rename('o', 'q')], [make('x'), drop('o')]);
  assert.match(says(newly.s, newly.p, { glyphs: ['v', 'q'] }), /x is another glyph's name now\. Rename that glyph and accept x too/);
  newly.s.tools.edit([rename('x', 'mine')]);
  assert.match(says(newly.s, newly.p, { glyphs: ['v', 'q', 'x'] }), /Pick from those that can \(.*v with x/);
  assert.ok(newly.s.tools.commit(newly.p, { glyphs: ['v', 'x'] }).undoLabel);
  // Where every glyph picked is gone, no rename lands any of it.
  const lost = held(restoring, [make('x'), drop('v')]);
  assert.match(says(lost.s, lost.p, { glyphs: ['v'] }), /x is another glyph's name now\. Reject the proposal/);
  // Nothing lands as the font is, but the designer can still change it, so the proposal stays open.
  const none = held([drop('n'), rename('o', 'n')], [drop('n')]), was = none.s.font;
  assert.match(says(none.s, none.p, { glyphs: ['n'] }), /nothing of this selection can land: .* \(n, kerning\)\. No other pick that was tried can land\. Reject it and make the edit again\. Nothing changed/);
  assert.deepEqual([none.s.font === was, none.s.state.proposals.size], [true, 1]);
  // Kerning asks for its glyph in the same way, and a pick that can only be rejected is not offered.
  const kerned = held([drop('o'), drop('v'), rename('n', 'x')], [drop('v')], [kern('o', 'o')]);
  assert.match(says(kerned.s, kerned.p, { exceptGlyphs: ['n'] }), /Pick from those that can \(.*\bo\b.*\), or/);
  const dead = held([drop('n'), rename('o', 'x')], [rename('v', 'q'), { op: 'setKerningPair', args: { first: 'o', second: 'o', value: -44 } }, rename('n', 'x')], [kern('o', 'n')]);
  assert.match(says(dead.s, dead.p, { exceptGlyphs: ['n'] }), /No other pick that was tried can land\. Reject it/);
  // How the tries are used, with an answer given to each: v is gone, so an accept of it asks what else can land.
  const answered = (/** @type {(glyphs: string[]) => any} */ answer) => {
    const steps = ['v', 'n', 'o', 'x'].map((g) => width(g, 640)), { s, p } = held(steps, [drop('v')], [make('x')]), { commit } = s.tools;
    let tries = 0;
    s.tools.commit = (/** @type {any} */ id, /** @type {any} */ opts) => { if (!opts.trial) return commit(id, opts); tries += 1; return answer(opts.glyphs); };
    return { said: says(s, p, { glyphs: ['v'] }), tries };
  };
  const asks = (/** @type {string[]} */ required, code = 'atomic-group') => { throw Object.assign(new Error(code), { code, required }); }, stale = { undoLabel: null, stale: [] };
  // Those left out, once v is picked too, are one offer.
  assert.match(answered((g) => (g.includes('v') ? { undoLabel: 'x', stale: [] } : asks(['v']))).said, /Pick from those that can \(n with o with x with v\), or/);
  // Each try runs the edit again, so no more are followed than are tried one by one.
  assert.equal(answered((g) => (g.length > 5 ? stale : asks([`${g.length}`]))).tries, 1 + 4 + 4);
  // A later change to undo is said before that no pick can land.
  assert.equal(answered((g) => (g.length > 1 ? stale : asks([], g[0] === 'n' ? 'stale-glyphs' : 'stale'))).said, 'stale-glyphs');
  assert.equal(answered((g) => (g.length > 1 ? stale : g[0] === 'n' ? asks([], 'stale-glyphs') : asks(['v'], g[0] === 'v' ? 'stale' : 'atomic-group'))).said, 'stale-glyphs');
});

test('two glyphs of a checkpoint that come to one name keep their kerning apart, whichever was saved first (#731)', async () => {
  const { width, rename, make, drop, group } = heldSteps, kern = (/** @type {string} */ first, /** @type {string} */ second, value = -10) => ({ op: 'setKerningPair', args: { first, second, value } });
  // x is gone since the checkpoint, so the restore makes it again; the designer has called o x meanwhile.
  const back = (/** @type {any[]} */ saved, /** @type {any[]} */ more = [], /** @type {any[]} */ changed = []) => heldRestore([make('x'), ...saved, width('n', 640)], [width('n', 560), drop('x'), ...changed], [rename('o', 'x'), ...more]);
  const pairs = [[kern('x', 'n'), kern('o', 'v')], [kern('x', 'n'), kern('o', 'n', -20)], [kern('n', 'x'), kern('n', 'o', -20)]];
  for (const saved of [...pairs, ...pairs.map((two) => [...two].reverse()), [group('x', 'o')]]) for (const more of [[], [kern('v', 'x', -77)]]) {
    const { s, p } = await back(saved, more), was = s.font;
    assert.throws(() => s.tools.commit(p, { glyphs: ['n'] }), /also changes the kerning of x, which you left out, and x is another glyph's name now\. Rename that glyph and accept x too, or reject the proposal\. Nothing changed/, JSON.stringify([saved, more]));
    assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
    assert.throws(() => s.tools.commit(p), /also changes the kerning of x, and x is another glyph's name now\. Rename that glyph and accept x too/, 'nor whole');
    // What it asks for lands, with each glyph's own.
    s.tools.edit([rename('x', 'mine')]);
    assert.deepEqual(s.tools.commit(p, { glyphs: ['n', 'x'] }).stale, []);
    const [{ kerning = {}, groups = {} }] = s.font.masters;
    if (saved.length === 1) assert.deepEqual(groups, { 'public.kern2.g': ['mine', 'x'] });
    else for (const { args: { first, second, value } } of saved) assert.equal(kerning[first === 'o' ? 'mine' : first]?.[second === 'o' ? 'mine' : second], value, JSON.stringify([saved, more, kerning]));
    assert.equal(kerning.v?.mine, more.length ? -77 : undefined, 'and what the designer made');
  }
  // A name no glyph had, with a pair a deleted glyph left, puts none on the one that has the name now, and takes none from it.
  const { restore } = heldSteps, un = { op: 'deleteKerningPair', args: { first: 'v', second: 'n' } };
  for (const saved of [[kern('x', 'n'), kern('o', 'v')], [kern('o', 'v'), kern('x', 'n')]]) {
    const left = await heldRestore([make('x'), ...saved, kern('v', 'n'), restore({ x: null })], [un], [rename('o', 'x')]), was = left.s.font.masters[0].kerning;
    assert.deepEqual(left.s.tools.commit(left.p).stale, []);
    assert.deepEqual(left.s.font.masters[0].kerning, { ...was, v: { n: -10 } });
  }
  // A restore of the project with no glyphs beside it follows a name nothing is kerned under any more.
  const alone = fresh(), [light, ...rest] = alone.font.masters;
  const q = alone.tools.edit([{ op: 'restoreProject', args: { masters: [{ ...light, kerning: { n: { o: -33 } } }, ...rest] } }], { propose: true }).proposal;
  alone.tools.edit([rename('o', 'oh')]);
  assert.deepEqual(alone.tools.commit(q).stale, []);
  assert.deepEqual(alone.font.masters[0].kerning, { n: { oh: -33 } });
  // A derived style that the restore leaves alone stays as the rename left it, and a swap it puts back goes with a glyph gone since.
  const swaps = { op: 'setDerivedStyle', args: { target: 'Light', recipe: { angle: 9, swaps: [['x', 'o']] } } };
  const plain = { op: 'setDerivedStyle', args: { target: 'Light', recipe: { angle: 9 } } }, other = { ...swaps, args: { ...swaps.args, recipe: { angle: 9, swaps: [['n', 'v'], ['n', 'o']] } } };
  const gone = await heldRestore([other], [plain], [drop('v')]);
  assert.deepEqual(gone.s.tools.commit(gone.p).stale, []);
  assert.deepEqual(Object.values(gone.s.font.settings.font.derivedStyles).map((/** @type {any} */ x) => x.swaps), [[['n', 'o']]]);
  const { s, p } = await back([swaps, kern('v', 'n')], [], [un]), recipes = structuredClone(s.font.settings.font.derivedStyles);
  assert.deepEqual(s.tools.commit(p, { glyphs: ['n'] }).stale, []);
  assert.deepEqual([s.font.settings.font.derivedStyles, s.font.masters[0].kerning], [recipes, { v: { n: -10 } }]);
});

test('an accept never undoes what the designer has done to the kerning or the project since: it is kept, or the accept says so and stays open (#972)', async () => {
  const { group, width, rename, drop, make } = heldSteps;
  const kern = (/** @type {string} */ first, /** @type {string} */ second, /** @type {number} */ value) => ({ op: 'setKerningPair', args: { first, second, value } });
  const un = (/** @type {string} */ first, /** @type {string} */ second) => ({ op: 'deleteKerningPair', args: { first, second } });
  const pairs = (/** @type {any} */ s) => {
    const [{ kerning = {}, groups = {} }] = s.font.masters;
    return Object.fromEntries([...Object.entries(kerning).flatMap(([a, row]) => Object.entries(/** @type {any} */ (row)).map(([b, v]) => [`${a} ${b}`, v])), ...Object.entries(groups)].sort(([a], [b]) => (a < b ? -1 : 1)));
  };
  const lands = (/** @type {any} */ s, /** @type {string} */ p, /** @type {any} */ want, /** @type {string} */ said = '') => {
    const was = s.font;
    if (!said) { assert.deepEqual(s.tools.commit(p).stale, []); return assert.deepEqual(pairs(s), want, said); }
    assert.throws(() => s.tools.commit(p), (/** @type {any} */ e) => {
      assert.equal(e.message, `${p} is stale: ${said} changed since it was proposed, and accepting it would undo that. Reject it and make the edit again on the font as it is now. Nothing changed; ${p} is still open.`);
      return e.code === 'stale-metadata';
    });
    assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
  };
  /** A held restore of a checkpoint. @param {any[]} saved @param {any[]} changed */
  const restore = async (saved, changed) => {
    const { session: s, run } = setup();
    for (const e of saved) s.tools.edit([e]);
    await run('checkpoint base');
    for (const e of changed) s.tools.edit([e]);
    s.state.font = { ...s.font, settings: { ...s.font.settings, agent: { ...s.font.settings?.agent, alwaysPropose: ['restoreProject', 'restoreGlyphs'] } } };
    await s.asCaller('agent', () => run('restore base'));
    return { s, p: /** @type {string} */ ([...s.state.proposals.keys()].pop()) };
  };
  // At the checkpoint: n o, v v and v in the group g. Since then n o was deleted and v n made, so the restore changes those two.
  const saved = [kern('n', 'o', -10), kern('v', 'v', -11), group('v')], changed = [un('n', 'o'), kern('v', 'n', -5), width('v', 600)];
  const G = 'public.kern2.g', back = { 'n o': -10, 'v v': -11, [G]: ['v'] };
  for (const [since, want, said] of /** @type {[any[], any, string?][]} */ ([
    [[], back],
    [[kern('v', 'o', -77)], { ...back, 'v o': -77 }],
    [[kern('v', 'v', -21)], { ...back, 'v v': -21 }],
    [[un('v', 'v')], { 'n o': -10, [G]: ['v'] }],
    [[group('n')], { ...back, [G]: ['v', 'n'] }],
    [[{ op: 'setKerningGroup', args: { glyphs: ['v'], side: 'left', group: 'h' } }], { ...back, [G]: undefined, 'public.kern2.h': ['v'] }],
    [[kern('n', 'o', -10)], back], // the same as the restore makes it
    [[un('v', 'n')], back],
    [[kern('n', 'o', -20)], null, 'the kerning of n o'],
    [[kern('v', 'n', -6)], null, 'the kerning of v n'],
    // By glyph, whatever it is called now.
    [[kern('o', 'v', -77), rename('o', 'oh')], { 'n oh': -10, 'v v': -11, 'oh v': -77, [G]: ['v'] }],
    [[make('x'), kern('x', 'n', -7)], { ...back, 'x n': -7 }],
    [[drop('o')], { 'v v': -11, [G]: ['v'] }],
  ])) {
    const { s, p } = await restore(saved, changed);
    for (const e of since) s.tools.edit([e]);
    lands(s, p, want && Object.fromEntries(Object.entries(want).filter(([, v]) => v)), said);
  }
  // The master the restore calls Bold again meets one the designer has called so since: two of one name, so it stays open.
  const master = (/** @type {string} */ m, /** @type {string} */ name) => ({ op: 'setMaster', args: { master: m, name } });
  const twins = await restore(saved, [master('Bold', 'Heavy')]);
  twins.s.tools.edit([master('Light', 'Bold')]);
  const were = twins.s.font;
  assert.throws(() => twins.s.tools.commit(twins.p), (/** @type {any} */ e) => e.code === 'stale-designspace' && /two with one name or place\. Reject it .* is still open\.$/.test(e.message));
  assert.deepEqual([twins.s.font === were, twins.s.state.proposals.has(twins.p)], [true, true]);
  // A glyph the restore puts in a group and the designer has put in another; a pair with a group the restore empties.
  const moved = await restore([group('o')], [{ op: 'setKerningGroup', args: { glyphs: ['o'], side: 'left', group: null } }]);
  moved.s.tools.edit([{ op: 'setKerningGroup', args: { glyphs: ['o'], side: 'left', group: 'h' } }]);
  lands(moved.s, moved.p, null, 'the kerning group of o');
  const emptied = await restore([], [group('o')]);
  emptied.s.tools.edit([kern('n', '@g', -9)]);
  lands(emptied.s, emptied.p, null, 'the kerning of n g');
  // A restore that changed no project field, and gives a glyph its old name back: the pair goes with it.
  const named = await restore([], [rename('n', 'en')]);
  assert.deepEqual(named.s.state.proposals.get(named.p).steps.map((/** @type {any} */ e) => e.op), ['restoreGlyphs']);
  named.s.tools.edit([kern('en', 'o', -9)]);
  lands(named.s, named.p, { 'n o': -9 });
  // The steps that set one pair or one glyph's group say so too; scaling works on what there is.
  for (const [step, since, want, said] of /** @type {[any, any, any, string?][]} */ ([
    [kern('n', 'o', -50), kern('n', 'o', -20), null, 'the kerning of n o'],
    [kern('n', 'o', -50), un('n', 'o'), null, 'the kerning of n o'],
    [un('n', 'o'), kern('n', 'o', -20), null, 'the kerning of n o'],
    [group('v', 'o'), { op: 'setKerningGroup', args: { glyphs: ['v'], side: 'left', group: 'h' } }, null, 'the kerning group of v'],
    [kern('n', 'o', -50), kern('v', 'o', -20), { ...back, 'n o': -50, 'v o': -20 }],
    [group('o'), group('n'), { ...back, [G]: ['v', 'n', 'o'] }],
    [{ op: 'transformKerning', args: { factor: 2 } }, kern('n', 'o', -20), { ...back, 'n o': -40, 'v v': -22 }],
  ])) {
    const s = fresh();
    for (const e of saved) s.tools.edit([e]);
    const p = /** @type {string} */ (s.tools.edit([step], { propose: true }).proposal);
    s.tools.edit([since]);
    lands(s, p, want, said);
  }
  // The rest a restore sets back whole.
  const fields = (/** @type {any} */ s) => { const f = s.font, [m] = f.masters; return [f.familyName, m.name, m.metrics.xHeight, m.ufo?.fontinfo?.openTypeOS2TypoAscender, m.ufo?.lib?.['com.stemma.featuresFromNames'], f.settings.font.derivedStyles, f.designspace?.instances?.length]; };
  const { s, p } = await restore(saved, changed);
  for (const st of [{ op: 'setFamilyName', args: { familyName: 'Mine' } }, { op: 'setMaster', args: { master: 'Light', name: 'Thin', metrics: { xHeight: 511 } } }, { op: 'setLineMetrics', args: { typoAscender: 811 } },
    { op: 'setFeaturesFromNames', args: { tags: ['smcp'] } }, { op: 'setDerivedStyle', args: { target: 'Thin', recipe: { angle: 9 } } }, { op: 'addInstance', args: { styleName: 'Medium', location: { wght: 500 } } }]) s.tools.edit([st]);
  const mine = fields(s);
  lands(s, p, back);
  assert.deepEqual(fields(s), mine);
  s.tools.history('undo');
  assert.deepEqual([fields(s), pairs(s)], [mine, { 'v n': -5, 'v v': -11, [G]: ['v'] }]);
  const added = await restore(saved, changed);
  added.s.tools.commit(added.s.tools.edit([{ op: 'addMaster', args: { name: 'Mid', from: 'Light', location: { wght: 500 } } }], { propose: true }).proposal);
  lands(added.s, added.p, null, 'the masters');
});

test('an accept never takes back what the designer did to a glyph since: it says what, changes nothing and stays open, and lands once that is undone (#987)', async () => {
  const { width, rename, drop, make } = heldSteps, node = (/** @type {number} */ dx, glyph = 'n') => ({ op: 'moveNodes', glyph, args: { ids: ['n2'], dx, dy: 0 } });
  const steps = (/** @type {any} */ g) => ({ op: 'restoreGlyphs', args: { glyphs: g } }), codes = (/** @type {string} */ u) => ({ op: 'setUnicodes', args: { glyph: 'n', unicodes: [u] } });
  const copy = (/** @type {any} */ g, /** @type {(l: any) => void} */ fn) => { const c = structuredClone(g); fn(c.layers['m-light']); return c; };
  const bearing = (/** @type {any} */ args) => ({ op: 'setSidebearings', glyph: 'n', args }), handle = (/** @type {number} */ x) => ({ op: 'moveHandle', glyph: 'n', args: { id: 'h5', x, y: 440 } });
  const shift = (/** @type {number} */ dx, ids = ['n2', 'n3', 'n4']) => ({ op: 'moveNodes', glyph: 'n', args: { ids, dx, dy: 0 } });
  const ALL = fresh().font.glyphs.n.layers['m-light'].paths.flatMap((/** @type {any} */ q) => q.points.filter((/** @type {any} */ o) => o.id.startsWith('n')).map((/** @type {any} */ o) => o.id));
  const link = (/** @type {any} */ key) => ({ op: 'setMetricsKey', args: { glyph: 'n', side: 'left', key } }), rule = (/** @type {string} */ to) => ({ op: 'setAlternates', args: { defaults: ['n'], alternates: [to] } });
  // The edit, what the designer did, and what would be undone; null where both stand.
  for (const [edit, since, said] of /** @type {[any, any[], string | null][]} */ ([
    [width('n', 640), [width('n', 700)], 'the width of n changed'],
    [width('n', 640), [width('n', 640)], null],
    [width('n', 640), [width('n', 700), width('n', 560)], null], // back as it was
    [width('n', 640), [width('o', 700)], null],
    [width('n', 640), [node(5), codes('0056')], null],
    [node(10), [node(5)], null], // it adds to it
    [node(10), [width('n', 700)], null],
    [rename('n', 'en'), [rename('n', 'x')], 'the name of x changed'],
    [rename('n', 'en'), [node(5), width('n', 700)], null],
    [drop('n'), [width('n', 700)], null], // the edit deletes it, and says so
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }) }), [node(5)], 'the drawing of n changed'],
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }) }), [codes('0056'), node(5), width('n', 700)], 'the code points, width and drawing of n changed'],
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }) }), [{ op: 'addAnchor', glyph: 'n', args: { name: 'top', x: 280, y: 500 } }], 'the anchors of n changed'],
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }), o: copy(g.o, (l) => { l.width = 650; }) }), [node(5), drop('o')], 'the drawing of n changed and o was deleted'],
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }) }), [drop('n'), rename('o', 'n')], 'n was deleted'],
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }), v: copy(g.v, (l) => { l.width = 640; }) }), [width('n', 700), width('v', 700)], 'the width of n, v changed'],
    // Rounded as they land: a value with a fraction undoes as a whole one does, and one that lands as the designer's undoes nothing.
    [width('n', 640.4), [width('n', 700)], 'the width of n changed'],
    [width('n', 640.4), [width('n', 640)], null],
    [[width('n', 640.4), rename('v', 'vee')], [width('n', 640)], null],
    [[width('n', 640.4), rename('v', 'vee')], [width('n', 700)], 'the width of n changed'],
    [bearing({ right: 40.5 }), [width('n', 700)], 'the width of n changed'],
    [handle(150.4), [handle(160)], 'the drawing of n changed'],
    // A link and a rule name a glyph.
    [link({ glyph: 'o' }), [link({ glyph: 'v' })], 'the spacing links of n changed'],
    [link({ value: 30 }), [link({ glyph: 'v' })], 'the spacing links of n changed'],
    [rule('o'), [rule('v')], 'the alternates of n changed'],
    // One the proposal does not show (#1014): the rule the designer gave o goes with the one there was.
    [rule('o'), [{ op: 'setAlternates', args: { defaults: ['o'], alternates: ['v'] } }], 'the alternates of o changed'],
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }), o: g.o }), [width('o', 700)], 'the width of o changed'],
    [rule('o'), [width('o', 700), node(5)], null],
    [rule('o'), [rename('o', 'zero')], null],
    [width('n', 640), [{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 400 }, copy: 'master' } }], null],
    // A layer they added is said as one.
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 640; }) }), [{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 400 }, copy: 'master' } }], 'the intermediate layers of n changed'],
    // A shift of the whole drawing keeps what they moved within it; one they made themselves is undone.
    [bearing({ left: 100 }), [{ op: 'moveNodes', glyph: 'n', args: { ids: ['n2', 'n3', 'n4'], dx: -30, dy: 0 } }], null],
    [bearing({ left: 100 }), [bearing({ left: 50 })], 'the width and drawing of n changed'],
    // Also where they moved a point more, or an anchor stayed behind.
    [bearing({ left: 100 }), [shift(-30, ALL), shift(5, ['n7'])], 'the drawing of n changed'],
    [bearing({ left: 100 }), [{ op: 'addAnchor', glyph: 'n', args: { name: 'top', x: 280, y: 500 } }, shift(-30, ALL)], 'the drawing of n changed'],
    // A point or an anchor that the edit puts somewhere itself is no part of the shift.
    [[bearing({ left: 100 }), handle(160)], [shift(-30), handle(130)], 'the drawing of n changed'],
    [[bearing({ left: 100 }), shift(20, ['n7'])], [shift(-30, ['n2', 'n3', 'n4', 'n7'])], 'the drawing of n changed'],
    // But a handle that only went with its node since was not theirs to lose (#1017).
    [[bearing({ left: 100 }), handle(160)], [shift(-30)], null],
    [[bearing({ left: 100 }), { op: 'moveHandle', glyph: 'n', args: { id: 'h6', x: 215, y: 465 } }], [shift(-30, ['n2', 'n3', 'n4', 'n7'])], null],
    // Its node went another way than the rest, so there is no one shift.
    [[bearing({ left: 100 }), { op: 'moveHandle', glyph: 'n', args: { id: 'h6', x: 215, y: 465 } }], [shift(-30), shift(15, ['n7'])], 'the drawing of n changed'],
    [[{ op: 'moveHandle', glyph: 'n', args: { id: 'h18', x: 160, y: 475 } }, { op: 'transformPoints', glyph: 'n', args: { matrix: [1.1, 0, 0, 1, 0, 0] } }], [shift(-60, ['n3', 'n4', 'n19', 'n20'])], 'the drawing of n changed'],
    // One node beside it that went another way is not its node's way.
    [[bearing({ left: 100 }), handle(160)], [shift(-30, ['n2']), shift(-10, ['n3', 'n4']), handle(120)], 'the drawing of n changed'],
    // A handle that the edit leaves where the designer has it is no loss, also where another lands on a fraction.
    [[bearing({ left: 60 }), shift(20, ['n11', 'n12', 'n13', 'n16', 'n19', 'n20']), { op: 'moveHandle', glyph: 'n', args: { id: 'h9', x: 460, y: 430 } }], [shift(-20, ['n2', 'n3', 'n4', 'n21'])], null],
    // Their half of it lands where they have it, also where a handle that lands on a fraction hides the shift from one of the two looks.
    [[bearing({ left: 60 }), shift(20, ['n13', 'n16']), { op: 'moveHandle', glyph: 'n', args: { id: 'h14', x: 490, y: 467 } }], [shift(-20, ['n2', 'n3', 'n4', 'n7', 'n10', 'n11'])], null],
    [[bearing({ left: 60 }), shift(0.3, ['n7'])], [shift(-20, ['n2', 'n3', 'n4', 'n7', 'n10', 'n11'])], null],
    [[bearing({ left: 60 }), shift(0.3, ['n7']), shift(20, ['n16'])], [shift(-20, ['n2', 'n3', 'n4', 'n7', 'n10', 'n11'])], null],
    [[{ op: 'setSidebearings', glyph: 'o', args: { left: 0 } }, { op: 'moveNodes', glyph: 'o', args: { ids: ['n5'], dx: 0.3, dy: 0 } }], [{ op: 'moveNodes', glyph: 'o', args: { ids: ['n2', 'n5', 'n8', 'n11'], dx: 10, dy: 0 } }], null],
    [[bearing({ left: 60 }), shift(0.3, ['n4'])], [shift(-20, ['n2', 'n3', 'n4'])], null],
    // Less than half needs only one of the two.
    [[bearing({ left: 80 }), shift(0.3, ['n21', 'n2'])], [shift(-20, ['n2', 'n3', 'n4', 'n7', 'n10'])], null],
    [[bearing({ left: 80 }), { op: 'moveHandle', glyph: 'n', args: { id: 'h9', x: 421, y: 429 } }], [shift(-30, ['n2', 'n3', 'n4', 'n7', 'n10'])], null],
    // A placed handle that lands past where it was shown.
    [[{ op: 'moveHandle', glyph: 'n', args: { id: 'h15', x: 430, y: 505 } }, bearing({ left: 60 })], [shift(-20, ['n12', 'n13', 'n16', 'n19', 'n20', 'n21'])], null],
    // A record puts every point where it was, and is no shift, though most of them differ by amounts of their own.
    [(/** @type {any} */ g) => steps({ n: copy(g.n, (l) => { l.width = 504; for (const q of l.paths) for (const o of q.points) o.x *= 0.9; }) }), [shift(10, ['n3', 'n4', 'n19', 'n20'])], 'the drawing of n changed'],
    // One moved as far as the handle beside it, and not as its node, is theirs.
    [[bearing({ left: 100 }), handle(160)], [shift(-30, ['n2']), handle(120), { op: 'moveHandle', glyph: 'n', args: { id: 'h6', x: 175, y: 465 } }], 'the drawing of n changed'],
    [[bearing({ left: 100 }), shift(20, ['n3'])], [shift(-30)], 'the drawing of n changed'],
    // Half of the drawing is not most of it, whichever half; a move of all of it is, also where they moved half of it again.
    [bearing({ left: 100 }), [shift(-30, ALL.slice(0, 6))], null],
    [bearing({ left: 100 }), [shift(-30, ALL.slice(6))], null],
    [bearing({ left: 100 }), [shift(-30, ALL.slice(0, 4)), shift(-20, ALL.slice(4, 7))], null],
    [bearing({ left: 100 }), [shift(-30, ALL.slice(1))], 'the drawing of n changed'],
    [bearing({ left: 100 }), [shift(-30, ALL), shift(5, ALL.slice(0, 6))], 'the drawing of n changed'],
    [[bearing({ left: 100 }), handle(151)], [handle(160)], 'the drawing of n changed'],
    // Each point by itself, and the order of the paths.
    [handle(151), [handle(160), node(5)], 'the drawing of n changed'],
    [(/** @type {any} */ g) => steps({ o: copy(g.o, (l) => { l.width = 640; }) }), [{ op: 'setPathOrder', glyph: 'o', args: { order: ['p14', 'p1'] } }], 'the drawing of o changed'],
  ])) {
    const at = JSON.stringify([typeof edit === 'function' ? 'a record' : edit, since]), s = fresh();
    const p = /** @type {string} */ (s.tools.edit([typeof edit === 'function' ? edit(s.font.glyphs) : edit].flat(), { propose: true }).proposal), depth = s.state.undoStack.length;
    for (const e of since) { const { proposal } = s.tools.edit([e], { why: 'Mine' }); if (proposal) s.tools.commit(proposal); } // a rule asks first
    const mine = structuredClone(s.font.glyphs), r = orUndoes(s, p, () => s.tools.commit(p));
    if (said === null) { assert.ok(!('undoes' in r), at); assert.deepEqual(r.stale, [], at); continue; }
    assert.deepEqual([r, s.font.glyphs], [{ undoes: said }, mine], at);
    // What the message says to do works.
    while (s.state.undoStack.length > depth) s.tools.history('undo');
    assert.deepEqual(s.tools.commit(p).stale, [], at);
  }
  // The rest can be accepted without it, and is offered only where it lands.
  const s = fresh(), p = /** @type {string} */ (s.tools.edit([width('n', 640), width('o', 650)], { propose: true }).proposal);
  s.tools.edit([width('n', 700)], { why: 'Mine' });
  assert.throws(() => s.tools.commit(p), (/** @type {any} */ e) => e.code === 'stale-glyphs' && e.glyphs.join() === 'n' && e.message.includes('Accept it without n, undo the later change first, or reject the proposal'));
  assert.throws(() => s.tools.commit(p, { glyphs: ['n'] }), /would undo that\. Undo the later change first/);
  assert.deepEqual(s.tools.commit(p, { exceptGlyphs: ['n'] }).accepted, ['o']);
  assert.deepEqual(['n', 'o'].map((n) => s.font.glyphs[n].layers['m-light'].width), [700, 650]);
  // A glyph the proposal does not show is named as the one to leave out, and one that was not there then is asked too (#1014).
  const alternate = (/** @type {string} */ from, /** @type {string} */ to) => ({ op: 'setAlternates', args: { defaults: [from], alternates: [to] } });
  const made = [{ op: 'createGlyph', args: { glyph: 'q' } }], dropQ = { op: 'deleteGlyph', args: { glyph: 'q' } };
  for (const [first, later] of [[made, []], [[], made], [made, [dropQ, made[0]]], [[...made, dropQ], [null]]]) {
    const q = fresh();
    for (const step of first) q.tools.edit([step], { why: 'Mine' });
    const waits = /** @type {string} */ (q.tools.edit([alternate('n', 'o')], { propose: true }).proposal);
    for (const step of later) if (step) q.tools.edit([step], { why: 'Mine' }); else q.tools.history('undo');
    q.tools.commit(/** @type {string} */ (q.tools.edit([alternate('q', 'v')], { propose: true }).proposal));
    const rule = q.font.glyphs.q.alternates;
    assert.ok(rule);
    assert.throws(() => q.tools.commit(waits), /the alternates of q changed since it was proposed, and accepting it would undo that\. Accept it without q, undo the later change first/);
    assert.deepEqual(q.tools.commit(waits, { exceptGlyphs: ['q'] }).accepted, ['n']);
    assert.deepEqual(q.font.glyphs.q.alternates, rule);
  }
  // One that the edit puts back, and that they have brought back since, is compared with what the edit puts back.
  for (const own of [false, true]) for (const more of [[], [width('q', 700)]]) for (const [since, said] of /** @type {[any, string | null][]} */ ([[null, null], [alternate('q', 'v'), 'alternates'], [width('q', 333), 'width']])) {
    const q = fresh();
    q.tools.edit(made, { why: 'Mine' });
    const back = { op: 'restoreGlyphs', args: { glyphs: { q: q.font.glyphs.q } } };
    q.tools.edit([dropQ], { why: 'Mine' });
    const waits = /** @type {string} */ (q.tools.edit([back, ...more], { propose: true }).proposal);
    if (own) q.tools.edit([back], { why: 'Mine' }); else q.tools.history('undo');
    if (since) { const { proposal } = q.tools.edit([since], { why: 'Mine' }); if (proposal) q.tools.commit(proposal); }
    const mine = q.font.glyphs.q, at = JSON.stringify([own, more.length, since]);
    if (!said) { assert.deepEqual(q.tools.commit(waits).stale, [], at); assert.equal(q.font.glyphs.q.layers['m-light'].width, more.length ? 700 : mine.layers['m-light'].width, at); continue; }
    assert.throws(() => q.tools.commit(waits), (/** @type {any} */ e) => e.message.includes(`the ${said} of q changed`), at);
    assert.equal(q.font.glyphs.q, mine, at);
  }
  // Also where it has the name of one the proposal shows, which has another name now.
  const z = fresh();
  z.tools.edit(made, { why: 'Mine' });
  const both = /** @type {string} */ (z.tools.edit([width('q', 700), alternate('n', 'o')], { propose: true }).proposal);
  for (const step of [rename('q', 'z'), ...made, alternate('q', 'v')]) z.tools.commit(/** @type {string} */ (z.tools.edit([step], { propose: true }).proposal));
  assert.throws(() => z.tools.commit(both), /the alternates of q changed since it was proposed, and accepting it would undo that\. Undo the later change first/);
  // A new one that loses nothing of its designer's is no reason to refuse.
  const w = fresh(), renames = /** @type {string} */ (w.tools.edit([rename('o', 'zero')], { propose: true }).proposal);
  for (const step of [...made, alternate('q', 'v')]) w.tools.commit(/** @type {string} */ (w.tools.edit([step], { propose: true }).proposal));
  assert.deepEqual(w.tools.commit(renames).stale, []);
  assert.ok(w.font.glyphs.q.alternates);
  // The delete of an intermediate layer in every glyph takes one they have drawn there since, in a glyph there was and in a new one.
  const between = (/** @type {string} */ glyph) => ({ op: 'addIntermediate', args: { glyph, master: 'Light', location: { wght: 400 }, copy: 'master' } });
  for (const [name, first] of /** @type {[string, any[]][]} */ ([['o', []], ['q', made], ['zero', [rename('o', 'zero')]]])) {
    const m = fresh();
    m.tools.edit([between('n')], { why: 'Mine' });
    const every = /** @type {string} */ (m.tools.edit([{ op: 'deleteIntermediate', args: { id: Object.keys(m.font.glyphs.n.intermediates)[0] } }], { propose: true }).proposal);
    for (const step of [...first, between(name)]) m.tools.commit(/** @type {string} */ (m.tools.edit([step], { propose: true }).proposal));
    assert.throws(() => m.tools.commit(every), new RegExp(`the intermediate layers of ${name} changed since it was proposed`));
    m.tools.history('undo');
    assert.deepEqual(m.tools.commit(every).accepted, ['n']);
  }
  // An intermediate layer the edit deletes was there when it was proposed: it is no change of the designer's.
  const l = fresh();
  l.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 400 }, copy: 'master' } }], { why: 'Mine' });
  const less = /** @type {string} */ (l.tools.edit([{ op: 'deleteIntermediate', args: { glyph: 'n', id: Object.keys(l.font.glyphs.n.intermediates)[0] } }], { propose: true }).proposal);
  l.tools.edit([width('n', 700)], { why: 'Mine' });
  assert.deepEqual(l.tools.commit(less).stale, []);
  // Where the later change was an undo, redoing it is what brings the proposal back.
  const u = fresh();
  u.tools.edit([width('n', 600)], { why: 'Mine' });
  const held = /** @type {string} */ (u.tools.edit([width('n', 640)], { propose: true }).proposal);
  u.tools.history('undo');
  assert.throws(() => u.tools.commit(held), /Undo the later change first \(redo it, where it was an undo itself\), or reject/);
  u.tools.history('redo');
  assert.deepEqual(u.tools.commit(held).stale, []);
  // A checkpoint's restore too, with the kerning it would undo beside the glyphs.
  const kern = (/** @type {number} */ value) => ({ op: 'setKerningPair', args: { first: 'n', second: 'o', value } });
  const back = await heldRestore([kern(-10)], [kern(-20), width('n', 640)], [kern(-30), width('n', 700)]);
  assert.deepEqual(orUndoes(back.s, back.p, () => back.s.tools.commit(back.p)), { undoes: 'the width of n, the kerning of n o changed' });
  const again = await heldRestore([make('x')], [width('x', 640)], [drop('x')]);
  assert.deepEqual(orUndoes(again.s, again.p, () => again.s.tools.commit(again.p)), { undoes: 'x was deleted' });
});

test('what is left of names in an accept: a swap rounds nothing, and a refusal names what can be done (#731)', () => {
  const { width, rename, make, place, restore } = heldSteps, accept = (/** @type {any} */ s, /** @type {any[]} */ steps, /** @type {any} */ part = {}, /** @type {any[]} */ since = []) => {
    const p = s.tools.edit(steps, { propose: true }).proposal;
    for (const e of since) s.tools.edit([e]);
    return s.tools.commit(p, part);
  };
  // Each glyph is rounded beside itself, not beside the one that had the name.
  const s = fresh(), f = structuredClone(s.font), w = (/** @type {string} */ n) => s.font.glyphs[n].layers['m-light'].width;
  f.glyphs.o.layers['m-light'].width = 600.4; f.glyphs.v.layers['m-light'].width = 500.6;
  s.state.font = f;
  s.tools.edit([rename('o', 't'), rename('v', 'o'), rename('t', 'v')]);
  assert.deepEqual([w('v'), w('o')], [600.4, 500.6]);
  s.tools.edit([rename('o', 't'), rename('v', 'o'), rename('t', 'v'), width('v', 510.4)]);
  assert.deepEqual([w('o'), w('v')], [600.4, 510]);
  // Two with one id are each rounded beside the one of their name.
  const twins = fresh(), of = structuredClone(twins.font);
  of.glyphs.n.layers['m-light'].width = 560.4;
  of.glyphs.q = { ...structuredClone(of.glyphs.n), name: 'q', unicodes: [] };
  of.glyphs.q.layers['m-light'].width = 700.4;
  twins.state.font = of;
  twins.tools.edit(['n', 'q'].map((glyph) => ({ op: 'addAnchor', glyph, args: { name: 'top', x: 280, y: 500 } })));
  assert.deepEqual(['n', 'q'].map((n) => twins.font.glyphs[n].layers['m-light'].width), [560.4, 700.4]);
  // Also where one of them is renamed, whichever comes first.
  for (const [from, other] of [['n', 'q'], ['q', 'n']]) {
    const t = fresh();
    t.state.font = structuredClone(of);
    t.tools.edit([rename(from, 'r'), { op: 'addAnchor', glyph: other, args: { name: 'top', x: 280, y: 500 } }]);
    assert.deepEqual(['r', other].map((n) => t.font.glyphs[n].layers['m-light'].width), from === 'n' ? [560.4, 700.4] : [700.4, 560.4]);
  }
  // A whole accept has no selection to revise.
  const c = fresh();
  for (const e of [make('c'), place('c', 'o')]) c.tools.edit([e]);
  assert.throws(() => accept(c, [restore({ o: null })]), /c uses o \(c1\) in Light and Bold, which the proposal renames or deletes\. Decompose or change c first, or reject the proposal\. \$p\d+ is still open\.$/);
  // The names are those the font has, also where the edit changes them; and doing as it says lets the edit land.
  for (const [steps, uses] of /** @type {[any[], string][]} */ ([[[rename('c', 'd'), restore({ o: null })], 'c uses o'], [[rename('c', 't'), rename('v', 'c'), rename('t', 'v'), restore({ o: null })], 'c uses o'], [[rename('o', 'q'), restore({ q: null })], 'c uses o']])) {
    const h = fresh();
    for (const e of [make('c'), place('c', 'o')]) h.tools.edit([e]);
    assert.throws(() => accept(h, steps), (/** @type {any} */ e) => e.message.includes(`${uses} (c1) in Light and Bold, which the proposal renames or deletes. Decompose or change c first, or reject the proposal.`), JSON.stringify(steps));
    h.tools.edit([{ op: 'decomposeComponents', glyph: 'c', args: {} }]);
    assert.ok(accept(h, steps).undoLabel);
  }
  // Two with one id that both place it are each named, and a record that puts the component on another glyph names that one.
  const pair = fresh();
  for (const e of [make('c'), place('c', 'o')]) pair.tools.edit([e]);
  const both = structuredClone(pair.font), other = structuredClone(both.glyphs.c);
  both.glyphs.d = { ...structuredClone(both.glyphs.c), name: 'd', unicodes: [] };
  pair.state.font = both;
  assert.throws(() => accept(pair, [width('c', 700), restore({ o: null })]), /c uses o \(c1\).*d uses o \(c1\).*Decompose or change c and d first/);
  delete both.glyphs.d;
  for (const l of Object.values(other.layers)) l.components[0].base = 'v';
  pair.state.font = structuredClone(both);
  assert.throws(() => accept(pair, [restore({ c: other, v: null }), width('o', 640)]), /c uses v \(c1\).*Reject the proposal, and make the edit again/);
  // A part speaks of the selection, by the names it is picked by.
  const part = fresh();
  for (const e of [make('c'), place('c', 'o')]) part.tools.edit([e]);
  assert.throws(() => accept(part, [rename('c', 'd'), restore({ o: null }), width('n', 640)], { exceptGlyphs: ['n'] }), /d uses o \(c1\) in Light and Bold, which this selection renames or deletes\. Revise your selection\./);
  // One that the edit places beside one the font has.
  assert.throws(() => accept(c, [place('n', 'o'), restore({ o: null })]), /Reject the proposal, and make the edit again without that component\./);
  assert.throws(() => accept(fresh(), [place('n', 'o'), restore({ o: null })]), /which the proposal renames or deletes\. Reject the proposal, and make the edit again without that component\./);
  // A name that another glyph has by now is not offered, unless it is all there is.
  assert.throws(() => accept(fresh(), [make('x'), width('n', 640)], { glyphs: [] }, [make('x')]), /pick at least one \(n\)/);
  assert.throws(() => accept(fresh(), [make('x')], { glyphs: [] }, [make('x')]), /pick at least one \(x\)/);
  // A record beside the glyph that has its id is a new glyph, and the edit says so.
  const z = fresh(), said = z.tools.edit([restore({ z: structuredClone(z.font.glyphs.o) })]).warnings;
  assert.deepEqual(said, ['newId: z is a new glyph with an id of its own: another glyph has the id in the record']);
  assert.deepEqual(z.tools.edit([restore({ z: structuredClone(z.font.glyphs.z) })]).warnings, []);
});

test('a restore lands as it was recorded, not rounded to the grid (#1017)', () => {
  const s = fresh(), glyph = structuredClone(s.font.glyphs.n);
  glyph.layers['m-light'].width = 640.4;
  s.tools.commit(s.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: { n: glyph } } }], { propose: true }).proposal);
  assert.equal(s.font.glyphs.n.layers['m-light'].width, 640.4);
  s.tools.commit(s.tools.edit([heldSteps.width('n', 650.4)], { propose: true }).proposal);
  assert.equal(s.font.glyphs.n.layers['m-light'].width, 650);
});

test('a later change to a point off the grid, or to an anchor beside a moved stem, is judged as it lands (#987)', () => {
  const { width } = heldSteps;
  const handle = (/** @type {number} */ x, y = 440) => ({ op: 'moveHandle', glyph: 'n', args: { id: 'h5', x, y } }), anchor = (/** @type {number} */ x) => ({ op: 'setAnchor', glyph: 'n', args: { id: 'a9', x, y: 500 } });
  const stem = (/** @type {any[]} */ ...more) => [{ op: 'moveNodes', glyph: 'n', args: { ids: ['n2', 'n3', 'n4'], dx: -30, dy: 0 } }, ...more], bearing = { op: 'setSidebearings', glyph: 'n', args: { left: 100 } };
  /** The sample font with this grid, h5 of n at x and an anchor. @param {number} grid @param {number} x */
  const off = (grid, x) => {
    const s = fresh(), f = structuredClone(s.font), l = f.glyphs.n.layers['m-light'];
    f.settings.font.rounding = { enabled: true, grid };
    for (const q of l.paths) for (const o of q.points) if (o.id === 'h5') o.x = x;
    for (const q of f.glyphs.o.layers['m-light'].paths) for (const [i, o] of q.points.entries()) if (i % 3 === 0) o.x += 0.4;
    l.anchors = [{ id: 'a9', name: 'top', x: 280, y: 500 }];
    s.state.font = f;
    return s;
  };
  for (const [grid, x, edit, since, said] of /** @type {[number, number, any[], any[], string | null][]} */ ([
    [4, 150, [handle(150, 444)], [handle(161)], 'the drawing of n changed'],
    [4, 150, [handle(154)], [handle(161)], 'the drawing of n changed'],
    [1, 150.4, [handle(152.4)], [handle(160)], 'the drawing of n changed'],
    [1, 150.4, [width('n', 640)], [handle(160)], null],
    // A small move of theirs that rounds away.
    [1, 150, [{ op: 'moveNodes', glyph: 'o', args: { ids: ['n2'], dx: 14.5, dy: 0 } }], [{ op: 'moveNodes', glyph: 'o', args: { ids: ['n2'], dx: -0.6, dy: 0 } }], 'the drawing of o changed'],
    // It adds to theirs: 280.4 was shown at 294.4, and their 280 goes to 294.
    [1, 150, [{ op: 'moveNodes', glyph: 'o', args: { ids: ['n2'], dx: 14, dy: 0 } }], [{ op: 'moveNodes', glyph: 'o', args: { ids: ['n2'], dx: -0.6, dy: 0 } }], null],
    // A handle that rounds beside a node off the grid, which they shifted.
    [4, 150, [{ op: 'moveHandle', glyph: 'o', args: { id: 'h6', x: 510.4, y: 400 } }], [{ op: 'setSidebearings', glyph: 'o', args: { left: 37 } }], 'the drawing of o changed'],
    // The anchor the edit puts somewhere itself, and one that only goes with the shift.
    [1, 150, [bearing, anchor(320)], stem(anchor(250)), 'the anchors of n changed'],
    [1, 150, [bearing], stem(anchor(250)), null],
  ])) {
    const at = JSON.stringify([grid, x, edit, since]), s = off(grid, x), p = /** @type {string} */ (s.tools.edit(edit, { propose: true }).proposal);
    for (const e of since) s.tools.edit([e], { why: 'Mine' });
    const r = orUndoes(s, p, () => s.tools.commit(p));
    if (said === null) assert.ok(!('undoes' in r), `${at} ${JSON.stringify(r)}`); else assert.deepEqual(r, { undoes: said }, at);
  }
});

test('what an accept would undo is asked of each glyph by itself: two with one id, and the part and brace layers of one (#987)', () => {
  const { width, rename, drop } = heldSteps, note = (/** @type {string} */ glyph) => ({ op: 'setGlyphProperties', args: { glyph, note: 'x' } });
  const twins = () => { const s = fresh(); s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, q: { ...structuredClone(s.font.glyphs.n), name: 'q', unicodes: [] } } }; return s; };
  for (const [held, since, said] of /** @type {[any[], any[], string | null][]} */ ([
    [[width('n', 640), note('q')], [{ op: 'moveNodes', glyph: 'n', args: { ids: ['n2'], dx: 5, dy: 0 } }], null],
    [[note('n'), width('q', 650)], [width('n', 700)], null],
    [[note('n'), width('q', 650)], [width('q', 700)], 'the width of q changed'],
    [[width('n', 640), note('q')], [width('n', 700)], 'the width of n changed'],
    [[width('n', 640), width('q', 640)], [width('n', 700), width('q', 700)], 'the width of n, q changed'],
  ])) {
    const s = twins(), p = /** @type {string} */ (s.tools.edit(held, { propose: true }).proposal);
    for (const e of since) s.tools.edit([e], { why: 'Mine' });
    const r = orUndoes(s, p, () => s.tools.commit(p));
    assert.equal('undoes' in r ? r.undoes : null, said, JSON.stringify([held, since]));
  }
  // The words for a layer that is not a master's.
  const s = fresh(), layer = structuredClone(s.font.glyphs.n.layers['m-light']), three = (/** @type {number} */ w) => ({ intermediates: { b1: { ...layer, width: w } }, smartLayers: { 'm-light': [{ ...layer, smartId: 's1', width: w }] } });
  const g = s.font.glyphs.n, of = (/** @type {any} */ more) => ({ ...g, ...more }), same = (/** @type {any} */ _was, /** @type {any} */ next) => next;
  const ask = (/** @type {any} */ was, /** @type {any} */ edit, /** @type {any} */ now, /** @type {any} */ next) => takenBack({ before: { n: of(was) }, after: { n: of(edit) } }, { glyphs: { n: of(now) } }, { n: of(next) }, same).map((b) => b.what);
  const [w5, w6, w7] = [500, 600, 700].map(three);
  assert.deepEqual(ask({ intermediates: w5.intermediates }, { intermediates: w6.intermediates }, { intermediates: w7.intermediates }, { intermediates: w6.intermediates }), [['width']]);
  assert.deepEqual(ask({ smartLayers: w5.smartLayers }, { smartLayers: w6.smartLayers }, { smartLayers: w7.smartLayers }, { smartLayers: w6.smartLayers }), [['drawing']]);
  assert.deepEqual(ask(w5, w6, w7, w7), []);
  // Whose a layer is changes with a name and is nobody's change to the drawing.
  const under = (/** @type {string} */ glyph) => ({ smartLayers: { 'm-light': [{ ...w5.smartLayers['m-light'][0], glyph }] }, layers: { 'm-light': { ...layer, glyph } } });
  assert.deepEqual(ask(under('n'), under('en'), under('x'), under('en')), []);
  // Of two with one id, the one deleted since is not taken for the other.
  const twin = { ...g, name: 'q' }, wide = of({ note: 'wide' });
  assert.deepEqual(takenBack({ before: { n: g, q: twin }, after: { n: wide, q: twin } }, { glyphs: { q: twin } }, { n: wide, q: twin }, same), [{ name: 'n', shown: ['n', 'n'], deleted: true, what: [] }]);
  // On more than 1,000 glyphs the rest is not tried, since each try runs the whole edit again (P-005).
  const big = fresh(), many = Array.from({ length: 1001 }, (_, i) => `g${i}`), v = big.font.glyphs.v;
  big.state.font = { ...big.font, glyphs: { ...big.font.glyphs, ...Object.fromEntries(many.map((name) => [name, { ...v, id: `gid-${name}`, name, unicodes: [] }])) } };
  const all = /** @type {string} */ (big.tools.edit([{ op: 'renameGlyphs', args: { glyphs: many, find: '', replace: '.x' } }, width('n', 640)], { propose: true }).proposal);
  big.tools.edit([width('n', 700)], { why: 'Mine' });
  assert.throws(() => big.tools.commit(all), /would undo that\. Undo the later change first/);
  // What is offered leaves out both names of a glyph the edit renames, and only those.
  for (const [held, since, without] of /** @type {[any, any[], string][]} */ ([
    [[rename('n', 'en'), width('o', 650)], [rename('n', 'x')], 'Accept it without n (now x), en,'],
    [(/** @type {any} */ f) => [heldSteps.restore({ v: structuredClone(f.v) }), width('v', 650), width('o', 650)], [drop('v'), rename('o', 'v')], 'Accept it without v,'],
  ])) {
    const r = fresh(), p = /** @type {string} */ (r.tools.edit(typeof held === 'function' ? held(r.font.glyphs) : held, { propose: true }).proposal);
    for (const e of since) r.tools.edit([e], { why: 'Mine' });
    assert.throws(() => r.tools.commit(p), (/** @type {any} */ e) => e.code === 'stale-glyphs' && e.message.includes(without) || assert.fail(e.message));
    assert.equal(r.tools.commit(p, { glyphs: ['o'] }).accepted.length, 1);
  }
});

test('a part never leaves two glyphs with one alternate, or a rule with two modes (#973)', () => {
  const rule = (/** @type {string[]} */ defaults, /** @type {string[]} */ alternates, mode = 'class') => ({ op: 'setAlternates', args: { defaults, alternates, mode } });
  const { width, restore } = heldSteps;
  for (const [step, fault] of /** @type {[any, string][]} */ ([
    [rule(['v'], ['x']), 'x is the alternate of more than one glyph'],
    [rule(['v'], ['o'], 'repeat'), 'the glyphs in the rule disagree on its mode (class and repeat); set the rule again with one mode'],
  ])) for (const since of [[], [width('v', 510)]]) {
    const s = fresh();
    s.tools.edit([restore({ x: { ...structuredClone(s.font.glyphs.o), id: 'gid-x', unicodes: [] } })]);
    s.tools.commit(s.tools.edit([rule(['n'], ['x'])], { propose: true }).proposal);
    const p = /** @type {string} */ (s.tools.edit([step, width('o', 610)], { propose: true }).proposal);
    for (const e of since) s.tools.edit([e]);
    assert.throws(() => s.tools.commit(p, { glyphs: ['v'] }), (/** @type {any} */ e) => {
      assert.equal(e.message, `${p} was not accepted, because part of an alternates rule would be left: ${fault}. Include n, or revise your selection. Nothing changed; ${p} is still open.`);
      return e.required.join() === 'n';
    });
    assert.deepEqual(s.tools.commit(p, { glyphs: ['v', 'n'] }).accepted.sort(), ['n', 'v']);
  }
});

test('a part never leaves a rule, a spacing link or a corner component pointing at a glyph it leaves out or deletes (#731)', () => {
  const { width, restore, rename } = heldSteps;
  const rec = () => ({ ...structuredClone(fresh().font.glyphs.o), id: 'gid-zz', unicodes: [] });
  const rule = { op: 'setAlternates', args: { defaults: ['n'], alternates: ['zz'] } }, link = { op: 'setMetricsKey', args: { glyph: 'n', side: 'left', key: { glyph: 'zz' } } };
  const own = { ...link, args: { ...link.args, master: 'Bold' } };
  const corner = (/** @type {any} */ g, type = 'cornerComponent', source = 'gid-zz') => { const n = structuredClone(g); n.layers['m-light'].treatments = [{ id: 't1', type, target: { node: 'n2' }, params: { source } }]; return restore({ n }); };
  const { n } = fresh().font.glyphs;
  for (const [by, where] of /** @type {[any, string][]} */ ([[rule, 'the alternates rule'], [link, 'a spacing link'], [own, 'a spacing link'], [corner(n), 'a corner or head component'], [corner(n, 'headComponent'), 'a corner or head component']])) {
    for (const since of [[], [width('v', 510)]]) for (const part of [{ glyphs: ['n'] }, { exceptGlyphs: ['zz'] }]) {
      const s = fresh(), p = s.tools.edit([restore({ zz: rec() }), by, width('o', 610)], { propose: true }).proposal;
      for (const e of since) s.tools.edit([e]);
      const was = s.font;
      assert.throws(() => s.tools.commit(p, part), (/** @type {any} */ e) => {
        assert.equal(e.message, `${p} was not accepted. n would keep ${where} to a glyph this selection leaves out or deletes. Include zz, or revise your selection. ${p} is still open.`);
        assert.deepEqual([e.code, e.required], ['component-broken', ['zz']]);
        return true;
      });
      assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
      assert.deepEqual(s.tools.commit(p, { glyphs: ['n', 'zz'] }).accepted.sort(), ['n', 'zz']);
    }
    // A part without the glyph that holds it lands.
    const s = fresh(), p = s.tools.edit([restore({ zz: rec() }), by, width('o', 610)], { propose: true }).proposal;
    assert.deepEqual(s.tools.commit(p, { glyphs: ['o'] }).accepted, ['o']);
  }
  // The other way round: the edit takes the rule off n and deletes its alternate, and the part takes the delete alone.
  const s = fresh(); s.tools.edit([restore({ zz: rec() })]);
  s.tools.commit(s.tools.edit([rule], { propose: true }).proposal);
  const p = s.tools.edit([{ op: 'deleteAlternates', args: {} }, heldSteps.drop('zz')], { propose: true }).proposal;
  assert.throws(() => s.tools.commit(p, { glyphs: ['zz'] }), /n would keep the alternates rule .* Include n, or revise/);
  // One the whole edit leaves pointing at nothing as well, or that does so already, is no reason to refuse a part.
  const q = s.tools.edit([heldSteps.drop('zz'), width('o', 610)], { propose: true }).proposal;
  assert.deepEqual(s.tools.commit(q, { glyphs: ['zz'] }).accepted, ['zz']);
  const r = s.tools.edit([restore({ zz: rec() }), width('n', 610)], { propose: true }).proposal; // n's rule has named zz, gone, since q
  assert.deepEqual(s.tools.commit(r, { glyphs: ['n'] }).accepted, ['n']);
  // The glyph that holds the rule is asked for by the name the proposal has it under.
  const en = fresh(); en.tools.edit([restore({ zz: rec() })]);
  en.tools.commit(en.tools.edit([rule], { propose: true }).proposal);
  const e = en.tools.edit([{ op: 'deleteAlternates', args: {} }, heldSteps.drop('zz')], { propose: true }).proposal;
  en.tools.edit([rename('n', 'en')]);
  assert.throws(() => en.tools.commit(e, { glyphs: ['zz'] }), (/** @type {any} */ err) => /Include n \(now en\), or revise/.test(err.message) && err.required.join() === 'n');
  assert.deepEqual(en.tools.commit(e, { glyphs: ['zz', 'n'] }).accepted.sort(), ['en', 'zz']);
  // A link that is dead already is no new one on a glyph the part renames, and one by name is no dead one.
  const moved = fresh(); moved.tools.edit([restore({ zz: rec() })]);
  moved.tools.commit(moved.tools.edit([rule], { propose: true }).proposal);
  moved.tools.edit([restore({ zz: null })]);
  assert.deepEqual(moved.tools.commit(moved.tools.edit([rename('n', 'x'), width('o', 610)], { propose: true }).proposal, { glyphs: ['n', 'x'] }).accepted.sort(), ['n', 'x']);
  assert.deepEqual(heldThenLanded([corner(n, 'cornerComponent', 'o'), width('o', 610)], [], { glyphs: ['n'] }).accepted, 'n');
  const again = moved.tools.edit([rename('x', 'n'), restore({ zz: rec() })], { propose: true }).proposal; // zz is still gone
  assert.deepEqual(moved.tools.commit(again, { glyphs: ['x', 'n'] }).accepted.sort(), ['n', 'x']);
  // One to a glyph gone since is dead in the whole edit too: it asks for no glyph that cannot be picked, and the whole lands as before.
  for (const type of ['cornerComponent', 'headComponent']) {
    const attach = { op: 'attachTreatment', glyph: 'n', args: { type, target: { node: 'n2' }, params: { source: 'o' } } };
    for (const [part, want] of /** @type {[any, any][]} */ ([[{ glyphs: ['n'] }, ['n', '']], [{ glyphs: ['n', 'o'] }, ['n', 'o']], [undefined, ['n v', 'o']]])) {
      const got = heldThenLanded([attach, width('o', 610), width('v', 510)], [heldSteps.drop('o')], part);
      assert.deepEqual([got.accepted, got.stale], want, JSON.stringify(part));
    }
  }
  // A record that brings its link with it, where the designer has made another glyph of the name left out.
  const linked = structuredClone(n); linked.metricsKeys = { left: { glyph: 'gid-zz' } };
  const h = fresh(), k = h.tools.edit([restore({ n: linked, zz: rec() })], { propose: true }).proposal;
  h.tools.edit([{ op: 'createGlyph', args: { glyph: 'zz' } }]);
  assert.throws(() => h.tools.commit(k, { glyphs: ['n'] }), /n would keep a spacing link .* Rename the glyph now called zz and include zz, or revise/);
  h.tools.edit([rename('zz', 'mine')]);
  assert.deepEqual(h.tools.commit(k, { glyphs: ['n', 'zz'] }).accepted.sort(), ['n', 'zz']);
});

test('a part with a name that no glyph has is refused, and one that has all gone stale leaves the rest to pick (#731)', async () => {
  const { width, rename, drop, make, kern } = heldSteps, steps = [width('n', 700), width('o', 710)];
  /** A held edit after the designer's steps, and an accept of it. @param {any} part @param {any[]} [since] @param {any[]} [edit] */
  const held = (part, since = [], edit = steps) => {
    const s = fresh(), p = s.tools.edit(edit, { propose: true }).proposal;
    for (const e of since) s.tools.edit([e]);
    return { s, p, accept: () => s.tools.commit(p, part) };
  };
  for (const part of [{ glyphs: ['n', 'oo'] }, { exceptGlyphs: ['oo'] }]) {
    const { s, p, accept } = held(part), was = s.font;
    assert.throws(accept, { message: '$p1 was not accepted, because there is no glyph oo. It shows n, o. Nothing changed; $p1 is still open.', code: 'no-glyph' });
    assert.deepEqual([s.font === was, s.state.proposals.has(p), s.state.undoStack.length], [true, true, 0]);
    assert.deepEqual(s.tools.commit(p, { glyphs: ['n', 'o'] }).accepted, ['n', 'o']);
  }
  await assert.rejects(async () => { const { s } = held({}); await runCommand(s, 'accept $p1 --except oo'); }, /there is no glyph oo/);
  // A glyph of the font the proposal does not show, and the name one of its glyphs had or has now, are names.
  assert.deepEqual(held({ exceptGlyphs: ['v'] }).accept().accepted, ['n', 'o']);
  for (const name of ['n', 'en']) assert.deepEqual(held({ exceptGlyphs: [name] }, [rename('n', 'en')]).accept().accepted, ['o']);
  assert.deepEqual(held({ exceptGlyphs: ['n'] }, [drop('n')]).accept().accepted, ['o']);
  assert.deepEqual(held({ exceptGlyphs: ['v'] }, [rename('v', 'w')], [...steps, kern('o', 'v')]).accept().accepted, ['n', 'o'], 'one it kerns');
  // One it only kerns and that is gone since is no mistyped name, and an empty one is shown as such.
  const why = (/** @type {string[]} */ glyphs, /** @type {string} */ said) => assert.throws(held({ glyphs }, [drop('v')], [...steps, kern('o', 'v')]).accept, { message: `$p1 was not accepted, because ${said}. It shows n, o. Nothing changed; $p1 is still open.`, code: 'no-glyph' });
  why(['n', 'v'], 'v is not in the font any more');
  why(['n', '', 'v', 'oo'], 'there is no glyph "", oo and v is not in the font any more');
  // The glyph picked is gone, or another has its name: o can still be picked.
  for (const since of [[drop('n')], [drop('n'), rename('v', 'n')], [drop('n'), make('n')]]) {
    for (const more of [[], [kern('o', 'o')]]) {
      const { s, p, accept } = held({ glyphs: ['n'] }, since, [...steps, ...more]), was = s.font;
      assert.throws(accept, (/** @type {any} */ e) => /nothing of this selection can land: the font has changed since it was proposed \(n(, kerning)?\)\. Pick from those that can \(o\), or reject it.*still open/.test(e.message) && e.code === 'stale-selection' && e.stale[0] === 'n');
      assert.deepEqual([s.font === was, s.state.proposals.has(p)], [true, true]);
      assert.deepEqual(s.tools.commit(p, { glyphs: ['o'] }).accepted, ['o']);
    }
  }
  // With none left to pick, it is used up as a whole accept is.
  const { s, p, accept } = held({ glyphs: ['n', 'o'] }, [drop('n'), drop('o')]);
  assert.deepEqual([accept().stale, s.state.proposals.has(p)], [['n', 'o'], false]);
  const half = held({ glyphs: ['n'] }, [drop('n')], [rename('n', 'x')]);
  assert.deepEqual([half.accept().accepted, half.s.state.proposals.size], [[], 0], 'the name it was to get is the gone glyph too');
  // Where one picked lands it closes and lists the other, whatever is left out, and so it does where the designer has made the picked edit already.
  const third = held({ glyphs: ['n', 'o'] }, [drop('n')], [...steps, width('v', 510)]);
  assert.deepEqual([third.accept(), third.s.state.proposals.size].map((r) => r.stale ?? r), [['n'], 0]);
  assert.deepEqual(third.s.font.glyphs.o.layers['m-light'].width, 710);
  const already = held({ glyphs: ['n', 'x'] }, [rename('n', 'x')], [rename('n', 'x'), width('o', 710)]);
  assert.deepEqual([already.accept(), already.s.state.proposals.size].map((r) => r.stale ?? r), [[], 0]);
  // Only a pick that can land is offered: here the pair, which lands whole with any pick, names a glyph that is another now.
  for (const part of [{ glyphs: ['n'] }, { glyphs: ['o'] }]) {
    const none = held(part, [drop('v'), make('v')], [...steps, kern('n', 'v')]), was = none.s.font;
    assert.deepEqual([none.accept(), none.s.state.proposals.size, none.s.font === was].map((r) => r.stale ?? r), [[...part.glyphs, 'kerning'], 0, true], 'closed, as a whole accept is');
  }
  // Not the name just refused, though it lands beside the other; and one of the picks where the other alone is in the way.
  const offered = (/** @type {any} */ h, /** @type {string} */ can) => assert.throws(h.accept, (/** @type {any} */ e) => e.code === 'stale-selection' && e.message.includes(`Pick from those that can (${can}), or`));
  offered(held({ glyphs: ['x'] }, [rename('v', 'x')], [drop('v'), make('x')]), 'v (now x)');
  offered(held({ glyphs: ['n'] }, [drop('n'), rename('v', 'x')], [width('n', 700), drop('v'), make('x')]), 'v (now x), x');
  // Nor one that is stale itself: gone too, or with point ids that have other points now.
  offered(held({ glyphs: ['n'] }, [drop('n'), drop('o')], [...steps, width('v', 510)]), 'v');
  const ids = held({ glyphs: ['n'] }, [drop('n')], [width('n', 700), { op: 'moveNodes', glyph: 'o', args: { ids: ['n2'], dx: 5, dy: 0 } }, width('v', 510)]);
  ids.s.tools.commit(ids.s.tools.edit([{ op: 'renamePoints', glyph: 'o', args: { path: 'p1', map: { n2: 'n5', n5: 'n2' } } }], { propose: true }).proposal);
  offered(ids, 'v');
  const beside = held({ glyphs: ['n', 'x'] }, [drop('v')], [rename('v', 'x'), width('n', 700)]);
  offered(beside, 'n');
  assert.deepEqual(beside.s.tools.commit(beside.p, { glyphs: ['n'] }).accepted, ['n']);
});

test('an accept that leaves out every glyph the proposal shows is refused, and leaves it open (Kim, #731)', async () => {
  const { width, rename, drop, kern, group, sort } = heldSteps;
  /** The refusal of an accept that changes nothing and leaves the proposal open. @param {any[]} steps @param {(s: any, p: string) => any} accept @param {any[]} [since] */
  const refused = async (steps, accept, since = []) => {
    const s = fresh(), p = s.tools.edit(steps, { propose: true }).proposal;
    for (const e of since) s.tools.edit([e]);
    const was = s.font, undo = s.state.undoStack.length;
    /** @type {any} */
    let err;
    try { await accept(s, p); } catch (e) { err = e; }
    assert.ok(err, `lands: ${JSON.stringify([steps, since])}`);
    assert.deepEqual([s.font === was, s.state.undoStack.length, s.state.proposals.has(p), err.code], [true, undo, true, 'atomic-group']);
    return { s, p, message: err.message };
  };
  const rest = 'this selection leaves out every glyph it shows: pick at least one (n), accept the whole proposal, or reject it. Nothing changed; $p1 is still open.';
  const plain = `$p1 was not accepted, because ${rest}`, withKerning = `$p1 also changes kerning, and ${rest}`;
  const rule = { op: 'setAlternates', args: { defaults: ['n'], alternates: ['o'] } };
  for (const [by, says] of /** @type {[any[], string][]} */ ([[[kern('n', 'o')], withKerning], [[group('n', 'o')], withKerning], [[], plain], [[sort('v', 'n', 'o')], plain], [[rule], plain]])) {
    // Every way to leave them all out: by name, a glyph the proposal does not show, a mistyped name and an empty list.
    for (const part of [{ exceptGlyphs: ['n'] }, { glyphs: ['o'] }, { glyphs: ['nn'] }, { glyphs: [] }]) {
      const { s, p, message } = await refused([width('n', 700), ...by], (s, p) => s.tools.commit(p, part));
      assert.equal(message, says);
      assert.deepEqual(s.tools.commit(p, { glyphs: ['n'] }).accepted, ['n'], 'what it says to do works');
      assert.equal(!!(s.font.masters[0].kerning || s.font.masters[0].groups), says === withKerning);
    }
  }
  // The doors that can name glyphs: a line, by the person or from a script, and the agent's tool.
  const pair = [width('n', 700), kern('n', 'o')];
  for (const line of ['accept $p1 --except n', 'accept --glyphs o', 'commit $p1 --except n']) assert.equal((await refused(pair, (s) => runCommand(s, line))).message, withKerning);
  const s1 = fresh(), asked = s1.tools.edit(pair, { propose: true }).proposal, told = await createModelTools(registry).dispatch(s1, 'commit', { proposal: asked, exceptGlyphs: ['n'] });
  assert.deepEqual([told.isError, s1.state.proposals.has(asked), s1.state.undoStack.length], [true, true, 0]);
  assert.equal(told.content, withKerning);
  // The designer's changes meanwhile do not land it or make it stale: the glyph has the name it has now, or is gone.
  assert.match((await refused(pair, (s, p) => s.tools.commit(p, { glyphs: ['v'] }), [rename('n', 'en')])).message, /pick at least one \(n \(now en\)\)/);
  for (const steps of [[width('n', 700)], [width('n', 700), kern('v', 'o')], [drop('n')]]) {
    const { s, p, message } = await refused(steps, (s, p) => s.tools.commit(p, { glyphs: ['v'] }), [drop('n')]);
    assert.match(message, /they are gone from the font, so accept the whole proposal or reject it\. Nothing changed/);
    // It can still be closed: a whole accept goes stale, and so does a pick of the gone glyph; a reject rejects.
    assert.deepEqual([s.tools.commit(p, { reject: true }), s.state.proposals.size], [{ rejected: p }, 0]);
    for (const part of [{}, { glyphs: ['n'] }]) {
      const s = fresh(), p = s.tools.edit(steps, { propose: true }).proposal; s.tools.edit([drop('n')]);
      const was = s.font, r = s.tools.commit(p, part);
      assert.deepEqual([r.accepted, r.stale.includes('n'), s.font === was, s.state.proposals.size], [[], true, true, 0]);
    }
  }
  // Where the edit makes the glyph again, the whole accept it names lands.
  const { s: again, p: back, message: gone } = await refused([heldSteps.restore({ n: { ...structuredClone(fresh().font.glyphs.o), id: 'r1', unicodes: [] } }), kern('v', 'o')], (s, p) => s.tools.commit(p, { exceptGlyphs: ['n'] }), [drop('n')]);
  assert.match(gone, /they are gone from the font, so accept the whole proposal or reject it/);
  assert.deepEqual([again.tools.commit(back).accepted, again.font.masters[0].kerning], [['n'], { v: { o: -33 } }]);
  // One that shows no glyph has none to leave out: it lands whole, with or without a pick.
  for (const part of [{}, { exceptGlyphs: ['n'] }, { glyphs: ['nn'] }]) {
    const s = fresh(), p = s.tools.edit([sort('v', 'n', 'o'), kern('n', 'o')], { propose: true }).proposal;
    assert.equal(s.tools.commit(p, part).kerningChanged, true);
    assert.deepEqual([Object.keys(s.font.glyphs), s.state.undoStack.length], [['v', 'n', 'o'], 1]);
  }
});

test('a refused part names the glyphs to pick by the names a pick is read by, with the ones they have now (#731)', () => {
  const { width, rename, drop, kern, place, batch, restore, make } = heldSteps;
  const swapped = (/** @type {string} */ a, /** @type {string} */ b) => [rename(a, 't'), rename(b, a), rename('t', b)];
  /** The refusal of a part, and what lands once the names it asks for are picked too. @param {any} steps @param {any[]} since @param {string[]} glyphs @param {RegExp} says @param {string[]} more */
  const follow = (steps, since, glyphs, says, more) => {
    assert.throws(() => heldThenLanded(steps, since, { glyphs }), says);
    return heldThenLanded(steps, since, { glyphs: [...glyphs, ...more] });
  };
  // Half a rename.
  assert.equal(follow([rename('n', 'x')], [width('n', 570)], ['x'], /renames n to x: accept both names or leave both out/, ['n']).glyphs, 'x=n:570 o=o:560 v=v:500');
  assert.equal(heldThenLanded([rename('n', 'x')], swapped('n', 'o'), { glyphs: ['x'] }).undoes, 'the name of o changed', 'a part is refused for that first');
  // A component whose base is renamed.
  assert.equal(follow([place('v', 'o'), rename('o', 'x')], [width('n', 570)], ['v', 'x'], /renames o to x/, ['o']).glyphs, 'n=n:570 x=o:560 v=v:500+x');
  assert.match(follow([make('k'), place('n', 'k')], [rename('n', 'en')], ['n'], /n \(now en\) uses k .*Include k to keep/, ['k']).glyphs, /en=n:560\+k .*k=new/);
  // Kerning.
  assert.equal(follow([rename('n', 'x'), kern('x', 'v'), width('v', 510)], [width('o', 570)], ['v'], /kerning of x, which you left out: accept it too/, ['n', 'x']).kerning.x.v, -33);
  const second = (/** @type {any} */ g) => [restore({ o: { ...structuredClone(g.v), id: 'r1' }, k: structuredClone(g.o) }), kern('n', 'o'), width('n', 610)];
  assert.throws(() => heldThenLanded(second, swapped('v', 'o'), { exceptGlyphs: ['k', 'v'] }), /kerning of o \(now v\), which/, 'left out by the name it has now');
  // The name of a glyph deleted since is another's now, and that one can be picked.
  const kerned = fresh(); kerned.tools.edit([kern('n', 'o')]);
  const q = kerned.tools.edit([batch('o'), width('v', 700), width('n', 610)], { propose: true }).proposal;
  for (const e of [drop('v'), rename('o', 'v')]) kerned.tools.edit([e]);
  assert.throws(() => kerned.tools.commit(q, { exceptGlyphs: ['o', 'o.alt', 'v'] }), /kerning of o \(now v\), o\.alt, which you left out: accept them too/);
  // One name, given by the proposal to n and by the designer to v.
  assert.equal(heldThenLanded([batch('n', 'v')], [rename('v', 'n.alt')], { glyphs: ['v'] }).undoes, 'the name of n.alt changed');
  const other = (/** @type {any} */ g) => ({ ...structuredClone(g.n), id: 'r1', unicodes: [] });
  assert.throws(() => heldThenLanded((g) => [rename('v', 'x'), restore({ o: other(g) })], [width('v', 510)], { glyphs: ['x'] }), /renames v to x: accept both/);
  // The host of a component the font has: c places o, and has another name now.
  const c = fresh(); c.tools.edit([{ op: 'createGlyph', args: { glyph: 'c' } }, place('c', 'o')]);
  const h = c.tools.edit([rename('o', 'x')], { propose: true }).proposal;
  c.tools.edit([rename('c', 'cc')]);
  assert.throws(() => c.tools.commit(h, { glyphs: ['o', 'x'] }), (/** @type {any} */ e) => /cc\)? uses o .* which this selection renames or deletes\. Include /.test(e.message) && e.required.length === 1);
  assert.deepEqual(c.tools.commit(h).stale, []);
  // Where no pick would help, it says so.
  assert.throws(() => heldThenLanded([place('o', 'n'), width('n', 610)], [drop('n')], { glyphs: ['n', 'o'] }), (/** @type {any} */ e) => /Revise your selection/.test(e.message) && !e.required.length);
  const back = fresh(); back.tools.edit([kern('n', 'o')]);
  const b = back.tools.edit([rename('o', 'n.alt'), rename('n.alt', 'o'), width('v', 510)], { propose: true }).proposal; back.tools.edit([rename('o', 'A')]);
  assert.throws(() => back.tools.commit(b, { exceptGlyphs: ['o'] }), /which you left out: accept the whole proposal, or reject/);
  assert.throws(() => heldThenLanded([place('v', 'o')], [drop('o')], { glyphs: ['v'] }), (/** @type {any} */ e) => /uses o .* which is not in the font any more\. Revise your selection/.test(e.message) && !e.required.length);
  assert.throws(() => heldThenLanded((g) => [restore({ n: structuredClone(g.v) }), make('k'), rename('n', 'n.alt')], swapped('v', 'n'), { exceptGlyphs: ['k'] }), /renames n to n\.alt: accept the whole proposal, or reject it/);
  assert.equal(heldThenLanded([batch('n')], swapped('n', 'o'), { glyphs: ['n', 'n.alt'] }).undoes, 'the name of o changed');
  // A component the glyph has already is no new one: it keeps its base whatever the part leaves out.
  const s = fresh(), rec = { ...structuredClone(s.font.glyphs.v), id: 'r1', unicodes: [] };
  s.tools.edit([place('n', 'o')], { why: 'Composite' });
  const p = s.tools.edit([restore({ o: rec }), width('n', 610)], { propose: true }).proposal, { o } = s.font.glyphs;
  assert.deepEqual(s.tools.commit(p, { glyphs: ['n'] }).accepted, ['n']);
  assert.equal(s.font.glyphs.o, o);
  const again = s.tools.edit([restore({ o: rec }), place('n', 'o')], { propose: true }).proposal;
  assert.throws(() => s.tools.commit(again, { glyphs: ['n'] }), /n uses o .*Include o to keep/, 'a second one is new');
});

test('a held edit of kerning groups, links and rules follows a rename and a swap, and a batch rename lands whatever its order (#731)', () => {
  const { width, rename, group, batch, restore } = heldSteps, swap = [rename('n', 't'), rename('o', 'n'), rename('t', 'o')];
  assert.deepEqual(heldThenLanded([group('n')], [rename('n', 'en')]).groups, { 'public.kern2.g': ['en'] });
  assert.deepEqual(heldThenLanded([group('n')], swap).groups, { 'public.kern2.g': ['o'] });
  const link = heldThenLanded([{ op: 'setMetricsKey', args: { glyph: 'v', side: 'left', key: { glyph: 'n' } } }], swap);
  assert.equal(link.font.glyphs.v.metricsKeys.left.glyph, link.ids.n.id);
  const rule = heldThenLanded([{ op: 'setAlternates', args: { defaults: ['v'], alternates: ['n'] } }], swap);
  assert.equal(rule.font.glyphs.v.alternates.calt.glyph, rule.ids.n.id);
  const style = heldThenLanded([{ op: 'setDerivedStyle', args: { target: 'Light', recipe: { angle: 9, swaps: [['n', 'v']] } } }], swap);
  assert.deepEqual(/** @type {any} */ (Object.values(style.font.settings.font.derivedStyles)[0]).swaps, [['o', 'v']]);
  // The designer gave n the name o was to take, or each the other's: the edit would take those names back (#987).
  for (const since of [[rename('n', 'o.alt')], [rename('n', 'o.alt'), rename('o', 'n.alt')]]) {
    for (const names of [['n', 'o'], ['o', 'n']]) assert.match(heldThenLanded([batch(...names)], since).undoes ?? '', /^the name of (o\.alt|n\.alt, o\.alt|o\.alt, n\.alt) changed$/);
  }
  for (const names of [['n', 'o'], ['o', 'n']]) assert.equal(heldThenLanded([batch(...names)], [width('v', 510)]).glyphs, 'n.alt=n:560 o.alt=o:560 v=v:510');
  // A later step means the glyph by the name the batch gave it, and one that names none the glyph in view.
  assert.equal(heldThenLanded([heldSteps.drop('o'), { op: 'renameGlyphs', args: { glyphs: ['n'], find: 'n', replace: 'o' } }, width('o', 700)], [rename('o', 'zero')]).glyphs, 'o=n:700 v=v:500');
  assert.match(heldThenLanded([batch('n'), { op: 'setWidth', args: { width: 700 } }], [rename('v', 'x')]).glyphs, /^n.alt=n:700/);
  assert.equal(heldThenLanded([batch('n', 'o')], [rename('v', 'o.alt')]).same, true, 'v is no part of the batch');
  assert.equal(heldThenLanded([batch('n', 'o')], [rename('v', 'o.alt'), rename('n', 'x')]).same, true);
  // A step that names no glyph goes on with the one in view, under the name a batch gives it.
  const parted = fresh(), held = /** @type {string} */ (parted.tools.edit([batch('n', 'v'), { op: 'setWidth', args: { width: 700 } }], { propose: true }).proposal);
  parted.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'v' } }], { why: 'Mine' });
  assert.deepEqual(parted.tools.commit(held, { glyphs: ['n', 'n.alt'] }).stale, []);
  assert.equal(parted.font.glyphs['n.alt'].layers['m-light'].width, 700);
  // Two records that come to one name.
  const r = heldThenLanded((g) => [restore({ x: structuredClone(g.o), o: structuredClone(g.o) })], [rename('o', 'x')]);
  assert.deepEqual([r.stale, r.same], ['o x', true]);
});

test('a refused part of a long rename names at most 2,000 characters of names (#731)', () => {
  const s = fresh(), n = s.font.glyphs.n, names = Array.from({ length: 100 }, (_, i) => `g${'x'.repeat(50)}${i}`);
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, ...Object.fromEntries(names.map((g, i) => [g, { ...n, id: `gid${i}`, name: g, unicodes: [] }])) } };
  const p = s.tools.edit([{ op: 'renameGlyphs', args: { glyphs: names, find: '', replace: '.alt' } }], { propose: true }).proposal;
  assert.throws(() => s.tools.commit(p, { glyphs: names }), (/** @type {any} */ e) => /renames g.* and \d+ more: accept both names/.test(e.message) && e.message.length < 2300);
});

test('two glyphs with one id: an edit leaves the one in view in view, and a rename is rounded against itself (#731)', () => {
  const s = fresh(), n = s.font.glyphs.n;
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, zz: { ...structuredClone(n), name: 'zz', unicodes: [] } } };
  s.tools.edit([{ op: 'setWidth', glyph: 'v', args: { width: 640 } }], { why: 'Wide' });
  assert.equal(s.state.glyph, 'n');
  // Rounding leaves a coordinate the edit did not change: n's 10.4 is kept, though zz has 10 there.
  const off = structuredClone(n);
  off.layers['m-light'].paths[0].points[0].x = 10.4;
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, n: off } };
  s.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }], { why: 'Name' });
  assert.deepEqual([s.state.glyph, s.font.glyphs.en.layers['m-light'].paths[0].points[0].x], ['en', 10.4]);
});
