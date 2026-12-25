// A checkpoint holds the intermediate and smart layers of a glyph, and a restore puts them back (#1032).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { writeSources } from '../src/store/ufo.js';
import { intermediatesChanged, intermediatesThere, restoreOverChanged } from '../src/core/intermediateList.js';
import { setup } from './support/files.js';

/** @typedef {{ op: string, args: Record<string, any>, glyph?: string, master?: string }} Step */
const add = (/** @type {string} */ glyph, wght = 400, master = 'Light') => ({ op: 'addIntermediate', args: { glyph, master, location: { wght }, copy: 'master' } });
const del = (/** @type {string} */ id, /** @type {string | undefined} */ glyph = undefined) => ({ op: 'deleteIntermediate', args: { id, ...(glyph ? { glyph } : {}) } });
const place = (/** @type {string} */ id, /** @type {number} */ wght) => ({ op: 'setIntermediate', args: { id, location: { wght } } });
const width = (/** @type {string} */ glyph, /** @type {number} */ value, master = 'm-light') => ({ op: 'setWidth', args: { width: value }, glyph, master });
const move = (/** @type {string} */ glyph, /** @type {string} */ master, dx = 33) => ({ op: 'moveNodes', args: { ids: ['n2'], dx, dy: 0 }, glyph, master });
const drop = (/** @type {string} */ glyph) => ({ op: 'deleteGlyph', args: { glyph } });
const rename = (/** @type {string} */ glyph, /** @type {string} */ to) => ({ op: 'renameGlyph', args: { glyph, to } });
const smart = (/** @type {string} */ glyph, at = 100) => [{ op: 'addGlyphAxis', args: { glyph, name: 'Fat', min: 0, max: 200 } }, { op: 'addSmartLayer', args: { glyph, location: { Fat: at } } }];
const reset = { op: 'setGlyphAxis', args: { glyph: 'o', name: 'Fat', max: 60 } };

const edit = (/** @type {any} */ s, /** @type {Step} */ { glyph, master, ...step }, opts = {}) => s.tools.edit([step], { ...opts, ...(glyph ? { glyph } : {}), ...(master ? { master, allMasters: false } : {}) });
const all = (/** @type {any} */ s, /** @type {Step[]} */ steps) => { for (const st of steps) edit(s, st); };
/** The sources, file for file, and every layer in memory with the master it is in. @param {any} s */
const state = (s) => {
  const { files, designspace } = writeSources(s.font, 'S');
  const layers = Object.values(s.font.glyphs).map((/** @type {any} */ g) => [g.name, g.id, Object.entries(g.intermediates ?? {}).map(([k, l]) => [k, l.masterId, l.width, l.paths]), Object.entries(g.smartLayers ?? {}).map(([k, ls]) => [k, ls.map((/** @type {any} */ l) => [l.masterId, l.smartId, l.location, l.width, l.paths])])]);
  return JSON.parse(JSON.stringify([designspace, [...(files instanceof Map ? files : Object.entries(files))].map(([p, x]) => [p, typeof x === 'string' ? x : new TextDecoder().decode(x)]), layers]));
};
const again = async (/** @type {any} */ t, /** @type {any} */ rootFS) => { await t.run('save'); const n = setup({ rootFS }); return { t: n, opened: await n.run(`open ${(await n.run('projects'))[0].id}`) }; };
const layersOf = (/** @type {any} */ s, /** @type {string} */ n) => Object.keys(s.font.glyphs[n]?.intermediates ?? {});
const files = (/** @type {any} */ rootFS, /** @type {string} */ part) => [...rootFS.files.keys()].filter((p) => p.includes(part));

const BOTH = [add('n'), add('o'), add('o', 550), ...smart('o'), move('n', 'm-light~i1', 7), move('o', 'm-light~s1', 5)];
/** @type {Record<string, Step[]>} */
const SINCE = {
  'the intermediate layer alone': [move('n', 'm-light~i1')],
  'its width alone': [width('n', 601, 'm-light~i1')],
  'the smart layer alone': [move('o', 'm-light~s1')],
  'the glyphs': [width('n', 700), width('o', 701, 'm-bold')],
  'a layer added': [add('v')],
  'a second layer added to a glyph': [add('n', 600, 'Bold')],
  'a smart layer added': [{ op: 'addSmartLayer', args: { glyph: 'o', location: { Fat: 50 } } }],
  'a layer deleted': [del('i1', 'n')],
  'every layer there deleted': [del('i1')],
  'a smart layer deleted': [{ op: 'deleteSmartLayer', args: { glyph: 'o', id: 's1' } }],
  'an id given again in another master': [del('i1'), del('i2'), add('v', 600, 'Bold')],
  'an id given again on the same glyph': [del('i1'), del('i2'), add('n', 600, 'Bold')],
  'a layer moved to another place': [place('i1', 450)],
  'both glyphs deleted': [drop('n'), drop('o')],
  'both glyphs renamed': [rename('n', 'en'), rename('o', 'oh')],
  'a name given to another glyph': [rename('n', 'en'), rename('v', 'n')],
  'a master added': [{ op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' } }],
  'the master of a layer deleted': [{ op: 'setDefaultMaster', args: { master: 'Bold' } }, { op: 'deleteMaster', args: { master: 'Light' } }],
};

for (const saved of [false, true]) test(`a restore gives back every layer: ${saved ? 'a family read from its folder' : 'a family never saved before'}`, async () => {
  const wrong = [];
  for (const [name, since] of Object.entries(SINCE)) {
    const rootFS = createMemoryFS();
    let t = setup({ rootFS });
    if (saved) ({ t } = await again(t, rootFS));
    all(t.session, BOTH);
    if (saved) ({ t } = await again(t, rootFS));
    const at = state(t.session);
    await t.run('checkpoint base');
    all(t.session, since);
    const changed = state(t.session);
    try {
      const r = await t.run('restore base');
      assert.equal(r.applied, true, 'it says it did something');
      assert.deepEqual(state(t.session), at, 'after the restore');
      assert.ok(!r.warnings.some((/** @type {string} */ w) => w.startsWith('notInCheckpoint')));
      assert.equal((await t.run('restore base')).unchanged, true, 'and a second one has nothing to do');
      await t.run('undo');
      assert.deepEqual(state(t.session), changed, 'after undo');
      await t.run('redo');
      assert.deepEqual(state(t.session), at, 'after redo');
      // The checkpoint made first holds what the restore replaced, for a session that has no undo.
      const { t: later } = await again(t, rootFS);
      const { id } = (await later.run('checkpoints')).find((/** @type {any} */ c) => c.name === 'Before restore base');
      await later.run(`restore ${id}`);
      assert.deepEqual(state(later.session)[2], changed[2], 'from "Before restore", opened again');
    } catch (e) { wrong.push(`${name}: ${/** @type {any} */ (e).message.split('\n').slice(0, 14).join(' ').slice(0, 500)}`); }
  }
  assert.deepEqual(wrong, []);
});

test('a glyph with one drawing in two masters gets its layer back in the master it was in', async () => {
  const { session: s, run } = setup();
  const { v } = s.font.glyphs;
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, v: { ...v, layers: { ...v.layers, 'm-bold': { ...v.layers['m-light'], masterId: 'm-bold' } } } } };
  edit(s, add('v'));
  await run('checkpoint base');
  const at = state(s);
  all(s, [del('i1'), add('v', 600, 'Bold')]);
  await run('restore base');
  assert.deepEqual(state(s), at);
});

test('a layer that did not change adds no object, and a font without such layers has the record it had', async () => {
  const rootFS = createMemoryFS(), { session: s, run } = setup({ rootFS });
  await run('checkpoint plain');
  const plain = JSON.parse(/** @type {any} */ (new TextDecoder().decode(rootFS.files.get(files(rootFS, '/history/checkpoints/')[0]))));
  assert.deepEqual([plain.version, ...new Set(Object.values(plain.glyphs).map((g) => Object.keys(g).join()))], [3, 'name,masters']);
  all(s, BOTH);
  await run('checkpoint one');
  const before = files(rootFS, '/objects/').filter((p) => p.endsWith('.glif')).length;
  await run('checkpoint two');
  assert.equal(files(rootFS, '/objects/').filter((p) => p.endsWith('.glif')).length, before);
});

/** Change the one checkpoint on disk. @param {any} rootFS @param {(c: any) => any} change */
const rewrite = (rootFS, change) => { const [p] = files(rootFS, '/history/checkpoints/'); rootFS.files.set(p, new TextEncoder().encode(JSON.stringify(change(JSON.parse(new TextDecoder().decode(rootFS.files.get(p))))))); };
/** As version 2 wrote it. Compared with main's makeCheckpoint at 304f880e, 24 December 2026: the same text. @param {any} c */
const v2 = (c) => ({ ...c, version: 2, glyphs: Object.fromEntries(Object.entries(c.glyphs).map(([id, { name, masters }]) => [id, { name, masters }])) });
const v1 = (/** @type {any} */ c) => { const { version, scope, project, ...rest } = v2(c); return rest; };

/** @param {Step[]} there @param {Step[]} since @param {(c: any) => any} [form] */
async function older(there, since, form = v2) {
  const rootFS = createMemoryFS(), t = setup({ rootFS });
  all(t.session, there);
  await t.run('checkpoint base');
  rewrite(rootFS, form);
  all(t.session, since);
  const r = await t.run('restore base'), PRE = 'base was made before checkpoints held intermediate and smart layers: ';
  const every = [...(r.warnings ?? []).map((/** @type {string} */ w) => w.replace('notInCheckpoint: ', '')), ...(r.unchanged ? r.notes : [])].filter((w) => w.startsWith(PRE)).map((w) => w.slice(PRE.length));
  // What it can not tell of any glyph is a sentence of its own.
  const tells = every.find((w) => w.startsWith('it can not tell')) ?? null, said = every.filter((w) => w !== tells);
  return { t, s: t.session, r, said, tells };
}

test('an older checkpoint keeps the layers of now where they fit, and says so', async () => {
  for (const form of [v2, v1]) {
    const { s, said } = await older([add('n')], [width('n', 700), move('n', 'm-light~i1')], form);
    assert.equal(s.font.glyphs.n.layers['m-light'].width, 560);
    assert.deepEqual(layersOf(s, 'n'), ['i1']);
    assert.deepEqual(said, ['the intermediate and smart layers of n stay as they are now.']);
  }
  // Where only such a layer changed, it cannot say that all is as it was.
  const { r, said } = await older([add('n')], [move('n', 'm-light~i1')]);
  assert.match(r.note, /as far as it can tell\.$/);
  assert.deepEqual(said, ['the intermediate and smart layers of n stay as they are now.']);
});

test('an older checkpoint leaves out a layer with no place in it, and names it', async () => {
  const moved = await older([add('n')], [place('i1', 450)]);
  assert.deepEqual(layersOf(moved.s, 'n'), []);
  assert.deepEqual(moved.said, ['n\'s Light {450} has no place in what is restored and is left out; "Before restore base" holds it.']);
  const added = await older([], [add('n')]);
  assert.deepEqual([layersOf(added.s, 'n'), added.said], [[], ['n\'s Light {400} has no place in what is restored and is left out; "Before restore base" holds it.']]);
  const other = await older([add('n')], [del('i1'), add('n', 600, 'Bold')]);
  assert.deepEqual(layersOf(other.s, 'n'), []);
  assert.match(other.said[0], /^n's Bold \{600\} has no place/);
  // "Before restore" does hold it.
  await moved.t.run('restore "Before restore base"');
  assert.deepEqual(layersOf(moved.s, 'n'), ['i1']);
});

test('an older checkpoint says which glyphs come back without the layers they may have had', async () => {
  const gone = await older([add('n'), add('o')], [drop('n')]);
  assert.deepEqual(layersOf(gone.s, 'n'), []);
  assert.deepEqual(gone.said, ['the intermediate and smart layers of o stay as they are now.', 'n came back without any intermediate layer they may have had.']);
  const part = await older(smart('o'), [drop('o')]);
  assert.deepEqual(part.said, ['o has axes, and a smart layer deleted since does not come back.']);
  const master = await older(smart('o'), [{ op: 'deleteMaster', args: { master: 'Bold' } }]);
  assert.deepEqual(master.said, ['the intermediate and smart layers of o stay as they are now.', 'o has axes, and a smart layer deleted since does not come back.', 'Bold came back without smart layers.']);
});

test('an older checkpoint keeps a smart layer only inside the range and off the master', async () => {
  const kept = await older(smart('o'), [width('o', 700)]);
  assert.equal(kept.s.font.glyphs.o.smartLayers['m-light'].length, 1);
  const { s, said } = await older(smart('o', 50).slice(0, 1), [{ op: 'setGlyphAxis', args: { glyph: 'o', name: 'Fat', max: 300 } }, { op: 'addSmartLayer', args: { glyph: 'o', location: { Fat: 250 } } }, { op: 'addSmartLayer', args: { glyph: 'o', location: { Fat: 200 } } }, { op: 'addSmartLayer', args: { glyph: 'o', location: { Fat: 50 } } }]);
  assert.deepEqual(s.font.glyphs.o.smartLayers['m-light'].map((/** @type {any} */ l) => l.location.Fat), [50], '250 is outside 0 to 200, and 200 is where the master sits');
  assert.match(said.join('\n'), /^o's Light s1, o's Light s2, o's Bold s1 and 1 more have no place/m);
});

test('an older checkpoint names a glyph whose kept layer no longer matches its masters, once', async () => {
  const { said } = await older([add('n')], [{ op: 'addPath', args: { points: [[0, 0], [50, 0], [50, 50]] }, glyph: 'n' }]);
  assert.deepEqual(said, ['the intermediate and smart layers of n stay as they are now.', 'n no longer blends: redraw or delete the layers that do not match their masters.']);
});

test('nothing is said of older checkpoints in a font without such layers', async () => {
  const { r, said } = await older([], [width('n', 700)]);
  assert.deepEqual([said, r.warnings, r.notes], [[], [], []]);
});

/** A restore that waits; then the steps, and an accept. @param {Step[]} there @param {Step[]} since @param {Step[]} later @param {{ opens?: boolean, form?: (c: any) => any, glyphs?: string[] }} [how] */
async function waits(there, since, later, { opens = false, form, glyphs } = {}) {
  const rootFS = createMemoryFS();
  let t = setup({ rootFS });
  all(t.session, there);
  await t.run('checkpoint base');
  if (form) rewrite(rootFS, form);
  all(t.session, since);
  t.session.state.font = { ...t.session.font, settings: { ...t.session.font.settings, agent: { ...t.session.font.settings?.agent, alwaysPropose: ['restoreProject', 'restoreGlyphs'] } } };
  await t.session.asCaller('agent', () => t.run('restore base'));
  all(t.session, later);
  /** @type {any} */
  let opened = null;
  if (opens) ({ t, opened } = await again(t, rootFS));
  const s = t.session, [p] = s.state.proposals.values(), at = state(s);
  let said = null;
  if (p) try { s.tools.commit(p.id, { byPerson: true, caller: 'person', glyphs }); said = 'landed'; } catch (e) { said = [/** @type {any} */ (e).code, /** @type {any} */ (e).message.replaceAll(p.id, '$p')]; }
  return { t, s, p, said, opened, rootFS, same: () => assert.deepEqual(state(s), at, 'the font is as it was'), open: p && s.state.proposals.has(p.id) };
}
const OTHERS = {
  'an id given again to another master': [[add('n')], [width('n', 700)], [del('i1'), add('v', 600, 'Bold')], 'Bold {600}'],
  'a glyph drawn at an entry the restore takes away': [[], [add('n')], [add('o')], 'Light {400}'],
  'a glyph drawn at a place the restore moves': [[add('n')], [place('i1', 450)], [add('o', 450)], 'Light {450}'],
  'an id given again on the same glyph': [[add('n')], [width('v', 700)], [del('i1'), add('n', 600, 'Bold')], 'Bold {600}'],
};

test('a restore that waited is refused once the intermediate layers are others, whole or in part, and stays open', async () => {
  for (const [name, [there, since, later, which]] of /** @type {[string, any][]} */ (Object.entries(OTHERS))) for (const glyphs of [undefined, ['n']]) {
    const r = await waits(there, since, later, { glyphs });
    assert.equal(r.open, true, name);
    r.same();
    if (glyphs && r.said?.[0] === 'atomic-group') continue; // part of a restore of the masters is refused before
    assert.deepEqual(r.said, glyphs && r.said?.[0] === 'no-glyph' ? r.said : ['stale-layers', `$p is stale: the intermediate layers changed since this restore was made (${which}). Reject it and restore the checkpoint again. Nothing changed; $p is still open.`], name);
  }
});

test('opened again, such a restore is closed with the reason, and its file goes with the next save', async () => {
  for (const [name, [there, since, later, which]] of /** @type {[string, any][]} */ (Object.entries(OTHERS))) {
    const r = await waits(there, since, later, { opens: true });
    assert.equal(r.p, undefined, name);
    const [line] = r.opened.problems.filter((/** @type {any} */ x) => x.file.startsWith('proposals/'));
    assert.equal(line.problem, `the saved proposal "Restore base" no longer applies: the intermediate layers changed since this restore was made (${which}), so it was closed. Restore the checkpoint again`, name);
    assert.equal(line.fix, 'Its file goes with the next save.');
    edit(r.s, width('v', 612));
    await r.t.run('save');
    assert.deepEqual(files(r.rootFS, '/proposals/'), []);
  }
});

test('a restore that waited lands when the layers are the same: another change, one taken back, a holder renamed, an entry renamed', async () => {
  for (const [name, later] of /** @type {[string, Step[]][]} */ ([['nothing', []], ['a width', [width('v', 700)]], ['added and taken back', [add('v', 600, 'Bold'), del('i2')]], ['a holder renamed', [rename('o', 'oh')]], ['an entry renamed', [{ op: 'setIntermediate', args: { id: 'i1', name: 'Middle' } }]]])) for (const opens of [false, true]) {
    const r = await waits([add('n'), add('o')], [width('n', 700)], later, { opens });
    assert.equal(r.said, 'landed', `${name} ${opens}: ${r.said}`);
    assert.deepEqual([r.s.font.glyphs.n.layers['m-light'].width, layersOf(r.s, 'n')], [560, ['i1']], name);
    // What the restore was planned over is in no glyph and no undo step.
    assert.doesNotMatch(JSON.stringify([r.s.font.glyphs, r.s.state.undoStack.map((/** @type {any} */ e) => [e.glyphs, e.meta])]), /"over"|"notes"/);
  }
});

test('a layer changed while a restore waited is not taken back, from an older checkpoint too', async () => {
  for (const form of [undefined, v2]) for (const opens of [false, true]) for (const [there, later] of [[[add('n')], move('n', 'm-light~i1')], [smart('n'), move('n', 'm-light~s1')]]) {
    const r = await waits(there, [width('n', 700)], [later], { opens, form });
    assert.match(String(r.said), /is stale: the drawing of n changed since it was proposed/);
    r.same();
  }
});

test('what an older checkpoint cannot give is on the proposal, also when it is opened again', async () => {
  for (const opens of [false, true]) {
    const { p } = await waits([add('n')], [width('n', 700)], [], { opens, form: v2 });
    assert.ok(p.warnings.some((/** @type {any} */ w) => w.code === 'notInCheckpoint' && /of n stay as they are now/.test(w.message)), `${opens}`);
  }
});

test('the steps alone leave out what has no place, and say so', () => {
  const { session: s } = setup();
  all(s, [add('n'), add('o')]);
  const { n } = s.font.glyphs, masters = s.font.masters, ds = s.font.designspace;
  const bold = edit(s, { op: 'restoreGlyphs', args: { glyphs: { n: { ...n, intermediates: { i1: { ...n.intermediates.i1, masterId: 'm-bold' }, i9: n.intermediates.i1 }, smartLayers: { 'm-black': [n.layers['m-light']] } } } } });
  assert.deepEqual(bold.warnings, ['noIntermediate: the intermediate layer i1 of n was left out: the font has no such layer in that master now', 'noIntermediate: the intermediate layer i9 of n was left out: the font has no such layer in that master now', 'noMaster: the smart layers of n in m-black were left out: the font has no such master']);
  assert.deepEqual([s.font.glyphs.n.intermediates, s.font.glyphs.n.smartLayers], [undefined, undefined]);
  const moved = edit(s, { op: 'restoreProject', args: { masters, designspace: { ...ds, intermediates: [{ ...ds.intermediates[0], location: { wght: 500 } }] } } });
  assert.deepEqual([moved.warnings, layersOf(s, 'o')], [['intermediateMoved: the intermediate layer Light {400} goes from wght 400 to wght 500, with the drawing of o'], ['i1']]);
  const none = edit(s, { op: 'restoreProject', args: { masters, designspace: null } });
  assert.deepEqual([none.warnings, layersOf(s, 'o')], [['noIntermediate: the intermediate layer Light {400} of o was taken off: what is restored has no such layer'], []]);
});

test('a checkpoint whose layers cannot be read, or are missing, is refused, and one with an unknown id says what it leaves out', async () => {
  for (const [change, said] of /** @type {[(rec: any, rootFS: any) => void, RegExp][]} */ ([
    [(g) => { g.intermediates = []; }, /record of the layers of n cannot be read/],
    [(g) => { g.intermediates.i1 = 'x'; }, /record of the layers of n cannot be read/],
    [(g) => { g.intermediates.i1.object = '../../x'; }, /record of the layers of n cannot be read/],
    [(g) => { g.smartLayers = { 'm-light': 3 }; }, /record of the layers of n cannot be read/],
    [(g) => { g.intermediates.i1.object = 'f'.repeat(64); }, /copy of n \(i1\) is missing from objects/],
    [(g) => { g.smartLayers = { 'm-light': ['f'.repeat(64)] }; }, /copy of n \(a smart layer in m-light\) is missing from objects/],
  ])) {
    const rootFS = createMemoryFS(), t = setup({ rootFS });
    edit(t.session, add('n'));
    await t.run('checkpoint base');
    rewrite(rootFS, (c) => { change(Object.values(c.glyphs).find((/** @type {any} */ g) => g.name === 'n'), rootFS); return c; });
    edit(t.session, width('n', 700));
    const at = state(t.session);
    await assert.rejects(t.run('restore base'), said);
    assert.deepEqual(state(t.session), at);
  }
  const rootFS = createMemoryFS(), t = setup({ rootFS });
  edit(t.session, add('n'));
  await t.run('checkpoint base');
  // With the master it was in, and as a record that does not say one.
  rewrite(rootFS, (c) => { const g = Object.values(c.glyphs).find((/** @type {any} */ x) => x.name === 'n'); g.intermediates.i7 = g.intermediates.i1; g.intermediates.i8 = { object: g.intermediates.i1.object }; return c; });
  const r = await t.run('restore base');
  assert.deepEqual([layersOf(t.session, 'n'), r.notes], [['i1'], ['n has a layer in the checkpoint that its list of intermediate layers lacks or has in another master (i7, i8); it is left out.']]);
});

test('the layers a restore was planned over are others by id, master, place or glyph, not by name', () => {
  const { session: s } = setup();
  all(s, [add('n'), add('o')]);
  const over = intermediatesThere(s.font), [i1] = over, said = (/** @type {any} */ change) => intermediatesChanged(s.font, change);
  assert.deepEqual([i1.id, i1.glyphs.length, said(over)], ['i1', 2, null]);
  assert.equal(said([{ ...i1, name: 'Middle' }]), null);
  for (const change of [[], [i1, { ...i1, id: 'i2' }], [{ ...i1, master: 'm-bold' }], [{ ...i1, location: { wght: 401 } }], [{ ...i1, glyphs: [i1.glyphs[0]] }]]) assert.match(String(said(change)), /^the intermediate layers changed since this restore was made \(/, JSON.stringify(change));
  // Each step refuses by itself, before anything changes.
  const at = state(s), glyphs = { n: s.font.glyphs.n };
  for (const step of [{ op: 'restoreGlyphs', args: { glyphs, over: [] } }, { op: 'restoreProject', args: { masters: s.font.masters, over: [] } }]) assert.throws(() => edit(s, step), /the intermediate layers changed since this restore was made \(Light \{400\}\)\. Restore the checkpoint again/);
  assert.deepEqual(state(s), at);
});

test('restoreProject takes a layer off whose id is another master\'s in what it puts back, and says which smart layers go with a master', () => {
  const { session: s } = setup();
  all(s, [add('n'), ...smart('o')]);
  const { masters, designspace: ds } = s.font;
  const r = edit(s, { op: 'restoreProject', args: { masters, designspace: { ...ds, intermediates: [{ ...ds.intermediates[0], master: 'm-bold' }] } } });
  assert.deepEqual([r.warnings.length, layersOf(s, 'n')], [1, []]);
  const one = edit(s, { op: 'restoreProject', args: { masters: [masters[0]], designspace: null } });
  assert.deepEqual(one.warnings, ['noMaster: the smart layers of o in Bold went with the master']);
});

test('a layer the font\'s list lacks is not held, as a save does not write it, and a restore takes it off', async () => {
  const rootFS = createMemoryFS(), { session: s, run } = setup({ rootFS });
  edit(s, add('n'));
  const { n } = s.font.glyphs, stray = { ...n, intermediates: { ...n.intermediates, i9: n.intermediates.i1 } };
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, n: stray } };
  await run('checkpoint base');
  const c = JSON.parse(new TextDecoder().decode(rootFS.files.get(files(rootFS, '/history/checkpoints/')[0])));
  assert.deepEqual(Object.keys(c.glyphs[n.id].intermediates), ['i1']);
  await run('restore base');
  assert.deepEqual(layersOf(s, 'n'), ['i1']);
});

test('a number that cannot be drawn in one of these layers refuses the restore, as in a master', async () => {
  const { session: s, run } = setup();
  edit(s, add('n'));
  const { n } = s.font.glyphs, l = n.intermediates.i1;
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, n: { ...n, intermediates: { i1: { ...l, width: Infinity } } } } };
  await run('checkpoint broken');
  s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, n: { ...n, intermediates: { i1: { ...l, width: 500 } } } } };
  await assert.rejects(run('restore broken'), /was saved with numbers that cannot be drawn.*n in Light/);
});

test('smart layers in a master the checkpoint does not have are left out', async () => {
  const rootFS = createMemoryFS(), t = setup({ rootFS });
  all(t.session, smart('o'));
  await t.run('checkpoint base');
  rewrite(rootFS, (c) => { const g = Object.values(c.glyphs).find((/** @type {any} */ x) => x.name === 'o'); g.smartLayers['m-black'] = g.smartLayers['m-light']; return c; });
  edit(t.session, width('o', 700));
  const r = await t.run('restore base');
  assert.deepEqual([Object.keys(t.session.font.glyphs.o.smartLayers), r.warnings], [['m-light', 'm-bold'], []]);
  assert.match(r.notes.join(), /o has smart layers in the checkpoint in a master it lacks \(m-black\)/);
});

test('an older checkpoint does not take a layer of now for its own by id alone', async () => {
  // i1 again, at the same place, in the other master.
  const im = await older([add('n')], [del('i1'), add('n', 400, 'Bold')]);
  assert.deepEqual(layersOf(im.s, 'n'), []);
  assert.match(im.said[0], /^n's Bold \{400\} has no place/);
  // An axis that has another name, or reaches further down, now.
  const axis = (/** @type {any} */ args) => ({ op: 'setGlyphAxis', args: { glyph: 'o', name: 'Fat', ...args } });
  const named = await older(smart('o'), [axis({ rename: 'Bulk' })]);
  assert.equal(named.s.font.glyphs.o.smartLayers, undefined);
  const below = await older(smart('o').slice(0, 1), [axis({ min: -50 }), { op: 'addSmartLayer', args: { glyph: 'o', location: { Fat: -40 } } }]);
  assert.equal(below.s.font.glyphs.o.smartLayers, undefined);
});

test('an older checkpoint blames the restore only for what it caused', async () => {
  const tri = { op: 'addPath', args: { points: [[0, 0], [50, 0], [50, 50]] }, glyph: 'n' };
  // The layer did not match before either.
  const { t, said } = await older([add('n'), { ...tri, master: 'm-light~i1' }], [width('n', 700)]);
  assert.equal(t.session.font.glyphs.n.intermediates.i1.paths.length, t.session.font.glyphs.n.layers['m-light'].paths.length + 1);
  assert.deepEqual(said, ['the intermediate and smart layers of n stay as they are now.']);
  // A smart layer that no longer matches.
  const part = await older(smart('n'), [tri]);
  assert.match(part.said.join('\n'), /n no longer blends/);
  // A master that comes back, in a font with no smart layers.
  const master = await older([add('n')], [del('i1'), { op: 'deleteMaster', args: { master: 'Bold' } }]);
  assert.doesNotMatch(master.said.join('\n'), /smart layers\.$/);
});

test('a checkpoint whose save failed is another one once such a layer changed (#889)', async () => {
  const rootFS = createMemoryFS(), t = setup({ rootFS });
  edit(t.session, add('n'));
  await t.run('save');
  // The save stops where it puts the checkpoint in its place, so the next save finishes it.
  const { rename: put } = rootFS;
  rootFS.rename = async (/** @type {string} */ from, /** @type {string} */ to) => { if (to.includes('/history/checkpoints/')) throw new Error('disk full'); return put(from, to); };
  await assert.rejects(t.run('checkpoint one'), /disk full/);
  rootFS.rename = put;
  edit(t.session, move('n', 'm-light~i1'));
  await t.run('checkpoint one');
  const at = state(t.session);
  edit(t.session, move('n', 'm-light~i1'));
  await t.run('restore one');
  assert.deepEqual(state(t.session), at);
  assert.equal((await t.run('checkpoints')).filter((/** @type {any} */ c) => c.name === 'one').length, 2);
});

test('an older checkpoint never says all is as it was where a layer can have been deleted since', async () => {
  const LOST = 'it can not tell which glyphs drew at Light {400}, so a drawing deleted there since does not come back.', AXES = 'o has axes, and a smart layer deleted since does not come back.';
  // The only smart layer of o: nothing else differs.
  const smartOne = await older(smart('o'), [{ op: 'deleteSmartLayer', args: { glyph: 'o', id: 's1' } }]);
  assert.equal(smartOne.s.font.glyphs.o.smartLayers, undefined);
  assert.match(smartOne.r.note, /as far as it can tell\.$/);
  assert.deepEqual([smartOne.said, smartOne.tells], [[AXES], null]);
  // The only intermediate layer of n, and its place with it, alone and with another glyph changed, which is not blamed.
  for (const more of [[], [width('v', 700)]]) {
    const one = await older([add('n')], [del('i1'), ...more]);
    assert.equal(one.r.applied, true);
    assert.deepEqual([one.said, one.tells, one.s.font.designspace.intermediates.length], [[], LOST, 1]);
  }
  // One of two: the other stays.
  const two = await older([add('n'), add('o')], [del('i1', 'n')]);
  assert.deepEqual([two.r.unchanged, two.said, two.tells], [true, ['the intermediate and smart layers of o stay as they are now.'], LOST]);
});

test('an older checkpoint leaves out the smart layers of a master made since', async () => {
  const { s, said } = await older(smart('o'), [{ op: 'addMaster', args: { name: 'Medium', location: { wght: 500 }, copy: 'interpolate' } }, { op: 'addSmartLayer', args: { glyph: 'o', location: { Fat: 50 } } }]);
  assert.deepEqual(Object.keys(s.font.glyphs.o.smartLayers), ['m-light', 'm-bold']);
  assert.match(said[0], /^the intermediate and smart layers of o stay as they are now, but for any left out\.$/);
  assert.match(said[1], /^o's Medium s\d.* no place in what is restored/);
});

test('a layer the record has in another master than the list is left out and named, not drawn there', async () => {
  for (const change of [
    (/** @type {any} */ c) => { delete c.project; delete c.scope; },
    (/** @type {any} */ c, /** @type {any} */ later) => { c.project = later.project; },
    (/** @type {any} */ c, /** @type {any} */ _, /** @type {any} */ n) => { n.intermediates.i1.master = 'm-bold'; },
  ]) {
    const rootFS = createMemoryFS(), t = setup({ rootFS });
    edit(t.session, add('n'));
    await t.run('checkpoint base');
    all(t.session, change.length === 3 ? [] : [del('i1'), add('n', 600, 'Bold')]);
    await t.run('checkpoint later');
    const read = (/** @type {string} */ p) => JSON.parse(new TextDecoder().decode(rootFS.files.get(p))), paths = files(rootFS, '/history/checkpoints/');
    const [base, later] = ['base', 'later'].map((name) => paths.find((p) => read(p).name === name)), c = read(String(base));
    change(c, read(String(later)), Object.values(c.glyphs).find((/** @type {any} */ g) => g.name === 'n'));
    rootFS.files.set(base, new TextEncoder().encode(JSON.stringify(c)));
    const r = await t.run('restore base');
    assert.deepEqual(layersOf(t.session, 'n'), []);
    assert.match(r.notes.join('\n'), /n has a layer in the checkpoint that its list of intermediate layers lacks or has in another master \(i1\); it is left out/);
  }
});

test('a place that moves is not said of a glyph the restore puts back', async () => {
  const swap = [del('i1'), del('i2'), add('n', 550, 'Bold'), add('n', 400)];
  const t = setup();
  all(t.session, [add('n'), add('n', 600, 'Bold')]);
  await t.run('checkpoint base');
  all(t.session, [place('i1', 450), move('n', 'm-light~i1')]);
  assert.deepEqual((await t.run('restore base')).warnings, []);
  all(t.session, swap);
  assert.doesNotMatch((await t.run('restore base')).warnings.join(), /intermediateMoved/);
  // One whose drawing did not change goes along, and that is said.
  edit(t.session, place('i1', 450));
  assert.match((await t.run('restore base')).warnings.join(), /^intermediateMoved: the intermediate layer Light \{450\} goes from wght 450 to wght 400, with the drawing of n$/);
  // An older checkpoint leaves a moved layer out, and says that alone.
  const { r } = await older([add('n')], [place('i1', 450)]);
  assert.doesNotMatch(r.warnings.join(), /intermediateMoved/);
});

test('a layer drawn while the checkpoint before a restore is saved stops it, in plain words', async () => {
  const rootFS = createMemoryFS(), t = setup({ rootFS });
  edit(t.session, add('n'));
  await t.run('checkpoint base');
  edit(t.session, width('n', 700));
  const { rename: put } = rootFS;
  let once = true;
  rootFS.rename = async (/** @type {string} */ from, /** @type {string} */ to) => { if (once && to.includes('/history/checkpoints/')) { once = false; edit(t.session, add('o')); } return put(from, to); };
  await assert.rejects(t.run('restore base'), (/** @type {any} */ e) => e.message === 'restore: the intermediate layers changed since this restore was made (Light {400}), so nothing was put back. Restore base again.');
  assert.equal(t.session.font.glyphs.n.layers['m-light'].width, 700);
  assert.equal((await t.run('restore base')).applied, true);
});

test('steps whose list of layers is no list of layers are refused as such', () => {
  const { session: s } = setup(), glyphs = { n: s.font.glyphs.n };
  for (const over of [[null], [{ id: 'i1', glyphs: 'x' }], [{ glyphs: [] }]]) assert.throws(() => edit(s, { op: 'restoreGlyphs', args: { glyphs, over } }), /args\.over/);
});

test('a place that moves is not said of a glyph the restore deletes, or replaces under its name', async () => {
  const { session: s, run } = setup();
  all(s, [add('n'), add('o')]);
  await run('checkpoint base');
  all(s, [drop('n'), { op: 'createGlyph', args: { glyph: 'n' } }, { op: 'createGlyph', args: { glyph: 'q' } }, add('n'), add('q'), place('i1', 450)]);
  assert.deepEqual((await run('restore base')).warnings.filter((/** @type {string} */ w) => w.startsWith('intermediateMoved')), ['intermediateMoved: the intermediate layer Light {450} goes from wght 450 to wght 400, with the drawing of o']);
  // What is no list of layers is the schema's to refuse, not this comparison's.
  assert.equal(restoreOverChanged(s.font, [{ op: 'restoreGlyphs', args: { over: [null] } }]), null);
});
