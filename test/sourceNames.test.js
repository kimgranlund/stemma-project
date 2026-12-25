// The name of a designspace <source> (docs/design/stemma-project-folder.md, 22 December 2026): a save writes the one the file had, a
// rename leaves it, and only a master that never had one gets its style name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { setup } from './support/files.js';
import { createSampleFont } from '../src/data/sampleFont.js';

/** A fixture's files as a picked folder, with its designspace changed. @param {string} name @param {(t: string) => string} [change] @returns {[string, Uint8Array][]} */
function fixture(name, change = (t) => t) {
  const dir = new URL(`./fixtures/${name}/`, import.meta.url);
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(designspace|ufo)/.test(`${e.parentPath}/${e.name}`)).map((e) => {
    const path = `${e.parentPath}/${e.name}`.replace(/\/+/g, '/'), data = readFileSync(path);
    return [`F/${path.slice(dir.pathname.length)}`, new Uint8Array(e.name.endsWith('.designspace') ? Buffer.from(change(data.toString())) : data)];
  });
}

/** The designspace on disk, every file beside it, and its sources, as [name, stylename]. @param {any} s */
async function sources(s) {
  const path = (await s.rootFS.list()).find((/** @type {string} */ p) => p.includes(s.files.projectId) && p.endsWith('.designspace'));
  const text = new TextDecoder().decode(await s.rootFS.read(path));
  const files = await Promise.all((await s.rootFS.list()).filter((/** @type {string} */ p) => p.startsWith(path.slice(0, path.lastIndexOf('/')))).map(async (/** @type {string} */ p) => [p, new TextDecoder().decode(await s.rootFS.read(p))]));
  const attr = (/** @type {string} */ el, /** @type {string} */ k) => new RegExp(` ${k}="([^"]*)"`).exec(el)?.[1] ?? null;
  return { text, files, names: [...text.matchAll(/<source [^>]*>/g)].map(([el]) => [attr(el, 'name'), attr(el, 'stylename')]) };
}

/** @param {[string, Uint8Array][]} files */
async function opened(files) {
  const s = setup();
  await s.files.openFiles({ files, discard: true });
  return s;
}
/** The project's one checkpoint as a Stemma before 22 December 2026 wrote it: its masters, or those named, without sourceName. @param {any} s @param {string[]} [only] */
async function asBefore(s, only) {
  const read = async (/** @type {string} */ p) => new TextDecoder().decode(await s.rootFS.read(p)), paths = await s.rootFS.list();
  const file = paths.find((/** @type {string} */ p) => /history\/checkpoints\/[^/]+\.json$/.test(p)), checkpoint = JSON.parse(await read(file));
  const object = (/** @type {string} */ hash) => `objects/${hash.slice(0, 2)}/${hash.slice(2)}.json`;
  const path = paths.find((/** @type {string} */ p) => p.endsWith(object(checkpoint.project))), fields = JSON.parse(await read(path));
  for (const m of fields.masters) if (!only || only.includes(m.name)) delete m.ufo.sourceName;
  const text = JSON.stringify(fields, null, 2) + '\n', hash = createHash('sha256').update(text).digest('hex');
  await s.rootFS.write(path.replace(object(checkpoint.project), object(hash)), text);
  await s.rootFS.write(file, JSON.stringify({ ...checkpoint, project: hash }, null, 2));
}
const reopen = (/** @type {any} */ s) => s.run(`open ${s.files.projectId} --discard`);
const held = (/** @type {any} */ s) => s.session.font.masters.map((/** @type {any} */ m) => m.ufo?.sourceName);
const rename = (/** @type {any} */ s, /** @type {string} */ from, /** @type {string} */ to) => s.session.tools.edit([{ op: 'setMaster', args: { master: from, name: to } }], { why: 'Rename' });

for (const [name, count] of /** @type {[string, number][]} */ ([['external', 2], ['export', 5]])) {
  test(`${name}, written by fontTools: each source keeps its name, and a second save changes no byte`, async () => {
    const files = fixture(name), s = await opened(files);
    const had = [...new TextDecoder().decode(files.find(([p]) => p.endsWith('.designspace'))?.[1]).matchAll(/<source [^>]*name="(master\.[^"]*)"[^>]*stylename="([^"]*)"/g)].map((m) => [m[1], m[2]]);
    assert.equal(had.length, count);
    assert.deepEqual((await sources(s)).names, had);
    await s.run('save');
    const first = await sources(s);
    await reopen(s);
    await s.run('save');
    assert.deepEqual(await sources(s), first);
    assert.deepEqual(first.names, had);
  });
}

test('a rename changes the style name and not the source\'s, in the session, after a reopen, and through undo', async () => {
  // The one thing in a designspace that points to a source by name: an instance's glyph master (deprecated, MutatorMath).
  const pointer = '<glyphs><glyph name="a"><masters><master glyphname="a" source="master.Bold"/></masters></glyph></glyphs>';
  const s = await opened(fixture('external', (t) => t.replace('</instance>', `${pointer}</instance>`)));
  rename(s, 'Bold', 'Heavy');
  await s.run('save');
  assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['master.Bold', 'Heavy']]);
  assert.ok((await sources(s)).text.includes(pointer));
  await reopen(s);
  rename(s, 'Heavy', 'Black');
  await s.run('save');
  assert.deepEqual((await sources(s)).names[1], ['master.Bold', 'Black']);
  s.session.tools.history('undo');
  await s.run('save');
  assert.deepEqual((await sources(s)).names[1], ['master.Bold', 'Heavy']);
});

test('a master made in Stemma keeps the name it was made with, whether it was saved or read again before the rename', async () => {
  const s = setup({ font: createSampleFont() });
  rename(s, 'Bold', 'Heavy');
  await s.run('save');
  assert.deepEqual((await sources(s)).names.at(-1), ['Bold', 'Heavy']);
  rename(s, 'Heavy', 'Black');
  await s.run('save');
  assert.deepEqual((await sources(s)).names.at(-1), ['Bold', 'Black']);
  await reopen(s);
  rename(s, 'Black', 'Ultra');
  await s.run('save');
  assert.deepEqual((await sources(s)).names.at(-1), ['Bold', 'Ultra']);
});

test('a checkpoint made before the names were kept leaves the masters theirs, and the names alone are nothing to restore', async () => {
  const s = await opened(fixture('external'));
  await s.run('checkpoint Old');
  await asBefore(s);
  assert.equal((await s.run('restore Old')).unchanged, true);
  s.session.tools.edit([{ op: 'setMaster', args: { master: 'Bold', name: 'Heavy', metrics: { xHeight: 499 } } }], { why: 'Change' });
  const r = await s.run('restore Old');
  assert.deepEqual(r.fields.map((/** @type {any} */ f) => f.key), ['masters/master.Bold/name', 'masters/master.Bold/metrics/xHeight']);
  await s.run('save');
  assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['master.Bold', 'Bold']]);
});

test('a checkpoint from before the first save, restored twice, is nothing to restore the second time', async () => {
  const s = setup({ font: createSampleFont() });
  await s.run('checkpoint Before'); // its masters hold nothing of a UFO
  await s.run('save');
  await reopen(s);
  assert.equal((await s.run('restore Before')).unchanged, true, 'a save and an open are no change (#1037)');
  s.session.tools.edit([{ op: 'setMaster', args: { master: 'Bold', metrics: { xHeight: 501 } } }], { why: 'A change' });
  assert.ok((await s.run('restore Before')).applied);
  assert.equal((await s.run('restore Before')).unchanged, true);
});

test('a new master has a name of its own: not its donor\'s, and not one a renamed master still has', async () => {
  const s = await opened(fixture('external', (t) => t.replace('master.Bold', 'Bold')));
  rename(s, 'Bold', 'Heavy');
  s.session.tools.edit([{ op: 'addMaster', args: { name: 'Bold', location: { wght: 120 }, from: 'Heavy' } }], { why: 'Add' });
  await s.run('save');
  const names = [['master.Regular', 'Regular'], ['Bold', 'Heavy'], ['Bold 2', 'Bold']];
  assert.deepEqual((await sources(s)).names, names);
  await reopen(s);
  s.session.tools.edit([{ op: 'setMaster', args: { master: 'Heavy', metrics: { xHeight: 501 } } }], { why: 'Save again' });
  await s.run('save');
  assert.deepEqual((await sources(s)).names, names);
});

for (const old of [false, true]) {
  test(`a restore gives no two masters one source name${old ? ', when the checkpoint has none for one of them' : ''}`, async () => {
    const s = await opened(fixture('external', (t) => t.replace('master.Bold', 'Bold')));
    rename(s, 'Bold', 'Heavy');
    s.session.tools.edit([{ op: 'addMaster', args: { name: 'Bold', location: { wght: 120 } } }], { why: 'Add' });
    await s.run('save');
    await s.run('checkpoint C');
    if (old) await asBefore(s, ['Bold']);
    s.session.tools.edit([{ op: 'deleteMaster', args: { master: 'Heavy' } }], { why: 'Delete' });
    await s.run('save');
    assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['Bold 2', 'Bold']], 'a name keeps its number');
    // As a file from elsewhere, or a save by a Stemma before this, would name it.
    if (old) s.session.font.masters = s.session.font.masters.map((/** @type {any} */ m) => (m.name === 'Bold' ? { ...m, ufo: { ...m.ufo, sourceName: 'Bold' } } : m));
    else await reopen(s);
    await s.run('restore C');
    assert.deepEqual(held(s), ['master.Regular', 'Bold', 'Bold 2']);
    await s.run('save');
    assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['Bold', 'Heavy'], ['Bold 2', 'Bold']]);
  });
}

test('a master has its source name from the start, however it came to be', async () => {
  const s = setup({ font: createSampleFont() });
  assert.deepEqual(held(s), ['Light', 'Bold']);
  await s.run('new Family --master Text --discard');
  assert.deepEqual(held(s), ['Text']);
  s.session.tools.edit([{ op: 'addAxis', args: { tag: 'wght', minimum: 400, default: 400, maximum: 700 } }, { op: 'addMaster', args: { name: 'Bold', location: { wght: 700 } } }], { why: 'Add' });
  assert.deepEqual(held(s), ['Text', 'Bold']);
  s.session.tools.history('undo');
  s.session.tools.history('redo');
  assert.deepEqual(held(s), ['Text', 'Bold']);
  const ufos = await opened(fixture('external').filter(([p]) => !p.endsWith('.designspace')));
  assert.deepEqual(held(ufos), ufos.session.font.masters.map((/** @type {any} */ m) => m.name));
});

test('a project whose sources have no name gives each its own as it is read', async () => {
  const s = await opened(fixture('external')), path = (await s.rootFS.list()).find((/** @type {string} */ p) => p.endsWith('.designspace'));
  await s.rootFS.write(path, (await sources(s)).text.replace(/ name="master\.[^"]*"/g, ''));
  await reopen(s);
  assert.deepEqual(held(s), ['Regular', 'Bold']);
  rename(s, 'Bold', 'Heavy');
  await s.run('save');
  assert.deepEqual((await sources(s)).names, [['Regular', 'Regular'], ['Bold', 'Heavy']]);
});

test('a source called __proto__ gives a master an id its layers can be kept under', async () => {
  const s = await opened(fixture('external', (t) => t.replace('master.Bold', '__proto__')));
  s.session.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 120 }, from: 'Bold' } }], { why: 'Add' });
  await s.run('save');
  assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['__proto__', 'Bold'], ['Black', 'Black']]);
});

test('a master deleted and added again is another source; undo and a checkpoint bring the first one back', async () => {
  const s = await opened(fixture('external'));
  await s.run('checkpoint Both');
  s.session.tools.edit([{ op: 'deleteMaster', args: { master: 'Bold' } }], { why: 'Delete' });
  s.session.tools.edit([{ op: 'addMaster', args: { name: 'Bold', location: { wght: 150 } } }], { why: 'Add' });
  await s.run('save');
  assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['Bold', 'Bold']]);
  await reopen(s);
  await s.run('restore Both');
  await s.run('save');
  assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['master.Bold', 'Bold']]);
});

test('no name, an empty one, and one name twice', async () => {
  const s = await opened(fixture('external', (t) => t.replace(' name="master.Regular"', '').replace('master.Bold', '')));
  assert.deepEqual((await sources(s)).names, [['Regular', 'Regular'], ['Bold', 'Bold']]);
  assert.ok(s.session.font.masters.every((/** @type {any} */ m) => m.id), 'no master has an empty id');
  const alike = await opened(fixture('external', (t) => t.replace(/ name="master\.[^"]*"/g, '').replaceAll(/stylename="[^"]*"/g, 'stylename="Text"')));
  assert.deepEqual((await sources(alike)).names, [['Text', 'Text'], ['Text 2', 'Text']]);
  const twice = await opened(fixture('external', (t) => t.replace('master.Bold', 'master.Regular')));
  assert.deepEqual((await sources(twice)).names, [['master.Regular', 'Regular'], ['master.Regular', 'Bold']]);
});

test('save --as keeps the names', async () => {
  const s = await opened(fixture('external'));
  await s.run('save --as Copy');
  assert.deepEqual((await sources(s)).names, [['master.Regular', 'Regular'], ['master.Bold', 'Bold']]);
});

test('a font that came with no designspace gets the style names: a Glyphs file, UFOs alone, a compiled font', async () => {
  const s = setup();
  const glyphs = '{ .formatVersion = 3; familyName = T; unitsPerEm = 1000; axes = ({ name = Weight; tag = wght; }); fontMaster = ({ id = m1; name = Light; axesValues = (0); }, { id = m2; name = Bold; axesValues = (100); }); glyphs = ({ glyphname = A; unicode = 65; layers = ({ layerId = m1; width = 1; }, { layerId = m2; width = 500; }); }); }';
  await s.files.openGlyphs({ bytes: new TextEncoder().encode(glyphs), name: 'T.glyphs', discard: true });
  assert.deepEqual((await sources(s)).names, [['Light', 'Light'], ['Bold', 'Bold']]);
  assert.deepEqual(s.session.font.masters.map((/** @type {any} */ m) => m.id), ['m1', 'm2']);
  const ufos = await opened(fixture('external').filter(([p]) => !p.endsWith('.designspace')));
  assert.deepEqual((await sources(ufos)).names.map(([n, style]) => n === style), [true, true]);
  await s.run('export otf --only Bold');
  const otf = setup();
  await otf.files.openFont({ bytes: s.downloads.at(-1).bytes, name: 'T-Bold.otf', discard: true });
  assert.equal(otf.session.font.masters[0].ufo.sourceName, 'Bold');
  await otf.run('save');
  assert.deepEqual((await sources(otf)).names, [['Bold', 'Bold']]);
});
