// A restore after a save and an open: what those write of themselves is no difference to it (#1037).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { setup } from './support/files.js';

/** @typedef {{ op: string, args: Record<string, any>, glyph?: string }} Step */
const instance = { op: 'addInstance', args: { styleName: 'Medium', location: { wght: 500 } } };
const family = { op: 'setFamilyName', args: { familyName: 'Other Name' } };
const metric = { op: 'setMaster', args: { master: 'Light', metrics: { xHeight: 510 } } };
const kern = { op: 'setKerningPair', args: { first: 'n', second: 'o', value: -30 } };
const width = { op: 'setWidth', args: { width: 640 }, glyph: 'n' };

/** A family never saved before, with a checkpoint, saved and opened again. @param {Step[]} before @param {Step[]} since steps after the open */
async function reopened(before, since) {
  const rootFS = createMemoryFS(), a = setup({ rootFS });
  if (before.length) a.session.tools.edit(before);
  await a.run('checkpoint base');
  await a.run('save');
  const t = setup({ rootFS });
  await t.run(`open ${(await t.run('projects'))[0].id}`);
  const { font } = t.session;
  if (since.length) t.session.tools.edit(since);
  const depth = t.session.undoStack?.length, r = await t.files.restore({ checkpoint: 'base', caller: 'person' });
  return { t, font, r, depth, fields: (r.fields ?? []).map((/** @type {any} */ f) => f.key) };
}
const parts = (/** @type {any} */ f) => JSON.parse(JSON.stringify({ masters: f.masters, designspace: f.designspace, defaultMaster: f.defaultMaster, family: f.familyName, n: f.glyphs.n.layers['m-light'].width }));

test('a restore finds nothing changed by a first save and open', async () => {
  for (const before of [[], [instance], [family], [metric], [kern], [instance, family, metric, kern]]) {
    const { t, font, r } = await reopened(before, []), what = before.map((s) => s.op).join();
    assert.deepEqual([r.unchanged, r.fields, r.safety], [true, undefined, undefined], what);
    assert.equal(t.session.font, font, what);
    assert.equal((await t.run('checkpoints')).length, 1, 'no checkpoint is taken for it');
  }
});

test('a restore after a first save and open puts back what was changed since, and that alone', async () => {
  for (const before of [[], [{ op: 'addInstance', args: { styleName: 'Book', location: { wght: 400 } } }]]) {
    for (const [since, keys] of /** @type {[Step[], string[]][]} */ ([
      [[family], ['familyName']], [[metric], ['masters/m-light/metrics/xHeight']], [[instance], ['designspace']],
      [[kern], []], [[width], []], [[family, instance, width], ['familyName', 'designspace']],
    ])) {
      const { t, font, r, fields } = await reopened(before, since), what = JSON.stringify([before, since]);
      assert.equal(r.applied, true, what);
      if (since[0].op !== 'setMaster' && since[0].op !== 'setKerningPair') assert.deepEqual(t.session.font.masters, font.masters, `the masters keep their files: ${what}`);
      assert.deepEqual(fields.sort(), [...keys].sort(), what);
      const now = parts(t.session.font), was = parts(font);
      // The files a changed master is in are found again by the next save.
      for (const f of [now, was]) for (const m of f.masters) { delete m.ufo; for (const k of ['kerning', 'groups']) if (m[k] && !Object.keys(m[k]).length) delete m[k]; }
      assert.deepEqual(now, was, what);
    }
  }
});

test('an instance or an intermediate layer made after an open is no change by its save', async () => {
  const layer = { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 400 }, copy: 'master' } };
  for (const made of [[instance], [layer], [layer, instance]]) {
    const rootFS = createMemoryFS(), again = async () => { const t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); return t; };
    await setup({ rootFS }).run('save');
    const a = await again(), what = made.map((s) => s.op).join();
    a.session.tools.edit(made);
    await a.run('checkpoint base');
    // Before the save the checkpoint holds the font's own form, and that stays.
    const { designspace } = a.session.font;
    a.session.tools.edit([family]);
    assert.deepEqual((await a.files.restore({ checkpoint: 'base', caller: 'person' })).fields.map((/** @type {any} */ f) => f.key), ['familyName'], what);
    assert.deepEqual(a.session.font.designspace, designspace, what);
    await a.run('save');
    const t = await again();
    assert.equal((await t.files.restore({ checkpoint: 'base', caller: 'person' })).unchanged, true, what);
    t.session.tools.edit([{ op: 'addInstance', args: { styleName: 'Later', location: { wght: 600 } } }]);
    assert.ok((await t.files.restore({ checkpoint: 'base', caller: 'person' })).applied, what);
    assert.equal(t.session.font.designspace.instances.length, made.includes(instance) ? 1 : 0, what);
    assert.equal(Object.keys(t.session.font.glyphs.n.intermediates ?? {}).length, made.includes(layer) ? 1 : 0, what);
  }
});

test('a family renamed between the checkpoint and its first save gets its name back, and keeps its files', async () => {
  const rootFS = createMemoryFS(), a = setup({ rootFS });
  await a.run('checkpoint base');
  a.session.tools.edit([family]);
  await a.run('save');
  const t = setup({ rootFS });
  await t.run(`open ${(await t.run('projects'))[0].id}`);
  const { font } = t.session, r = await t.files.restore({ checkpoint: 'base', caller: 'person' });
  assert.deepEqual(r.fields.map((/** @type {any} */ f) => f.key), ['familyName']);
  assert.deepEqual(parts(t.session.font), { ...parts(font), family: 'Stemma Test' });
  assert.match(font.designspace.file, /OtherName/);
  t.session.tools.edit([instance]);
  assert.deepEqual((await t.files.restore({ checkpoint: 'base', caller: 'person' })).fields.map((/** @type {any} */ f) => f.key), ['designspace']);
  assert.deepEqual(t.session.font.designspace, font.designspace);
});

test('a checkpoint made after an open gives a deleted glyph its file name back', async () => {
  const rootFS = createMemoryFS(), a = setup({ rootFS });
  await a.run('save');
  for (const [p, d] of rootFS.files) {
    if (p.endsWith('/v.glif')) { rootFS.files.delete(p); rootFS.files.set(p.replace('v.glif', 'vee.glif'), d); }
    if (p.endsWith('contents.plist') && !p.includes('layer')) rootFS.files.set(p, new TextEncoder().encode((typeof d === 'string' ? d : new TextDecoder().decode(d)).replace('v.glif', 'vee.glif')));
  }
  const again = async () => { const t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); return t; };
  const t = await again();
  assert.equal(t.session.font.masters[0].ufo.contents.v, 'vee.glif');
  await t.run('checkpoint base');
  t.session.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'v' } }]);
  await t.run('save');
  const n = await again();
  assert.equal(n.session.font.masters[0].ufo.contents.v, undefined);
  await n.files.restore({ checkpoint: 'base', caller: 'person' });
  assert.deepEqual(n.session.font.masters[0].ufo.contents, { n: 'n.glif', o: 'o.glif', v: 'vee.glif' });
});

const LAYER = { op: 'addIntermediate', args: { glyph: 'n', master: 'Light', location: { wght: 400 }, copy: 'master' } };
const reader = (/** @type {any} */ rootFS) => async () => { const t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); return t; };

test('a restore does not send an intermediate layer into a folder that is somebody else\'s', async () => {
  for (const reopen of [false, true]) for (const since of [[], [instance]]) {
    const rootFS = createMemoryFS(), again = reader(rootFS), what = `${reopen ? 'opened again' : 'in one session'}, ${since.length} change`;
    await setup({ rootFS }).run('save');
    const ufo = [...rootFS.files.keys()].find((p) => p.endsWith('Light.ufo/lib.plist'))?.replace('/lib.plist', '');
    const theirs = new Map([[`${ufo}/glyphs.{400}/n.glif`, 'theirs'], [`${ufo}/glyphs.{400}/contents.plist`, '<?xml version="1.0"?><plist version="1.0"><dict><key>n</key><string>n.glif</string></dict></plist>']]);
    for (const [p, x] of theirs) rootFS.files.set(p, new TextEncoder().encode(x));
    let t = await again();
    t.session.tools.edit([LAYER]);
    await t.run('checkpoint base');
    if (reopen) { await t.run('save'); t = await again(); }
    const folder = t.session.font.designspace.intermediates[0].layer;
    if (since.length) t.session.tools.edit(since);
    const r = await t.files.restore({ checkpoint: 'base', caller: 'person' });
    assert.equal(!!r.unchanged, !since.length, what);
    assert.equal(t.session.font.designspace.intermediates[0].layer, folder, what);
    t.session.tools.edit([width]);
    await t.run('save');
    for (const [p, x] of theirs) assert.equal(new TextDecoder().decode(rootFS.files.get(p)), x, `${p}, ${what}`);
    assert.equal(Object.keys((await again()).session.font.glyphs.n.intermediates).length, 1, what);
  }
});

test('smart layers and a glyph deleted before the checkpoint are no change either', async () => {
  const smart = [{ op: 'addGlyphAxis', args: { glyph: 'o', name: 'Fat', min: 0, max: 200 } }, { op: 'addSmartLayer', args: { glyph: 'o', location: { Fat: 100 } } }];
  for (const before of [smart, [{ op: 'deleteGlyph', args: { glyph: 'v' } }], [{ op: 'renameGlyph', args: { glyph: 'v', to: 'vee' } }]]) for (const opened of [false, true]) {
    const rootFS = createMemoryFS(), again = reader(rootFS), what = `${before[0].op}, ${opened}`;
    let t = setup({ rootFS });
    if (opened) { await t.run('save'); t = await again(); }
    t.session.tools.edit(before);
    await t.run('checkpoint base');
    await t.run('save');
    for (const round of [1, 2]) {
      t = await again();
      assert.equal((await t.files.restore({ checkpoint: 'base', caller: 'person' })).unchanged, true, `${what}, open ${round}`);
      t.session.tools.edit([{ ...width, args: { width: 640 + round } }, { ...width, args: { width: 560 } }]);
      await t.run('save');
    }
  }
});

test('an intermediate layer whose id another master\'s layer has now does not take that one\'s folder', async () => {
  const rootFS = createMemoryFS(), again = reader(rootFS);
  await setup({ rootFS }).run('save');
  let t = await again();
  t.session.tools.edit([LAYER]);
  const { id } = t.session.font.designspace.intermediates[0];
  await t.run('checkpoint base');
  t.session.tools.edit([{ op: 'deleteIntermediate', args: { id } }]);
  await t.run('save');
  const ufo = [...rootFS.files.keys()].find((p) => p.endsWith('Light.ufo/lib.plist'))?.replace('/lib.plist', ''), theirs = `${ufo}/glyphs.{600}/n.glif`;
  rootFS.files.set(theirs, new TextEncoder().encode('theirs'));
  rootFS.files.set(theirs.replace('n.glif', 'contents.plist'), new TextEncoder().encode('<plist version="1.0"><dict><key>n</key><string>n.glif</string></dict></plist>'));
  t = await again();
  t.session.tools.edit([{ op: 'addIntermediate', args: { ...LAYER.args, master: 'Bold', location: { wght: 600 } } }]);
  await t.run('save');
  t = await again();
  assert.deepEqual(t.session.font.designspace.intermediates.map((/** @type {any} */ im) => [im.id, im.layer]), [[id, 'glyphs.{600}']], 'the id is given again');
  await t.files.restore({ checkpoint: 'base', caller: 'person' });
  await t.run('save');
  assert.equal(new TextDecoder().decode(rootFS.files.get(theirs)), 'theirs');
  assert.deepEqual((await again()).session.font.designspace.intermediates.map((/** @type {any} */ im) => im.master), ['m-light']);
});
