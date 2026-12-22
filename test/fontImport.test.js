// Opening a compiled font without the glif round trip (docs/design/opening-compiled-fonts.md, decision
// of 16 December 2026): the import builds the model straight from the reader, writes each .glif once
// with the byte writer (src/store/glif.js, writeGlifBytes) and opens the project it saved from the model,
// so no .glif is parsed; the store worker then trusts what the import wrote. The must-hold: for every
// compiled font the tests build, the font, the report (assignedIds included) and the files equal those
// of the same font's UFO text imported the general way (importFiles), which is how importFont ran before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { compileFonts } from '../src/export/compile.js';
import { serialize } from 'node:v8';
import { readOpenTypeFont, readFontSteps } from '../src/export/readFont.js';
import { inSlices } from '../src/core/slices.js';
import { createStoreClient } from '../src/store/client.js';
import { modelDigest } from '../src/core/digest.js';
import { readSfnt, writeSfnt } from '../src/export/sfnt.js';
import { readCff, writeCff } from '../src/export/cff.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { readFontFile } from '../src/store/fontFile.js';
import { settlePlaces } from '../src/store/places.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { glifReadCount } from '../src/store/glif.js';
import { withCff, twoFdCff, fdSelect3 } from './fixtures/cidFont.js';
import { craftedFont } from './fixtures/craftedFont.js';

const sample = (await compileFonts(createSampleFont(), { format: 'otf' })).fonts;
const byStyle = (s) => sample.find((f) => f.fileName.endsWith(`-${s}.otf`)).bytes;

/** The sample's Bold with one glyph's charstring or name changed (cff edited in place). */
function patchedCff(bytes, change) {
  const tables = Object.fromEntries(readSfnt(bytes).tables);
  const cff = readCff(tables['CFF ']);
  change(cff);
  tables['CFF '] = writeCff(cff);
  return writeSfnt(tables, 'OTTO');
}
/** The Bold with glyph o named `name` (bytes or text). */
function renamedO(name) {
  const bold = byStyle('Bold');
  const gid = readOpenTypeFont(bold).glyphs.findIndex((g) => g.name === 'o');
  return patchedCff(bold, (cff) => {
    cff.strings = [...cff.strings, typeof name === 'string' ? new TextEncoder().encode(name) : name];
    const sid = 391 + cff.strings.length - 1, charset = cff.charset.slice();
    charset[1 + (gid - 1) * 2] = sid >> 8; charset[2 + (gid - 1) * 2] = sid & 255;
    cff.charset = charset;
  });
}

/** Every compiled font the open tests build that opens as a project, by what it tests. */
async function fonts() {
  const bold = byStyle('Bold');
  const oGid = readOpenTypeFont(bold).glyphs.findIndex((g) => g.name === 'o');
  const wild = (k) => Array.from({ length: 16 }, (_, b) => ((k >> b) & 1 ? '*' : '?')).join('');
  return [
    ['the sample Light', byStyle('Light')],
    ['the sample Bold', bold],
    ['a glyph whose charstring underflows', patchedCff(bold, (cff) => { cff.charStrings[oGid] = Uint8Array.from([21, 14]); })],
    ['a glyph named __proto__', renamedO('__proto__')],
    ['a glyph name longer than OpenType allows', renamedO(new Uint8Array(300).fill(0x6f))],
    ['a glyph name to escape in XML', renamedO('a&b<c>"d\'e')],
    ['names that all make one file name', await craftedFont({ count: 300, contours: 1, segments: 2, names: wild })],
    ['20 glyphs with a fractional coordinate each', await craftedFont({ count: 21, contours: 2, segments: 6, fractional: true })],
    ['2,000 glyphs', await craftedFont({ count: 2001, contours: 2, segments: 4 })],
    ['a CID-keyed font with two Font DICTs (#495)', await withCff(twoFdCff([0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1], fdSelect3([[0, 0], [3, 1], [5, 0], [9, 1]], 12)))],
  ];
}

/** A store's whole file system, with the project id, glyph ids, the opening's mark, the created time and the save token named, not given. */
async function snapshot(fs, r) {
  const names = new Map(Object.values(r.font.glyphs).map((g) => [g.id, `<id ${g.name}>`]));
  names.set(r.projectId, '<project>');
  names.set(r.font.project.opening, '<opening>');
  const ids = new RegExp([...names.keys()].join('|'), 'g');
  const plain = (/** @type {string} */ t) => t.replace(ids, (m) => names.get(m)).replace(/"created": "[^"]*"/, '"created": "<time>"');
  const files = {};
  for (const p of await fs.list()) {
    const text = new TextDecoder().decode(await fs.read(p));
    files[plain(p)] = p.endsWith('cache/saved.json') ? '<token>' : plain(text);
  }
  const named = (/** @type {any} */ o) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'created' ? '<time>' : typeof v === 'string' && names.has(v) ? names.get(v) : v)));
  return { files, font: named(r.font), report: named(r.report) };
}

test('a compiled font opens to the font, report and files that its UFO text opened to, for every font the open tests build', async () => {
  for (const [what, bytes] of await fonts()) {
    const was = createMemoryFS(), now = createMemoryFS();
    const { tree, report } = readFontFile(bytes);
    const before = await createProjectStore(was, { locks: null }).importFiles({ files: [...tree] });
    const after = await createProjectStore(now, { locks: null, remember: true }).importFont({ bytes });
    // importFont adds what the font file's reading found; the UFO text path is given the same.
    settlePlaces(report.problems, before.font);
    for (const p of report.problems) before.report.problems.push(p);
    before.report.fontFile = { flavor: report.flavor, names: report.names, ...(report.cid ? { cid: true } : {}), notRead: report.notRead, glyphs: report.glyphs };
    const a = await snapshot(was, before), b = await snapshot(now, after);
    assert.ok(a.report.assignedIds > 0, `${what}: point ids were assigned`);
    assert.deepEqual(Object.keys(b.files), Object.keys(a.files), `${what}: the same files`);
    for (const p of Object.keys(a.files)) assert.equal(b.files[p], a.files[p], `${what}: ${p}`);
    assert.ok(isDeepStrictEqual(b.font, a.font), `${what}: the same font`);
    assert.deepEqual(b.report, a.report, `${what}: the same report`);
  }
});

test('opening a 210,000-point compiled font parses no .glif, and the first save writes, reads and lists nothing', async () => {
  const bytes = await craftedFont({ count: 2001 }); // 2,000 glyphs of 105 points
  const root = createMemoryFS();
  const store = createProjectStore(root, { locks: null, remember: true, deferCopy: true });
  const read = glifReadCount();
  const r = await store.importFont({ bytes });
  await store.settle();
  assert.equal(glifReadCount() - read, 0, 'no .glif was parsed');
  const points = Object.values(r.font.glyphs).reduce((n, g) => n + Object.values(g.layers).reduce((k, l) => k + l.paths.reduce((j, p) => j + p.points.length, 0), 0), 0);
  assert.ok(points >= 200000, `${points} points`);
  const glifs = (await root.list()).filter((p) => p.endsWith('.glif'));
  assert.equal(glifs.length, 2001, 'one .glif a glyph, and no second copy of the UFO');
  let lists = 0;
  const list = root.list.bind(root);
  root.list = (...a) => { lists++; return list(...a); };
  const s = await store.request('save', { font: r.font });
  assert.deepEqual([s.written, s.compared, lists], [[], 0, 0], 'the import\'s files are what the store remembers');
});

// ---------------------------------------------------------------- the page reads its own copy (step 5)
// The store worker's answer to a compiled font carries ids and numbers only, and the page builds the same font
// from its own copy of the bytes, in slices (src/store/client.js, importFont; docs/design/opening-compiled-fonts.md,
// decision of 17 December 2026). Fable's plan review of 16 December 2026: the page mints the ids both sides use
// (finding 1), each side's reading is fingerprinted and a mismatch saves the page's font whole (finding 2), and the
// page's slices end on time, not on a glyph count (finding 3).

/**
 * A store worker in this thread, as test/fixtures/storePage.js has it, with hooks: args(a, method) rewrites what
 * the worker is sent, result(r, method) what it answers; every answer is kept in replies as cloned.
 */
function hookedWorker(store, { args = (a) => a, result = (r) => r, replies = [], requests = [] } = {}) {
  let queue = Promise.resolve();
  const w = {
    onmessage: null, onerror: null,
    postMessage(msg) {
      const data = structuredClone(msg);
      requests.push(data);
      queue = queue.then(async () => {
        try {
          const reply = structuredClone({ id: data.id, ok: true, result: result(await store.request(data.method, args(data.args, data.method)), data.method) });
          replies.push({ method: data.method, reply });
          w.onmessage({ data: reply });
        } catch (err) {
          w.onmessage({ data: { id: data.id, ok: false, error: { message: err.message, name: err.name, stack: err.stack } } });
        }
        await store.settle().catch(() => {}); // a copy that failed is the next request's to report, as in storeWorker.js
      });
    },
  };
  return w;
}

/** A page's store client on a remembering store in memory, with the hooks of hookedWorker. */
function pageOn(hooks = {}) {
  const store = createProjectStore(createMemoryFS(), { locks: null, remember: true, deferCopy: true });
  const replies = [], requests = [];
  const client = createStoreClient({ factory: () => hookedWorker(store, { ...hooks, replies, requests }) });
  return { store, client, replies, requests };
}

/** Glyph records (objects with layers) anywhere in a value. */
function glyphRecords(v, seen = new Set()) {
  if (!v || typeof v !== 'object' || seen.has(v)) return 0;
  seen.add(v);
  let n = !Array.isArray(v) && 'layers' in v && 'name' in v ? 1 : 0;
  for (const x of Object.values(v)) n += glyphRecords(x, seen);
  return n;
}

test('the store worker answers a compiled font with no glyph record and under 64 KB, and the page\'s font digests as the one the worker holds, report and point ids too, for every font the open tests build', async () => {
  for (const [what, bytes] of await fonts()) {
    const { client, replies, requests, store } = pageOn();
    const r = await client.importFont({ bytes, fileName: 'Font.otf' });
    const answer = replies.find((x) => x.method === 'importFont').reply;
    assert.equal(glyphRecords(answer), 0, `${what}: glyph records posted`);
    assert.ok(serialize(answer).length < 65536, `${what}: the answer is ${serialize(answer).length} bytes`);
    const { digest } = await client.digest({ projectId: r.projectId, base: r.base });
    assert.ok(digest, `${what}: the worker holds the base`);
    assert.equal(digest, await modelDigest({ ...r.font, project: null }), `${what}: the page's font is the worker's`);
    // The digest leaves the project record out (Fable's review of PR #480, note 5): the page's must be the one saved.
    const saved = await store.request('load', { projectId: r.projectId });
    // Each load marks the font it answers with, for the store's own record of the folders (store.js, ufoDirs).
    const { opening, ...project } = saved.font.project;
    assert.ok(opening);
    assert.deepEqual(r.font.project, project, `${what}: the page's project record is the saved one`);
    assert.equal(r.font.project.manifest.id, r.projectId);
    const alone = await createProjectStore(createMemoryFS(), { locks: null, remember: true }).importFont({ ...requests.find((q) => q.method === 'importFont').args, bytes, lean: false }); // the same ids
    assert.deepEqual(r.report, alone.report, `${what}: the report the store gives, assignedIds included`);
    assert.equal(r.report.assignedIds, alone.report.assignedIds);
  }
});

test('a reading the worker fingerprints differently is saved again whole from the page, which then holds the base', async () => {
  const bytes = await craftedFont({ count: 21, contours: 2, segments: 6 });
  const { client, requests } = pageOn({ result: (r, method) => (method === 'importFont' ? { ...r, fingerprint: { ...r.fingerprint, hash: (r.fingerprint?.hash ?? 0) ^ 1 } } : r) });
  const r = await client.importFont({ bytes });
  const saves = requests.filter((q) => q.method === 'save');
  assert.equal(saves.length, 1, 'one save after the open');
  assert.equal(saves[0].args.full, true, 'compared file by file');
  assert.equal(saves[0].args.delta, undefined, 'the whole font, not a delta against the worker\'s base');
  assert.match(r.report.problems.at(-1).problem, /read this font differently/);
  const { digest } = await client.digest({ projectId: r.projectId, base: r.base });
  assert.equal(digest, await modelDigest({ ...r.font, project: null }), 'the base the page holds is its own font');
});

test('a font the page refuses after the worker saved it leaves no project behind', async () => {
  const good = await craftedFont({ count: 21, contours: 2, segments: 6 });
  const { client, store, requests } = pageOn({ args: (a, method) => (method === 'importFont' ? { ...a, bytes: good } : a) });
  await assert.rejects(client.importFont({ bytes: new Uint8Array(64), fileName: 'Bad.otf' }), /Bad\.otf could not be opened/);
  // Listed through the worker's queue, so after the worker saved (Fable's review of PR #480, note 4: listed on the
  // store at once, before the worker had saved, this passed with no remove).
  assert.ok(requests.some((q) => q.method === 'remove'), 'the page asked the worker to remove the project');
  assert.deepEqual(await client.list(), [], 'the project the worker saved is removed');
  assert.deepEqual(await store.request('list'), [], 'and the store lists none');
});

test('a font the worker refuses stops the page\'s reading at its next slice', async () => {
  const bytes = await craftedFont({ count: 8001, contours: 2, segments: 4 });
  // Each pause between the page's slices is one MessageChannel message (src/core/slices.js).
  const was = globalThis.MessageChannel;
  let yields = 0;
  globalThis.MessageChannel = class extends was { constructor() { super(); yields++; } };
  try {
    await pageOn().client.importFont({ bytes });
    const whole = yields;
    // Slices are 4 ms each, so a fast machine needs fewer: enough of them that stopping early shows.
    assert.ok(whole >= 4, `the page read the font in ${whole} slices`);
    yields = 0;
    const { client } = pageOn({ args: (a, method) => (method === 'importFont' ? { ...a, bytes: new Uint8Array(64) } : a) });
    await assert.rejects(client.importFont({ bytes, fileName: 'Font.otf' }), /Font\.otf could not be opened/);
    assert.ok(yields < whole / 2, `stopped after ${yields} of ${whole} slices`);
  } finally {
    globalThis.MessageChannel = was;
  }
});

test('a refusal says which side refused: the worker\'s error keeps its stack, a crash is the worker\'s too, the page\'s is not', async () => {
  const bytes = await craftedFont({ count: 21, contours: 2, segments: 6 });
  // The worker refuses (the page alone would read these bytes): side 'worker', and the worker's stack.
  const refused = pageOn({ args: (a, method) => (method === 'importFont' ? { ...a, bytes: new Uint8Array(64) } : a) });
  const err = await refused.client.importFont({ bytes, fileName: 'Font.otf' }).then(() => null, (e) => e);
  assert.equal(err?.side, 'worker');
  assert.match(err.message, /Font\.otf could not be opened/);
  assert.match(err.stack, /\n\s+at /, 'a stack');
  assert.doesNotMatch(err.stack, /refusedByWorker/, 'the worker\'s stack, not one made on the page');
  // The page refuses and the worker would open it: no side.
  const good = await craftedFont({ count: 21, contours: 2, segments: 6 });
  const paged = pageOn({ args: (a, method) => (method === 'importFont' ? { ...a, bytes: good } : a) });
  const perr = await paged.client.importFont({ bytes: new Uint8Array(64), fileName: 'Bad.otf' }).then(() => null, (e) => e);
  assert.match(perr?.message, /Bad\.otf could not be opened/);
  assert.equal(perr.side, undefined);
  // The worker crashes with a job pending.
  let crash;
  const store = createProjectStore(createMemoryFS(), { locks: null, remember: true, deferCopy: true });
  const client = createStoreClient({ factory: () => { const w = hookedWorker(store); crash = w; w.postMessage = () => {}; return w; } });
  const pending = client.list().then(() => null, (e) => e);
  crash.onerror({ message: 'the worker died' });
  const cerr = await pending;
  assert.equal(cerr.side, 'worker');
  assert.match(cerr.message, /the worker died/);
});

test('the page\'s slices end on time, also through dense glyphs, not after a count of glyphs', async () => {
  // 400 glyphs of 648 points each: 300 of them, a slice by count, would run some 100 ms here.
  const bytes = await craftedFont({ count: 401, contours: 8, segments: 40 });
  const t0 = performance.now();
  const whole = readOpenTypeFont(bytes);
  const perGlyph = (performance.now() - t0) / whole.glyphs.length;
  const slices = [];
  const sliced = await inSlices(readFontSteps(bytes), { onSlice: (ms) => slices.push(ms) });
  assert.deepEqual(sliced.fingerprint, whole.fingerprint, 'the same reading');
  const longest = Math.max(...slices);
  // A clock that gains 2 ms at each reading ends a slice after a few steps, on any computer. Slices by count would be three.
  let clock = 0, ticks = 0;
  await inSlices(readFontSteps(bytes), { sliceMs: 8, now: () => (clock += 2), pause: async () => {}, onSlice: () => ticks++ });
  assert.ok(ticks > 100, `${ticks} slices by the clock`);
  assert.ok(longest < Math.max(25, 75 * perGlyph), `the longest slice took ${longest.toFixed(1)} ms; a glyph takes ${perGlyph.toFixed(2)} ms`);
});
