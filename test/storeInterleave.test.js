// Two pages and a recovering opener on one project folder, every file-system call of each a point
// where a seeded scheduler may run another's (docs/design/stemma-project-folder.md, decision of 16
// December 2026). The pages edit, undo, save by delta and reload; one of them dies at a random file
// call, part way through whatever it was doing, and is opened again; the opener loads now and then,
// finishing a batch left part way. All share one Web Locks manager, as the tabs of an origin do. At
// the end each page saves the model it holds, and the sources on disk must then be that model: a full
// save of it by a store that remembers nothing writes and removes no source file. The pages also write
// the reopen cache and open through it, while the opener, whose store knows nothing of it, saves too.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createStoreClient } from '../src/store/client.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { fakeWorker } from './fixtures/storePage.js';

/** A seeded random number in [0, 1) (mulberry32), so a failure replays the same way. */
function seeded(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Web Locks as the tabs of one origin share them: one holder per name, the rest wait in order; ifAvailable is told null. */
function sharedLocks() {
  const tails = new Map();
  return {
    request(name, a, b) {
      const fn = b ?? a;
      if (b && a.ifAvailable && tails.has(name)) return Promise.resolve().then(() => fn(null));
      const run = (tails.get(name) ?? Promise.resolve()).then(() => fn({ name }));
      const tail = run.catch(() => {}).then(() => { if (tails.get(name) === tail) tails.delete(name); });
      tails.set(name, tail);
      return run;
    },
  };
}

/**
 * The scheduler: every file call of every actor waits at a gate, and the driver opens one waiting
 * gate at a time, picked at random, once every actor has run as far as it can.
 */
function scheduler(random) {
  const waiting = [];
  return {
    gate: () => new Promise((open) => waiting.push(open)),
    /** Run until every promise in work has settled; fails on a deadlock (work left, no gate waiting). */
    async drive(work) {
      let done = false;
      const all = Promise.allSettled(work).then((r) => { done = true; return r; });
      for (;;) {
        await new Promise((r) => setImmediate(r));
        // A digest is taken on another thread (the reopen cache's), so nothing may wait at a gate for a moment.
        for (let i = 0; i < 2000 && !done && !waiting.length; i++) await new Promise((r) => setTimeout(r, i < 1000 ? 0 : 1));
        if (done) return all;
        if (!waiting.length) throw new Error('deadlock: work left and no file call waiting');
        waiting.splice(Math.floor(random() * waiting.length), 1)[0]();
      }
    },
  };
}

/** An actor's view of the shared root: each call waits at the gate first; once dead, each call fails. */
function view(root, sched) {
  const me = { dead: false, calls: 0, dieAt: Infinity };
  const fs = {};
  for (const m of ['list', 'children', 'read', 'write', 'remove', 'removeTree', 'rename']) {
    fs[m] = async (...args) => {
      await sched.gate();
      if (me.dead || ++me.calls >= me.dieAt) { me.dead = true; throw new Error('the tab was closed'); }
      return root[m](...args);
    };
  }
  return { fs, me };
}

/** Every layer of one glyph wider by `by`. */
function wider(font, name, by) {
  const g = font.glyphs[name];
  const layers = Object.fromEntries(Object.entries(g.layers).map(([k, l]) => [k, { ...l, width: (l.width ?? 0) + by }]));
  return { ...font, glyphs: { ...font.glyphs, [name]: { ...g, layers } } };
}

/** A page: a store worker that remembers, and the client the page saves through. */
function openPage(root, sched, locks) {
  const { fs, me } = view(root, sched);
  const store = createProjectStore(fs, { remember: true, locks, reopenFrom: 1 });
  const client = createStoreClient({ factory: () => fakeWorker(store), local: () => createProjectStore(fs, { locks }) });
  return { client, me, model: null, history: [] };
}

/** The sources on disk are the font's: a full save of it into a copy of the folder writes and removes none. */
async function sourcesMatch(root, font) {
  const copy = createMemoryFS([...root.files]);
  const r = await createProjectStore(copy, { locks: null }).save({ font });
  return [...r.written, ...r.removed].filter((f) => /\.ufo\/|\.designspace$/.test(f));
}

async function round(seed) {
  const random = seeded(seed);
  const root = createMemoryFS();
  const { projectId } = await createProjectStore(root, { locks: null }).save({ font: createSampleFont() });
  const sched = scheduler(random);
  const locks = sharedLocks();
  const pages = [openPage(root, sched, locks), openPage(root, sched, locks)];
  const opener = view(root, sched);
  const openerStore = createProjectStore(opener.fs, { locks });
  const stats = { saves: 0, deaths: 0, loads: 0, fromCache: 0 };
  const names = ['n', 'o', 'v'];
  const errors = [];

  /** Open the project in a page, as a reload does: the page's model becomes what is on disk. */
  async function reload(p) {
    const { font, fromCache } = await p.client.load({ projectId });
    if (fromCache) stats.fromCache++;
    p.model = font;
    p.history = [font];
  }
  async function act(i) {
    let p = pages[i];
    await reload(p);
    for (let step = 0; step < 8; step++) {
      try {
        const x = random();
        if (x < 0.5) {
          p.model = wider(p.model, names[Math.floor(random() * names.length)], (i + 1) * (1 + Math.floor(random() * 9)));
          p.history.push(p.model);
          await p.client.save({ font: p.model });
          stats.saves++;
        } else if (x < 0.7 && p.history.length > 1) {
          p.history.pop();
          p.model = p.history[p.history.length - 1];
          await p.client.save({ font: p.model });
          stats.saves++;
        } else if (x < 0.8) {
          await reload(p);
        } else if (x < 0.95) {
          // The reopen cache, as the worker writes it between requests; the folder is often in use. Then, at times, a reload.
          for (let k = 0, did = 'busy'; k < 25 && ['busy', 'part', 'index'].includes(did); k++) ({ did } = await p.client.reopenWrite());
          if (random() < 0.6) await reload(p);
        } else {
          await p.client.save({ font: p.model });
          stats.saves++;
        }
        // The second page's tab may be closed part way through a later call, once a round.
        if (i === 1 && !stats.deaths && random() < 0.3) p.me.dieAt = p.me.calls + 1 + Math.floor(random() * 40);
      } catch (err) {
        if (!p.me.dead) errors.push({ seed, page: i, error: err.message });
      }
      if (p.me.dead) {
        // The tab is opened again: a fresh worker that loads the folder, finishing or rolling back the batch.
        stats.deaths++;
        pages[i] = p = openPage(root, sched, locks);
        await reload(p);
      }
    }
    p.me.dieAt = Infinity; // a death not reached by now does not come
  }
  async function open() {
    for (let k = 0; k < 4; k++) {
      try {
        const { font } = await openerStore.load({ projectId });
        if (k === 1 && random() < 0.5) await openerStore.save({ font: wider(font, 'o', 1) });
      } catch (err) { errors.push({ seed, opener: true, error: err.message }); }
      stats.loads++;
    }
  }
  const results = await sched.drive([act(0), act(1), open()]);
  for (const r of results) if (r.status === 'rejected') errors.push({ seed, error: r.reason.message });

  // Each page saves what it holds, the other one's opener still loading; disk must then be its model.
  const bad = errors;
  for (const i of random() < 0.5 ? [0, 1] : [1, 0]) {
    const p = pages[i];
    const [r] = await sched.drive([p.client.save({ font: p.model }), openerStore.load({ projectId })]);
    if (r.status === 'rejected') { bad.push({ seed, page: i, error: r.reason.message }); continue; }
    const off = await sourcesMatch(root, p.model);
    if (off.length) bad.push({ seed, page: i, off });
    // And with its cache written, the next open comes from it and is the same.
    // Saved once more first: a save that found a batch left part way remembers no files, and so writes no cache.
    const [w] = await sched.drive([(async () => { await p.client.save({ font: p.model }); while (['part', 'index'].includes((await p.client.reopenWrite()).did)); })()]);
    const [again] = await sched.drive([openPage(root, sched, locks).client.load({ projectId })]);
    if (w.status === 'rejected' || again.status === 'rejected' || !again.value.fromCache) { bad.push({ seed, page: i, error: 'the cache is not used' }); continue; }
    const other = await sourcesMatch(root, again.value.font);
    if (other.length) bad.push({ seed, page: i, off: other });
  }
  return { bad, stats };
}

test('two pages and a recovering opener, interleaved at every file call: each page\'s save leaves its model on disk', async () => {
  const total = { saves: 0, deaths: 0, loads: 0, fromCache: 0 };
  const bad = [];
  for (let seed = 1; seed <= 150; seed++) {
    const r = await round(seed);
    for (const k of Object.keys(total)) total[k] += r.stats[k];
    bad.push(...r.bad);
  }
  assert.ok(total.saves > 1000 && total.deaths > 20 && total.loads > 500 && total.fromCache > 10, `the pages saved, a tab died, the opener loaded and some opens came from the cache (${JSON.stringify(total)})`);
  const off = bad.filter((b) => b.off).length;
  assert.deepEqual(bad.slice(0, 5), [], `${off} of 300 final saves left sources off their model; ${bad.length - off} calls failed`);
});
