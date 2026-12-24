// A save killed while it writes a file in place, in a folder that takes no new file or no new name (#943,
// docs/design/stemma-project-folder.md, decision of 23 December 2026). The folders refuse for real, by their
// permissions, and the process that saves is killed (test/fixtures/killAt.mjs). Judged by the files on disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, open, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { saveProject } from '../src/store/project.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { unzipTree } from '../src/store/zip.js';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { tempDir } from './support/tempDirs.js';
import { withStops } from './fixtures/folderStops.js';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const KILL = new URL('./fixtures/killAt.mjs', import.meta.url).href;
const GLYPHS = 'sources/StemmaTest-Light.ufo/glyphs', ASIDE = 'cache/in-place';
const N = `${GLYPHS}/n.glif`, O = `${GLYPHS}/o.glif`;
const EDIT = 'edit [{"op":"setWidth","args":{"width":641},"glyph":"n"},{"op":"setWidth","args":{"width":1042},"glyph":"o"}] -- Wider';
const asRoot = process.getuid?.() === 0 && 'root may write everywhere';

/** The sample font as a .stemma folder, as the binary makes one: without cache/. */
async function project() {
  const folder = join(await realpath(await tempDir('stemma-in-place-')), 'StemmaTest.stemma');
  await saveProject(createNodeFS(join(folder, '..')), createSampleFont());
  await rm(join(folder, 'cache'), { recursive: true });
  return folder;
}
/** Run fn while the folders refuse new files and names, though the files in them may be written. @param {string[]} dirs @param {() => Promise<any>} fn */
async function refusing(dirs, fn) {
  for (const d of dirs) await chmod(d, 0o555);
  try { return await fn(); } finally { for (const d of dirs) await chmod(d, 0o755); }
}
/** Edit n and o and save, killed at a step under a folder. @param {string} folder @param {number} at @param {number} part @param {string} [under] @returns {Promise<{ signal: string | null, code: number | null, stderr: string }>} */
const killed = (folder, at, part, under = folder) => new Promise((done) => {
  const run = spawn(process.execPath, ['--import', KILL, BIN, folder, '-e', EDIT, '--save'], { env: { ...process.env, KILL_IN: under, KILL_AT: String(at), KILL_PART: String(part) }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  run.stderr.on('data', (d) => { stderr += d; });
  run.on('close', (code, signal) => done({ signal, code, stderr }));
});
const at = (/** @type {string} */ folder, /** @type {string} */ p) => readFile(join(folder, p), 'utf8');
const marks = (/** @type {string} */ folder) => readdir(join(folder, ASIDE)).catch(() => /** @type {string[]} */ ([]));
/** Every file and its text, but for cache/. @param {string} folder */
async function filesIn(folder) {
  const out = new Map();
  for (const e of await readdir(folder, { recursive: true, withFileTypes: true })) { const p = join(e.parentPath, e.name).slice(folder.length + 1); if (e.isFile() && !p.startsWith('cache/')) out.set(p, await at(folder, p)); }
  return out;
}
/** Open a folder, with what it said of stopped writes. @param {string} folder @param {'ci' | 'shell'} [caller] */
async function opened(folder, caller = 'shell') {
  /** @type {string[]} */
  const said = [];
  const host = await openHost({ folder, caller, onStopped: (text) => said.push(text) });
  return { host, said };
}
/** Make the copies older than a save may take. @param {string} folder */
async function age(folder) { for (const m of await marks(folder)) await utimes(join(folder, ASIDE, m), new Date(Date.now() - 120_000), new Date(Date.now() - 120_000)); }
/** A project killed half way through n.glif. @param {number} [part] */
async function halfWritten(part = 0.5) {
  const folder = await project(), old = await at(folder, N);
  const r = await refusing([join(folder, GLYPHS)], () => killed(folder, 0, part, join(folder, N)));
  assert.equal(r.signal, 'SIGKILL', r.stderr);
  assert.ok((await at(folder, N)).length < old.length);
  return { folder, old };
}

test('a save killed at any step, in a real folder that takes no new file: the next run opens it, every file is the old one or the new one, and the next save mends the folder', { skip: asRoot }, async () => {
  // One project for all, since a new one has new ids.
  const first = await project(), whole = `${first}-whole.stemma`;
  await cp(first, whole, { recursive: true });
  const before = await filesIn(whole);
  assert.equal((await refusing([join(whole, GLYPHS)], () => killed(whole, Infinity, 1))).code, 0);
  const after = await filesIn(whole);
  assert.notEqual(after.get(N), before.get(N));
  assert.deepEqual(await marks(whole), [], 'a save that ends leaves no copy');
  const bad = [], kinds = { read: 0, mended: 0, stops: 0 };
  await Promise.all([0, 0.5, 1].map(async (part) => { for (let step = 0, more = true; more; step++) {
    const folder = `${first}-${part}-${step}.stemma`, glyphs = join(folder, GLYPHS);
    await cp(first, folder, { recursive: true });
    const r = await refusing([glyphs], () => killed(folder, step, part));
    more = r.signal === 'SIGKILL';
    if (!more) { assert.equal(r.code, 0, r.stderr); break; }
    kinds.stops++;
    try {
      const left = await filesIn(folder), cut = [N, O].filter((p) => ![before.get(p), after.get(p)].includes(left.get(p)));
      const ci = await opened(folder, 'ci');
      assert.deepEqual(await filesIn(folder), left, 'an open changes nothing');
      assert.deepEqual(ci.host.opened.problems, []);
      assert.equal(ci.said.length, cut.length);
      for (const p of cut) { kinds.read++; assert.match(ci.said[0], new RegExp(`^${p.replaceAll('.', '\\.')} was left half written by a save that stopped`)); }
      const { host } = await opened(folder);
      await refusing([glyphs], () => host.run('save'));
      const now = await filesIn(folder);
      for (const p of [N, O]) assert.ok([before.get(p), after.get(p)].includes(now.get(p)), `${p} is whole`);
      for (const p of cut) { kinds.mended++; assert.equal(now.get(p), after.get(p)); }
      if (cut.length) assert.deepEqual(await marks(folder), []);
      for (const line of (now.get('history/index.jsonl') ?? '').split('\n').filter(Boolean)) JSON.parse(line);
      await age(folder);
      const again = await opened(folder);
      assert.deepEqual([again.said, again.host.opened.problems], [[], []]);
      await again.host.run('save');
      assert.deepEqual(await marks(folder), [], 'a copy that is old goes');
    } catch (err) { bad.push(`${step} (${part}): ${/** @type {Error} */ (err).message.split('\n')[0]}`); }
  } }));
  assert.deepEqual([bad.length, bad.slice(0, 6)], [0, []]);
  assert.ok(kinds.stops > 15 && kinds.read === 4 && kinds.mended === 4, JSON.stringify(kinds));
});

test('a real folder that takes new files but no rename and no removal: the same, and the copy that cannot be removed says nothing later', { skip: process.platform !== 'darwin' && 'made with macOS access lists' }, async () => {
  const folder = await project(), glyphs = join(folder, GLYPHS);
  const acl = (/** @type {string} */ how, /** @type {string[]} */ dirs) => assert.equal(spawnSync('/bin/chmod', [how, ...(how === '-N' ? [] : ['everyone deny delete_child']), ...dirs]).status, 0);
  await mkdir(join(folder, ASIDE), { recursive: true });
  acl('+a', [glyphs, join(folder, ASIDE)]);
  try {
    // The refused rename is the first step at that path, the write in place the second.
    const r = await killed(folder, 1, 0.5, join(folder, N));
    assert.equal(r.signal, 'SIGKILL', r.stderr);
    const { host, said } = await opened(folder);
    assert.equal(said.length, 1);
    await host.run('save');
    assert.match(await at(folder, N), /<\/glyph>\s*$/);
    assert.ok((await marks(folder)).length, 'it could not be removed');
    await writeFile(join(folder, N), (await at(folder, N)).replace(/<advance width="[^"]*"/, '<advance width="555"'));
    assert.deepEqual((await opened(folder)).said, []);
  } finally { acl('-N', [glyphs, join(folder, ASIDE)]); }
});

test('the binary says what it read and what it wrote, and a half-written file mends in a folder that was moved', { skip: asRoot }, async () => {
  const { folder } = await halfWritten(), moved = `${folder.slice(0, -'.stemma'.length)}-moved.stemma`;
  await rename(folder, moved);
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [BIN, moved, ...args], { encoding: 'utf8' });
  for (const args of [['--ci', '-e', 'check n'], ['-e', 'check n']]) {
    const r = run(...args);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /stemma: .*n\.glif was left half written by a save that stopped\. It was read whole from the copy in cache\/in-place\/, and the next save writes it whole\./);
  }
  const evals = spawnSync(process.execPath, [BIN, 'proof', moved, '--against', moved, '--out', join(moved, '../proof')], { encoding: 'utf8' });
  assert.match(evals.stderr, /n\.glif was left half written/);
  // Its own change of the same file goes over the mended one.
  const r = run('-e', EDIT.replace('641', '655'), '--save');
  assert.match(r.stderr, /n\.glif was left half written by a save that stopped\. It is whole again, from the copy in cache\/in-place\//);
  assert.equal(r.status, 0, r.stderr);
  assert.match(await at(moved, N), /<advance width="655"[\s\S]*<\/glyph>\s*$/);
  assert.doesNotMatch(run('-e', 'check n').stderr, /half written/);
});

test('a file that somebody changed or deleted after the kill stays as they left it, and the open says so', { skip: asRoot }, async () => {
  for (const theirs of ['changed', 'deleted', 'put back']) {
    const { folder, old } = await halfWritten();
    const text = theirs === 'put back' ? old : old.replace(/<advance width="[^"]*"/, '<advance width="555"');
    if (theirs === 'deleted') await rm(join(folder, N)); else await writeFile(join(folder, N), text);
    const { host, said } = await opened(folder);
    if (theirs === 'put back') assert.deepEqual(said, []);
    else assert.deepEqual(said, [`A save that stopped may have left ${N} half written. It has changed since, so it was left as it is.`]);
    await host.run('save');
    if (theirs === 'deleted') assert.equal((await filesIn(folder)).has(N), false);
    else assert.equal(await at(folder, N), text);
    assert.equal((await marks(folder)).length, 1, 'a young copy may be another process\'s');
    await age(folder);
    await host.run('save');
    assert.deepEqual(await marks(folder), []);
    assert.equal(said.length, theirs === 'put back' ? 0 : 1, 'said once');
  }
});

test('a copy is put back over nothing but a part of what it holds, and one that is not whole or names a file outside is passed over', async () => {
  const folder = await project(), aside = join(folder, ASIDE), outside = join(folder, '../outside.txt');
  await mkdir(aside, { recursive: true });
  await writeFile(outside, 'out');
  const head = (/** @type {any} */ h, /** @type {string} */ rest) => `${JSON.stringify({ inPlace: 1, ...h })}\n${rest}`;
  for (const [name, text] of Object.entries({
    '00000001': head({ file: '../outside.txt', was: null, now: 7 }, 'outside'),
    '00000002': head({ file: N, was: null, now: 9999 }, 'cut short'),
    '00000003': '', '00000004': '{"inPlace":1', '00000005': 'null\n', '00000006': head({ file: 7, was: null, now: 0 }, ''),
    '00000007': head({ file: N, was: null, now: 1, inPlace: 2 }, 'x'), '00000008': head({ file: GLYPHS, was: null, now: 1 }, 'x').slice(0, -1),
  })) await writeFile(join(aside, name), text);
  const before = await filesIn(folder);
  const { host, said } = await opened(folder);
  await host.run('save');
  assert.deepEqual([said, (await marks(folder)).length, await readFile(outside, 'utf8')], [[], 8, 'out']);
  assert.equal((await filesIn(folder)).get(N), before.get(N));
  await age(folder);
  await host.run('save');
  assert.deepEqual([await marks(folder), await readFile(outside, 'utf8')], [['00000007'], 'out'], 'a later version\'s is left for that version');
});

test('a file rolled back to a shorter one well after the kill stays, and one whose mend was killed later is still mended', { skip: asRoot }, async () => {
  const ago = async (/** @type {string} */ p, /** @type {number} */ seconds) => { const t = new Date(Date.now() - seconds * 1000); await utimes(p, t, t); };
  for (const whole of [false, true]) {
    const { folder, old } = await halfWritten(), [copy] = await marks(folder);
    if (whole) await writeFile(join(folder, N), (await at(folder, `${ASIDE}/${copy}`)).slice(-old.length)); // written, and killed before the copy went
    await ago(join(folder, ASIDE, copy), 300);
    await writeFile(join(folder, N), old.slice(0, 40)); // as a log is cut to its first lines
    const { host, said } = await opened(folder).catch((err) => ({ host: null, said: [err.message] }));
    assert.equal(host, null, 'a glyph cut short cannot be read, and is not taken for the save\'s');
    assert.match(said[0], /n\.glif/);
    assert.equal(await at(folder, N), old.slice(0, 40));
  }
  // Killed five minutes ago; the save that mends it now is killed too, and the next one still knows the file.
  const { folder } = await halfWritten(), [copy] = await marks(folder);
  await ago(join(folder, ASIDE, copy), 300); await ago(join(folder, N), 300);
  assert.equal((await refusing([join(folder, GLYPHS)], () => killed(folder, 0, 0.7, join(folder, N)))).signal, 'SIGKILL');
  const { host } = await opened(folder);
  await host.run('save');
  assert.match(await at(folder, N), /<advance width="641"[\s\S]*<\/glyph>\s*$/);
});

test('a save killed while it mends the file leaves no less than it found, and one killed while the old bytes were put back gives the old file', { skip: asRoot }, async () => {
  for (const part of [0, 0.7]) {
    const { folder } = await halfWritten(), had = (await at(folder, N)).length;
    assert.equal((await refusing([join(folder, GLYPHS)], () => killed(folder, 0, part, join(folder, N)))).signal, 'SIGKILL');
    assert.ok((await at(folder, N)).length >= had);
    const { host } = await opened(folder);
    await host.run('save');
    assert.match(await at(folder, N), /<advance width="641"[\s\S]*<\/glyph>\s*$/);
  }
  const { folder, old } = await halfWritten();
  await writeFile(join(folder, N), old.slice(0, old.length / 2));
  const { host, said } = await opened(folder);
  assert.equal(said.length, 1);
  await host.run('save');
  assert.equal(await at(folder, N), old);
});

test('a second process that saves while the first still writes the file spoils nothing', { skip: asRoot }, async () => {
  const { folder } = await halfWritten(0);
  const whole = Buffer.from(await (async () => { const text = await at(folder, `${ASIDE}/${(await marks(folder))[0]}`), h = JSON.parse(text.split('\n')[0]); return text.slice(-h.now); })());
  const first = await open(join(folder, N), 'r+');
  try {
    await first.write(whole, 0, 100, 0);
    const { host } = await opened(folder);
    await host.run('save');
    assert.equal(await at(folder, N), whole.toString());
    await first.write(whole, 100, whole.length - 100, 100);
  } finally { await first.close(); }
  assert.equal(await at(folder, N), whole.toString());
});

test('a write in place that fails, and cannot be put back either, is made good by the next save of the same session', { skip: asRoot }, async () => {
  const folder = await project(), { host } = await opened(folder);
  await host.run(EDIT);
  await refusing([join(folder, GLYPHS)], async () => {
    let n = 0;
    const { error } = await withStops(folder, { refuse: (what, p) => (p.endsWith('/n.glif') && what === 'write' && n++ < 2 ? 'cut' : null) }, async () => {
      // Two writes of n fail, the save's and the one that puts it back; a part of it stays, as on a disk that goes away.
      try { return await host.run('save'); } finally { await writeFile(join(folder, N), (await at(folder, N)).slice(0, 40)); }
    });
    assert.ok(error);
    assert.equal((await marks(folder)).length, 1);
    await host.run('save');
  });
  assert.match(await at(folder, N), /<advance width="641"[\s\S]*<\/glyph>\s*$/);
  assert.match(await at(folder, O), /<advance width="1042"/);
  assert.deepEqual([await marks(folder), host.folderState().unsaved], [[], false]);
});

test('where the project takes no new file anywhere nothing is kept, and the save goes on as before', { skip: asRoot }, async () => {
  const folder = await project(), dirs = [folder, ...(await readdir(folder, { recursive: true, withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => join(e.parentPath, e.name))];
  // Nothing new to make: only n.glif is written.
  await refusing(dirs, async () => {
    const fs = createNodeFS(folder, { aside: true });
    await fs.write(N, 'whole');
    assert.equal(await at(folder, N), 'whole');
  });
  assert.equal((await readdir(folder)).includes('cache'), false);
});

test('a full disk refuses the copy, and the file is not touched', { skip: asRoot }, async () => {
  const folder = await project(), old = await at(folder, N);
  await refusing([join(folder, GLYPHS)], async () => {
    const fs = createNodeFS(folder, { aside: true });
    const { error } = await withStops(folder, { refuse: (what, p) => (p.includes(ASIDE) ? 'ENOSPC' : null) }, () => fs.write(N, 'new'));
    assert.equal(error.code, 'ENOSPC');
  });
  assert.equal(await at(folder, N), old);
});

test('a save where renames work keeps no copy, and a copy is in no zip, no list of fonts and no linked open', { skip: asRoot }, async () => {
  const plain = await project(), { host } = await opened(plain);
  await host.run(EDIT);
  const { steps, error } = await withStops(plain, {}, () => host.run('save'));
  assert.equal(error, null);
  assert.deepEqual(steps.filter((s) => s.includes('cache')), []);
  assert.equal((await readdir(plain)).includes('cache'), false);

  const { folder } = await halfWritten(), store = createProjectStore(createMemoryFS(), { locks: null });
  const bytes = [];
  for (const [p] of [...await filesIn(folder), ...(await marks(folder)).map((m) => [`${ASIDE}/${m}`])]) bytes.push(/** @type {[string, Uint8Array]} */ ([p, new Uint8Array(await readFile(join(folder, p === N ? O : p)))]));
  const r = await store.importFiles({ files: bytes, linked: true });
  assert.deepEqual([Object.keys(r.font.glyphs).length, r.report.problems.filter((/** @type {any} */ p) => /in-place/.test(JSON.stringify(p)))], [3, []]);
  const zip = await store.exportZip({ projectId: r.projectId });
  const names = [...(await unzipTree(zip.bytes ?? zip)).keys()];
  assert.ok(names.some((p) => p.endsWith('n.glif')));
  assert.deepEqual(names.filter((p) => p.includes('cache')), []);
  const disk = createNodeFS(folder);
  await store.syncLinked({ projectId: r.projectId, linkedFS: disk });
  assert.equal((await marks(folder)).length, 1, 'the app leaves it for the binary');
  assert.ok((await stat(join(folder, ASIDE))).isDirectory());
});
