// A whole accept after a glyph was renamed: one glyph that cannot land is left out, and the rest of the edit lands (#1045).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { acceptStatus } from '../src/ui/decisions.js';
import { setup } from './support/files.js';

/** @typedef {{ op: string, args: Record<string, any>, glyph?: string }} Step */
const width = (/** @type {string} */ glyph, v = 640) => ({ op: 'setWidth', args: { width: v }, glyph });
const drop = (/** @type {string} */ glyph) => ({ op: 'deleteGlyph', args: { glyph } });
const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });

/** What the accept of steps answers, with later done while they waited. @param {Step[]} steps @param {Step[]} later @param {boolean} opens @param {any} [how] */
async function accept(steps, later, opens, how = {}) {
  const rootFS = createMemoryFS();
  let t = setup({ rootFS });
  t.session.tools.edit(steps, { propose: true });
  for (const st of later) t.session.tools.edit([st]);
  if (opens) { await t.run('save'); t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); }
  const s = t.session, [p] = s.state.proposals.values();
  /** @type {any} */
  let r;
  try { r = s.tools.commit(p.id, { byPerson: true, ...how }); } catch (e) { r = e; }
  return { s, r, open: s.state.proposals.has(p.id), w: (/** @type {string} */ g) => s.font.glyphs[g]?.layers['m-light'].width };
}

test('a glyph that is gone is left out of a whole accept, and a renamed one lands', async () => {
  for (const opens of [false, true]) {
    for (const [steps, later, lands, stale] of /** @type {[Step[], Step[], string[], string[]][]} */ ([
      [[width('n'), width('o')], [drop('o'), rename('n', 'en')], ['en'], ['o']],
      [[width('o'), width('n')], [rename('n', 'en'), drop('o')], ['en'], ['o']],
      // Its name is another glyph's now, which keeps its own width.
      [[width('n'), width('o')], [drop('o'), rename('n', 'en'), rename('v', 'o')], ['en'], ['o']],
      // Its name is that of another glyph the proposal shows, which lands.
      [[width('n'), width('o')], [drop('o'), rename('n', 'o')], ['o'], ['o (deleted)']],
      [[width('n'), width('o'), width('v')], [drop('o'), rename('n', 'en'), rename('v', 'o')], ['en', 'o'], ['o (deleted)']],
      // Both have the one name and neither lands.
      [[width('n'), width('o'), { op: 'addComponent', args: { base: 'v' }, glyph: 'n' }], [drop('o'), drop('v'), rename('n', 'o')], [], ['o', 'o (deleted)']],
      // One that uses the glyph that is gone goes with it.
      [[width('n'), { op: 'addComponent', args: { base: 'o' }, glyph: 'v' }], [drop('o'), rename('n', 'en')], ['en'], ['v']],
      [[width('v'), { op: 'addComponent', args: { base: 'o' }, glyph: 'n' }], [drop('o'), rename('v', 'o')], ['o'], ['n']],
      // None that is renamed lands, and one that is not does.
      [[width('n'), width('v')], [drop('n'), rename('o', 'oh')], ['v'], ['n']],
      [[width('n'), width('o')], [drop('o'), drop('n'), rename('v', 'vee')], [], ['n', 'o']],
    ])) {
      const { r, open, w } = await accept(steps, later, opens), what = `${opens} ${JSON.stringify(later)}`;
      assert.deepEqual([[...r.accepted ?? []].sort(), r.stale, r.undoLabel != null], [[...lands].sort(), stale, lands.length > 0], `${what} ${r.message}`);
      assert.equal(open, false);
      for (const g of lands) assert.equal(w(g), 640, what);
      if (w('o') !== undefined && !lands.includes('o')) assert.notEqual(w('o'), 640, what);
    }
  }
});

test('one whose step no longer runs is left out as well, with all of its steps', async () => {
  for (const opens of [false, true]) {
    const { font } = setup().session, { id: path, points: [node] } = font.glyphs.o.layers['m-light'].paths[0];
    const steps = [width('n'), width('o'), { op: 'moveNodes', args: { ids: [node.id], dx: 10, dy: 0 }, glyph: 'o' }];
    const { r, w, s } = await accept(steps, [{ op: 'deletePath', args: { path }, glyph: 'o' }, rename('n', 'en')], opens);
    assert.deepEqual([r.accepted, r.stale], [['en'], ['o']], `${opens} ${r.message}`);
    assert.equal(w('en'), 640);
    assert.notEqual(w('o'), 640);
    // Renamed as well, it is named as it is now.
    const both = await accept(steps, [{ op: 'deletePath', args: { path }, glyph: 'o' }, rename('n', 'en'), rename('o', 'oh')], opens);
    assert.deepEqual([both.r.accepted, both.r.stale], [['en'], ['oh']], `${opens} ${both.r.message}`);
    // With the two names swapped, it is the one that failed that is named.
    const swap = await accept(steps, [{ op: 'deletePath', args: { path }, glyph: 'o' }, rename('n', 'x'), rename('o', 'n'), rename('x', 'o')], opens);
    assert.deepEqual([swap.r.accepted, swap.r.stale], [['o'], ['n']], `${opens} ${swap.r.message}`);
    // One the person leaves out themselves is not said to be.
    const part = await accept(steps, [drop('o'), rename('n', 'en')], opens, { exceptGlyphs: ['o'] });
    assert.deepEqual([part.r.accepted, part.r.stale], [['en'], []], `${opens} ${part.r.message}`);
    const failing = await accept(steps, [{ op: 'deletePath', args: { path }, glyph: 'o' }, rename('n', 'en')], opens, { exceptGlyphs: ['o'] });
    assert.deepEqual([failing.r.accepted, failing.r.stale], [['en'], []], `${opens} ${failing.r.message}`);
    // One undo step takes it back.
    s.tools.history('undo');
    assert.notEqual(w('en'), 640);
  }
});

test('what the designer changed since in one that would land still stops the accept', async () => {
  for (const opens of [false, true]) {
    const { r, open, w } = await accept([width('n'), width('o')], [drop('o'), rename('n', 'en'), width('en', 700)], opens);
    assert.match(r.message ?? JSON.stringify(r), /the width of (n \(now en\)|en) changed since/, `${opens}`);
    assert.deepEqual([open, w('en')], [true, 700]);
  }
});

test('the status line says what an accept left out, and its warnings', () => {
  assert.equal(acceptStatus({ accepted: ['n'], stale: [], undoLabel: 'x' }), '');
  assert.equal(acceptStatus({ accepted: ['n'], stale: ['o', 'v'], undoLabel: 'x' }), 'Left out o and v: changed or deleted since the proposal');
  assert.match(acceptStatus({ accepted: ['n'], stale: ['a', 'b', 'c', 'd', 'e'], undoLabel: 'x' }), /^Left out a, b, c and 2 more: /);
  assert.equal(acceptStatus({ accepted: [], stale: ['o'], undoLabel: null }), 'Nothing applied; left out o: changed or deleted since the proposal');
  assert.equal(acceptStatus({ accepted: ['n'], stale: ['o'], undoLabel: 'x', warnings: ['outsideAxis: Height = 200 is outside', 'incompatible: n does not match'] }), 'Left out o: changed or deleted since the proposal · Height = 200 is outside · n does not match');
  assert.equal(acceptStatus({ accepted: ['n'], stale: [], undoLabel: 'x', warnings: ['incompatible: n does not match'] }), 'n does not match');
});

test('a step that uses what another glyph\'s step did lands with it after a rename', async () => {
  const made = { op: 'createGlyph', args: { glyph: 'z' } };
  const anchor = (/** @type {string} */ glyph, /** @type {string} */ name, /** @type {number} */ x) => ({ op: 'addAnchor', args: { name, x, y: 500 }, glyph });
  const place = (/** @type {string} */ base, /** @type {any} */ more = {}) => ({ op: 'addComponent', args: { base, ...more }, glyph: 'z' });
  const steps = [anchor('n', 'top', 300), anchor('o', '_top', 280), place('n'), place('o', { anchor: 'top' })];
  /** @param {Step[]} edit @param {Step[]} later @param {any} [how] */
  const run = (edit, later, how = {}) => {
    const s = setup().session;
    s.tools.edit([made]);
    const { proposal } = s.tools.edit(edit, { propose: true });
    for (const st of later) s.tools.edit([st]);
    return { s, r: s.tools.commit(proposal, { byPerson: true, ...how }) };
  };
  for (const [later, how, lands] of /** @type {[Step[], any, string[]][]} */ ([
    [[rename('n', 'en')], {}, ['en', 'o', 'z']],
    [[rename('z', 'zed')], {}, ['n', 'o', 'zed']],
    [[rename('n', 'en')], { glyphs: ['z'] }, ['z']],
    [[rename('n', 'en')], { exceptGlyphs: ['n'] }, ['o', 'z']],
  ])) {
    const { r } = run(steps, later, how);
    assert.deepEqual([[...r.accepted].sort(), r.stale], [lands, []], JSON.stringify([later, how]));
  }
  const { s } = run([width('o'), place('o', { useWidth: true })], [rename('n', 'en')], { exceptGlyphs: ['o'] });
  assert.equal(s.font.glyphs.z.layers['m-light'].width, 640, 'as it was shown');
});

test('many glyphs whose steps fail are found together, and a chain of them is not followed without end', async () => {
  const s = setup().session, names = Array.from({ length: 30 }, (_, i) => `t${i}`);
  s.tools.edit(names.flatMap((glyph) => [{ op: 'createGlyph', args: { glyph } }, { op: 'addAnchor', args: { name: 'top', x: 1, y: 1 }, glyph }]));
  const at = s.font, id = (/** @type {string} */ glyph) => at.glyphs[glyph].layers['m-light'].anchors[0].id;
  const move = (/** @type {string} */ glyph) => ({ op: 'moveAnchor', args: { id: id(glyph), dx: 5, dy: 0 }, glyph }), take = (/** @type {string} */ glyph) => ({ op: 'deleteAnchor', args: { id: id(glyph) }, glyph });
  /** @param {Step[]} steps @param {Step[]} later */
  const held = (steps, later) => {
    s.state.font = at; s.state.glyph = 'n';
    const { proposal } = s.tools.edit(steps, { propose: true });
    s.tools.edit(later);
    s.tools.edit([rename('n', 'en')]);
    const { accepted, stale } = s.tools.commit(proposal, { byPerson: true });
    return [[...accepted].sort(), [...stale].sort()];
  };
  assert.deepEqual(held([width('n'), ...names.map(move)], names.slice(1).map(take)), [['en', 't0'], names.slice(1).sort()]);
  assert.deepEqual(held([width('n'), ...names.map(move)], names.map(drop)), [['en'], [...names].sort()]);
  // t0 fails, so t1 has no anchor to place on, and so on: two such links are followed, and a longer chain lands nothing.
  const link = (/** @type {number} */ k) => ['addAnchor', 'addComponent', 'addComponent'].map((op, i) => ({ op, args: i === 0 ? { name: `a${k}`, x: 5, y: 5 } : i === 1 ? { base: `t${k - 1}` } : { base: 'o', anchor: `a${k - 1}` }, glyph: `t${k}` }));
  const marks = [0, 1, 2, 3].map((k) => ({ op: 'addAnchor', args: { name: `_a${k}`, x: 5, y: 5 }, glyph: 'o' }));
  const chain = (/** @type {number} */ length) => [width('n'), ...marks, link(0)[0], move('t0'), ...Array.from({ length }, (_, k) => link(k + 1)).flat()];
  assert.deepEqual(held(chain(1), [take('t0')]), [['en', 'o'], ['t0', 't1']]);
  assert.deepEqual(held(chain(2), [take('t0')]), [[], ['en', 'o', 't0', 't1', 't2']]);
});

test('picking by name tells a glyph that is gone from the one that has its name now', async () => {
  const steps = [width('n'), width('o'), width('v')], later = [drop('o'), rename('n', 'en'), rename('v', 'o')];
  for (const opens of [false, true]) {
    const all = await accept(steps, later, opens, { glyphs: ['n', 'o', 'v'] });
    assert.deepEqual([[...all.r.accepted].sort(), all.r.stale, all.w('o')], [['en', 'o'], ['o (deleted)'], 640], `${opens}`);
    // It is not one that can still be picked.
    const none = await accept(steps, [drop('n'), drop('o'), rename('v', 'o')], opens, { glyphs: ['n'] });
    assert.match(none.r.message ?? JSON.stringify(none.r), /Pick from those that can \(v \(now o\)\)/);
    const gone = await accept(steps, later, opens, { glyphs: ['o'] });
    assert.deepEqual([gone.r.code, gone.open], ['stale-selection', true], `${opens}`);
    assert.match(gone.r.message, /Pick from those that can \(n \(now en\) and v \(now o\)\)|Pick from those that can \(n \(now en\), v \(now o\)\)/);
  }
});
