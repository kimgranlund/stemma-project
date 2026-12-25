// An edit follows every address it is given, or is refused (#1057): a step runs on one glyph, in one layer or in every master.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { setup } from './support/files.js';

const move = (/** @type {string[]} */ ids, /** @type {any} */ more = {}) => ({ op: 'moveNodes', args: { ids, dx: 9, dy: 0 }, ...more });
const between = { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 500 }, copy: 'master' } };
const black = { op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } };

/** The nodes of n and o that the steps move, as glyph/layer/node; Light is in view. @param {any[]} steps @param {any} [opts] */
function moved(steps, opts) {
  const { session } = setup({ rootFS: createMemoryFS() });
  session.tools.edit([between]);
  const was = session.font;
  try { session.tools.edit(steps, opts); } catch (e) { assert.equal(session.font, was); throw e; }
  const layers = (/** @type {any} */ font, /** @type {string} */ g) => Object.entries({ ...font.glyphs[g].layers, ...font.glyphs[g].intermediates });
  const name = (/** @type {string} */ id) => session.font.masters.find((/** @type {any} */ m) => m.id === id)?.name ?? id;
  // A master the edit adds starts as Bold.
  return ['n', 'o'].flatMap((g) => layers(session.font, g).flatMap(([id, l]) => {
    const old = Object.fromEntries(layers(was, g))[id] ?? was.glyphs[g].layers['m-bold'];
    return l.paths.flatMap((/** @type {any} */ p, /** @type {number} */ i) => p.points.filter((/** @type {any} */ pt, /** @type {number} */ j) => pt.kind === 'node' && pt.x !== old.paths[i].points[j].x).map((/** @type {any} */ pt) => `${g}/${name(id)}/${pt.id}`));
  }));
}

test('an address that names no master of the font is refused, and does not edit the one in view', () => {
  for (const steps of [[move(['n/nosuch/p1/n2'])], [move(['n/Light/p1/n2', 'n/nosuch/p1/n3'])], [move(['n/nosuch/p1/n2'], { master: 'Bold' })], [move(['n/nosuch/p1/n2'], { allMasters: true })]]) {
    assert.throws(() => moved(steps), /^Error: moveNodes: no master nosuch, which an address in it names\. Masters: Light, Bold; an intermediate layer is Master~id, such as Light~i1$/);
  }
  // An intermediate layer is named with its master.
  assert.throws(() => moved([move(['n/i1/p1/n2'])]), /no master i1/);
  assert.deepEqual(moved([move(['n/Light~i1/p1/n2'])]), ['n/i1/n2']);
  assert.throws(() => moved([{ op: 'reversePath', args: { path: 'n/nosuch/p1' } }]), /reversePath: no master nosuch/);
  for (const step of [{ op: 'connectEnds', args: { a: 'n/nosuch/p1/n2', b: 'n/nosuch/p1/n21' } }, { op: 'connectEnds', args: { a: 'n/nosuch/p1/n2', b: 'n21' } }, { op: 'connectEnds', args: { a: 'n2', b: 'n/nosuch/p1/n21' } }, { op: 'moveHandle', args: { id: 'n/nosuch/p1/h5', x: 1, y: 2 } }, { op: 'setTension', args: { segments: ['n/nosuch/p1/s4'], tension: 0.5 } },
    ...[{ node: 'n/nosuch/p1/n3' }, { ending: 'n/nosuch/p1/s3' }, { junction: 'n/nosuch/ink/nx1x2' }, { shape: 'n/nosuch/p1' }].map((target) => ({ op: 'attachTreatment', args: { type: 'roundCorner', target } })),
    { op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 's3' }, { segment: 'n/nosuch/p1/s12' }] } }]) {
    assert.throws(() => moved([step]), /no master nosuch, which an address/, step.op);
  }
  // A step on the masters themselves makes no difference, but for a master it adds or renames.
  for (const op of [{ op: 'setDefaultMaster', args: { master: 'Bold' } }, { op: 'deleteMaster', args: { master: 'Bold' } }, black, { op: 'setMaster', args: { master: 'Bold', name: 'Heavy' } }, { op: 'addGlyphAxis', args: { glyph: 'n', name: 'nosuch', min: 0, max: 1 } }]) {
    assert.throws(() => moved([op, { op: 'reversePath', args: { path: 'n/nosuch/p1' } }]), /no master nosuch/, op.op);
  }
  assert.throws(() => moved([{ op: 'insertNode', args: { segment: 'n/nosuch/p1/n2', at: 0.5 } }]), /insertNode: no master nosuch/);
});

test('a step whose addresses name two layers or two glyphs is refused, and does not edit the first in place of both', () => {
  assert.throws(() => moved([move(['n/Light/p1/n2', 'n/Bold/p1/n3'])]), /the step is on Light, and an address in it names Bold\. Give each layer a step of its own/);
  assert.throws(() => moved([move(['n/Bold/p1/n2'], { master: 'Light' })]), /the step is on Light, and an address in it names Bold/);
  assert.throws(() => moved([move(['n/Light~i1/p1/n2', 'n/Light/p1/n3'])]), /an address in it names Light/);
  assert.throws(() => moved([move(['n/Light/p1/n2', 'o/Light/p1/n3'])]), /the step is on n, and an address in it names o\. Give each glyph a step of its own/);
  assert.throws(() => moved([{ op: 'attachTreatment', args: { type: 'roundCorner', target: { node: 'o/Bold/p1/n3' } }, glyph: 'n' }]), /the step is on n, and an address in it names o/);
  assert.throws(() => moved([{ op: 'tagEndings', args: { glyph: 'n', endings: [{ segment: 'o/Bold/p1/s3' }] } }]), /the step is on n, and an address in it names o/);
  assert.throws(() => moved([move(['n/Light/p1/n2'], { glyph: 'o' })]), /the step is on o, and an address in it names n/);
});

test('where it runs in every master, addresses of any of them are right', () => {
  const all = ['n/Light/n2', 'n/Light/n3', 'n/Bold/n2', 'n/Bold/n3', 'n/i1/n2', 'n/i1/n3'], ids = ['n/Light/p1/n2', 'n/Bold/p1/n3'];
  assert.deepEqual(moved([move(ids, { allMasters: true })]), all);
  assert.deepEqual(moved([move(ids, { scope: 'all' })]), all);
  assert.deepEqual(moved([move(ids)], { allMasters: true }), all);
  for (const list of [['n/*/p1/n2', 'n/Bold/p1/n3'], ['n/Light/p1/n2', 'n/*/p1/n3']]) assert.deepEqual(moved([move(list)]), all);
  // But not with a step for one.
  assert.throws(() => moved([move(['n/*/p1/n2'], { scope: 'this' })]), /names every master \(\*\), and the step is for one\. Give one or the other/);
  assert.throws(() => moved([move(['n/*/p1/n2'], { master: 'Light' })]), /and the step is for Light\./);
  // One for every master by itself.
  assert.doesNotThrow(() => moved([{ op: 'deleteNodes', args: { ids: ['n/Light/p1/n20', 'n/Bold/p1/n21'] } }]));
});

test('and one step for each layer or glyph follows each, also in a master the same edit adds', () => {
  assert.deepEqual(moved([move(['n/Light/p1/n2']), move(['n/Bold/p1/n3']), move(['o/Bold/p1/n2'])]), ['n/Light/n2', 'n/Bold/n3', 'o/Bold/n2']);
  assert.deepEqual(moved([black, move(['n/Black/p1/n2'])]), ['n/Black/n2']);
  assert.deepEqual(moved([black, { ...between, args: { ...between.args, master: 'Black', location: { wght: 800 } } }, move(['n/Black~i2/p1/n2'])]), ['n/i2/n2']);
  assert.deepEqual(moved([{ ...black, args: { ...black.args, id: 'm-x' } }, move(['n/m-x/p1/n2'])]), ['n/Black/n2']);
  assert.deepEqual(moved([{ op: 'setMaster', args: { master: 'Bold', name: 'Heavy' } }, move(['n/Heavy/p1/n2'])]), ['n/Heavy/n2']);
  // An id with no address goes with the ones that have one.
  assert.deepEqual(moved([move(['n3', 'n/Bold/p1/n2'])]), ['n/Bold/n2', 'n/Bold/n3']);
});

test('a saved proposal opens again after a master that an address in it named is renamed or deleted', async () => {
  const round = (/** @type {string} */ node) => ({ op: 'attachTreatment', args: { type: 'roundCorner', target: { node } }, glyph: 'n' });
  const tag = (/** @type {string} */ segment) => ({ op: 'tagEndings', args: { glyph: 'n', endings: [{ segment }] } });
  const thin = { op: 'setMaster', args: { master: 'Light', name: 'Thin' } }, noBold = { op: 'deleteMaster', args: { master: 'Bold' } };
  for (const [step, since] of [[round('n/Light/p1/n3'), thin], [tag('n/Light/p1/s3'), thin], [round('n/Bold/p1/n3'), noBold]]) for (const old of [false, true]) {
    const rootFS = createMemoryFS(), s = setup({ rootFS });
    const { proposal } = s.session.tools.edit([step], { propose: true }), kept = s.session.state.proposals.get(proposal).steps;
    assert.ok(!JSON.stringify(kept).includes('/'), 'it is kept by ids alone');
    // As an earlier Stemma saved it, with the address.
    if (old) Object.assign(kept[0], { args: step.args });
    s.session.tools.edit([since]);
    await s.run('save');
    const t = setup({ rootFS }), o = await t.run(`open ${(await t.run('projects'))[0].id}`);
    assert.deepEqual([o.proposals.length, o.problems.filter((/** @type {any} */ p) => /no longer applies/.test(p.problem))], [1, []], `${step.op} ${old}`);
  }
});
