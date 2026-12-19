// The must-hold of the save contract (docs/design/stemma-project-folder.md, decision of 16 December
// 2026): whatever the edits, a save by delta leaves on disk the sources that a full save of the same
// font, by a store that remembers nothing, would leave there. Replays every call of
// evals/geometric.json in one session, with undo, undo and redo after each case, saving after each;
// the second test does it again with another writer that saves into the folder now and then and dies
// at a random rename, its batch finished by a reload before the page's next save, after it, or never.
// The third writes the reopen cache after each case and opens the project through it.
// Most saves list no folder: they trust what the store remembers, checked by the token and the journal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { page } from './fixtures/storePage.js';

/** A seeded random number in [0, 1) (mulberry32), so a failure replays the same way. */
function seeded(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Replays every eval call, then undo, undo and redo per case, saving by delta after each; before a
 * save, intrude(id) may write the folder as another writer would. Returns the mismatches, the number
 * of saves that went by delta and the number that listed nothing (a store that trusts its memory
 * reads the token and the journal by path and lists no folder: PR B, Fable's conditions on PR #466).
 */
async function replay({ intrude = null, locks = null, after = null } = {}) {
  const { cases } = JSON.parse(readFileSync(new URL('../evals/geometric.json', import.meta.url), 'utf8'));
  const root = createMemoryFS();
  const p = page(root, { locks, reopenFrom: 1 });
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  await p.files.open({ project: id, discard: true });
  const SOURCES = /\.ufo\/|\.designspace$/;
  const bad = [];
  let deltas = 0, unlisted = 0, lists = 0;
  const list = root.list.bind(root);
  root.list = (...a) => { lists++; return list(...a); };
  const check = async (label) => {
    if (intrude) await intrude(root, id);
    p.log.length = 0;
    lists = 0;
    try { await p.files.save(); } catch (e) { bad.push({ label, error: e.message }); return; }
    if (lists === 0) unlisted++;
    deltas += p.log.filter((m) => m.method === 'save' && m.args.delta).length;
    // A full save into a copy of the folder: any source file it writes or removes was wrong on disk.
    const copy = createMemoryFS();
    for (const f of await root.list()) await copy.write(f, await root.read(f));
    const r = await createProjectStore(copy, { locks: null }).save({ font: p.session.font });
    const off = [...r.written, ...r.removed].filter((f) => SOURCES.test(f));
    if (off.length) bad.push({ label, off });
  };
  for (const c of cases) {
    for (const [i, line] of (c.calls ?? []).entries()) {
      try { await p.run(line); } catch { /* a call that needs its case's own setup */ }
      await check(`${c.id} #${i}`);
    }
    for (const line of ['undo', 'undo', 'redo']) {
      try { await p.run(line); } catch { /* nothing to undo */ }
      await check(`${c.id} ${line}`);
    }
    if (after) bad.push(...await after(root, id, p, c.id));
  }
  assert.equal(p.session.font.project.manifest.id, id);
  root.list = list;
  return { bad, deltas, unlisted };
}

test('delta saves keep the sources on disk equal to a full save over every eval call, with undo, undo and redo', async () => {
  const { bad, deltas, unlisted } = await replay();
  assert.ok(deltas > 1000, `saves went by delta (${deltas})`);
  assert.ok(unlisted > 1000, `saves listed no folder (${unlisted})`);
  assert.deepEqual(bad.slice(0, 5), []);
});

test('after every case, the project opened through its reopen cache is the one on disk, and the store knows its files', async () => {
  const locks = { request: async (/** @type {string} */ _name, /** @type {any} */ a, /** @type {any} */ b) => (b ?? a)({}) }; // one tab
  const CLOCK = 1765465200000; // the page's, so no session file is old enough to go
  let opens = 0;
  const after = async (/** @type {any} */ root, /** @type {string} */ id, /** @type {any} */ p, /** @type {string} */ label) => {
    let did;
    do ({ did } = await p.store.reopenWrite()); while (did === 'part' || did === 'index');
    const copy = createMemoryFS([...root.files]);
    const s = createProjectStore(copy, { remember: true, locks, reopenFrom: 1 });
    const { font, fromCache } = await s.load({ projectId: id });
    if (!fromCache) return [{ label, did, error: 'not opened from the cache' }];
    opens++;
    // A store that remembers nothing finds the folder as this font has it; the one that opened it, with no file listed.
    const whole = await createProjectStore(createMemoryFS([...root.files]), { locks: null }).save({ font, now: CLOCK });
    const own = await s.save({ font, now: CLOCK });
    const off = [...whole.written, ...whole.removed, ...own.written, ...own.removed];
    return off.length || own.listed ? [{ label, off, listed: own.listed }] : [];
  };
  const { bad } = await replay({ locks, after });
  assert.ok(opens > 300, `${opens} opens`);
  assert.deepEqual(bad.slice(0, 5), []);
});

test('the same holds when another writer saves into the folder and dies at a random rename', async () => {
  const random = seeded(466);
  const stats = { intrusions: 0, died: 0, recovered: 0, recoveredFirst: 0 };
  let recoverNext = false;
  const intrude = async (root, id) => {
    // A reload of the other writer's tab, asked for at the previous save: it finishes the batch left part way.
    if (recoverNext) {
      recoverNext = false;
      const r = await createProjectStore(root, { locks: null }).load({ projectId: id });
      if (r.report.recovered) stats.recovered++;
    }
    if (random() >= 1 / 6) return;
    stats.intrusions++;
    // The other writer opens the folder as it is, widens one glyph and saves; its k-th rename never returns.
    const other = createProjectStore(root, { remember: true, locks: null });
    const { font } = await other.load({ projectId: id });
    const names = Object.keys(font.glyphs);
    const name = names[Math.floor(random() * names.length)];
    const g = font.glyphs[name];
    const layers = Object.fromEntries(Object.entries(g.layers).map(([k, l]) => [k, { ...l, width: (l.width ?? 0) + 40 }]));
    const rename = root.rename.bind(root);
    const k = Math.floor(random() * 8);
    let n = 0, die;
    const dead = new Promise((r) => { die = r; });
    root.rename = (from, to) => {
      if (n++ < k) return rename(from, to);
      die();
      return new Promise(() => {});
    };
    // Every other time it also adds a glyph, a file the page's next save must find on disk and remove.
    const extra = stats.intrusions % 2 ? { [`${name}.x${stats.intrusions}`]: { ...g, name: `${name}.x${stats.intrusions}`, id: undefined, unicodes: [] } } : {};
    const saved = other.save({ font: { ...font, glyphs: { ...font.glyphs, [name]: { ...g, layers }, ...extra } } });
    const died = await Promise.race([saved.then(() => false), dead.then(() => true)]);
    root.rename = rename;
    if (!died) return;
    stats.died++;
    // Its tab reloads before the page's next save, after it, or never (Fable, PR #466 round 3).
    const when = random();
    if (when < 1 / 3) {
      const r = await createProjectStore(root, { locks: null }).load({ projectId: id });
      if (r.report.recovered) stats.recoveredFirst++;
    } else recoverNext = when < 2 / 3;
  };
  const { bad, deltas, unlisted } = await replay({ intrude });
  assert.ok(unlisted > 800, `saves listed no folder (${unlisted})`);
  assert.ok(stats.died > 50 && stats.recovered >= 5 && stats.recoveredFirst >= 5 && stats.intrusions > stats.died, `the other writer saved, died part way and had its batch finished (${JSON.stringify(stats)})`);
  assert.ok(deltas > 1000, `saves went by delta (${deltas})`);
  assert.deepEqual(bad.slice(0, 5), []);
});
