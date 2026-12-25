// A proposal that sets a project value to what it already was shows no change there. If the value changes while it waits, the accept
// would set it back unsaid, so it is refused (#1036). So is one that takes back a value in the system spec, an axis or an instance (#1043).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { readField } from '../src/core/projectFields.js';
import { fieldsBack } from '../src/agent/fieldsBack.js';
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

test('a derived style is known by the id its step sets at the accept, whichever master has its name by then', async () => {
  const rename = (/** @type {string} */ master, /** @type {string} */ to) => ({ op: 'setMaster', args: { master, name: to } });
  const { r, get } = await waits([italic(9)], [italic(9)], [rename('m-light', 'Thin'), rename('m-bold', 'Light'), italic(12)], false);
  assert.deepEqual([r.code, get('derivedStyles/m-bold').angle], ['stale-metadata', 12]);
});

const upper = (/** @type {any} */ values, /** @type {any} */ more = {}) => ({ op: 'setSystem', args: { case: 'upper', values, ...more } });
const axis = (/** @type {any} */ args) => ({ op: 'setAxis', args: { axis: 'wght', ...args } });
const instance = (/** @type {string} */ styleName, /** @type {number} */ wght) => ({ op: 'addInstance', args: { styleName, location: { wght } } });
const place = (/** @type {number} */ wght) => ({ op: 'setInstance', args: { instance: 'Medium', location: { wght } } });
const family = (/** @type {string} */ familyName) => ({ op: 'setInstance', args: { instance: 'Medium', familyName } });
const spec = (/** @type {any} */ s) => s.font.settings.font.system, space = (/** @type {any} */ s) => s.font.designspace;

test('an accept does not take back a later value in the system spec, an axis or an instance: it names it', async () => {
  const light = { master: 'Light' }, medium = instance('Medium', 500);
  for (const [what, first, steps, later, says] of /** @type {[string, Step[], Step[], Step[], RegExp][]} */ ([
    ['a stem', [upper({ stem: 80 })], [upper({ stem: 85 })], [upper({ stem: 90 }, light)], /stale: Light upper stem in the system spec \(now 90\) changed since/],
    ['a stem set to what it was', [upper({ stem: 80 })], [upper({ stem: 80 })], [upper({ stem: 90 }, light)], /Light upper stem in the system spec \(now 90\)/],
    ['a stem there was none of', [], [upper({ stem: 85 }, light)], [upper({ stem: 90 }, light)], /Light upper stem in the system spec \(now 90\)/],
    ['a stem taken off since', [upper({ stem: 80 }, light)], [upper({ stem: 85 }, light)], [upper({ stem: null }, light)], /in the system spec \(now absent\)/],
    ...['layer', 'src'].map((k) => /** @type {any} */ ([`a named value ${k}`, [upper({ stem: 80 })], [upper({}, { names: { [k]: 100 } })], [upper({}, { names: { [k]: 120 } })], new RegExp(`${k} in the system spec \\(now 120\\)`)])),
    ['a terminal', [upper({ stem: 80 }, { terminal: 'butt' })], [upper({ stem: 80 }, { terminal: 'round' })], [upper({ stem: 80 }, { terminal: 'square' })], /terminal in the system spec \(now "square"\)/],
    ['an axis', [axis({ maximum: 700 })], [axis({ maximum: 800 })], [axis({ maximum: 900 })], /stale: axis Weight maximum \(now 900\) changed since/],
    ['an axis set to what it was', [axis({ maximum: 700 })], [axis({ maximum: 700 })], [axis({ maximum: 900 })], /axis Weight maximum \(now 900\)/],
    ['an instance', [medium], [place(550)], [place(450)], /stale: the masters, instances or axes changed since its designspace preview was shown/],
    ['a family name beside a place it previewed', [medium], [place(550), family('Deck')], [family('Text')], /stale: instance Medium family name \(now "Text"\) changed since/],
    ['an instance set to where it was', [medium], [place(500)], [place(450)], /stale: instance Medium place on wght \(now 450\) changed since/],
    ['the name of an instance\'s family', [medium], [family('Deck')], [family('Text')], /stale: instance Medium family name \(now "Text"\) changed since/],
    ['an instance it deletes', [medium], [{ op: 'deleteInstance', args: { instance: 'Medium' } }], [place(450)], /stale: the masters, instances or axes changed since its designspace preview was shown/],
    ['a value beside another it changes', [upper({ stem: 80 })], [upper({ stem: 85 }), name('Next')], [upper({ stem: 90 }, light)], /Light upper stem in the system spec \(now 90\)/],
  ])) for (const opens of [false, true]) {
    const { r, same, open } = await waits(first, steps, later, opens);
    // Where its places were previewed, the preview's own refusal says it.
    const previewed = /preview/.test(says.source);
    assert.equal(r.code, previewed ? 'stale-designspace' : 'stale-metadata', `${what}, ${opens}: ${r.message}`);
    assert.match(r.message, says, `${what}, ${opens}`);
    assert.deepEqual([same, open, r.fields], [true, true, previewed ? undefined : [/system/.test(r.message) ? 'system' : 'designspace']], `${what}, ${opens}`);
  }
});

test('what it and the designer changed apart both land', async () => {
  for (const opens of [false, true]) {
    let { s, r } = await waits([upper({ stem: 80 })], [upper({ stem: 85 }, { master: 'Light' })], [upper({ stem: 90 }, { master: 'Bold' }), upper({ thin: 30 })], opens);
    assert.equal(r.undoLabel, 'setSystem', r.message);
    assert.deepEqual(spec(s).masters, { 'm-light': { upper: { stem: 85, thin: 30 } }, 'm-bold': { upper: { stem: 90, thin: 30 } } });
    ({ s, r } = await waits([axis({ maximum: 700 }), instance('Medium', 500)], [axis({ maximum: 800 }), instance('Book', 400)], [axis({ name: 'Heft' }), place(450), instance('Semibold', 600)], opens));
    assert.ok(r.undoLabel, r.message);
    assert.deepEqual([space(s).axes[0].name, space(s).axes[0].maximum, space(s).instances.map((/** @type {any} */ i) => `${i.styleName} ${i.location.wght.user}`).sort()], ['Heft', 800, ['Book 400', 'Medium 450', 'Semibold 600']]);
    // Two fields of one instance.
    ({ s, r } = await waits([instance('Medium', 500)], [{ op: 'setInstance', args: { instance: 'inst1', familyName: 'Deck' } }], [{ op: 'setInstance', args: { instance: 'Medium', styleName: 'Middle' } }], opens));
    assert.ok(r.undoLabel, `${opens}: ${r.message}`);
    assert.deepEqual([space(s).instances[0].styleName, space(s).instances[0].familyName], ['Middle', 'Deck']);
    // The designer made the same change, or none.
    for (const later of [upper({ stem: 85 }), upper({ stem: 80 })]) {
      ({ s, r } = await waits([upper({ stem: 80 })], [upper({ stem: 85 }), name('Next')], [later], opens));
      assert.ok(r.undoLabel, r.message);
      assert.equal(spec(s).masters['m-light'].upper.stem, 85);
    }
  }
});

test('only what the accept leaves as the proposal showed it is taken back, and a thing deleted is named once', () => {
  const font = (/** @type {any} */ designspace) => ({ masters: [], designspace });
  const at = (/** @type {number} */ value, /** @type {any[]} */ more = []) => ({ axes: [], instances: [{ id: 'i1', styleName: 'Medium', value }, ...more] });
  const says = (/** @type {any} */ was, /** @type {any} */ showed, /** @type {any} */ now, /** @type {any} */ next) => fieldsBack({ madeOn: font(was), meta: { after: { designspace: showed } } }, font(now), font(next)).map((b) => b.label);
  assert.deepEqual(says(at(1), at(3), at(2), at(3)), ['instance Medium value']);
  assert.deepEqual(says(at(1), at(3), at(2), at(4)), [], 'it adds to the later one');
  // One it deletes goes with what was changed in it. One made since goes by what is done to all.
  const none = { axes: [], instances: [] };
  assert.deepEqual(says(at(1), none, at(2), none), []);
  assert.deepEqual(says(none, none, at(2), at(/** @type {any} */ (undefined))), []);
  // A place set in design units over one in user units is one place, said with the value it has; what a save writes is no change.
  const sits = (/** @type {any} */ wght, /** @type {string} */ written) => ({ axes: [], instances: [{ id: 'i1', styleName: 'Medium', location: { wght }, src: written, layer: written }] });
  const one = (/** @type {any} */ a, /** @type {any} */ b) => fieldsBack({ madeOn: font(sits(a, 'x')), meta: { after: { designspace: sits(a, 'x') } } }, font(sits(b, 'y')), font(sits(a, 'x'))).map((f) => [f.label, f.now]);
  assert.deepEqual(one({ user: 5 }, { design: 7 }), [['instance Medium place on wght', 7]]);
  assert.deepEqual(one({ design: 5 }, { user: 7 }), [['instance Medium place on wght', 7]]);
  assert.deepEqual(one({ user: 5 }, { user: 5 }), []);
  // The rules are kept as text.
  const rules = (/** @type {string} */ text) => ({ axes: [], instances: [], extra: [text] });
  assert.deepEqual(says(rules('a'), rules('b'), rules('c'), rules('b')), ['designspace settings']);
  // A list that was empty is still one of things with ids.
  const book = { id: 'i2', styleName: 'Book', value: 5 };
  assert.deepEqual(says(none, at(3), at(2), at(3, [book])), ['instance Medium value']);
  assert.deepEqual(says(none, at(3), { axes: [], instances: [book] }, at(3, [book])), []);
});

test('what it deletes goes with what was changed in it, a master made since goes by all, and a cleared value is named', async () => {
  const medium = instance('Medium', 500), gone = { op: 'deleteInstance', args: { instance: 'Medium' } }, addMedium = { op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'empty' } };
  const brace = (/** @type {number} */ wght) => ({ op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght } } }), moved = (/** @type {number} */ wght) => ({ op: 'setIntermediate', args: { id: 'i1', location: { wght } } });
  const inner = { op: 'setAxis', args: { axis: 'wght', map: [[300, 300], [500, 450], [700, 700]] } }, other = { op: 'setAxis', args: { axis: 'wght', map: [[300, 300], [500, 400], [700, 700]] } };
  for (const opens of [false, true]) {
    for (const [what, first, steps, later] of /** @type {[string, Step[], Step[], Step[]][]} */ ([
      ['an instance, beside another change', [medium, instance('Book', 400)], [gone], [{ op: 'setInstance', args: { instance: 'Book', familyName: 'Text' } }]],
      ['an instance whose family changed', [medium], [gone], [family('Text')]],
      ['an instance, after an axis changed', [medium], [gone], [axis({ maximum: 900 })]],
      ['an intermediate layer, beside one made since', [brace(400)], [{ op: 'deleteIntermediate', args: { id: 'i1' } }], [brace(500)]],
      ['a master, with its stem', [upper({ stem: 80 })], [{ op: 'deleteMaster', args: { master: 'Bold' } }], [upper({ stem: 90 })]],
      ['a stem cleared in all', [upper({ stem: 80 })], [upper({ stem: null })], [addMedium]],
    ])) {
      const { r } = await waits(first, steps, later, opens);
      assert.ok(r.undoLabel, `${what}, ${opens}: ${r.message ?? JSON.stringify(r)}`);
    }
    for (const [first, steps, later, says] of /** @type {[Step[], Step[], Step[], RegExp][]} */ ([
      [[upper({ stem: 80 })], [upper({ stem: null })], [upper({ stem: 90 }, { master: 'Light' })], /stale: Light upper stem in the system spec \(now 90\) changed since/],
      [[brace(400)], [moved(450)], [moved(500)], /stale: intermediate layer Light \{500\} .*place on wght \(now 500\)/],
      [[inner], [inner], [other], /stale: axis Weight map changed since/],
      [[], [axis({ maximum: 800 })], [axis({ maximum: 900 })], /stale: (axis Weight maximum \(now 900\)|the masters, instances or axes changed since its designspace preview)/],
    ])) {
      const { r } = await waits(first, steps, later, opens);
      assert.match(r.message ?? JSON.stringify(r), says);
    }
  }
});
