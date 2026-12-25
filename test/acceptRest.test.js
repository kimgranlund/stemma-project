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
      // One that uses the glyph that is gone goes with it.
      [[width('n'), { op: 'addComponent', args: { base: 'o' }, glyph: 'v' }], [drop('o'), rename('n', 'en')], ['en'], ['v']],
      // None that is renamed lands, and one that is not does.
      [[width('n'), width('v')], [drop('n'), rename('o', 'oh')], ['v'], ['n']],
      [[width('n'), width('o')], [drop('o'), drop('n'), rename('v', 'vee')], [], ['n', 'o']],
    ])) {
      const { r, open, w } = await accept(steps, later, opens), what = `${opens} ${JSON.stringify(later)}`;
      assert.deepEqual([r.accepted, r.stale, r.undoLabel != null], [lands, stale, lands.length > 0], `${what} ${r.message}`);
      assert.equal(open, false);
      for (const g of lands) assert.equal(w(g), 640, what);
      if (w('o') !== undefined) assert.notEqual(w('o'), 640, what);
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
  assert.equal(acceptStatus({ accepted: ['n'], stale: ['o', 'v'], undoLabel: 'x' }), 'Left out o, v: changed or deleted since the proposal');
  assert.equal(acceptStatus({ accepted: [], stale: ['o'], undoLabel: null }), 'Nothing applied; left out o: changed or deleted since the proposal');
  assert.equal(acceptStatus({ accepted: ['n'], stale: ['o'], undoLabel: 'x', warnings: ['outsideAxis: Height = 200 is outside', 'incompatible: n does not match'] }), 'Left out o: changed or deleted since the proposal · Height = 200 is outside · n does not match');
  assert.equal(acceptStatus({ accepted: ['n'], stale: [], undoLabel: 'x', warnings: ['incompatible: n does not match'] }), 'n does not match');
});
