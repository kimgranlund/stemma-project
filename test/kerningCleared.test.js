// Kerning that an undo or a restore takes away is gone from the files too, and does not come back at the next open (#1051).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { setup } from './support/files.js';

const pair = { op: 'setKerningPair', args: { first: 'n', second: 'o', value: -30 } };
const width = { op: 'setWidth', args: { width: 610 }, glyph: 'n' };
const text = (/** @type {any} */ d) => (d == null ? d : new TextDecoder().decode(d));
const opener = (/** @type {any} */ rootFS) => async () => { const t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); return t; };
const inSources = (/** @type {any} */ rootFS, /** @type {string} */ name) => [...rootFS.files.keys()].filter((p) => p.startsWith('projects/') && p.includes('/sources/') && p.endsWith(`/${name}`));
const kerning = (/** @type {any} */ t) => t.session.font.masters.map((/** @type {any} */ m) => m.kerning ?? null);

test('kerning undone after a save stays undone, and a redo brings it back', async () => {
  const rootFS = createMemoryFS(), open = opener(rootFS), s = setup({ rootFS });
  await s.run('save');
  const before = kerning(await open());
  s.session.tools.edit([pair]);
  await s.run('save');
  const written = inSources(rootFS, 'kerning.plist');
  assert.ok(written.length);
  await s.run('undo');
  await s.run('save');
  assert.deepEqual(inSources(rootFS, 'kerning.plist'), []);
  assert.deepEqual(kerning(await open()), before);
  // Once: a later save has nothing to take away.
  const remove = rootFS.remove, gone = /** @type {string[]} */ ([]);
  rootFS.remove = (p) => { gone.push(p); return remove.call(rootFS, p); };
  await s.run('save');
  rootFS.remove = remove;
  assert.deepEqual(gone.filter((p) => p.endsWith('kerning.plist')), []);
  await s.run('redo');
  await s.run('save');
  assert.deepEqual(inSources(rootFS, 'kerning.plist'), written);
  assert.deepEqual(kerning(await open()), kerning(s));
  // Kerning the font still has stays through later saves, in this session and in another.
  for (const t of [s, await open()]) {
    t.session.tools.edit([{ ...width, args: { width: t === s ? 610 : 620 } }]);
    await t.run('save');
    assert.deepEqual(inSources(rootFS, 'kerning.plist'), written);
    assert.deepEqual(kerning(await open()), kerning(s));
  }
});

test('a restore to a checkpoint without kerning takes the files away, also as the first save of an open', async () => {
  const rootFS = createMemoryFS(), open = opener(rootFS), s = setup({ rootFS });
  await s.run('checkpoint base');
  s.session.tools.edit([pair]);
  for (const m of s.session.font.masters) m.groups = { 'public.kern1.n': ['n'] };
  await s.run('save');
  assert.ok(inSources(rootFS, 'groups.plist').length);
  const t = await open();
  await t.files.restore({ checkpoint: 'base', caller: 'person' });
  await t.run('save');
  assert.deepEqual([...inSources(rootFS, 'kerning.plist'), ...inSources(rootFS, 'groups.plist')], []);
  const again = await open();
  assert.deepEqual(again.session.font.masters.map((/** @type {any} */ m) => [m.kerning, m.groups]), s.session.font.masters.map(() => [undefined, undefined]));
});

test('the first save of an open takes away what it read, where a master is made again without kerning', async () => {
  const rootFS = createMemoryFS(), open = opener(rootFS), s = setup({ rootFS });
  s.session.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -30, masters: ['Bold'] } }, { op: 'setKerningGroup', args: { side: 'left', group: 'n', glyphs: ['n'] } }]);
  const light = s.session.font.masters[0];
  delete light.kerning; delete light.groups;
  await s.run('save');
  const file = inSources(rootFS, 'kerning.plist').find((f) => f.includes('Bold')) ?? '';
  rootFS.files.set(file, new TextEncoder().encode(text(rootFS.files.get(file)).replace('<dict>', '<!-- mine --><dict>')));
  const t = await open(), bold = t.session.font.masters.find((/** @type {any} */ m) => m.name === 'Bold');
  assert.ok(bold.kerning && bold.groups);
  t.session.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }, { op: 'addMaster', args: { name: 'Bold', id: bold.id, location: bold.location, from: 'Light' } }]);
  assert.equal(t.session.font.masters.find((/** @type {any} */ m) => m.name === 'Bold').kerning, undefined);
  await t.run('save');
  for (const name of ['kerning.plist', 'groups.plist']) assert.deepEqual(inSources(rootFS, name).filter((f) => f.includes('Bold')), [], name);
  // What it held that the font does not is kept, as of any file.
  assert.ok([...rootFS.files].some(([p, d]) => p.includes('/originals/') && text(d).includes('<!-- mine -->')));
  assert.equal((await open()).session.font.masters.find((/** @type {any} */ m) => m.name === 'Bold').kerning, undefined);
});

test('a kerning file that this open neither read nor wrote stays: one cut short, and one of another tab or program', async () => {
  for (const [what, bytes] of [
    ['cut short', '<?xml version="1.0"?><plist version="1.0"><dict><key>n</key><di'],
    ['another\'s', '<?xml version="1.0"?><plist version="1.0"><dict><key>n</key><dict><key>o</key><integer>-44</integer></dict></dict></plist>'],
  ]) for (const before of [false, true]) {
    const rootFS = createMemoryFS(), open = opener(rootFS);
    await setup({ rootFS }).run('save');
    const ufo = inSources(rootFS, 'lib.plist')[0].replace('/lib.plist', ''), file = `${ufo}/kerning.plist`;
    const put = () => rootFS.files.set(file, new TextEncoder().encode(bytes));
    const t = await open();
    if (before) { t.session.tools.edit([width]); await t.run('save'); }
    put();
    t.session.tools.edit([{ ...width, args: { width: 620 } }]);
    await t.run('save');
    assert.equal(text(rootFS.files.get(file)), bytes, `${what}, ${before}`);
  }
  // Two tabs: the pair one saved stays when the other saves, which never had it, or had one of its own and undid it.
  for (const mine of [false, true]) {
    const rootFS = createMemoryFS(), open = opener(rootFS);
    await setup({ rootFS }).run('save');
    const [a, b] = [await open(), await open()];
    if (mine) {
      b.session.tools.edit([pair]);
      await b.run('save');
      await b.run('undo');
      await b.run('save');
    }
    a.session.tools.edit([pair]);
    await a.run('save');
    b.session.tools.edit([width]);
    await b.run('save');
    assert.deepEqual(kerning(await open()), kerning(a), `${mine}`);
  }
});

test('a kerning file in a folder that is another copy than the one saved to stays, over later saves too', async () => {
  const rootFS = createMemoryFS(), t = setup({ rootFS });
  t.session.tools.edit([pair]);
  await t.run('save');
  await t.run('undo');
  const file = inSources(rootFS, 'kerning.plist')[0], theirs = text(rootFS.files.get(file)).replace('-30', '-44');
  rootFS.files.delete([...rootFS.files.keys()].find((p) => p.endsWith('cache/saved.json')) ?? '');
  rootFS.files.set(file, new TextEncoder().encode(theirs));
  for (const w of [610, 620]) {
    t.session.tools.edit([{ ...width, args: { width: w } }]);
    await t.run('save');
    assert.equal(text(rootFS.files.get(file)), theirs, `${w}`);
  }
});

test('a master deleted, saved and made again has none of the kerning the first one was read with', async () => {
  const rootFS = createMemoryFS(), open = opener(rootFS), s = setup({ rootFS });
  s.session.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -30, masters: ['Bold'] } }]);
  delete s.session.font.masters[0].kerning;
  await s.run('save');
  const t = await open(), bold = t.session.font.masters.find((/** @type {any} */ m) => m.name === 'Bold');
  assert.ok(bold.kerning);
  t.session.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }]);
  await t.run('save');
  t.session.tools.edit([{ op: 'addMaster', args: { name: 'Bold', id: bold.id, location: bold.location, from: 'Light' } }]);
  await t.run('save');
  assert.deepEqual(kerning(await open()), [null, null]);
});

test('a copy keeps what its kerning file loses, as any other file of it does', async () => {
  const rootFS = createMemoryFS(), s = setup({ rootFS });
  s.session.tools.edit([pair]);
  await s.run('save');
  const file = inSources(rootFS, 'kerning.plist')[0], xml = text(rootFS.files.get(file));
  rootFS.files.set(file, new TextEncoder().encode(xml.replace('<dict>', '<!-- mine --><dict>')));
  const t = await opener(rootFS)();
  await t.files.saveAs({ familyName: 'Other' });
  assert.ok([...rootFS.files].some(([p, d]) => p.includes('Other.stemma/originals/') && text(d).includes('<!-- mine -->')));
});

test('undone kerning does not come back in a new master made from that one, or in a copy of the project', async () => {
  const rootFS = createMemoryFS(), open = opener(rootFS);
  await setup({ rootFS }).run('save');
  const t = await open(), none = kerning(t);
  t.session.tools.edit([pair]);
  await t.run('save');
  await t.run('undo');
  t.session.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Light' } }]);
  for (const w of [610, 620, 630]) {
    await t.run('save');
    assert.deepEqual(inSources(rootFS, 'kerning.plist'), [], `${w}`);
    t.session.tools.edit([{ ...width, args: { width: w } }]);
  }
  assert.deepEqual(kerning(await open()), [...none, null]);

  const other = createMemoryFS(), o = setup({ rootFS: other });
  o.session.tools.edit([pair]);
  await o.run('save');
  await o.run('undo');
  await o.files.saveAs({ familyName: 'Other' });
  const ids = (await o.run('projects')).map((/** @type {any} */ p) => p.id);
  assert.equal(ids.length, 2);
  const copy = [...other.files.keys()].filter((p) => p.includes('Other.stemma/sources/') && p.endsWith('kerning.plist'));
  assert.deepEqual(copy, []);
  assert.equal(inSources(other, 'kerning.plist').length > 0, true, 'the original keeps its own');
});
