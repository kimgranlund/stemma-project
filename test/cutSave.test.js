// A save stopped at any of its steps, and the project opened again (src/store/project.js, loadProject and
// recoverJournal, #879): the open works from the folder as the recovery left it, so every drawing is there,
// nothing is reported missing, and the next saves have nothing to put right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createMemoryFS } from '../src/store/fs.js';
import { loadProject, saveProject } from '../src/store/project.js';
import { createProjectStore } from '../src/store/store.js';

const ROOT = 'StemmaTest.stemma', DIR = `${ROOT}/sources/StemmaTest-Light.ufo/glyphs`;
const MINE = '<?xml version="1.0"?>\n<glyph name="mine" format="2"/>\n';
const SKILL = '---\nname: slab-serifs\ndescription: Put slab serifs on the stems.\n---\n1. Find the stems.\n';
const bytes = (/** @type {string} */ t) => new TextEncoder().encode(t);
const text = (/** @type {any} */ fs, /** @type {string} */ p) => { const d = fs.files.get(p); return d && new TextDecoder().decode(d); };
const temps = (/** @type {any} */ fs) => [...fs.files.keys()].filter((p) => /\.stemma-tmp$|journal\.jsonl$/.test(p));

/**
 * A file system that stops for good before its step number `at`. A rename over a file takes two, as in the browser
 * (createDirectoryFS in src/store/fs.js): the old file goes, then the new one takes its name.
 * @param {any} fs @param {number} at @param {string[]} [log] each step taken
 */
function stopping(fs, at, log = []) {
  const step = (/** @type {string} */ what) => { if (log.length >= at) throw new Error('stopped'); log.push(what); };
  return {
    ...fs,
    async write(/** @type {string} */ p, /** @type {any} */ d) { step(`write ${p}`); return fs.write(p, d); },
    async remove(/** @type {string} */ p) { step(`remove ${p}`); return fs.remove(p); },
    async rename(/** @type {string} */ a, /** @type {string} */ b) {
      if (fs.files.has(b)) { step(`clear ${b}`); await fs.remove(b); }
      step(`rename ${b}`);
      return fs.rename(a, b);
    },
  };
}

/** A saved project with an unlisted file in its UFO, and the font of one save that changes n, adds w, deletes v and renames the family. */
async function project() {
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  fs.files.set(`${DIR}/mine.glif`, bytes(MINE));
  fs.files.set(`${ROOT}/skills/old-skill.md`, bytes(SKILL.replace('slab-serifs', 'old-skill')));
  const { font } = await loadProject(fs);
  const { v, ...rest } = font.glyphs, glyphs = structuredClone(rest);
  for (const l of Object.values(glyphs.n.layers)) l.width = 777;
  const next = { ...font, familyName: 'Stemma Sans', glyphs: { ...glyphs, w: { ...structuredClone(v), name: 'w', id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', unicodes: [] } } };
  next.project = { ...font.project, manifest: { ...font.project.manifest, name: 'Stemma Sans' } };
  return { files: [...fs.files], font, next, opts: { extraFiles: { 'skills/slab-serifs.md': SKILL }, removeFiles: ['skills/old-skill.md'] } };
}

/** The glyphs of a font and their widths, to compare. @param {any} font */
const drawings = (font) => Object.fromEntries(Object.entries(font.glyphs).map(([n, g]) => [n, Object.values(g.layers).map((l) => [l.width, l.paths.length])]));

test('a save stopped at any step, then opened, saved and opened: every drawing is there and nothing false is said', async () => {
  const { files, font, next, opts } = await project();
  /** @type {string[]} */
  const steps = [];
  await saveProject(stopping(createMemoryFS(files), Infinity, steps), next, opts);
  for (const s of ['write .*n.glif.stemma-tmp', 'clear .*n.glif', 'rename .*n.glif', 'rename .*w.glif', 'remove .*v.glif', 'clear .*stemma.json', 'remove .*old-skill.md', 'remove .*journal.jsonl']) assert.ok(steps.some((x) => new RegExp(`^${s}$`).test(x)), s);
  const ready = steps.findLastIndex((s) => /^write .*journal\.jsonl$/.test(s));
  const bad = [];
  for (let at = 0; at <= steps.length; at++) {
    const fs = createMemoryFS(files);
    if (at < steps.length) await assert.rejects(saveProject(stopping(fs, at), next, opts), /stopped/);
    else await saveProject(fs, next, opts);
    try {
      const want = at > ready ? next : font, outcome = at === 0 || at === steps.length ? null : at > ready ? 'finished' : 'rolled back';
      const lists = { n: 0 }, list = fs.list;
      fs.list = async (...a) => { lists.n++; return list(...a); };
      const listed = new Set();
      const { font: opened, report, skills } = await loadProject(fs, { listed });
      const there = [...fs.files.keys()].sort();
      fs.list = list;
      assert.equal(report.recovered, outcome);
      assert.deepEqual(report.problems.map((/** @type {any} */ p) => p.file), [`${DIR}/mine.glif`]);
      assert.deepEqual([drawings(opened), opened.familyName, opened.project.manifest.name], [drawings(want), want.familyName, want.project.manifest.name]);
      assert.deepEqual(skills.map((/** @type {any} */ s) => s.path), [want === next ? 'skills/slab-serifs.md' : 'skills/old-skill.md']);
      for (let i = 0; i < 2; i++) { const r = await saveProject(fs, opened); assert.deepEqual([r.written, r.removed], [[], []]); }
      const again = await loadProject(fs);
      assert.deepEqual([drawings(again.font), again.report.recovered], [drawings(want), null]);
      assert.equal(text(fs, `${DIR}/mine.glif`), MINE);
      assert.deepEqual(temps(fs), []);
      assert.deepEqual([...listed].sort(), there, 'the store is given the folder as it is');
      assert.equal(lists.n, outcome ? 2 : 1, 'the folder is listed again only after a recovery');
    } catch (err) { bad.push(`${steps[at] ?? 'the end'}: ${/** @type {Error} */ (err).message.split('\n')[0]}`); }
  }
  assert.deepEqual(bad, []);
});

test('an open stopped while it finishes a save is finished by the next one', async () => {
  const { files, next, opts } = await project();
  const cut = createMemoryFS(files);
  await assert.rejects(saveProject(stopping(cut, (await count(cut, next, opts)).ready + 1), next, opts), /stopped/);
  /** @type {string[]} */
  const steps = [];
  await loadProject(stopping(createMemoryFS(cut.files), Infinity, steps));
  for (let at = 0; at < steps.length; at++) {
    const fs = createMemoryFS(cut.files);
    await assert.rejects(loadProject(stopping(fs, at)), /stopped/);
    const { font, report } = await loadProject(fs);
    assert.deepEqual([report.recovered, drawings(font), report.problems.length], ['finished', drawings(next), 1], steps[at]);
  }
});

/** The steps of a save, and the one that marks its journal ready. @param {any} fs @param {any} font @param {any} opts */
async function count(fs, font, opts) {
  /** @type {string[]} */
  const steps = [];
  await saveProject(stopping(createMemoryFS(fs.files), Infinity, steps), font, opts);
  return { steps, ready: steps.findLastIndex((s) => /^write .*journal\.jsonl$/.test(s)) };
}

test('the store lists, keeps and opens a project whose save stopped as it put stemma.json in place', async () => {
  const locks = { request: async (/** @type {string} */ _n, /** @type {any} */ a, /** @type {any} */ b) => (b ?? a)({}) };
  const fs = createMemoryFS(), store = createProjectStore(fs, { remember: true, locks: /** @type {any} */ (locks) });
  const { projectId } = await store.save({ font: createSampleFont() });
  const { font } = await store.load({ projectId });
  const next = { ...font, project: { ...font.project, manifest: { ...font.project.manifest, name: 'Stemma Sans' } } };
  const { steps } = await count({ files: new Map([...fs.files].map(([p, d]) => [p.replace(`projects/${projectId}/`, ''), d])) }, next, {});
  const at = steps.findIndex((s) => s.startsWith('rename') && s.endsWith('/stemma.json'));
  const other = createProjectStore(stopping(fs, at), { locks: /** @type {any} */ (locks) });
  await assert.rejects(other.save({ font: next }), /stopped/);
  assert.ok(!fs.files.has(`projects/${projectId}/${ROOT}/stemma.json`));
  assert.deepEqual(await store.list(), [{ id: projectId, name: 'Stemma Sans', root: ROOT }]);
  assert.deepEqual((await store.storage()).unfinished, []);
  assert.deepEqual((await store.freeStorage()).removed, []);
  const opened = await store.load({ projectId });
  assert.deepEqual([opened.report.recovered, opened.report.imported, opened.report.problems], ['finished', false, []]);
  for (const listed of [true, false]) {
    const r = await store.save({ font: opened.font });
    assert.deepEqual([r.written, r.removed, r.listed], [[], [], listed], 'the open remembered nothing; the save after it does');
  }
});

test('a first save that stopped before every file was written is still no project', async () => {
  const fs = createMemoryFS();
  const { ready } = await count(createMemoryFS(), createSampleFont(), {});
  await assert.rejects(saveProject(stopping(fs, ready), createSampleFont()), /stopped/);
  await assert.rejects(loadProject(fs));
  const root = createMemoryFS([...fs.files].map(([p, d]) => [`projects/X/${p}`, d])), store = createProjectStore(root, { locks: null });
  assert.deepEqual(await store.list(), []);
  assert.equal((await store.storage()).unfinished.length, 1);
});

test('freeing storage looks again under the lock, and keeps a folder that became such a project meanwhile', async () => {
  const fs = createMemoryFS(), next = createSampleFont(), { ready } = await count(createMemoryFS(), next, {});
  const cut = createMemoryFS();
  await assert.rejects(saveProject(stopping(cut, ready), next), /stopped/);
  for (const [p, d] of cut.files) fs.files.set(`projects/X/${p}`, d);
  const journal = `projects/X/${ROOT}/cache/journal.jsonl`, waiting = text(fs, journal);
  let finish = false;
  // Another tab, which held the lock, marks its journal ready and stops before this one gets it.
  const request = async (/** @type {string} */ name, /** @type {any} */ a, /** @type {any} */ b) => { if (finish && name.endsWith(':X')) fs.files.set(journal, bytes(`${waiting}{"ready":true}\n`)); return (b ?? a)({}); };
  const store = createProjectStore(fs, { locks: /** @type {any} */ ({ request }) });
  finish = true;
  assert.deepEqual((await store.freeStorage()).removed, []);
  assert.equal((await store.list()).length, 1);
  fs.files.set(journal, bytes(waiting));
  finish = false;
  assert.deepEqual((await store.freeStorage()).removed, ['X'], 'one that never got so far goes');
});

test('a project folder picked with its cache/, stopped as it put stemma.json in place under a new name, still opens', async () => {
  const { files, next, opts } = await project();
  const { steps } = await count({ files }, next, opts);
  const cut = createMemoryFS(files);
  await assert.rejects(saveProject(stopping(cut, steps.findIndex((s) => s === `rename ${ROOT}/stemma.json`)), next, opts), /stopped/);
  for (const inside of [true, false]) {
    const picked = [...cut.files].map(([p, d]) => /** @type {[string, Uint8Array]} */ ([inside ? p.slice(ROOT.length + 1) : p, d]));
    const { font } = await createProjectStore(createMemoryFS(), { locks: null }).importFiles({ files: picked });
    assert.ok(font.glyphs.n && font.glyphs.o, `inside: ${inside}`);
  }
});

test('a save journal that is cut short, or whose temp file is gone, opens as before', async () => {
  const { files, font, next, opts } = await project();
  const { steps, ready } = await count({ files }, next, opts);
  const journal = `${ROOT}/cache/journal.jsonl`;
  // Cut in its first line: nothing was written yet, so nothing is said, and the store may trust the listing.
  const torn = createMemoryFS([...files, [journal, bytes('{"begin":17654')]]), listed = new Set();
  const a = await loadProject(torn, { listed });
  assert.deepEqual([a.report.recovered, drawings(a.font), a.report.problems.length], [null, drawings(font), 1]);
  assert.ok(!torn.files.has(journal) && !listed.has(journal));
  // Cut in the line that marks it ready: rolled back.
  const half = createMemoryFS(files);
  await assert.rejects(saveProject(stopping(half, ready), next, opts), /stopped/);
  half.files.set(journal, bytes(`${text(half, journal)}{"rea`));
  const b = await loadProject(half);
  assert.deepEqual([b.report.recovered, drawings(b.font), temps(half)], ['rolled back', drawings(font), []]);
  // A temp file somebody took away: the save is finished without it, and the glyph is said to be missing.
  const gone = createMemoryFS(files);
  await assert.rejects(saveProject(stopping(gone, steps.findIndex((s) => s === `rename ${DIR}/w.glif`)), next, opts), /stopped/);
  gone.files.delete(`${DIR}/w.glif.stemma-tmp`);
  const c = await loadProject(gone);
  assert.equal(c.report.recovered, 'finished');
  assert.deepEqual(c.report.problems.map((/** @type {any} */ p) => p.problem.slice(0, 56)).slice(0, 2), ['glyph w is listed in contents.plist but the file is miss', 'is not listed in a contents.plist in its folder, so Stem']);
});
