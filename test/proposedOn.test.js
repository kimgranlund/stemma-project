// A saved proposal is opened on the font it was made on (#975, src/core/proposedOn.js): accepting it gives what it gives in one session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { fieldHash, PROJECT_FIELDS } from '../src/core/projectFields.js';
import { checkProposedOn, fontProposedOn, proposedOn } from '../src/core/proposedOn.js';
import { readSources, writeSources } from '../src/store/ufo.js';
import { setup } from './support/files.js';

/** @typedef {{ op: string, args: Record<string, any>, on?: string, layer?: boolean }} Step on: the glyph in view; layer: in its intermediate layer */
const kern = (/** @type {string} */ first, /** @type {string} */ second, /** @type {number} */ value) => ({ op: 'setKerningPair', args: { first, second, value } });
const un = (/** @type {string} */ first, /** @type {string} */ second) => ({ op: 'deleteKerningPair', args: { first, second } });
const group = (/** @type {string | null} */ name, /** @type {string[]} */ ...glyphs) => ({ op: 'setKerningGroup', args: { glyphs, side: 'left', group: name } });
const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
const drop = (/** @type {string} */ glyph) => ({ op: 'deleteGlyph', args: { glyph } });
const make = (/** @type {string} */ glyph) => ({ op: 'createGlyph', args: { glyph } });
const width = (/** @type {string} */ on, /** @type {number} */ value) => ({ op: 'setWidth', args: { width: value }, on });
const move = (/** @type {string} */ on, /** @type {string} */ id, /** @type {number} */ dx) => ({ op: 'moveNodes', args: { ids: [id], dx, dy: 0 }, on });
const master = (/** @type {string} */ m, /** @type {any} */ args) => ({ op: 'setMaster', args: { master: m, ...args } });
const family = (/** @type {string} */ familyName) => ({ op: 'setFamilyName', args: { familyName } });
const instance = (/** @type {string} */ styleName, /** @type {number} */ wght) => ({ op: 'addInstance', args: { styleName, location: { wght } } });
const isDefault = (/** @type {string} */ m) => ({ op: 'setDefaultMaster', args: { master: m } });

const edit = (/** @type {any} */ s, /** @type {Step} */ { on, layer, ...step }, /** @type {any} */ opts = {}) => s.tools.edit([step], { ...opts, ...(on ? { glyph: on } : {}), ...(layer ? { master: `Light~${Object.keys(s.font.glyphs.n.intermediates)[0]}` } : {}) });
/** @param {any} rootFS @returns {[string, string][]} */
const records = (rootFS) => [...rootFS.files].filter(([p]) => p.includes('/proposals/')).map(([p, b]) => [p, new TextDecoder().decode(b)]);
/** Save, and open again. @param {any} t @param {any} rootFS @param {(rootFS: any) => void} [between] */
async function reopen(t, rootFS, between) {
  await t.run('save');
  between?.(rootFS);
  const next = setup({ rootFS });
  return { t: next, opened: await next.run(`open ${(await next.run('projects'))[0].id}`) };
}
/**
 * What an accept leaves: the glyphs, the masters and the fields that a designer sees, and what it said.
 * @param {any} t @param {any} [how]
 */
function accepted(t, how) {
  const s = t.session, id = [...s.state.proposals.keys()].pop();
  let said;
  try { const r = s.tools.commit(id, how); said = ['landed', r.stale]; } catch (e) { said = [/** @type {any} */ (e).code, /** @type {any} */ (e).message.replaceAll(id, '$p')]; }
  // As the files hold it: a font never saved says nothing of its axes, which are then its masters' places.
  const { files, designspace } = writeSources(s.font, 'S'), f = readSources(files, designspace).font;
  return {
    said, open: s.state.proposals.has(id), family: f.familyName, default: f.defaultMaster, order: Object.keys(f.glyphs),
    masters: f.masters.map((/** @type {any} */ m) => [m.name, m.location, m.metrics, m.zones, Object.fromEntries(Object.entries(m.kerning ?? {}).filter(([, r]) => Object.keys(r).length)), Object.fromEntries(Object.entries(m.groups ?? {}).filter(([, g]) => g.length)), m.ufo?.fontinfo?.openTypeOS2TypoAscender]),
    styles: f.settings?.font?.derivedStyles, axes: f.designspace?.axes?.map((/** @type {any} */ a) => [a.tag, a.minimum, a.default, a.maximum]), instances: f.designspace?.instances?.map((/** @type {any} */ i) => [i.styleName ?? i.name, i.location]),
    glyphs: Object.fromEntries(Object.entries(f.glyphs).map(([n, g]) => [n, [g.unicodes, [...Object.entries(g.layers), ...Object.entries(g.intermediates ?? {})].map(([m, l]) => [m, l.width, l.paths, l.components, l.anchors])]])),
  };
}
/** The same, whatever the order of the keys, or whether a designspace that says nothing more is there. @param {any} v */
const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) && k !== 'glyphs' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)));

/**
 * One case: what is there, what waits, and what the designer does then. restore: a checkpoint is made after saved, changed follows, and its restore waits.
 * @param {{ saved?: Step[], changed?: Step[], held?: Step | any[] | 'restore', since?: Step[], view?: (s: any) => void, setUp?: (s: any) => void }} row @param {boolean} fromFolder @param {number} opens
 */
async function run({ saved = [], changed = [], held = 'restore', since = [], view, setUp }, fromFolder, opens) {
  const rootFS = createMemoryFS();
  let t = setup({ rootFS });
  if (fromFolder) ({ t } = await reopen(t, rootFS));
  const s = t.session;
  for (const e of saved) edit(s, e);
  setUp?.(s);
  view?.(s);
  if (held === 'restore') {
    await t.run('checkpoint base');
    for (const e of changed) edit(s, e);
    s.state.font = { ...s.font, settings: { ...s.font.settings, agent: { ...s.font.settings?.agent, alwaysPropose: ['restoreProject', 'restoreGlyphs'] } } };
    await s.asCaller('agent', () => t.run('restore base'));
  } else if (Array.isArray(held)) s.tools.edit(held, { propose: true });
  else edit(s, held, { propose: true });
  assert.equal(s.state.proposals.size, 1);
  for (const e of since) edit(s, e);
  const texts = [];
  for (let i = 0; i < opens; i++) { const r = await reopen(t, rootFS); t = r.t; texts.push(records(rootFS)); assert.equal(r.opened.proposals?.length, 1, JSON.stringify(r.opened.problems)); }
  if (texts.length > 1) assert.deepEqual(texts[1], texts[0], 'the record of a proposal that waits is written back as it was');
  return plain(accepted(t));
}

const SAVED = [kern('n', 'o', -10), kern('v', 'v', -11), group('g', 'v')], CHANGED = [un('n', 'o'), kern('v', 'n', -5), width('v', 600)];
const base = { saved: SAVED, changed: CHANGED };
const COMPOSITE = [make('nn'), { op: 'addComponent', args: { base: 'n' }, on: 'nn' }];
const LAYER = { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 400 }, copy: 'master' } };
const renumber = (/** @type {any} */ s) => s.tools.commit(s.tools.edit([{ op: 'renamePoints', glyph: 'o', args: { path: 'p1', map: { n2: 'n5', n5: 'n2' } } }], { propose: true }).proposal);
/** @type {Record<string, any>} */
const ROWS = {
  // The table of #972.
  'restore': base,
  'restore; a pair added': { ...base, since: [kern('v', 'o', -77)] },
  'restore; a pair changed': { ...base, since: [kern('v', 'v', -21)] },
  'restore; a pair deleted': { ...base, since: [un('v', 'v')] },
  'restore; a glyph put in the group': { ...base, since: [group('g', 'n')] },
  'restore; a glyph moved to a group': { ...base, since: [group('h', 'v')] },
  'restore; the pair it puts back made': { ...base, since: [kern('n', 'o', -10)] },
  'restore; the pair it puts back changed': { ...base, since: [kern('n', 'o', -20)] },
  'restore; the pair it takes away changed': { ...base, since: [kern('v', 'n', -6)] },
  'restore; a pair, and its glyph renamed': { ...base, since: [kern('o', 'v', -77), rename('o', 'oh')] },
  'restore; a glyph made and kerned': { ...base, since: [make('x'), kern('x', 'n', -7)] },
  'restore; a kerned glyph deleted': { ...base, since: [drop('o')] },
  'restore; a kerned glyph deleted, its masters as they were': { saved: [kern('n', 'o', -10)], changed: [width('v', 600)], since: [drop('o')] },
  'restore; the fields set': { ...base, since: [family('Mine'), master('Light', { name: 'Thin', metrics: { xHeight: 511 } }), { op: 'setLineMetrics', args: { typoAscender: 811 } }, { op: 'setDerivedStyle', args: { target: 'Thin', recipe: { angle: 9 } } }] },
  'restore; the family name that was the checkpoint\'s': { ...base, since: [family('Other Sans')] },
  'restore; Bold made the default': { ...base, since: [isDefault('Bold')] },
  'restore; an instance added': { ...base, since: [instance('Medium', 500)] },
  'restore of an instance': { saved: [], changed: [instance('Medium', 500)] },
  'restore of an instance renamed': { saved: [instance('Medium', 500)], changed: [{ op: 'setInstance', args: { instance: 'Medium', styleName: 'Middle' } }] },
  'pair; the pair changed': { saved: SAVED, held: kern('n', 'o', -50), since: [kern('n', 'o', -20)] },
  'pair; the pair deleted': { saved: SAVED, held: kern('n', 'o', -50), since: [un('n', 'o')] },
  'pair; another changed': { saved: SAVED, held: kern('n', 'o', -50), since: [kern('v', 'o', -20)] },
  'pair; its glyph renamed': { saved: SAVED, held: kern('n', 'o', -50), since: [rename('o', 'oh')] },
  'pair; its glyph deleted': { saved: SAVED, held: kern('n', 'o', -50), since: [drop('o')] },
  'pair; a master\'s metrics': { saved: SAVED, held: kern('n', 'o', -50), since: [master('Light', { metrics: { xHeight: 511 } })] },
  'group; the other joins': { saved: SAVED, held: group('g', 'o'), since: [group('g', 'n')] },
  'group; the glyph in another': { saved: SAVED, held: group('g', 'v'), since: [group('h', 'v')] },
  'scale; the pair changed': { saved: SAVED, held: { op: 'transformKerning', args: { factor: 2 } }, since: [kern('n', 'o', -20)] },
  // Glyphs, #987 and #731.
  'width': { held: width('n', 640) },
  'width; the width changed': { held: width('n', 640), since: [width('n', 555)] },
  'width; another point moved': { held: width('n', 640), since: [move('n', 'n2', 9)] },
  'move; the same point moved': { held: move('n', 'n2', 10), since: [move('n', 'n2', 5)] },
  'width; renamed': { held: width('n', 640), since: [rename('n', 'en')] },
  'width; renamed, and a new one has the name': { held: width('n', 640), since: [rename('n', 'en'), make('n')] },
  'width; deleted': { held: width('n', 640), since: [drop('n')] },
  'rename; the name taken': { held: rename('n', 'x'), since: [make('x')] },
  'rename; the pair changed': { saved: SAVED, held: rename('n', 'x'), since: [kern('n', 'o', -20)] },
  'create; the name taken': { held: make('x'), since: [make('x')] },
  'delete; the glyph changed': { held: drop('v'), since: [width('v', 555)] },
  // A glyph in view that the proposal does not show, a base it links to, a composite, and ids that were renamed before it (#65).
  'width; the glyph in view deleted': { view: (/** @type {any} */ s) => s.canvas.setGlyph('o'), held: { op: 'setWidth', args: { width: 640 }, glyph: 'n' }, since: [drop('o')] },
  'widths, with a layer in view that one of them has': { saved: [LAYER], view: (/** @type {any} */ s) => s.canvas.setMaster(`m-light~${Object.keys(s.font.glyphs.n.intermediates)[0]}`), held: [{ op: 'setWidth', args: { width: 640 }, glyph: 'n' }, { op: 'setWidth', args: { width: 640 }, glyph: 'o' }] },
  'width of a composite; its base renamed': { saved: COMPOSITE, held: width('nn', 640), since: [rename('n', 'en')] },
  'place a base; the base renamed': { saved: COMPOSITE, held: { op: 'addComponent', args: { base: 'o' }, on: 'nn' }, since: [rename('o', 'oh')] },
  'rename a base; its composite changed': { saved: COMPOSITE, held: rename('n', 'x'), since: [width('nn', 555)] },
  'take a composite apart; its base renamed': { saved: COMPOSITE, held: { op: 'decomposeComponents', args: {}, on: 'nn' }, since: [rename('n', 'en')] },
  'delete a composite': { saved: COMPOSITE, held: drop('nn') },
  'move; the ids renamed before': { saved: [], setUp: renumber, held: move('o', 'n2', 10) },
  'move on an intermediate layer': { saved: [LAYER], held: { ...move('n', 'n2', 10), layer: true } },
  'move on an intermediate layer; the layer changed': { saved: [LAYER], held: { ...move('n', 'n2', 10), layer: true }, since: [{ ...move('n', 'n2', 5), layer: true }] },
  'sort; renamed': { held: { op: 'restoreGlyphs', args: { glyphs: {}, order: ['v', 'o', 'n'] } }, since: [rename('o', 'oh')] },
  // Project fields and masters.
  'family; the family': { held: family('A'), since: [family('B')] },
  'family; a width': { held: family('A'), since: [width('n', 555)] },
  'x-height; the x-height': { held: master('Light', { metrics: { xHeight: 510 } }), since: [master('Light', { metrics: { xHeight: 511 } })] },
  'x-height; the cap height': { held: master('Light', { metrics: { xHeight: 510 } }), since: [master('Light', { metrics: { capHeight: 711 } })] },
  'line metrics': { saved: [{ op: 'setLineMetrics', args: { typoAscender: 800 } }], held: { op: 'setLineMetrics', args: { typoAscender: 820 } } },
  'add an instance': { held: instance('Medium', 500) },
  'add an instance; another added': { held: instance('Medium', 500), since: [instance('Heavy', 650)] },
  'default master': { held: isDefault('Bold') },
  'default master; a width': { held: isDefault('Bold'), since: [width('n', 555)] },
  'add a master': { held: { op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' } } },
  'add a master; a width': { held: { op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' } }, since: [width('n', 555)] },
  'delete a master': { held: { op: 'deleteMaster', args: { master: 'Bold' } } },
  'delete a master; it is the default': { held: { op: 'deleteMaster', args: { master: 'Bold' } }, since: [isDefault('Bold')] },
};

for (const fromFolder of [false, true]) test(`a proposal saved and opened again, once or twice, is accepted as in one session: a family ${fromFolder ? 'read from its folder' : 'never saved before'}`, async () => {
  const wrong = [];
  for (const [name, row] of Object.entries(ROWS)) {
    // A save writes an axis's range, which then no longer follows its masters: the same without a proposal, as the test below has it.
    if (name === 'delete a master' && !fromFolder) continue;
    const once = await run(row, fromFolder, 0);
    for (const opens of [1, 2]) {
      try { assert.deepEqual(await run(row, fromFolder, opens), once); } catch (e) { wrong.push(`${name}, opened ${opens}x: ${/** @type {any} */ (e).message.split('\n').filter((/** @type {string} */ l) => /^[+-] /.test(l)).slice(1, 9).map((/** @type {string} */ l) => l.replace(/\s+/g, ' ')).join(' ') || /** @type {any} */ (e).message}`); }
    }
  }
  assert.deepEqual(wrong, []);
});

test('the axis of a family saved once keeps its range when a master is deleted, with no proposal there', async () => {
  const ends = async (/** @type {boolean} */ saved) => {
    const rootFS = createMemoryFS();
    let t = setup({ rootFS });
    if (saved) ({ t } = await reopen(t, rootFS));
    edit(t.session, { op: 'deleteMaster', args: { master: 'Bold' } });
    const { files, designspace } = writeSources(t.session.font, 'S');
    return readSources(files, designspace).font.designspace.axes[0].maximum;
  };
  assert.deepEqual([await ends(false), await ends(true)], [300, 700]);
});

/** A held restore, saved with a pair added after it. @param {(rec: any) => any} change the record on disk */
async function changedRecord(change) {
  const rootFS = createMemoryFS(), a = setup({ rootFS }), s = a.session;
  for (const e of SAVED) edit(s, e);
  edit(s, kern('n', 'o', -50), { propose: true });
  edit(s, kern('n', 'o', -20));
  const r = await reopen(a, rootFS, () => { const [[path, text]] = records(rootFS); rootFS.files.set(path, new TextEncoder().encode(JSON.stringify(change(JSON.parse(text)), null, 2))); });
  return { ...r, rootFS };
}

test('a proposal an earlier Stemma saved opens on the font as it is, and says at each open that it cannot tell what changed', async () => {
  let { t, opened, rootFS } = await changedRecord(({ on, ...rec }) => rec);
  for (const round of [1, 2]) {
    assert.match(opened.proposals[0].note, /^saved by an earlier Stemma: what changed between the proposal and this open cannot be told/, `open ${round}`);
    ({ t, opened } = await reopen(t, rootFS));
    assert.ok(!('on' in JSON.parse(records(rootFS)[0][1])), 'the font it was made on is not made up');
  }
  t.session.tools.commit(opened.proposals[0].proposal);
  assert.equal(t.session.font.masters[0].kerning.n.o, -50);
  // One saved here says nothing of the kind.
  assert.equal((await changedRecord((rec) => rec)).opened.proposals[0].note, undefined);
});

test('a record whose font cannot be used is left on disk, and the line says what is wrong with it', async () => {
  const set = (/** @type {(on: any) => void} */ f) => (/** @type {any} */ rec) => { f(rec.on); return rec; };
  const glyph = (/** @type {any} */ g = {}) => ({ id: 'g1', name: 'q', layers: { 'm-light': { width: 1, paths: [] } }, ...g });
  for (const [change, said] of /** @type {[(rec: any) => any, RegExp][]} */ ([
    [(rec) => ({ ...rec, on: null }), /it is not an object/],
    [(rec) => ({ ...rec, on: [] }), /it is not an object/],
    [set((on) => { on.glyphs = []; }), /glyphs is not an object/],
    [set((on) => { delete on.names; }), /names is not an object/],
    [set((on) => { on.args = { n: 3 }; }), /n has no id in args/],
    [set((on) => { on.absent = [1]; }), /absent is not a list of names/],
    [set((on) => { on.glyphs = { g1: null }; }), /the glyph g1 has no name/],
    [set((on) => { on.glyphs = { g2: glyph() }; }), /the glyph q has another id than the one it is under/],
    [set((on) => { on.glyphs = { g1: glyph(), g2: glyph({ id: 'g2' }) }; }), /two glyphs are called q/],
    [set((on) => { on.glyphs = { g1: glyph({ layers: {} }) }; }), /the glyph q has no layers/],
    [set((on) => { on.glyphs = { g1: glyph({ layers: { 'm-light': { paths: [{ id: 'p1', nodes: null }] } } }) }; }), /a layer of q has no paths that can be read/],
    [set((on) => { on.glyphs = { g1: glyph({ intermediates: { i1: null } }) }; }), /a layer of q has no paths that can be read/],
    [set((on) => { on.args = { ...on.args, n: on.args.o }; }), /n and o have one id|o and n have one id/],
    [set((on) => { on.names = { n: 'elsewhere' }; }), /n has two ids/],
    [set((on) => { on.kerning = []; }), /kerning is not a list of masters with ids/],
    [set((on) => { on.kerning[0].groups = { g: 'n' }; }), /the kerning of the master m-light cannot be read/],
    [set((on) => { on.kerning[0].kerning = { n: null }; }), /the kerning of the master m-light cannot be read/],
    [set((on) => { on.masters = [{ id: 'm-light' }]; }), /it has only one of masters and fields/],
    [set((on) => { on.masters = [{ id: 'm-light' }]; on.fields = {}; }), /a master has no name or no metrics/],
    [set((on) => { on.masters = [{ id: 'm-light', name: 'Light', metrics: {} }]; on.fields = { odd: 1 }; }), /odd is no project field/],
    [set((on) => { on.masters = [{ id: 'm-light', name: 'Light', metrics: {} }]; on.fields = null; }), /fields is not an object/],
  ])) {
    const { opened, rootFS } = await changedRecord(change);
    assert.equal(opened.proposals, undefined, `${said}`);
    assert.match(opened.problems.map((/** @type {any} */ p) => p.problem).join('\n'), new RegExp(`no longer applies: its record of the font it was made on cannot be used: ${said.source}`));
    assert.equal(records(rootFS).length, 1);
  }
});

test('a glyph of a family never saved before is found by its id after a change, a new name, and a save', async () => {
  for (const opens of [0, 1]) {
    const rootFS = createMemoryFS();
    let t = setup({ rootFS });
    edit(t.session, width('n', 640), { propose: true });
    for (const e of [move('n', 'n2', 9), rename('n', 'en')]) edit(t.session, e);
    if (opens) ({ t } = await reopen(t, rootFS));
    assert.deepEqual([accepted(t).said, t.session.font.glyphs.en.layers['m-light'].width], [['landed', []], 640], `${opens}`);
  }
});

test('a reopened kerning proposal shows the pair as it was when it was made, and the glyphs beside it on the masters whole', async () => {
  const rootFS = createMemoryFS(), a = setup({ rootFS });
  for (const e of SAVED) edit(a.session, e);
  const id = a.session.tools.edit([kern('n', 'o', -50), { op: 'addMissingAnchors', args: {}, glyph: 'n' }], { propose: true }).proposal;
  const shows = (/** @type {any} */ p) => plain([p.kerning, Object.values(p.after.n.layers).map((l) => l.anchors)]);
  const was = shows(a.session.state.proposals.get(id));
  assert.ok(was[1][0].length > 0 && JSON.stringify(was[0]).includes('-10'));
  for (const e of [kern('n', 'o', -20), kern('v', 'o', -77)]) edit(a.session, e);
  const { t } = await reopen(a, rootFS), [p] = t.session.state.proposals.values();
  assert.deepEqual(shows(p), was);
});

test('what a reopened proposal shows is what it showed when it was made, a base renamed since included', async () => {
  const rootFS = createMemoryFS(), a = setup({ rootFS });
  for (const e of COMPOSITE) edit(a.session, e);
  const id = /** @type {string} */ (edit(a.session, { op: 'decomposeComponents', args: {}, on: 'nn' }, { propose: true }).proposal);
  const shows = (/** @type {any} */ p) => plain([p.before.nn, p.after.nn].map((g) => Object.values(g.layers).map((l) => [l.width, l.paths, l.components])));
  const was = shows(a.session.state.proposals.get(id));
  assert.ok(was[1][0][1].length > 0);
  edit(a.session, rename('n', 'en'));
  const { t } = await reopen(a, rootFS), [p] = t.session.state.proposals.values();
  assert.deepEqual(shows(p), was);
});

test('a restore leaves the designspace and the default master that the open gave a family never saved before', async () => {
  const rootFS = createMemoryFS(), a = setup({ rootFS });
  edit(a.session, kern('n', 'o', -10));
  await a.run('checkpoint base');
  edit(a.session, un('n', 'o'));
  a.session.tools.edit([{ op: 'setWidth', args: { width: 640 }, glyph: 'n' }]);
  a.session.state.font = { ...a.session.font, settings: { ...a.session.font.settings, agent: { ...a.session.font.settings?.agent, alwaysPropose: ['restoreProject', 'restoreGlyphs'] } } };
  await a.session.asCaller('agent', () => a.run('restore base'));
  const { t } = await reopen(a, rootFS), { designspace, defaultMaster } = t.session.font;
  assert.ok(designspace && defaultMaster);
  assert.equal(accepted(t).said[0], 'landed');
  assert.deepEqual([t.session.font.designspace, t.session.font.defaultMaster], [designspace, defaultMaster]);
});

test('an edit runs on another font only as a proposal', () => {
  const { session: s } = setup(), was = s.font;
  assert.throws(() => s.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { on: { font: structuredClone(was) } }), /on is for a proposal opened again/);
  assert.equal(s.font, was);
});

test('what has not changed since is the font\'s own, and the whole font is when nothing has', () => {
  const { session: s } = setup();
  for (const e of SAVED) edit(s, e);
  const none = () => assert.fail('no field changed');
  for (const step of [width('n', 640), kern('n', 'o', -50), family('A')]) {
    const p = s.state.proposals.get(edit(s, step, { propose: true }).proposal), on = JSON.parse(JSON.stringify(proposedOn(p)));
    checkProposedOn(on);
    // The same values under new objects, as an open gives them.
    const again = structuredClone(s.font);
    assert.equal(fontProposedOn(on, again, none), again, step.op);
    assert.equal(on.kerning !== undefined, step.op === 'setKerningPair');
    assert.deepEqual(Object.keys(on.fields ?? {}), step.op === 'setFamilyName' ? Object.keys(PROJECT_FIELDS) : []);
    // One glyph changed: the others and the masters stay.
    const other = { ...again, glyphs: { ...again.glyphs, n: { ...again.glyphs.n, layers: Object.fromEntries(Object.entries(again.glyphs.n.layers).map(([m, l]) => [m, { ...l, width: 1 }])) } } }, then = fontProposedOn(on, other, none);
    assert.deepEqual([then.glyphs.o === other.glyphs.o, then.masters === other.masters, then.glyphs.n === other.glyphs.n], [true, true, step.op !== 'setWidth']);
  }
  assert.notEqual(fieldHash(createSampleFont().masters), fieldHash(s.font.masters));
});
