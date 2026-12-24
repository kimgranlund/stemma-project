// The question before the page goes away with unsaved work (src/ui/askBeforeLeaving.js), over a real session and file
// service: a page is asked as the browser asks it, with a cancelable beforeunload event.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { mountAskBeforeLeaving } from '../src/ui/askBeforeLeaving.js';

/** A window that counts its beforeunload listeners. */
class FakeWindow extends EventTarget {
  count = 0;
  /** @param {string} type @param {any} fn @param {any} opts */
  addEventListener(type, fn, opts) {
    super.addEventListener(type, fn, opts);
    this.count++;
    opts.signal.addEventListener('abort', () => { this.count--; });
  }
  /** Leave the page: true when the browser would ask first. */
  leave() { return !this.dispatchEvent(new Event('beforeunload', { cancelable: true })); }
}

function setup() {
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const store = createProjectStore(createMemoryFS());
  const files = createFileService({ store, session, download: () => {} });
  const win = new FakeWindow();
  const asked = mountAskBeforeLeaving({ session, dirty: files.dirty, win });
  let width = 600;
  const edit = () => { session.tools.edit([{ op: 'setWidth', args: { width: ++width } }], { glyph: 'n', why: 'wider' }); };
  return { session, store, files, win, asked, edit };
}

test('leaving asks only while there are unsaved changes, and listens only then', async () => {
  const { session, files, win, edit } = setup();
  assert.deepEqual([win.leave(), win.count], [false, 0], 'a font nobody changed');
  edit();
  edit();
  assert.deepEqual([win.leave(), win.count], [true, 1], 'edits in a project never saved, with one listener');
  session.tools.history('undo');
  session.tools.history('undo');
  assert.deepEqual([win.leave(), win.count], [false, 0], 'every edit undone, and nothing ever saved');

  // Whoever saves: the menu's and the command line's road, and the agent's tool.
  for (const save of [() => files.save(), () => runCommand(session, 'save'), () => session.tools.project({ action: 'save' })]) {
    edit();
    assert.deepEqual([win.leave(), win.count], [true, 1], 'an edit');
    await save();
    assert.deepEqual([win.leave(), win.count], [false, 0], 'saved');
  }
  await files.newFamily({ familyName: 'Brisa', chars: 'A' });
  assert.deepEqual([win.leave(), win.count], [true, 1], 'a new family that was never saved');
});

test('a save that is still running or has failed still asks, and so does an edit made while it ran', async () => {
  const { store, files, win, edit } = setup();
  edit();
  const real = store.save;
  store.save = () => Promise.reject(new Error('The browser storage is full'));
  await assert.rejects(files.save(), /storage is full/);
  assert.equal(win.leave(), true, 'failed');

  /** @type {() => void} */
  let go = () => {};
  const held = new Promise((r) => { go = () => r(undefined); });
  /** @type {() => void} */
  let reached = () => {};
  const writing = new Promise((r) => { reached = () => r(undefined); });
  store.save = async (/** @type {any} */ req) => { reached(); await held; return real(req); };
  const saving = files.save();
  await writing;
  assert.equal(win.leave(), true, 'running');
  edit();
  go();
  await saving;
  assert.equal(win.leave(), true, 'the later edit is not in what was saved');
  store.save = real;
  await files.save();
  assert.deepEqual([win.leave(), win.count], [false, 0]);
});

test('a linked folder that a save did not reach still asks, until one reaches it, and does not stop an export', async () => {
  const { session, store, files, win, edit } = setup();
  let reachable = true;
  store.syncLinked = async () => { if (!reachable) throw new Error('The folder was moved'); return { written: [], conflicts: [] }; };
  edit();
  await files.link({ name: 'Fonts' });
  assert.deepEqual([win.leave(), win.count], [false, 0], 'linked and synced');

  for (const save of [() => files.save(), () => runCommand(session, 'save'), () => session.tools.project({ action: 'save' })]) {
    edit();
    reachable = false;
    await assert.rejects(save(), /The folder was moved/);
    assert.deepEqual([files.dirty(), win.leave(), win.count], [true, true, 1], 'the folder has the older font, and opening it would replace the browser\'s copy');
    await assert.rejects(files.open({ project: 'Stemma Test' }), /unsaved changes/);
    assert.ok((await files.export({ format: 'zip', direct: true, caller: 'person' })).exported, 'an export reads the browser\'s copy');
    await assert.rejects(save(), /The folder was moved/);
    assert.equal(win.leave(), true, 'a second save that fails, with nothing new to write to the browser');
    reachable = true;
    await save();
    assert.deepEqual([files.dirty(), win.leave(), win.count], [false, false, 0], 'the folder has it');
  }
  reachable = false;
  await assert.rejects(files.save(), /The folder was moved/);
  assert.deepEqual([files.dirty(), win.leave()], [false, false], 'nothing had changed, so the folder is not behind');

  // A link to another folder that fails: the browser's copy is saved, and the folder linked before does not have it.
  edit();
  await assert.rejects(files.link({ name: 'Other' }), /The folder was moved/);
  assert.deepEqual([files.linked?.name, win.leave(), win.count], ['Fonts', true, 1]);
  reachable = true;
  await files.save();
  assert.deepEqual([win.leave(), win.count], [false, 0]);
});

test('a save that starts from a clean project asks too when the folder is not reached', async () => {
  const { session, store, files, win, edit } = setup();
  let reachable = true;
  /** @type {(() => void) | null} */
  let during = null;
  store.syncLinked = async () => { during?.(); if (!reachable) throw new Error('The folder was moved'); return { written: [], conflicts: [] }; };
  edit();
  await files.save();
  assert.deepEqual([files.dirty(), win.count], [false, 0], 'saved, and not linked');

  /** @type {any[]} */
  const seen = [];
  during = () => { during = null; seen.push(files.dirty(), win.leave(), win.count); };
  await files.link({ name: 'Fonts' });
  assert.deepEqual(seen, [true, true, 1], 'while the first sync writes the new folder');
  assert.deepEqual([files.dirty(), win.leave(), win.count], [false, false, 0]);

  reachable = false;
  await assert.rejects(files.checkpoint({ name: 'One' }), /The folder was moved/);
  assert.deepEqual([files.dirty(), win.leave(), win.count], [true, true, 1], 'a checkpoint');
  store.compareSample = async () => ({});
  assert.equal((await files.compare({ text: 'n', bytes: new Uint8Array([1]) })).sourceUnsaved, undefined, 'a proof reads the browser\'s copy, which is whole');
  reachable = true;
  await files.save();
  assert.deepEqual([files.dirty(), win.count], [false, 0]);

  reachable = false;
  await assert.rejects(files.link({ name: 'Other' }), /The folder was moved/);
  assert.deepEqual([files.linked?.name, files.dirty(), win.count], ['Fonts', false, 0], 'nothing new was saved, so the folder linked before has it all');
  session.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { glyph: 'n', why: 'wider', propose: true });
  assert.equal(files.dirty(), false, 'a proposal alone is no unsaved change');
  await assert.rejects(files.link({ name: 'Other' }), /The folder was moved/);
  assert.deepEqual([files.linked?.name, files.dirty(), win.leave(), win.count], ['Fonts', true, true, 1], 'a proposal that only the browser has');
});

test('a first link that fails leaves a saved font with no question', async () => {
  const { store, files, win, edit } = setup();
  store.syncLinked = async () => { throw new Error('The folder was moved'); };
  edit();
  assert.equal(win.leave(), true);
  await assert.rejects(files.link({ name: 'Fonts' }), /The folder was moved/);
  assert.deepEqual([files.linked, win.leave(), win.count], [null, false, 0]);
});

test('a listener left on asks nothing once the work is saved, and dispose ends it', () => {
  let dirty = true;
  /** @type {Set<() => void>} */
  const fns = new Set();
  const session = { subscribe: (/** @type {() => void} */ fn) => { fns.add(fn); return () => fns.delete(fn); } };
  const win = new FakeWindow();
  const asked = mountAskBeforeLeaving({ session, dirty: () => dirty, win });
  assert.equal(win.leave(), true);
  dirty = false; // saved, and no event has said so yet
  assert.deepEqual([win.leave(), win.count], [false, 1]);
  dirty = true;
  asked.dispose();
  assert.deepEqual([win.leave(), win.count, fns.size], [false, 0, 0]);
});
