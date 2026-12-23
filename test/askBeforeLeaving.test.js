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
  const files = createFileService({ store, session });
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
