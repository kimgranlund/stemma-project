// A save to a .stemma folder on disk that stops part way (#900, docs/design/stemma-project-folder.md, decision of 22
// December 2026): every file is the old one or the new one, the session keeps its changes, and the next save writes
// the rest. Judged by the files on disk.
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, readFile, readdir, stat, symlink, rename, utimes, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createSampleFont } from '../src/data/sampleFont.js';
import { saveProject } from '../src/store/project.js';
import { MODERN_VERSIONS } from '../src/doors/mcp.js';
import { createNodeFS, openHost } from '../bin/host.mjs';
import { tempDir } from './support/tempDirs.js';
import { withStops } from './fixtures/folderStops.js';

const BIN = new URL('../bin/stemma.mjs', import.meta.url).pathname;
const GLYPHS = 'sources/StemmaTest-Light.ufo/glyphs';

/** The sample font as a .stemma folder. */
async function project() {
  const dir = await tempDir('stemma-writes-');
  await saveProject(createNodeFS(dir), createSampleFont());
  return join(dir, 'StemmaTest.stemma');
}

/** Every file of a folder and its text. @param {string} folder @returns {Promise<Map<string, string>>} */
async function filesIn(folder) {
  const out = new Map();
  for (const e of await readdir(folder, { recursive: true, withFileTypes: true })) if (e.isFile()) { const p = join(e.parentPath, e.name); out.set(p.slice(folder.length + 1), await readFile(p, 'utf8')); }
  return out;
}
const width = (/** @type {string | undefined} */ glif) => Number(/<advance width="([^"]*)"/.exec(glif ?? '')?.[1]);
const set = (/** @type {any} */ host, /** @type {string} */ glyph, /** @type {number} */ w) => host.session.tools.edit([{ op: 'setWidth', args: { width: w } }], { glyph, master: 'Light', why: `Set ${glyph}` });

/** A session with a changed n and o, and v deleted. @param {'claude-code' | 'mcp'} surface */
async function edited(surface = 'claude-code') {
  const folder = await project();
  const host = await openHost({ folder, surface, caller: surface === 'mcp' ? 'mcp' : 'shell' });
  set(host, 'n', 641);
  set(host, 'o', 642);
  host.session.tools.edit([{ op: 'deleteGlyph', args: { glyph: 'v' } }], { why: 'Delete v' });
  return { folder, host };
}

test('a save stopped inside any file, before its name or at a removal, twice: no file is a part of one, and the third save writes the rest', async () => {
  const outside = {
    nothing: async () => {},
    // Files the session did not change: the designer's own, changed or put there between the tries.
    'another file': async (/** @type {string} */ folder) => { await writeFile(join(folder, 'NOTES.txt'), 'theirs'); await writeFile(join(folder, 'settings/agent.json'), `${(await readFile(join(folder, 'settings/agent.json'), 'utf8')).trimEnd()}\n\n`); },
  };
  const bad = [];
  let stops = 0;
  for (const surface of /** @type {const} */ (['claude-code', 'mcp'])) for (const [what, act] of Object.entries(outside)) {
    for (let at = 0, more = true; more; at++) {
      const { folder, host } = await edited(surface);
      const before = await filesIn(folder);
      const first = await withStops(folder, { at }, () => host.run('save'));
      more = !!first.error;
      if (!more) { assert.deepEqual(host.folderState(), { unsaved: false, stopped: false, wrote: true }); break; }
      stops++;
      try {
        const kinds = [await filesIn(folder)];
        assert.deepEqual([host.folderState().unsaved, host.folderState().stopped], [true, true]);
        await act(folder);
        // The second try stops a little further on, or at the same place.
        const second = await withStops(folder, { at: at % 3 }, () => host.run('save'));
        kinds.push(await filesIn(folder));
        if (second.error) { assert.match(second.error.message, /stopped at/); await host.run('save'); }
        const after = await filesIn(folder);
        for (const found of kinds) for (const [p, t] of found) {
          assert.doesNotMatch(p, /stemma-tmp/, 'an unfinished file');
          assert.ok([before.get(p), after.get(p)].includes(t) || p === 'NOTES.txt' || p === 'history/index.jsonl', `${p} is the old one or the new one`);
          // The history of a save that is tried again may grow in between; each line of it is whole.
          if (p === 'history/index.jsonl') for (const line of t.trimEnd().split('\n')) JSON.parse(line);
        }
        assert.deepEqual([width(after.get(`${GLYPHS}/n.glif`)), width(after.get(`${GLYPHS}/o.glif`)), after.has(`${GLYPHS}/v.glif`)], [641, 642, false]);
        assert.deepEqual(['Set n', 'Set o', 'Delete v'].map((why) => (after.get('history/index.jsonl') ?? '').split(`"why":"${why}"`).length - 1), [1, 1, 1], 'the history');
        assert.equal(after.get('NOTES.txt'), what === 'nothing' ? undefined : 'theirs');
        if (what !== 'nothing') assert.match(after.get('settings/agent.json') ?? '', /\n\n$/);
        else assert.equal(host.session.state.undoStack.length, 3, 'the folder is not read again');
        assert.equal(host.session.font.glyphs.n.layers['m-light'].width, 641);
        assert.deepEqual([host.folderState().unsaved, host.folderState().stopped], [false, false]);
        const again = await openHost({ folder });
        assert.deepEqual([again.opened.problems, again.session.font.glyphs.o.layers['m-light'].width], [[], 642]);
      } catch (err) { bad.push(`${surface}, ${what}, ${at}: ${/** @type {Error} */ (err).message.split('\n')[0]}`); }
    }
  }
  assert.ok(stops > 40, `${stops} stops`);
  assert.deepEqual([bad.length, bad.slice(0, 6)], [0, []]);
});

test('a file that somebody else changed after a save stopped is not written over, and the refusal says the edits are partly there', async () => {
  const { folder, host } = await edited();
  const { steps } = await withStops(folder, { at: 0, once: true }, () => host.run('save'));
  assert.equal(steps.length, 1);
  const stop = async () => { let seen = 0; return withStops(folder, { refuse: (what) => (what === 'rename' && ++seen > 2 ? 'ENOSPC' : null) }, () => host.run('save')); };
  assert.ok((await stop()).error);
  const o = join(folder, GLYPHS, 'o.glif');
  await writeFile(o, (await readFile(o, 'utf8')).replace(/<advance width="[^"]*"/, '<advance width="555"'));
  await assert.rejects(host.run('save'), /o\.glif changed on disk .* so nothing was written\. .*are only partly in the folder, since a save before this one stopped part way, and were dropped: .*Look at the font as it is now, and redo what is missing\./s);
  assert.equal(width(await readFile(o, 'utf8')), 555);
  assert.deepEqual([host.folderState().unsaved, host.folderState().stopped], [false, false]);
});

test('a file written keeps its permissions and its link, one that may not be written is refused, and a name may be as long as names go', async (t) => {
  const dir = await tempDir('stemma-writes-');
  const fs = createNodeFS(dir), at = (/** @type {string} */ p) => join(dir, p);
  await fs.write('a.txt', 'one');
  await chmod(at('a.txt'), 0o640);
  await fs.write('a.txt', 'two');
  assert.deepEqual([await readFile(at('a.txt'), 'utf8'), (await stat(at('a.txt'))).mode & 0o777], ['two', 0o640]);
  await fs.write('real/b.txt', 'one');
  await symlink(at('real/b.txt'), at('link.txt'));
  await fs.write('link.txt', 'two');
  assert.ok((await lstat(at('link.txt'))).isSymbolicLink());
  assert.equal(await readFile(at('real/b.txt'), 'utf8'), 'two');
  const long = `${'n'.repeat(250)}.glif`;
  await fs.write(long, 'one');
  await fs.write(long, 'two');
  assert.equal(await readFile(at(long), 'utf8'), 'two');
  assert.deepEqual((await fs.list()).filter((p) => /tmp/.test(p)), []);
  await t.test('read-only', { skip: process.getuid?.() === 0 }, async () => {
    await chmod(at('a.txt'), 0o440);
    await assert.rejects(fs.write('a.txt', 'three'), { code: 'EACCES' });
    assert.equal(await readFile(at('a.txt'), 'utf8'), 'two');
  });
});

test('where a folder takes no new file or no rename, a file is written in place, and is put back when that stops', async () => {
  const dir = await tempDir('stemma-writes-'), file = join(dir, 'a.txt'), fs = createNodeFS(dir);
  await fs.write('a.txt', 'one one one');
  for (const [what, code] of [['rename', 'EPERM'], ['rename', 'EXDEV'], ['write', 'EACCES'], ['write', 'ENAMETOOLONG']]) {
    const refuse = (/** @type {string} */ w, /** @type {string} */ p) => (w === what && (what === 'rename' || !p.endsWith('/a.txt')) ? code : null);
    assert.equal((await withStops(dir, { refuse }, () => fs.write('a.txt', `${what} ${code}`))).error, null);
    assert.equal(await readFile(file, 'utf8'), `${what} ${code}`);
    const { error } = await withStops(dir, { refuse, at: what === 'rename' ? 1 : 0, once: true }, () => fs.write('a.txt', 'not this one'));
    assert.match(error.message, /stopped at write/);
    assert.equal(await readFile(file, 'utf8'), `${what} ${code}`);
    assert.deepEqual(await readdir(dir), ['a.txt']);
  }
  const noRename = (/** @type {string} */ w) => (w === 'rename' ? 'EPERM' : null);
  assert.match((await withStops(dir, { refuse: noRename, at: 1, once: true }, () => fs.write('new.txt', 'a new one'))).error.message, /stopped at write/);
  assert.deepEqual(await readdir(dir), ['a.txt'], 'no part of a new file');
  assert.equal((await withStops(dir, { refuse: noRename }, () => fs.write('new.txt', 'a new one'))).error, null);
  assert.equal(await readFile(join(dir, 'new.txt'), 'utf8'), 'a new one');
  // A name that is taken after all is another write's file: it stays, and this write is refused.
  let taken = '';
  const isTaken = (/** @type {string} */ w, /** @type {string} */ p) => { if (w !== 'write') return null; taken = p; writeFileSync(p, 'theirs'); return 'EEXIST'; };
  assert.equal((await withStops(dir, { refuse: isTaken }, () => fs.write('new.txt', 'another'))).error.code, 'EEXIST');
  assert.deepEqual([await readFile(taken, 'utf8'), await readFile(join(dir, 'new.txt'), 'utf8')], ['theirs', 'a new one']);
});

test('what a killed process left unfinished is passed over, and the next save takes it away; a young one is another process\'s', async () => {
  const folder = await project(), old = join(folder, GLYPHS, '.0123abcd.stemma-tmp'), young = join(folder, '.89abcdef.stemma-tmp');
  await writeFile(old, '<glyph');
  await utimes(old, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  await writeFile(young, '{');
  const ci = await openHost({ folder, caller: 'ci' });
  assert.deepEqual(ci.opened.problems, []);
  assert.ok((await stat(old)).isFile(), 'an open changes nothing');
  const host = await openHost({ folder });
  set(host, 'n', 641);
  const r = /** @type {any} */ (await host.run('save'));
  assert.equal(r.reloaded, undefined, 'not taken for a change');
  await assert.rejects(stat(old), { code: 'ENOENT' });
  assert.ok((await stat(young)).isFile());
});

test('a stopped save that is not made good is told at the end, by the shell and the MCP server', async (t) => {
  // A real full stop: the process may write no file past a few thousand bytes, so the history line does not fit.
  if (spawnSync('sh', ['-c', 'ulimit -f 16']).status !== 0) return t.skip('no ulimit -f here');
  const why = 'w'.repeat(20000), steps = [{ op: 'setWidth', args: { width: 641 }, glyph: 'n' }];
  const run = (/** @type {string[]} */ args, input = '') => spawnSync('sh', ['-c', 'ulimit -f 16; exec "$0" "$@"', process.execPath, BIN, ...args], { encoding: 'utf8', input });
  const edit = `edit ${JSON.stringify(steps)} -- ${why}`;
  const folder = await project(), before = await filesIn(folder);
  const r = run([folder, '-e', edit, '--save']);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout + r.stderr, /EFBIG/);
  assert.match(r.stderr, /a save did not finish, so not all changes are in .*StemmaTest\.stemma; make sure it can be written, and run again/);
  for (const [p, text] of await filesIn(folder)) assert.ok(!/tmp|history/.test(p) && (before.get(p) === text || p === `${GLYPHS}/n.glif`), p);
  const skipped = run([folder, '-e', edit, '-e', 'save', '--save']);
  assert.match(skipped.stderr, /--save skipped because a line failed, so not all changes are in /);
  assert.doesNotMatch(skipped.stderr, /was written/);
  const saved = spawnSync(process.execPath, [BIN, folder, '-e', 'edit [{"op":"setWidth","args":{"width":650},"glyph":"n"}] -- w', '-e', 'save', '-e', 'nosuchcommand', '--save'], { encoding: 'utf8' });
  assert.match(saved.stderr, /--save skipped because a line failed, so it wrote nothing more to /, 'an earlier save wrote it all');
  const meta = { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSIONS[0], 'io.modelcontextprotocol/clientCapabilities': {} } };
  const call = (/** @type {number} */ id, /** @type {string} */ name, /** @type {any} */ args) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { ...meta, name, arguments: args } });
  const m = run(['mcp', folder], `${[call(1, 'edit', { steps, why }), call(2, 'project', { action: 'save' })].join('\n')}\n`);
  assert.match(m.stdout, /EFBIG/);
  assert.match(m.stderr, /stemma mcp: a save did not finish, so not all changes are in .*; the rest were dropped/);
});
