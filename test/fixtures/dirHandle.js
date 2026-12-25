// A stand-in for the FileSystemDirectoryHandle of the browser's private file system, for test/fsDirectory.test.js
// and test/saveAfterCutSave.test.js.
const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });

/**
 * An in-memory directory handle. A removed directory is detached: every call on it throws NotFoundError. A write takes the
 * whole buffer behind a view, as Safari's createWritable() does (WebKit 27.2), so a test that reads the bytes back catches a caller that hands over a view.
 */
export function dirHandle() {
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
          async createWritable() { self.check(); let next; return { write: async (b) => { next = typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b.buffer.slice(0)); }, close: async () => { file.bytes = next; } }; },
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
