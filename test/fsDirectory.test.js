// createDirectoryFS over a stand-in for a FileSystemDirectoryHandle (OPFS). Two adapters on one root
// play two tabs: when one removes a folder the other has cached, the other's old handle answers "not
// found" for everything under it, as OPFS does, and the adapter must look again from the root (#214).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDirectoryFS } from '../src/store/fs.js';

const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });

/** An in-memory directory handle. A removed directory is detached: every call on it throws NotFoundError. */
function dirHandle() {
  const entries = new Map();
  const self = {
    kind: 'directory', detached: false,
    check() { if (self.detached) throw notFound(); },
    async getDirectoryHandle(name, { create = false } = {}) {
      self.check();
      let h = entries.get(name);
      if (!h) { if (!create) throw notFound(); h = dirHandle(); entries.set(name, h); }
      if (h.kind !== 'directory') throw Object.assign(new Error('file'), { name: 'TypeMismatchError' });
      return h;
    },
    async getFileHandle(name, { create = false } = {}) {
      self.check();
      let h = entries.get(name);
      if (!h) {
        if (!create) throw notFound();
        const file = { kind: 'file', bytes: new Uint8Array() };
        h = {
          kind: 'file',
          async getFile() { self.check(); return { arrayBuffer: async () => file.bytes.slice().buffer }; },
          async createWritable() { self.check(); let next; return { write: async (b) => { next = b; }, close: async () => { file.bytes = next; } }; },
        };
        entries.set(name, h);
      }
      return h;
    },
    async removeEntry(name) {
      self.check();
      const h = entries.get(name);
      if (!h) throw notFound();
      const detach = (d) => { if (d.kind !== 'directory') return; d.detached = true; for (const c of d.list()) detach(c); };
      detach(h);
      entries.delete(name);
    },
    list: () => [...entries.values()],
    async *entries() { self.check(); yield* entries.entries(); },
  };
  return self;
}

test('a folder another tab removed and made again is found, not answered from a stale handle', async () => {
  const root = dirHandle();
  const a = createDirectoryFS(root), b = createDirectoryFS(root);
  await a.write('projects/p1/stemma.json', '{"v":1}');
  assert.deepEqual(await a.list('projects/p1'), ['projects/p1/stemma.json']); // a now caches projects/p1

  await b.removeTree('projects/p1');
  assert.equal(await a.read('projects/p1/stemma.json'), null);
  await b.write('projects/p1/stemma.json', '{"v":2}');

  assert.equal(new TextDecoder().decode(await a.read('projects/p1/stemma.json')), '{"v":2}');
  assert.deepEqual(await a.list('projects/p1'), ['projects/p1/stemma.json']);
});

test('a write into a folder another tab removed makes the folder again', async () => {
  const root = dirHandle();
  const a = createDirectoryFS(root), b = createDirectoryFS(root);
  await a.write('projects/p1/a.txt', 'one');
  await b.removeTree('projects/p1');
  await a.write('projects/p1/b.txt', 'two');
  assert.deepEqual(await b.list('projects/p1'), ['projects/p1/b.txt']);
});

test('remove and rename reach a file under a folder another tab made again', async () => {
  const root = dirHandle();
  const a = createDirectoryFS(root), b = createDirectoryFS(root);
  await a.write('projects/p1/a.txt', 'one');
  await b.removeTree('projects/p1');
  await b.write('projects/p1/a.txt', 'again');
  await a.rename('projects/p1/a.txt', 'projects/p1/c.txt');
  assert.deepEqual(await b.list('projects/p1'), ['projects/p1/c.txt']);
  await a.remove('projects/p1/c.txt');
  assert.deepEqual(await b.list('projects/p1'), []);
});

test('a write that fails lets go of its file, and the failure is the one reported', async () => {
  for (const refuses of [false, true]) {
    let aborted = 0;
    const full = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    const file = { kind: 'file', createWritable: async () => ({ write: async () => { throw full; }, close: async () => {}, abort: async () => { aborted++; if (refuses) throw new TypeError('closed'); } }) };
    const fs = createDirectoryFS(/** @type {any} */ ({ kind: 'directory', getFileHandle: async () => file }));
    await assert.rejects(fs.write('a.json', 'x'), (e) => e === full);
    assert.equal(aborted, 1);
  }
});
