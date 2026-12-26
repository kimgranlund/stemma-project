// stemma triage FONT (bin/triage.mjs, docs/design/triage.md step 4): every file that keeps a font from opening is named in
// one run, putting exactly those back opens the font, what an open only reports is told apart, and nothing on disk changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { registry } from '../src/kernel/index.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createMemoryFS } from '../src/store/fs.js';
import { saveProject, loadProject } from '../src/store/project.js';
import { zipTree } from '../src/store/zip.js';
import { openHost } from '../bin/host.mjs';
import { triage, triageText } from '../bin/triage.mjs';
import { tempDir } from './support/tempDirs.js';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const FIXTURES = new URL('fixtures/', import.meta.url).pathname;
const DS = 'sources/StemmaTest.designspace', UFO = (/** @type {string} */ m) => `sources/StemmaTest-${m}.ufo`;
/** Three masters: the sample's two and one between them. */
const threeMasters = () => registry.apply(createSampleFont(), { op: 'addMaster', args: { name: 'Middle', location: { wght: 550 } } }).font;
const MASTERS = threeMasters().masters.map((/** @type {any} */ m) => m.name), [LIGHT, SECOND] = MASTERS;
const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', input: '' });

/** The sample font as a folder on disk. @param {string} dir */
async function project(dir) {
  const fs = createMemoryFS();
  await saveProject(fs, threeMasters());
  const at = join(dir, 'Test.stemma');
  for (const [p, d] of fs.files) if (!p.includes('/cache/')) { const to = join(at, p.replace(/^[^/]+\//, '')); await mkdir(dirname(to), { recursive: true }); await writeFile(to, d); }
  return at;
}

/** Everything about a folder that a reader could change, but for the time it was last read. @param {string} dir @returns {Promise<string[]>} */
async function stateOf(dir) {
  const s = await lstat(dir, { bigint: true }), own = [dir, s.mode, s.size, s.ino, s.mtimeNs, s.ctimeNs, s.birthtimeNs].join(' ');
  if (s.isSymbolicLink()) return [`${own} ${await readlink(dir)}`];
  if (s.isFile()) return [`${own} ${s.size < 1e8 ? await readFile(dir).then((d) => createHash('sha256').update(d).digest('hex'), (e) => e.code) : ''}`];
  const names = await readdir(dir).catch(() => []);
  return [own, ...(await Promise.all(names.sort().map((n) => stateOf(join(dir, n))))).flat()];
}

/** triage, with everything in the folder that holds the font as it was, and nothing beside it. @param {string} at */
async function look(at) {
  const before = await stateOf(dirname(at)), found = await triage(at);
  assert.deepEqual(await stateOf(dirname(at)), before, 'nothing on disk changed');
  return found;
}

/** @param {string} font @param {string} tmp @returns {Promise<string | null>} why the binary's own open refuses it */
async function refusal(font, tmp) {
  const isProject = font.endsWith('.stemma');
  try { await openHost({ folder: isProject ? font : join(tmp, 'Opened.stemma'), from: isProject ? null : font, caller: 'ci' }); return null; } catch (err) { return /** @type {Error} */ (err).message; } finally { await rm(join(tmp, 'Opened.stemma'), { recursive: true, force: true }); }
}

/** @typedef {{ at: string, write: (p: string, text: string | Uint8Array) => Promise<void>, edit: (p: string, fn: (text: string) => string) => Promise<void>, gone: (p: string) => Promise<void>, path: (p: string) => string }} Hands */
/** @param {string} at @returns {Hands} */
const hands = (at) => ({
  at, path: (p) => join(at, p),
  write: (p, text) => writeFile(join(at, p), text),
  edit: async (p, fn) => writeFile(join(at, p), fn(await readFile(join(at, p), 'utf8'))),
  gone: (p) => rm(join(at, p), { recursive: true }),
});
const half = (/** @type {string} */ t) => t.slice(0, Math.floor(t.length / 2));
const utf16 = (/** @type {string} */ t) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, 'utf16le')]);

/**
 * Faults that stop an open: how each is made, the files the first run names (all that are at fault), and those a later run names.
 * @type {[string, (h: Hands) => Promise<any>, string[], string[]?][]}
 */
const STOPS = [
  ['a kerning.plist cut short', (h) => h.write(`${UFO(LIGHT)}/kerning.plist`, '<plist><dict>'), [`${UFO(LIGHT)}/kerning.plist`]],
  ['a cut .glif', (h) => h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, half), [`${UFO(LIGHT)}/glyphs/n.glif`]],
  ['a .glif with another glyph\'s after its own, as an older Stemma saved in Safari (#1093)', async (h) => { const o = await readFile(h.path(`${UFO(LIGHT)}/glyphs/o.glif`), 'utf8'); await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, (t) => `${t}${o}`); }, [`${UFO(LIGHT)}/glyphs/n.glif`]],
  ['an empty lib.plist', (h) => h.write(`${UFO(LIGHT)}/lib.plist`, ''), [`${UFO(LIGHT)}/lib.plist`]],
  ['a contents.plist cut short, and a bad .glif it lists', async (h) => { await h.edit(`${UFO(LIGHT)}/glyphs/contents.plist`, half); await h.edit(`${UFO(LIGHT)}/glyphs/o.glif`, half); }, [`${UFO(LIGHT)}/glyphs/contents.plist`, `${UFO(LIGHT)}/glyphs/o.glif`]],
  ['a layercontents.plist that names no drawing', async (h) => { await h.write(`${UFO(LIGHT)}/layercontents.plist`, '<plist><array><array><string>a</string><string>glyphs.a</string></array></array></plist>'); await h.gone(`${UFO(LIGHT)}/glyphs/contents.plist`); }, [`${UFO(LIGHT)}/layercontents.plist`]],
  ['a list of layers cut short in the UFO of a source that names one, with a bad .glif', async (h) => { await h.edit(DS, (t) => t.replace(`filename="${UFO(LIGHT).slice('sources/'.length)}"`, '$& layer="fore"')); await h.write(`${UFO(LIGHT)}/layercontents.plist`, '<plist><array>'); await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, half); }, [`${UFO(LIGHT)}/layercontents.plist`, `${UFO(LIGHT)}/glyphs/n.glif`]],
  ['a bad .glif in a layer with a smart one\'s name that a source names, and another beside it', async (h) => { // it is read to tell which of the two the layer is (#988)
    const own = `${UFO(LIGHT)}/glyphs.com.stemma.smart.1`, name = 'com.stemma.smart.1';
    await h.edit(DS, (t) => t.replace('</sources>', `<source filename="${UFO(LIGHT).slice('sources/'.length)}" layer="${name}"><location><dimension name="Weight" xvalue="500"/></location></source></sources>`));
    await h.write(`${UFO(LIGHT)}/layercontents.plist`, `<plist><array><array><string>public.default</string><string>glyphs</string></array><array><string>${name}</string><string>glyphs.${name}</string></array></array></plist>`);
    await mkdir(h.path(own)); await h.write(`${own}/contents.plist`, '<plist><dict><key>n</key><string>n.glif</string></dict></plist>'); await h.write(`${own}/n.glif`, '<glyph name="n"'); await h.edit(`${UFO(LIGHT)}/glyphs/o.glif`, half);
  }, [`${UFO(LIGHT)}/glyphs.com.stemma.smart.1/n.glif`, `${UFO(LIGHT)}/glyphs/o.glif`]],
  ['a list of layers cut short in the UFO of a source that names one with no name, with a bad .glif', async (h) => { await h.edit(DS, (t) => t.replace('</sources>', `<source filename="${UFO(LIGHT).slice('sources/'.length)}" layer=""><location><dimension name="Weight" xvalue="500"/></location></source></sources>`)); await h.edit(`${UFO(LIGHT)}/layercontents.plist`, half); await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, half); }, [`${UFO(LIGHT)}/layercontents.plist`, `${UFO(LIGHT)}/glyphs/n.glif`]],
  ['a bad contents.plist in a layer with a smart layer\'s name that a source names, with a bad .glif', async (h) => { const d = `${UFO(LIGHT)}/glyphs.com.stemma.smart.1`; await h.edit(DS, (t) => t.replace('</sources>', `<source filename="${UFO(LIGHT).slice('sources/'.length)}" layer="com.stemma.smart.1"><location><dimension name="Weight" xvalue="500"/></location></source></sources>`)); await h.edit(`${UFO(LIGHT)}/layercontents.plist`, (t) => t.replace('</array>\n</plist>', '<array><string>com.stemma.smart.1</string><string>glyphs.com.stemma.smart.1</string></array></array>\n</plist>')); await mkdir(h.path(d)); await h.write(`${d}/contents.plist`, '<plist><dict>'); await h.edit(`${UFO(LIGHT)}/glyphs/o.glif`, half); }, [`${UFO(LIGHT)}/glyphs.com.stemma.smart.1/contents.plist`, `${UFO(LIGHT)}/glyphs/o.glif`]],
  ['a fontinfo.plist in UTF-16', async (h) => h.write(`${UFO(LIGHT)}/fontinfo.plist`, utf16(await readFile(h.path(`${UFO(LIGHT)}/fontinfo.plist`), 'utf8'))), [`${UFO(LIGHT)}/fontinfo.plist`]],
  ['a file of zeros', (h) => h.write(`${UFO(LIGHT)}/glyphs/v.glif`, new Uint8Array(400)), [`${UFO(LIGHT)}/glyphs/v.glif`]],
  ['a .glif nested too deep to read', (h) => h.write(`${UFO(LIGHT)}/glyphs/n.glif`, `<glyph name="n"><lib>${'<array>'.repeat(60000)}${'</array>'.repeat(60000)}</lib></glyph>`), [`${UFO(LIGHT)}/glyphs/n.glif`]],
  ['a missing metainfo.plist', (h) => h.gone(`${UFO(LIGHT)}/metainfo.plist`), [`${UFO(LIGHT)}/metainfo.plist`]],
  ['a link to nothing for metainfo.plist', async (h) => { await h.gone(`${UFO(LIGHT)}/metainfo.plist`); await symlink('nowhere', h.path(`${UFO(LIGHT)}/metainfo.plist`)); }, [`${UFO(LIGHT)}/metainfo.plist`]],
  ['a folder for metainfo.plist', async (h) => { await h.gone(`${UFO(LIGHT)}/metainfo.plist`); await mkdir(h.path(`${UFO(LIGHT)}/metainfo.plist`)); await h.write(`${UFO(LIGHT)}/metainfo.plist/x`, 'x'); }, [`${UFO(LIGHT)}/metainfo.plist`]],
  ['a whole UFO missing', (h) => h.gone(UFO(LIGHT)), [UFO(LIGHT)]],
  ['a .glif that may not be read', (h) => chmod(h.path(`${UFO(LIGHT)}/glyphs/n.glif`), 0), [`${UFO(LIGHT)}/glyphs/n.glif`]],
  ['a UFO that may not be read, and a bad file beside it', async (h) => { await chmod(h.path(UFO(LIGHT)), 0); await h.write(`${UFO(SECOND)}/lib.plist`, 'x'); }, [UFO(LIGHT), `${UFO(SECOND)}/lib.plist`]],
  ['a file too large to read', async (h) => { await h.write('big.bin', ''); await truncate(h.path('big.bin'), 3 * 2 ** 30); }, ['big.bin']],
  ['faults in every master at once', async (h) => { for (const m of MASTERS) await h.edit(`${UFO(m)}/glyphs/n.glif`, half); }, MASTERS.map((/** @type {string} */ m) => `${UFO(m)}/glyphs/n.glif`)],
  ['stemma.json cut short, with a bad setting and .glif', async (h) => { await h.edit('stemma.json', half); await h.write('settings/agent.json', '{"a": 1,}'); await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, half); }, ['stemma.json', 'settings/agent.json', `${UFO(LIGHT)}/glyphs/n.glif`]],
  ['stemma.json missing, with a bad .glif', async (h) => { await h.gone('stemma.json'); await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, half); }, ['stemma.json', `${UFO(LIGHT)}/glyphs/n.glif`]],
  ['stemma.json that is null', (h) => h.write('stemma.json', 'null'), ['stemma.json']],
  ['a designspace cut short, with a bad .glif', async (h) => { await h.edit(DS, half); await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, half); }, [DS, `${UFO(LIGHT)}/glyphs/n.glif`]],
  ['the designspace missing', (h) => h.gone(DS), [DS]],
  ['a designspace with no sources', (h) => h.edit(DS, (t) => t.replace(/<sources>[\s\S]*<\/sources>/, '')), [DS]],
  ['stemma.json, the designspace and a .glif', async (h) => { await h.write('stemma.json', ''); await h.write(DS, 'x'); await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, half); }, ['stemma.json', DS, `${UFO(LIGHT)}/glyphs/n.glif`]],
  ['all the sources gone', (h) => h.gone('sources'), [DS], MASTERS.map(UFO)],
];

test('the font these faults are made in has three masters', () => assert.equal(MASTERS.length, 3));

for (const [what, broken, named, later = []] of STOPS) {
  test(`${what}: every file is named in one run, and putting those back opens the font`, async (t) => {
    if (process.getuid?.() === 0 && /may not be read/.test(what)) return t.skip('root reads every file');
    const tmp = await tempDir('stemma-triage-'), good = await project(join(tmp, 'good')), at = join(tmp, 'Test.stemma');
    await cp(good, at, { recursive: true });
    await broken(hands(at));
    const refused = await refusal(at, tmp), before = await stateOf(at), first = await triage(at), after = await stateOf(at);
    for (const p of named) await chmod(join(at, p), 0o755).catch(() => {}); // or the folder could not be removed
    assert.ok(refused, 'the open refuses it');
    assert.deepEqual(after, before, 'nothing on disk changed');
    assert.equal(first.opens, false);
    assert.deepEqual(first.stops.map((s) => s.file).sort(), [...named].sort());
    for (const s of first.stops) assert.ok(s.problem && s.fix && !/undefined|\[object/.test(s.problem + s.fix), JSON.stringify(s));

    let seen = first;
    for (let round = 0; !seen.opens && round < 3; round++) {
      if (round) assert.deepEqual(seen.stops.map((s) => s.file).sort(), [...later].sort(), 'what a later run names could not be seen before');
      for (const { file } of seen.stops) {
        const to = join(at, String(file));
        await rm(to, { recursive: true, force: true });
        await cp(join(good, String(file)), to, { recursive: true }).catch((err) => { if (err.code !== 'ENOENT') throw err; }); // big.bin is taken out
      }
      seen = await triage(at);
    }
    assert.equal(seen.opens, true, JSON.stringify(seen.stops));
    assert.equal(await refusal(at, tmp), null);
    const mended = new Set(seen.problems.map((p) => JSON.stringify(p)));
    assert.deepEqual(first.problems.filter((p) => !mended.has(JSON.stringify(p))), [], 'no problem was told that comes only of what could not be read');
  });
}

test('a font that opens says so, with what the open reports and what it passes over, and exit 0', async () => {
  const tmp = await tempDir('stemma-triage-'), at = await project(tmp), h = hands(at);
  await h.edit(`${UFO(LIGHT)}/glyphs/n.glif`, (t) => t.replace(/x="[^"]*"/, 'x="1OO"'));
  await h.gone(`${UFO(LIGHT)}/glyphs/o.glif`);
  await symlink('v.glif', h.path(`${UFO(LIGHT)}/glyphs/o.glif`));
  await h.write('settings/agent.json', Buffer.from('{"name":"M\xfcller"}', 'latin1'));
  const before = await stateOf(at), r = run('triage', at), found = JSON.parse(run('triage', at, '--json', '--ci').stdout);
  assert.deepEqual(await stateOf(at), before);
  assert.deepEqual([r.status, r.stderr, r.stdout.split('\n')[0]], [0, '', `${at} opens.`]);
  assert.match(r.stdout, /Opening it reports \d problems:\n(.*\n)*  n in Light had a number that cannot be read/);
  assert.match(r.stdout, /2 things an open does not say:\n  sources\S*o\.glif is a link, and Stemma does not follow links, so it is not read\n  settings\/agent\.json is not all UTF-8/);
  assert.deepEqual([found.opens, found.stops], [true, []]);
  // The lines are those of the open itself.
  assert.deepEqual(found.problems.map((/** @type {any} */ p) => p.problem), (await openHost({ folder: at, caller: 'ci' })).opened.problems.map((/** @type {any} */ p) => p.problem));
  assert.ok(found.problems.some((/** @type {any} */ p) => p.file === `${UFO(LIGHT)}/glyphs/o.glif`), 'a file is named from the folder');
});

test('a font that does not open: exit 1, the places in the files, and names made safe for a terminal but exact in JSON', async () => {
  const tmp = await tempDir('stemma-triage-'), at = await project(tmp), h = hands(at), odd = `${UFO(LIGHT)}/glyphs/\u001b[2J\nn.glif`;
  await h.write(`${UFO(LIGHT)}/kerning.plist`, '<plist>\n<dict>\n  <key>n</key>\n  <dict>');
  await h.edit(`${UFO(LIGHT)}/glyphs/contents.plist`, (t) => t.replace('n.glif', '\u001b[2J\nn.glif'));
  await h.write(odd, '<glyph>');
  for (const g of ['n', 'o']) await h.gone(`${UFO(LIGHT)}/glyphs/${g}.glif`);
  const r = run('triage', at), json = run('triage', at, '--json');
  assert.deepEqual([r.status, json.status, r.stderr], [1, 1, '']);
  assert.ok(r.stdout.startsWith(`${at} does not open. 2 files to mend:\n`), r.stdout);
  assert.match(r.stdout, /\n  sources\/StemmaTest-Light\.ufo\/kerning\.plist, line 4, column 3: XML: <dict> is never closed\n/);
  assert.doesNotMatch(r.stdout, /\u001b/);
  assert.match(r.stdout, /\n {2}sources\S* \[2J n\.glif, line 1, column 1: /, 'a line break in a name starts no line');
  assert.ok(r.stdout.indexOf('without stopping') > r.stdout.indexOf('is never closed'), 'what only reports comes apart, after what stops');
  const found = JSON.parse(json.stdout);
  assert.deepEqual(found.stops.map((/** @type {any} */ s) => [s.file, s.line, s.column]), [[odd, 1, 1], [`${UFO(LIGHT)}/kerning.plist`, 4, 3]]);
  assert.deepEqual(found.problems.map((/** @type {any} */ p) => p.file), [`${UFO(LIGHT)}/glyphs/o.glif`]);
  assert.equal(run(at, '-e', 'help').status, 2, 'open still refuses it');
});

test('a UFO, a designspace with its UFOs and a .glyphspackage: every bad file, by its path from the folder given', async () => {
  const tmp = await tempDir('stemma-triage-');
  const external = join(tmp, 'external'), ufo = join(external, 'Ext-Bold.ufo'), pkg = join(tmp, 'Playfair-dollar.glyphspackage');
  await cp(join(FIXTURES, 'external'), external, { recursive: true });
  await cp(join(FIXTURES, 'glyphs/Playfair-dollar.glyphspackage'), pkg, { recursive: true });
  for (const at of [external, ufo, pkg]) assert.equal((await look(at)).opens, true, at);
  await writeFile(join(external, 'Ext-Regular.ufo/lib.plist'), 'x');
  await writeFile(join(ufo, 'lib.plist'), '<plist><dict><string>x</string></dict></plist>');
  const glyphs = (await readdir(join(pkg, 'glyphs'))).sort();
  await writeFile(join(pkg, 'glyphs', glyphs[0]), '{');
  await hands(pkg).edit(`glyphs/${glyphs[1]}`, (t) => t.replace(/,l\)/, ',z)'));
  await writeFile(join(pkg, 'order.plist'), '(');
  const files = async (/** @type {string} */ at) => (await look(at)).stops.map((s) => s.file).sort();
  assert.deepEqual(await files(external), ['external/Ext-Bold.ufo/lib.plist', 'external/Ext-Regular.ufo/lib.plist']);
  assert.deepEqual(await files(ufo), ['Ext-Bold.ufo/lib.plist']);
  assert.deepEqual(await files(pkg), ['glyphs/' + glyphs[0], 'glyphs/' + glyphs[1], 'order.plist'].map((p) => `Playfair-dollar.glyphspackage/${p}`).sort());
  for (const at of [external, ufo, pkg]) assert.ok(await refusal(at, tmp), at);
});

test('a UFO outside the folder of its designspace, or spelled another way, is not called missing', async () => {
  const tmp = await tempDir('stemma-triage-'), at = join(tmp, 'D');
  await cp(join(FIXTURES, 'external'), join(at, 'ds'), { recursive: true });
  await mkdir(join(at, 'ufos'));
  const names = ['Ext-Bold.ufo', 'Ext-Regular.ufo'], ds = join(at, 'ds/Ext.designspace'), own = await readFile(ds, 'utf8');
  for (const n of names) await rename(join(at, 'ds', n), join(at, 'ufos', n));
  await writeFile(ds, own.replaceAll('filename="', 'filename="../ufos/'));
  for (const [given, prefix, said] of /** @type {[string, string, RegExp][]} */ ([[at, 'D/', /is there, but outside the folder/], [join(at, 'ds'), '', /^is outside the folder .* It was not looked for$/]])) { // the UFOs in the folder given, and beside it
    const { stops } = await look(given);
    assert.deepEqual(stops.map((s) => s.file).sort(), names.map((n) => `${prefix}ufos/${n}`), given);
    for (const s of stops) { assert.match(s.problem, said); assert.match(s.fix, /^Move the UFO into the folder that holds the designspace/); }
  }
  await rm(join(at, 'ufos', names[0]), { recursive: true });
  assert.deepEqual((await triage(at)).stops.map((s) => /missing/.test(s.problem)).sort(), [false, true]);
  // What it says to do opens the font.
  await cp(join(FIXTURES, 'external'), join(at, 'ds'), { recursive: true });
  assert.equal((await triage(join(at, 'ds'))).opens, true);
  await writeFile(ds, own.replace('Ext-Bold.ufo', 'ext-bold.ufo'));
  const [stop] = (await triage(join(at, 'ds'))).stops;
  assert.match(stop.problem, /written another way: ds\/Ext-Bold\.ufo$/); // also on a disk that tells the cases apart
});

test('in a project: UFOs outside the folder of the designspace, whatever stemma.json says of it', async () => {
  const tmp = await tempDir('stemma-triage-'), at = await project(tmp), manifest = await readFile(join(at, 'stemma.json'), 'utf8');
  await mkdir(join(at, 'ufos'));
  for (const m of MASTERS) await rename(join(at, UFO(m)), join(at, 'ufos', `StemmaTest-${m}.ufo`));
  await hands(at).edit(DS, (t) => t.replaceAll('filename="', 'filename="../ufos/'));
  for (const text of [manifest, half(manifest), JSON.stringify({ ...JSON.parse(manifest), sources: {} }), JSON.stringify({ ...JSON.parse(manifest), sources: { designspace: '' } })]) {
    await writeFile(join(at, 'stemma.json'), text);
    const ufos = (await look(at)).stops.filter((s) => s.file?.endsWith('.ufo'));
    assert.deepEqual(ufos.map((s) => [s.file, /is there, but outside/.test(s.problem)]).sort(), MASTERS.map((/** @type {string} */ m) => [`ufos/StemmaTest-${m}.ufo`, true]).sort(), text);
  }
  // The designspace that a sound stemma.json names counts, and not another nearer the top.
  await writeFile(join(at, 'stemma.json'), manifest); await writeFile(join(at, 'A.designspace'), await readFile(join(at, DS)));
  assert.deepEqual((await look(at)).stops.map((s) => /is there, but outside/.test(s.problem)), [true, true, true]);
  await rm(join(at, 'A.designspace'));
  await writeFile(join(at, 'stemma.json'), half(manifest));
  assert.ok(!(await look(at)).notes.some((n) => /more than one designspace/.test(n)));
  await writeFile(join(at, 'sources/Other.designspace'), await readFile(join(at, DS)));
  assert.ok((await look(at)).notes.some((n) => /more than one designspace: sources\/\S+ was read/.test(n)));
  // A designspace at the top of the project that names a UFO beside the project: nothing outside is looked at.
  await writeFile(join(at, 'stemma.json'), manifest.replace(DS, 'Top.designspace'));
  await writeFile(join(at, 'Top.designspace'), (await readFile(join(at, DS), 'utf8')).replaceAll('../ufos/', '../'));
  assert.deepEqual([...new Set((await look(at)).stops.map((s) => s.problem.replace(/.*(It was not looked for)$/, '$1')))], ['It was not looked for']);
});

test('a UFO is there when its metainfo.plist is, whatever its folder is called; an empty folder or a file is none', async () => {
  const tmp = await tempDir('stemma-triage-'), at = join(tmp, 'D'), ds = join(at, 'ds/Ext.designspace'), own = await readFile(join(FIXTURES, 'external/Ext.designspace'), 'utf8');
  await cp(join(FIXTURES, 'external'), join(at, 'ds'), { recursive: true });
  const bold = join(at, 'ds/Ext-Bold.ufo'), listed = (/** @type {string} */ name) => writeFile(ds, own.replace('Ext-Bold.ufo', name));
  const said = async () => (await look(at)).stops.map((s) => s.problem);
  for (const name of ['Ext-Bold.UFO', 'Ext-Bold']) { // outside the folder, with another ending, and with none
    await rename(bold, join(at, name)); await listed(`../${name}`);
    assert.match((await said()).join(), /^is there, but outside/, name);
    await rename(join(at, name), bold);
  }
  await listed('Ext-Bo\u0308ld.ufo'); await rename(bold, join(at, 'ds/Ext-B\u00f6ld.ufo'));
  const [alike] = (await look(at)).stops;
  assert.match(alike.problem, /looks the same/); assert.match(alike.fix, /^Copy its name/);
  await rm(join(at, 'ds/Ext-B\u00f6ld.ufo'), { recursive: true });
  for (const name of ['Ext-Bold.ufo', 'EXT-bold.ufo']) { // the name given, and another spelling of it
    await listed('Ext-Bold.ufo');
    await mkdir(join(at, 'ds', name));
    assert.match((await said()).join(), /^The UFO \S+ is missing/, `${name}, an empty folder`);
    await rm(join(at, 'ds', name), { recursive: true });
    await writeFile(join(at, 'ds', name), 'x');
    assert.match((await said()).join(), /^The UFO \S+ is missing/, `${name}, a file`);
    await rm(join(at, 'ds', name));
  }
});

test('a link on the way to a UFO, or a folder called cache, is what is named, not the spelling', async () => {
  const tmp = await tempDir('stemma-triage-'), at = join(tmp, 'D'), ds = join(at, 'Ext.designspace'), own = await readFile(join(FIXTURES, 'external/Ext.designspace'), 'utf8');
  const fresh = async () => { await rm(at, { recursive: true, force: true }); await cp(join(FIXTURES, 'external'), at, { recursive: true }); };
  const moved = async (/** @type {string} */ folder) => { await mkdir(join(at, folder)); for (const n of ['Ext-Bold.ufo', 'Ext-Regular.ufo']) await rename(join(at, n), join(at, folder, n)); await writeFile(ds, own.replaceAll('filename="', 'filename="masters/')); };
  const said = async () => (await look(at)).stops.map((s) => [s.file, s.problem, s.fix.split(',')[0]]);
  await fresh(); await moved('real'); await symlink('real', join(at, 'masters'));
  assert.deepEqual(await said(), [['D/masters', 'is a link, and Stemma does not follow links', 'Put the folder itself there']], 'once, for both UFOs');
  await fresh(); await rename(join(at, 'Ext-Bold.ufo'), join(at, 'real')); await symlink('real', join(at, 'Ext-Bold.ufo'));
  assert.deepEqual(await said(), [['D/Ext-Bold.ufo', 'is a link, and Stemma does not follow links', 'Put the folder itself there']]);
  await fresh(); await rm(join(at, 'Ext-Bold.ufo'), { recursive: true }); await mkdir(join(at, 'Ext-Bold.ufo')); await symlink('../Ext-Regular.ufo/metainfo.plist', join(at, 'Ext-Bold.ufo/metainfo.plist'));
  assert.deepEqual(await said(), [['D/Ext-Bold.ufo/metainfo.plist', 'is a link, and Stemma does not follow links', 'Put a file of that name there']]);
  await fresh(); await moved('cache'); await writeFile(ds, own.replaceAll('filename="', 'filename="cache/'));
  assert.deepEqual((await said()).map(([, problem, fix]) => [problem, fix]), Array(2).fill(['is there, but in a folder called cache, which Stemma does not read', 'Move the UFO into a folder with another name']));
  // Another spelling of a link on the way: the link is named, and nothing behind it is looked at.
  await rename(join(at, 'cache'), join(tmp, 'elsewhere')); await symlink(join(tmp, 'elsewhere'), join(at, 'Masters')); await writeFile(ds, own.replaceAll('filename="', 'filename="masters/'));
  assert.deepEqual(await said(), [['D/Masters', 'is a link, and Stemma does not follow links', 'Put the folder itself there']]);
  await rm(join(at, 'Masters')); await rename(join(tmp, 'elsewhere'), join(at, 'cache')); await writeFile(ds, own.replaceAll('filename="', 'filename="cache/'));
  await rm(join(at, 'cache/Ext-Bold.ufo'), { recursive: true });
  assert.deepEqual((await said()).map(([, problem]) => /missing/.test(problem)).sort(), [false, true]);
});

test('a UFO by itself opens whatever its name, and a damaged glyph of a Glyphs file is named', async () => {
  const tmp = await tempDir('stemma-triage-'), at = join(tmp, 'Say "hi" & <b>.ufo');
  await cp(join(FIXTURES, 'external/Ext-Regular.ufo'), at, { recursive: true });
  assert.equal((await triage(at)).opens, true);
  await writeFile(join(at, 'kerning.plist'), '<plist><dict>');
  assert.deepEqual((await triage(at)).stops.map((s) => s.file), ['Say "hi" & <b>.ufo/kerning.plist']);
  const one = join(tmp, 'B.glyphs'), text = await readFile(join(FIXTURES, 'glyphs/Brackets.glyphs'), 'utf8');
  await writeFile(one, text.replace(/,l\)/, ',z)'));
  assert.match((await triage(one)).stops[0].problem, /^the glyph \S+: /);
});

test('a font of one file is read up to its first fault, and the answer says so; a zip that unpacks is read whole', async () => {
  const tmp = await tempDir('stemma-triage-'), at = join(tmp, 'B.glyphs'), text = await readFile(join(FIXTURES, 'glyphs/Brackets.glyphs'), 'utf8');
  await writeFile(at, text);
  assert.equal((await look(at)).opens, true);
  await writeFile(at, half(text));
  const cut = await look(at);
  assert.deepEqual([cut.stops.length, cut.stops[0].file, cut.stops[0].line], [1, 'B.glyphs', half(text).split('\n').length]);
  assert.match(triageText(cut), /is one file, and it is read up to its first fault/);
  assert.match(/** @type {string} */ (await refusal(at, tmp)), /^B\.glyphs: /);
  await writeFile(join(tmp, 'F.otf'), 'OTTO');
  assert.deepEqual((await look(join(tmp, 'F.otf'))).stops.map((s) => s.file), ['F.otf']);

  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const files = new Map([...fs.files].filter(([p]) => !p.includes('/cache/'))), whole = await zipTree(files);
  for (const m of [LIGHT, SECOND]) files.set(`StemmaTest.stemma/${UFO(m)}/lib.plist`, new Uint8Array());
  await writeFile(join(tmp, 'Z.zip'), await zipTree(files));
  assert.deepEqual((await look(join(tmp, 'Z.zip'))).stops.map((s) => s.file), [LIGHT, SECOND].map((m) => `StemmaTest.stemma/${UFO(m)}/lib.plist`));
  for (const k of [150, whole.length - 60, whole.length - 22]) { // an entry's bytes, the directory, the end record
    await writeFile(join(tmp, 'Z.zip'), whole.map((b, i) => (i >= k && i < k + 20 ? 255 : b)));
    const r = await look(join(tmp, 'Z.zip'));
    assert.ok(!r.opens && r.stops.length === 1 && r.stops[0].problem, JSON.stringify(r));
  }
  // An offset past the end: of the directory, in the end record, and of a file, in its first entry.
  const entry = Buffer.from(whole).indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  for (const k of [whole.length - 6, entry + 42]) {
    await writeFile(join(tmp, 'Z.zip'), whole.map((b, i) => (i >= k && i < k + 4 ? 127 : b)));
    assert.match((await triage(join(tmp, 'Z.zip'))).stops[0].problem, /The zip directory is damaged/);
  }
});

test('two faults in one file: the second is named, at its place, once the first is mended', async () => {
  const tmp = await tempDir('stemma-triage-'), at = await project(tmp), p = `${UFO(LIGHT)}/kerning.plist`, h = hands(at);
  await h.write(p, '<plist>\n<dict>\n<string>n</string><dict/>\n<key>o</key><what/>\n</dict>\n</plist>');
  for (const [line, column, bad, good] of /** @type {[number, number, string, string][]} */ ([[3, 1, '<string>n</string>', '<key>n</key>'], [4, 13, '<what/>', '<dict/>']])) {
    const { opens, stops, notes } = await look(at);
    assert.deepEqual([opens, stops.map((s) => [s.file, s.line, s.column])], [false, [[p, line, column]]]);
    assert.match(notes.join(' '), /up to its first fault/);
    await h.edit(p, (t) => t.replace(bad, good));
  }
  assert.equal((await look(at)).opens, true);
});

test('a wrong name for the designspace: the way to mend it names stemma.json, and doing that opens the font', async () => {
  const tmp = await tempDir('stemma-triage-'), at = await project(tmp), h = hands(at);
  await h.edit('stemma.json', (t) => t.replace('StemmaTest.designspace', 'Test.designspace'));
  const { stops } = await look(at);
  assert.deepEqual(stops.map((s) => s.file), ['sources/Test.designspace']);
  assert.match(stops[0].fix, /stemma\.json \(sources\.designspace\)/);
  await h.edit('stemma.json', (t) => t.replace('Test.designspace', 'StemmaTest.designspace'));
  assert.equal((await look(at)).opens, true);
});

test('what is no font, or a flag that does not go with triage, is a usage error', async () => {
  const tmp = await tempDir('stemma-triage-'), at = await project(tmp);
  await writeFile(join(tmp, 'a.txt'), 'x');
  await mkdir(join(tmp, 'empty'));
  await writeFile(join(tmp, 'notes.zip'), await zipTree(new Map([['a.txt', new Uint8Array([120])]])));
  for (const [args, said] of /** @type {[string[], RegExp][]} */ ([
    [[], /Usage:/], [[at, at], /Usage:/], [[join(tmp, 'none.ufo')], /no such file or folder/], [[join(tmp, 'a.txt')], /give a UFO or a folder/], [[join(tmp, 'empty')], /holds no font/], [[join(tmp, 'notes.zip')], /holds no font/],
    [[join(at, DS)], /give the folder it is in/], [[at, '-e', 'help'], /--eval goes with command lines/], [[at, '--out', tmp], /--out/], [[at, '--save'], /--save writes the folder/], [[at, '--from', at], /--from writes/],
  ])) {
    const r = run('triage', ...args);
    assert.deepEqual([r.status, r.stdout], [2, ''], args.join(' '));
    assert.match(r.stderr, said);
  }
});

test('an open that stops at a file names it (#966)', async () => {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  const root = 'StemmaTest.stemma';
  for (const [p, text] of [[`${UFO(LIGHT)}/kerning.plist`, '<plist><dict>'], [`${UFO(LIGHT)}/lib.plist`, ''], [DS, '<designspace>'], [DS, '<designspace/>'], ['stemma.json', '{'], ['stemma.json', '{}'], ['settings/font.json', '{']]) {
    const broken = createMemoryFS([...fs.files]);
    broken.files.set(`${root}/${p}`, new TextEncoder().encode(text));
    await assert.rejects(loadProject(broken), (/** @type {any} */ err) => err.message.startsWith(`${root}/${p}`) && err.file === `${root}/${p}`, `${p} ${text}`);
  }
});
