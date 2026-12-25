// A smart layer is written beside a layer of another program that has its folder's name, not over it (#1013).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryFS } from '../src/store/fs.js';
import { setup } from './support/files.js';

const FOLDER = 'glyphs.com.stemma.smart.1';
const text = (/** @type {any} */ d) => (typeof d === 'string' ? d : new TextDecoder().decode(d));
const LIST = '/layercontents.plist';
const smart = (/** @type {string} */ glyph, at = 100) => [{ op: 'addGlyphAxis', args: { glyph, name: 'Fat', min: 0, max: 200 } }, { op: 'addSmartLayer', args: { glyph, location: { Fat: at } } }];

for (const folders of [[FOLDER], [FOLDER, `${FOLDER}_`], [FOLDER.toUpperCase().replace('GLYPHS', 'glyphs')]]) {
  test(`a smart layer added beside layers in ${folders.join(' and ')} leaves their drawings, over two saves`, async () => {
    const rootFS = createMemoryFS();
    await setup({ rootFS }).run('save');
    const ufo = [...rootFS.files.keys()].find((p) => p.endsWith('Light.ufo/layercontents.plist'))?.replace('/layercontents.plist', '') ?? '';
    const rows = folders.map((f, i) => `<array><string>back${i}</string><string>${f}</string></array>`).join('');
    rootFS.files.set(`${ufo}/layercontents.plist`, text(rootFS.files.get(`${ufo}/layercontents.plist`)).replace(/<\/array>\s*<\/plist>/, `${rows}</array></plist>`));
    /** @type {Map<string, string>} */
    const theirs = new Map();
    for (const [i, f] of folders.entries()) {
      theirs.set(`${ufo}/${f}/contents.plist`, '<?xml version="1.0"?><plist version="1.0"><dict><key>o</key><string>o.glif</string></dict></plist>');
      theirs.set(`${ufo}/${f}/o.glif`, `<?xml version="1.0"?><glyph name="o" format="2"><advance width="${111 + i}"/></glyph>`);
    }
    for (const [p, x] of theirs) rootFS.files.set(p, new TextEncoder().encode(x));
    const open = async () => { const t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); return t; };
    const list = () => [...text(rootFS.files.get(`${ufo}/layercontents.plist`)).matchAll(/<array>\s*<string>(.*?)<\/string>\s*<string>(.*?)<\/string>/g)].map((m) => [m[1], m[2]]);
    const a = await open();
    a.session.tools.edit(smart('o'));
    await a.run('save');
    const free = folders.length > 1 ? `${FOLDER}__` : `${FOLDER}_`;
    for (const round of [1, 2]) {
      for (const [p, x] of theirs) assert.equal(text(rootFS.files.get(p)), x, `${p}, save ${round}`);
      assert.deepEqual(list().sort(), [['public.default', 'glyphs'], ['com.stemma.smart.1', free], ...folders.map((f, i) => [`back${i}`, f])].sort(), `save ${round}`);
      const t = await open(), { layers, smartLayers } = t.session.font.glyphs.o;
      assert.equal(smartLayers['m-light'].length, 1);
      assert.equal(smartLayers['m-light'][0].width, layers['m-light'].width);
      t.session.tools.edit([{ op: 'setWidth', args: { width: 600 + round }, glyph: 'n' }]);
      await t.run('save');
    }
    // Once the smart layer is gone, so are its files, and theirs stay.
    const t = await open();
    t.session.tools.edit([{ op: 'deleteSmartLayer', args: { glyph: 'o', id: t.session.font.glyphs.o.smartLayers['m-light'][0].smartId } }]);
    await t.run('save');
    assert.deepEqual([...rootFS.files.keys()].filter((p) => p.startsWith(`${ufo}/${free}/`) && p.endsWith('.glif')), []);
    for (const [p, x] of theirs) assert.equal(text(rootFS.files.get(p)), x, p);
  });
}

test('a save with no smart layer leaves another program\'s layer in such a folder, and one adds no _ that makes the name of a folder nothing lists', async () => {
  const rootFS = createMemoryFS();
  await setup({ rootFS }).run('save');
  const ufo = [...rootFS.files.keys()].find((p) => p.endsWith(`Light.ufo${LIST}`))?.replace(LIST, '') ?? '', put = (/** @type {string} */ p, /** @type {string} */ x) => rootFS.files.set(`${ufo}/${p}`, new TextEncoder().encode(x));
  put('layercontents.plist', text(rootFS.files.get(ufo + LIST)).replace(/<\/array>\s*<\/plist>/, `<array><string>back</string><string>${FOLDER}</string></array></array></plist>`));
  const theirs = { [`${FOLDER}/contents.plist`]: '<plist version="1.0"><dict><key>o</key><string>o.glif</string></dict></plist>', [`${FOLDER}/o.glif`]: '<glyph name="o" format="2"><advance width="111"/></glyph>', [`${FOLDER}_/o.glif`]: 'nobody lists this' };
  for (const [p, x] of Object.entries(theirs)) put(p, x);
  const open = async () => { const t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); return t; };
  const steps = [[{ op: 'setWidth', args: { width: 610 }, glyph: 'n' }], smart('o'), [{ op: 'setWidth', args: { width: 620 }, glyph: 'n' }]];
  for (const [i, step] of steps.entries()) {
    const t = await open();
    t.session.tools.edit(step);
    await t.run('save');
    for (const [p, x] of Object.entries(theirs)) assert.equal(text(rootFS.files.get(`${ufo}/${p}`)), x, `${p}, save ${i + 1}`);
    assert.equal(rootFS.files.has(`${ufo}/${FOLDER}__/o.glif`), i > 0, `save ${i + 1}`);
  }
});

/** A saved project whose Light UFO is changed by hand, then opened. @param {(at: { ufo: string, put: (p: string, x: string) => void, list: (rows: string[][]) => void, has: (p: string) => string | null }) => void} change @param {any[]} [first] edits of the first save */
async function byHand(change, first = []) {
  const rootFS = createMemoryFS(), s = setup({ rootFS });
  if (first.length) s.session.tools.edit(first);
  await s.run('save');
  const ufo = [...rootFS.files.keys()].find((p) => p.endsWith(`Light.ufo${LIST}`))?.replace(LIST, '') ?? '';
  const at = {
    ufo, put: (/** @type {string} */ p, /** @type {string} */ x) => { rootFS.files.set(`${ufo}/${p}`, new TextEncoder().encode(x)); },
    list: (/** @type {string[][]} */ rows) => at.put(LIST.slice(1), `<plist version="1.0"><array>${rows.map(([n, f]) => `<array><string>${n}</string><string>${f}</string></array>`).join('')}</array></plist>`),
    has: (/** @type {string} */ p) => { const d = rootFS.files.get(`${ufo}/${p}`); return d ? text(d) : null; },
  };
  change(at);
  const open = async () => { const t = setup({ rootFS }); await t.run(`open ${(await t.run('projects'))[0].id}`); return t; };
  const save = async (/** @type {any} */ t, /** @type {any[]} */ steps) => { t.session.tools.edit(steps); await t.run('save'); };
  return { ...at, rootFS, open, save };
}
/** @param {string} name @param {string} from @param {number} at */
const twin = (name, from, at) => ({ op: 'addMaster', args: { name, location: { wght: at }, from } });
const width = (/** @type {number} */ w) => [{ op: 'setWidth', args: { width: w }, glyph: 'n' }];
const LISTS_O = '<plist version="1.0"><dict><key>o</key><string>o.glif</string></dict></plist>', PLAIN = '<glyph name="o" format="2"><advance width="111"/></glyph>';

test('a folder that two rows name keeps its files when the smart layer moves', async () => {
  const p = await byHand((at) => at.list([['public.default', 'glyphs'], ['com.stemma.smart.1', FOLDER], ['back', FOLDER]]), smart('o'));
  const drawing = p.has(`${FOLDER}/o.glif`);
  assert.ok(drawing);
  for (const w of [610, 620]) {
    await p.save(await p.open(), width(w));
    assert.equal(p.has(`${FOLDER}/o.glif`), drawing, `${w}`);
    assert.ok(p.has(`${FOLDER}_/o.glif`));
    assert.equal((await p.open()).session.font.glyphs.o.smartLayers['m-light'].length, 1);
  }
});

test('nor one that another row names in capitals, which some disks take for the same', async () => {
  const p = await byHand((at) => at.list([['public.default', 'glyphs'], ['com.stemma.smart.1', FOLDER], ['back', FOLDER.replace('com.stemma', 'COM.STEMMA')]]), smart('o')), drawing = p.has(`${FOLDER}/o.glif`);
  assert.ok(drawing);
  await p.save(await p.open(), width(610));
  assert.equal(p.has(`${FOLDER}/o.glif`), drawing);
});

test('a smart layer takes no folder an intermediate layer was read from', async () => {
  for (const own of [FOLDER, `${FOLDER}_`]) {
    const p = await byHand((at) => {
      at.list([['public.default', 'glyphs'], ...(own === FOLDER ? [] : [['back', FOLDER]]), ['mid', own]]);
      if (own !== FOLDER) { at.put(`${FOLDER}/contents.plist`, LISTS_O); at.put(`${FOLDER}/o.glif`, PLAIN); }
      at.put(`${own}/contents.plist`, LISTS_O); at.put(`${own}/o.glif`, PLAIN); at.put(`${own}/layerinfo.plist`, '<plist version="1.0"><dict><key>color</key><string>1,0,0,1</string></dict></plist>');
    });
    const ds = [...p.rootFS.files.keys()].find((f) => f.endsWith('.designspace')) ?? '';
    p.rootFS.files.set(ds, new TextEncoder().encode(text(p.rootFS.files.get(ds)).replace('</sources>', '<source filename="StemmaTest-Light.ufo" layer="mid"><location><dimension name="Weight" xvalue="500"/></location></source></sources>')));
    const t = await p.open();
    assert.equal(t.session.font.designspace.intermediates[0].layer, own);
    await p.save(t, smart('o'));
    await p.save(await p.open(), width(620));
    const { session } = await p.open();
    assert.deepEqual([session.font.designspace.intermediates[0].layer, session.font.glyphs.o.smartLayers['m-light'].length], [own, 1]);
    assert.ok(p.has(`${own}/layerinfo.plist`)?.includes('1,0,0,1'));
    // A master made from this one has a smart layer of its own, and none of the intermediate layer's files.
    const v = await p.open(), was = v.session.font;
    v.session.tools.edit([twin('Twin', 'Light', 600)]);
    await v.run('save');
    assert.deepEqual((await p.open()).session.font.masters.length, was.masters.length + 1);
    const files = [...p.rootFS.files.keys()].filter((f) => f.includes('Twin.ufo/glyphs.'));
    assert.deepEqual(files.map((f) => f.split('.ufo/')[1]).filter((f) => !f.startsWith('glyphs.back')).sort(), own === FOLDER ? [`${FOLDER}/contents.plist`, `${FOLDER}/o.glif`] : [`${FOLDER}/contents.plist`, `${FOLDER}/o.glif`, `${FOLDER}_/contents.plist`, `${FOLDER}_/o.glif`]);
    // Deleted with the smart layer, it leaves its files, as one in any other folder does.
    const u = await p.open();
    const { designspace, glyphs } = u.session.font;
    await p.save(u, [{ op: 'deleteIntermediate', args: { id: designspace.intermediates[0].id } }, { op: 'deleteSmartLayer', args: { glyph: 'o', id: glyphs.o.smartLayers['m-light'][0].smartId } }]);
    assert.ok(p.has(`${own}/o.glif`));
    assert.ok(p.has(`${own}/layerinfo.plist`)?.includes('1,0,0,1'));
  }
});

test('nor one that an intermediate layer made in the same session was saved to', async () => {
  const p = await byHand((at) => { at.list([['public.default', 'glyphs'], ['back', FOLDER]]); at.put(`${FOLDER}/contents.plist`, LISTS_O); at.put(`${FOLDER}/o.glif`, PLAIN); }), t = await p.open();
  t.session.tools.edit([{ op: 'addIntermediate', args: { glyph: 'o', master: 'Light', location: { wght: 500 }, copy: 'master' } }]);
  await p.save(t, [{ op: 'setIntermediate', args: { id: Object.keys(t.session.font.glyphs.o.intermediates)[0], name: 'com.stemma.smart.1_' } }]);
  const drawing = p.has(`${FOLDER}_/o.glif`);
  assert.ok(drawing);
  await p.save(t, smart('o'));
  assert.equal(p.has(`${FOLDER}_/o.glif`), drawing);
  assert.ok(p.has(`${FOLDER}__/o.glif`));
});

test('a layer called public.default in a smart layer\'s folder is one where its files say so', async () => {
  // Read as a smart layer, it goes when the smart layer does.
  const p = await byHand((at) => at.list([['drawing', 'glyphs'], ['public.default', FOLDER]]), smart('o')), t = await p.open();
  assert.equal(t.session.font.glyphs.o.smartLayers['m-light'].length, 1);
  await p.save(t, [{ op: 'deleteSmartLayer', args: { glyph: 'o', id: t.session.font.glyphs.o.smartLayers['m-light'][0].smartId } }]);
  assert.equal(p.has(`${FOLDER}/o.glif`), null);
  // Beside another row of that name it is not, and a save keeps it.
  const q = await byHand((at) => { at.list([['drawing', 'glyphs'], ['com.stemma.smart.1', 'glyphs.X'], ['public.default', FOLDER]]); for (const f of ['glyphs.X', FOLDER]) { at.put(`${f}/contents.plist`, LISTS_O); at.put(`${f}/o.glif`, PLAIN); } });
  // One that a master made in the first save has too.
  await q.save(await q.open(), [twin('Twin', 'Light', 500)]);
  assert.ok([...q.rootFS.files.keys()].some((f) => f.endsWith(`Twin.ufo/${FOLDER}/o.glif`)));
  for (const w of [610, 620]) { await q.save(await q.open(), width(w)); assert.ok(q.has(`${FOLDER}/o.glif`), `${w}`); assert.ok(q.has(`${FOLDER}/contents.plist`), `${w}`); }
});

test('a master made from another gets its layer in such a folder too, and not its smart layers', async () => {
  const p = await byHand((at) => { at.list([['public.default', 'glyphs'], ['back', FOLDER]]); at.put(`${FOLDER}/contents.plist`, LISTS_O); at.put(`${FOLDER}/o.glif`, PLAIN); });
  await p.save(await p.open(), smart('o'));
  const t = await p.open();
  const gone = { op: 'deleteSmartLayer', args: { glyph: 'o', id: t.session.font.glyphs.o.smartLayers['m-light'][0].smartId } };
  // The second is made from the first, and both are new in one save. The smart layer goes in it too, so neither gets a folder of one.
  await p.save(t, [twin('Twin', 'Light', 500), twin('Third', 'Twin', 600), gone]);
  for (const name of ['Twin', 'Third']) {
    const files = [...p.rootFS.files.keys()].filter((f) => f.includes(`${name}.ufo/glyphs.`));
    assert.deepEqual(files.map((f) => f.split('.ufo/')[1]).sort(), [`${FOLDER}/contents.plist`, `${FOLDER}/o.glif`], name);
    assert.equal(text(p.rootFS.files.get(files.find((f) => f.endsWith('o.glif')) ?? '')), PLAIN, name);
  }
});
