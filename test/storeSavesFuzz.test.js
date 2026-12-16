// The must-hold of the save contract (docs/design/stemma-project-folder.md, decision of 16 December
// 2026): whatever the edits, a save by delta leaves on disk the sources that a full save of the same
// font, by a store that remembers nothing, would leave there. Replays every call of
// evals/geometric.json in one session, with undo, undo and redo after each case, saving after each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { page } from './fixtures/storePage.js';

test('delta saves keep the sources on disk equal to a full save over every eval call, with undo, undo and redo', async () => {
  const { cases } = JSON.parse(readFileSync(new URL('../evals/geometric.json', import.meta.url), 'utf8'));
  const root = createMemoryFS();
  const p = page(root);
  await p.files.save();
  const id = p.session.font.project.manifest.id;
  await p.files.open({ project: id, discard: true });
  const SOURCES = /\.ufo\/|\.designspace$/;
  const bad = [];
  let deltas = 0;
  const check = async (label) => {
    p.log.length = 0;
    try { await p.files.save(); } catch (e) { bad.push({ label, error: e.message }); return; }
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
  }
  assert.equal(p.session.font.project.manifest.id, id);
  assert.ok(deltas > 1000, `saves went by delta (${deltas})`);
  assert.deepEqual(bad.slice(0, 5), []);
});
