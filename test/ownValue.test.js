// A proposal that sets a project value to what it already was shows no change there. If the value changes while it waits, the accept
// would set it back unsaid, so it is refused (#1036).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { readField } from '../src/core/projectFields.js';
import { setup } from './support/files.js';

/** @typedef {{ op: string, args: Record<string, any>, glyph?: string }} Step */
const name = (/** @type {string} */ familyName) => ({ op: 'setFamilyName', args: { familyName } });
const xHeight = (/** @type {number} */ v, master = 'Light') => ({ op: 'setMaster', args: { master, metrics: { xHeight: v } } });
const ascender = (/** @type {number} */ typoAscender) => ({ op: 'setLineMetrics', args: { typoAscender } });
const italic = (/** @type {number} */ angle) => ({ op: 'setDerivedStyle', args: { target: 'Light', recipe: { angle, styleName: 'Light Italic' } } });

/** A proposal that waits while later runs, accepted in the same session or after a save and an open. @param {Step[]} first @param {Step[]} steps @param {Step[]} later @param {boolean} opens @param {any} [how] */
async function waits(first, steps, later, opens, { older = false, ...how } = {}) {
  const rootFS = createMemoryFS();
  let t = setup({ rootFS });
  for (const st of first) t.session.tools.edit([st]);
  t.session.tools.edit(steps, { propose: true });
  for (const st of later) t.session.tools.edit([st]);
  /** @type {any} */
  let opened = null;
  if (opens) {
    await t.run('save');
    // As a Stemma before #975 saved it: without the font it was made on.
    if (older) for (const [path, text] of rootFS.files) if (/\/proposals\/.*\.json$/.test(path)) { const { on, ...rec } = JSON.parse(new TextDecoder().decode(text)); assert.ok(on); rootFS.files.set(path, new TextEncoder().encode(JSON.stringify(rec))); }
    t = setup({ rootFS }); opened = await t.run(`open ${(await t.run('projects'))[0].id}`); }
  const s = t.session, [p] = s.state.proposals.values(), at = s.font;
  /** @type {any} */
  let r;
  try { r = s.tools.commit(p.id, { byPerson: true, ...how }); } catch (e) { r = e; }
  return { s, r, opened, same: s.font === at, open: s.state.proposals.has(p.id), get: (/** @type {string} */ k) => readField(s.font, k) };
}

const OWN = /** @type {[string, Step[], Step[], Step[], string, any, RegExp][]} */ ([
  ['the family name', [], [name('Stemma Test')], [name('Later')], 'familyName', 'Later', /family name \(now "Later"\) changed since it was proposed/],
  ['a metric', [], [xHeight(500)], [xHeight(555)], 'masters/m-light/metrics/xHeight', 555, /Light x-height \(now 555\) changed since/],
  ['line metrics', [ascender(800)], [ascender(800)], [ascender(900)], 'masters/m-light/fontinfo/openTypeOS2TypoAscender', 900, /\(now 900\).* changed since/],
  ['a derived italic', [italic(9)], [italic(9)], [italic(12)], 'derivedStyles/m-light', { angle: 12, styleName: 'Light Italic' }, /changed since/],
  ['one value beside another that it does change', [], [name('Stemma Test'), xHeight(520)], [name('Later')], 'familyName', 'Later', /family name \(now "Later"\)/],
  ['a value beside a glyph', [], [name('Stemma Test'), { op: 'setWidth', args: { width: 700 }, glyph: 'n' }], [name('Later')], 'familyName', 'Later', /family name \(now "Later"\)/],
]);

for (const opens of [false, true]) test(`a value set to what it was is not put back over a later one: ${opens ? 'opened again' : 'in one session'}`, async () => {
  for (const [what, first, steps, later, key, now, says] of OWN) {
    const r = await waits(first, steps, later, opens);
    assert.equal(r.r.code, 'stale-metadata', `${what}: ${JSON.stringify(r.r)}`);
    assert.match(r.r.message, says, what);
    assert.match(r.r.message, /still open\.$/);
    assert.deepEqual([r.same, r.open, r.get(key), r.r.fields.includes(key)], [true, true, now, true], what);
    // A proposal saved with the fields as they were is as in one session: the accept finds it, and the open does not say so.
    if (opens) assert.equal(!!r.opened.proposals[0].changedSince?.includes(`(${key})`), !['a derived italic', 'one value beside another that it does change'].includes(what), what);
  }
});

test('it is refused for part of its glyphs too', async () => {
  for (const opens of [false, true]) {
    const width = (/** @type {string} */ glyph) => ({ op: 'setWidth', args: { width: 700 }, glyph });
    const r = await waits([], [name('Stemma Test'), width('n'), width('o')], [name('Later')], opens, { glyphs: ['n'] });
    assert.deepEqual([r.r.code, r.same, r.get('familyName')], [opens ? 'atomic-group' : 'stale-metadata', true, 'Later'], `${opens}`);
  }
});

test('it lands when the value is still what it was, whatever else changed', async () => {
  for (const opens of [false, true]) for (const later of [[], [name('Later'), name('Stemma Test')], [xHeight(555)], [{ op: 'setWidth', args: { width: 640 }, glyph: 'o' }]]) {
    const { r, get } = await waits([], [name('Stemma Test'), { op: 'setWidth', args: { width: 700 }, glyph: 'n' }], later, opens);
    assert.deepEqual([r.accepted, r.stale], [['n'], []], `${opens} ${JSON.stringify(later)}`);
    assert.equal(get('familyName'), 'Stemma Test');
  }
});

test('the names in a derived style follow a rename, and a master made since takes a value set in all, without a refusal', async () => {
  for (const opens of [false, true]) {
    const swap = { op: 'setDerivedStyle', args: { target: 'Light', recipe: { angle: 9, styleName: 'Light Italic', swaps: [['n', 'o']] } } };
    const r = await waits([], [{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }, name('Next')], [swap], opens);
    assert.ok(r.r.accepted?.includes('en'), `${opens}: ${r.r.message}`);
    assert.deepEqual(r.get('derivedStyles/m-light').swaps, [['en', 'o']]);
  }
  // The list of glyphs left out of an export is the whole font's, and a rename follows in it.
  const { session: h } = setup(), p = h.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }, name('Next')], { propose: true });
  h.state.font = { ...h.font, rev: (h.font.rev ?? 0) + 1, masters: h.font.masters.map((/** @type {any} */ m) => ({ ...m, ufo: { ...m.ufo, lib: { ...m.ufo?.lib, 'public.skipExportGlyphs': ['n'] } } })) };
  assert.ok(h.tools.commit(p.proposal, { byPerson: true }).accepted.includes('en'));
  assert.deepEqual(h.font.masters[0].ufo.lib['public.skipExportGlyphs'], ['en']);
  const medium = { op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'empty' } };
  const { r, s } = await waits([ascender(800)], [ascender(800), name('Next')], [medium], false);
  assert.equal(readField(s.font, `masters/${s.font.masters.find((/** @type {any} */ m) => m.name === 'Medium').id}/fontinfo/openTypeOS2TypoAscender`), 800);
  assert.equal(r.undoLabel != null, true, r.message);
  assert.equal(s.font.familyName, 'Next');
});

test('a style no step sets keeps the names a rename carries into it, beside a step that sets another', async () => {
  const bold = { op: 'setDerivedStyle', args: { target: 'Bold', recipe: { angle: 9, styleName: 'Bold Italic', swaps: [['n', 'o']] } } };
  for (const opens of [false, true]) {
    const r = await waits([], [{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }, italic(9)], [bold], opens);
    assert.ok(r.r.accepted?.includes('en'), `${opens}: ${r.r.message}`);
    assert.deepEqual(r.get('derivedStyles/m-bold').swaps, [['en', 'o']]);
    // The one it does set is judged, named by its id too.
    const own = { op: 'setDerivedStyle', args: { target: 'm-light', recipe: italic(9).args.recipe } };
    assert.equal((await waits([italic(9)], [{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }, own], [italic(12)], opens)).r.code, 'stale-metadata', `${opens}`);
  }
});

test('a derived style is known by the id its step set, not by a name', async () => {
  const style = (/** @type {string} */ target, /** @type {any} */ recipe) => ({ op: 'setDerivedStyle', args: { target, recipe: { styleName: 'Italic', ...recipe } } });
  const { session } = setup();
  const added = { op: 'addInstance', args: { styleName: 'Light', location: { wght: 350 } } };
  session.tools.edit([added]);
  const instance = session.font.designspace.instances.find((/** @type {any} */ i) => i.styleName === 'Light').id;
  for (const opens of [false, true]) {
    // The master Light is set; the instance Light only has the rename carried into it.
    const both = await waits([added], [{ op: 'renameGlyph', args: { glyph: 'n', to: 'en' } }, style('Light', { angle: 9 })], [style(instance, { angle: 5, swaps: [['n', 'o']] })], opens);
    assert.ok(both.r.accepted?.includes('en'), `${opens}: ${both.r.message}`);
    assert.deepEqual(both.get(`derivedStyles/${instance}`).swaps, [['en', 'o']]);
    // An instance's own style, and a name an earlier step of the proposal gives.
    const own = await waits([added, style(instance, { angle: 9 })], [style(instance, { angle: 9 })], [style(instance, { angle: 12 })], opens);
    assert.deepEqual([own.r.code, own.get(`derivedStyles/${instance}`).angle], ['stale-metadata', 12], `${opens}`);
    // Cleared where there was none, over one made since.
    const cleared = await waits([], [{ op: 'setDerivedStyle', args: { target: 'm-light', recipe: null } }], [style('Light', { angle: 12 })], opens);
    assert.deepEqual([cleared.r.code, cleared.get('derivedStyles/m-light')?.angle], ['stale-metadata', 12], `${opens}`);
    const named = await waits([style('Light', { angle: 9 })], [{ op: 'setMaster', args: { master: 'Light', name: 'Thin' } }, style('Thin', { angle: 9 })], [style('Light', { angle: 12 })], opens);
    assert.deepEqual([named.r.code, named.get('derivedStyles/m-light').angle], ['stale-metadata', 12], `${opens}`);
  }
});

test('a proposal an earlier Stemma saved lands over a master made since', async () => {
  const medium = { op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'empty' } };
  const { r, s, opened } = await waits([ascender(800)], [ascender(850)], [medium], true, { older: true });
  assert.equal(r.undoLabel, 'setLineMetrics', r.message);
  assert.equal(opened.proposals[0].changedSince, undefined);
  assert.deepEqual(s.font.masters.map((/** @type {any} */ m) => m.ufo.fontinfo.openTypeOS2TypoAscender), [850, 850, 850]);
});
