// The mark of renamed point ids is saved with the layer and with an open proposal (#1034, src/core/idEpoch.js), so an accept after a
// reopen or a restore is refused where the proposal's ids name other points by then, as it is within one session (#65).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { everyLayer } from '../src/core/model.js';
import { EPOCH_KEY, epochOfRename, epochOfTransfer, glyphAsSaved, glyphFromSaved, savedEpoch } from '../src/core/idEpoch.js';
import { fontProposedOn, proposedOn } from '../src/core/proposedOn.js';
import { readGlif, writeGlif } from '../src/store/glif.js';
import { setup } from './support/files.js';

const BOLD = 'm-bold';
/** @typedef {{ t: ReturnType<typeof setup>, id?: string }} At */

/** @param {any} font @param {Record<string, string>} map in v's Light: as a file saved before the mark has it */
const renumber = (font, map) => { for (const q of font.glyphs.v.layers['m-light'].paths[0].points) q.id = map[q.id] ?? q.id; };
const SWAP = { n2: 'n3', n3: 'n2' };
/** The sample font, v in view. other: Light's n2 and n3 are the other way round, with no mark. */
function start(other = false) {
  const font = createSampleFont();
  if (other) renumber(font, SWAP);
  const t = setup({ font });
  return { t };
}
/** An edit that lands, on v. @param {At} at @param {string} op @param {any} args @param {any} [how] */
function edit(at, op, args, how = {}) {
  const s = at.t.session, r = s.tools.edit([{ op, args, glyph: 'v', ...how }], { why: 'x' });
  if (r.proposal) s.tools.commit(r.proposal);
}
const only = (/** @type {string} */ master) => ({ master, allMasters: false });
const rename = (/** @type {At} */ at, master = 'Bold', map = SWAP) => edit(at, 'renamePoints', { path: 'p1', map }, only(master));
const transfer = (/** @type {At} */ at) => edit(at, 'setLayerFrom', { from: 'Light', to: 'Bold' });
/** Hold a move of n2. @param {At} at @param {string} [master] */
function propose(at, master = 'Bold') { at.id = at.t.session.tools.edit([{ op: 'moveNodes', glyph: 'v', args: { ids: ['n2'], dx: 7, dy: 0 }, ...only(master) }], { why: 'Mine', propose: true }).proposal; }
/** Save, and open in a new session. @param {At} at @returns {Promise<At>} */
async function reopen(at) {
  await at.t.run('save');
  const t = setup({ rootFS: at.t.rootFS });
  await t.run(`open ${(await t.run('projects'))[0].id}`);
  return { t, id: [...t.session.state.proposals.values()].find((/** @type {any} */ p) => p.why === 'Mine')?.id };
}
/** Restore the checkpoint c. @param {At} at */
async function restore(at) { const r = await at.t.run('restore c'); if (r.proposal) at.t.session.tools.commit(r.proposal); }
/** Where v's points are, by layer and id. @param {At} at */
const places = (at) => Object.fromEntries(everyLayer(at.t.session.font.glyphs.v).flatMap(([l, x]) => x.paths.flatMap((p) => p.points.map((q) => [`${l} ${q.id}`, `${q.x},${q.y}`]))));
/** Accept it: refused with the font as it was, or what moved. @param {At} at */
function accept(at) {
  const s = at.t.session, was = places(at), font = s.font;
  assert.ok(at.id, 'it is open');
  try { s.tools.commit(at.id); } catch (e) { assert.equal(s.font, font, 'the font is as it was'); return /** @type {any} */ (e).code; }
  const now = places(at);
  return Object.keys(now).filter((k) => now[k] !== was[k] && / n/.test(k));
}
const mark = (/** @type {At} */ at, target = BOLD) => Object.fromEntries(everyLayer(at.t.session.font.glyphs.v))[target].idEpoch;
/** The keys in v's files, by file. @param {At} at */
const keys = (at) => [...at.t.rootFS.files].filter(([p]) => /\/sources\/.*\/v\.glif$/.test(p)).map(([, b]) => new TextDecoder().decode(b).includes(EPOCH_KEY));

test('a proposal from before a rename is refused after a save and an open, and another', async () => {
  let at = start();
  propose(at); rename(at);
  const held = mark(at);
  at = await reopen(at);
  assert.equal(mark(at), held);
  assert.deepEqual(keys(at).sort(), [false, true], 'Bold alone has the key');
  assert.equal(accept(at), 'stale-ids');
  at = await reopen(at);
  assert.equal(accept(at), 'stale-ids');
});

test('a proposal lands after a reopen where its ids name what they did', async () => {
  const undone = start();
  propose(undone); rename(undone); await undone.t.run('undo');
  const after = start();
  rename(after); propose(after);
  const elsewhere = start();
  propose(elsewhere);
  const [a, b] = elsewhere.t.session.font.glyphs.o.layers[BOLD].paths[0].points.filter((q) => q.kind === 'node').map((q) => q.id);
  edit(elsewhere, 'renamePoints', { path: 'p1', map: { [a]: b, [b]: a } }, { glyph: 'o', ...only('Bold') });
  assert.ok(elsewhere.t.session.font.glyphs.o.layers[BOLD].idEpoch, 'o was renamed');
  for (const at of [undone, after, elsewhere]) assert.deepEqual(accept(await reopen(at)), [`${BOLD} n2`]);
});

test('a restore brings the mark of the ids it brings', async () => {
  const at = start();
  await at.t.run('save');
  propose(at); rename(at);
  await at.t.run('checkpoint c'); await at.t.run('undo');
  assert.equal(mark(at), undefined);
  await restore(at);
  assert.ok(mark(at));
  assert.equal(accept(at), 'stale-ids');
});

test('an intermediate and a smart layer count as a master does, in one session and after a reopen', async () => {
  const layers = /** @type {const} */ ([['Light~i1', 'm-light~i1', [{ op: 'addIntermediate', args: { glyph: 'v', master: 'Light', location: { wght: 500 }, copy: 'master' } }]],
    ['Light~s2', 'm-light~s2', [{ op: 'addGlyphAxis', args: { glyph: 'v', name: 'Height', min: 0, max: 100 } }, { op: 'addSmartLayer', args: { glyph: 'v', location: { Height: 0 } } }, { op: 'addSmartLayer', args: { glyph: 'v', location: { Height: 50 } } }]]]);
  for (const [target, key, steps] of layers) {
    for (const again of [false, true]) {
      let at = start();
      at.t.session.tools.edit([...steps], { why: 'A layer' });
      propose(at, target); rename(at, target);
      if (again) at = await reopen(at);
      assert.ok(mark(at, key), target);
      assert.equal(accept(at), 'stale-ids', `${target}, ${again ? 'reopened' : 'one session'}`);
    }
  }
});

test('a transfer that keeps the ids is no rename: no key, and it keeps the mark of a rename before it', async () => {
  // Bold is renamed to match Light, whose ids were so before there were marks, and then takes Light's drawing.
  for (const transfers of [1, 2]) {
    let at = start(true);
    propose(at); rename(at);
    const held = mark(at);
    for (let i = 0; i < transfers; i++) { transfer(at); edit(at, 'moveNodes', { ids: ['n5'], dx: 1, dy: 0 }, only('Light')); }
    assert.match(mark(at) ?? '', /^s/);
    at = await reopen(at);
    assert.equal(mark(at), held, `${transfers} transfers`);
    assert.equal(accept(at), 'stale-ids');
  }
  // The same through a checkpoint.
  const back = start(true);
  await back.t.run('save');
  propose(back); rename(back); transfer(back);
  await back.t.run('checkpoint c'); await back.t.run('undo'); await back.t.run('undo');
  await restore(back);
  assert.equal(accept(back), 'stale-ids');
  // Never renamed: the session refuses, as before, and the file has nothing.
  const plain = start();
  propose(plain); transfer(plain);
  assert.equal(accept(plain), 'stale-ids');
  const again = await reopen(plain);
  assert.deepEqual(keys(again), [false, false]);
  assert.deepEqual(accept(again), [`${BOLD} n2`]);
});

test('renamed in both masters: a proposal from after lands past a transfer, one from before does not', async () => {
  const both = () => { const at = start(); return { at, go: () => { rename(at, 'Light'); rename(at); } }; };
  const after = both();
  after.go(); propose(after.at); transfer(after.at);
  assert.deepEqual(accept(await reopen(after.at)), [`${BOLD} n2`]);
  const before = both();
  propose(before.at); before.go(); transfer(before.at);
  assert.equal(accept(await reopen(before.at)), 'stale-ids');
  const restored = both();
  await restored.at.t.run('save');
  propose(restored.at); restored.go(); transfer(restored.at);
  await restored.at.t.run('checkpoint c');
  for (let i = 0; i < 3; i++) await restored.at.t.run('undo');
  await restore(restored.at);
  assert.equal(accept(restored.at), 'stale-ids');
});

test('a transfer that brings other ids is saved as a rename is', async () => {
  let at = start(true);
  propose(at); transfer(at);
  at = await reopen(at);
  assert.match(mark(at) ?? '', /^t/);
  assert.equal(accept(at), 'stale-ids');
});

test('a transfer into a layer with no drawing is marked too, since what was there may be what a proposal names', async () => {
  let at = start(true);
  propose(at); edit(at, 'deletePath', { path: 'p1' }, only('Bold')); transfer(at);
  at = await reopen(at);
  assert.match(mark(at) ?? '', /^t/);
  assert.equal(accept(at), 'stale-ids');
});

test('the same rename made again is another mark', () => {
  const at = start();
  rename(at); const first = mark(at);
  propose(at); rename(at); rename(at);
  assert.notEqual(mark(at), first);
  assert.equal(accept(at), 'stale-ids');
  assert.notEqual(epochOfTransfer('r1', false, 'x'), epochOfTransfer('r2', false, 'x'));
});

test('the record keeps the mark under lib, as the file does, and nothing of it where there is none', async () => {
  const at = start();
  rename(at); propose(at);
  await at.t.run('save');
  const [, bytes] = [...at.t.rootFS.files].find(([p]) => p.includes('/proposals/')) ?? [];
  const rec = JSON.parse(new TextDecoder().decode(/** @type {any} */ (bytes)));
  const [glyph] = Object.values(rec.on.glyphs);
  assert.equal(glyph.layers[BOLD].lib[EPOCH_KEY], mark(at));
  assert.ok(!JSON.stringify(rec).includes('"idEpoch"'));
  // Nothing changed since, so it is made on the font's own glyph and the accept sees no change.
  const again = await reopen(at), s = again.t.session;
  assert.equal(s.state.proposals.get(again.id).before.v, s.font.glyphs.v);
  // One with no mark at all, as an earlier Stemma saved it on a font that had none.
  const old = start();
  propose(old);
  await old.t.run('save');
  assert.ok(!new TextDecoder().decode([...old.t.rootFS.files].find(([p]) => p.includes('/proposals/'))?.[1]).includes('poch'));
});

test('a glyph that is gone since comes back from the record with its mark', () => {
  const at = start();
  rename(at); propose(at);
  const on = proposedOn(at.t.session.state.proposals.get(at.id)), { v: _, ...glyphs } = at.t.session.font.glyphs;
  assert.equal(fontProposedOn(on, { ...at.t.session.font, glyphs }, (f) => f).glyphs.v.layers[BOLD].idEpoch, mark(at));
});

test('the .glif: a key for a mark to save and nothing else, a value of another form is kept as it was', () => {
  const g = createSampleFont().glyphs.v, l = g.layers[BOLD];
  const text = (/** @type {any} */ layer) => writeGlif(g, layer, { isDefault: false });
  const plain = text(l);
  assert.equal(text({ ...l, idEpoch: 's1abc~' }), plain);
  const marked = text({ ...l, idEpoch: 's1abc~r2x' });
  assert.equal(readGlif(marked).layer.idEpoch, 'r2x');
  assert.equal(readGlif(marked).layer.lib, undefined);
  assert.equal(text(readGlif(marked).layer), marked, 'written again as it was read');
  for (const bad of ['s1abc~r2x', 'x', 'r2x r3', '', 7]) {
    const read = readGlif(text({ ...l, lib: { [EPOCH_KEY]: bad } })).layer;
    assert.deepEqual([read.idEpoch, read.lib?.[EPOCH_KEY]], [undefined, bad]);
    assert.equal(readGlif(text({ ...read, idEpoch: 'r9' })).layer.idEpoch, 'r9', 'a rename writes over it');
  }
});

test('a mark that is not text, as a damaged record can bring, does not stop a save', async () => {
  for (const idEpoch of [0, 7, true, {}, ['r1'], 'not a mark', `r${'1'.repeat(200)}`]) {
    const at = start(), s = at.t.session, v = structuredClone(s.font.glyphs.v);
    /** @type {any} */ (v.layers[BOLD]).idEpoch = idEpoch;
    s.tools.edit([{ op: 'restoreGlyphs', args: { glyphs: { v } } }], { why: 'x', byPerson: true });
    for (const p of [...s.state.proposals.values()]) s.tools.commit(p.id, { byPerson: true });
    assert.deepEqual(mark(at), idEpoch);
    await at.t.run('save');
    assert.deepEqual(keys(at), [false, false]);
  }
});

test('the marks: what is saved of each, and a glyph there and back in every kind of layer', () => {
  const r = epochOfRename(undefined, 'a'), s = epochOfTransfer(r, true, 'b');
  assert.deepEqual([undefined, r, s, epochOfTransfer(s, true, 'c'), epochOfTransfer(undefined, true, 'b'), epochOfTransfer(r, false, 'b').slice(0, 1)].map((m, i) => (i === 5 ? m : savedEpoch(m))), [undefined, r, r, r, undefined, 't']);
  assert.notEqual(s, epochOfTransfer(r, true, 'c'));
  const layer = (/** @type {any} */ x) => ({ paths: [], width: 1, ...x });
  const g = /** @type {any} */ ({ name: 'v', layers: { a: layer({ idEpoch: r }), b: layer({ lib: { x: 1 } }) }, intermediates: { i1: layer({ idEpoch: s, lib: { x: 1 } }) }, smartLayers: { a: [layer({ idEpoch: epochOfTransfer(undefined, true, 'b') })] } });
  const saved = glyphAsSaved(g);
  assert.deepEqual([saved.layers.a.lib, saved.layers.b.lib, saved.intermediates.i1.lib, saved.smartLayers.a[0].lib], [{ [EPOCH_KEY]: r }, { x: 1 }, { x: 1, [EPOCH_KEY]: r }, undefined]);
  assert.ok(!JSON.stringify(saved).includes('"idEpoch"'));
  assert.deepEqual(glyphFromSaved(saved), { ...g, intermediates: { i1: layer({ idEpoch: r, lib: { x: 1 } }) }, smartLayers: { a: [layer({})] } });
});
