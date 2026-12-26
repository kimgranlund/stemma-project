// The File menu's own opening message (src/ui/fileMenu.js): a file chosen in the menu is opened by the store, and
// what the open found reaches the page's status line. The words themselves are test/skills.test.js's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { saveProject } from '../src/store/project.js';
import { unzipTree, zipTree } from '../src/store/zip.js';
import { mountFileControls } from '../src/ui/fileMenu.js';

/** Just enough of an element for the menu: a selector finds the same bare element each time, and nothing is parsed or drawn. */
function fakeElement() {
  /** @type {Map<string, any>} */
  const found = new Map();
  return /** @type {any} */ ({
    dataset: {}, innerHTML: '', textContent: '', addEventListener() {}, close() {}, contains: () => false, hasAttribute: () => false, querySelectorAll: () => [],
    querySelector(/** @type {string} */ selector) { if (!found.has(selector)) found.set(selector, fakeElement()); return found.get(selector); },
  });
}

/** Set globals for one test, and put back what was there. @param {import('node:test').TestContext} t @param {Record<string, any>} values */
function globals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const was = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => { if (was) Object.defineProperty(globalThis, name, was); else delete (/** @type {any} */ (globalThis)[name]); });
  }
}

/** The store worker the menu starts, in this thread. @param {any} store */
const workerOf = (store) => class {
  async postMessage(/** @type {any} */ msg) {
    const { id, method, args } = structuredClone(msg);
    const data = await store.request(method, args).then((/** @type {any} */ result) => ({ id, ok: true, result }), (/** @type {any} */ error) => ({ id, ok: false, error: { message: error.message, name: error.name } }));
    /** @type {any} */ (this).onmessage({ data: structuredClone(data) });
  }
};

test('a zip opened from the File menu puts what the open found in the status line (#731)', async (t) => {
  const store = createProjectStore(createMemoryFS());
  globals(t, { window: new EventTarget(), document: Object.assign(new EventTarget(), { documentElement: fakeElement() }), Worker: workerOf(store) });
  t.mock.method(console, 'info', () => {}); // the menu logs each open's report

  // A project whose o.glif holds n's id, as an editor that copies a glyph leaves it.
  const font = createSampleFont();
  for (const [i, g] of Object.values(font.glyphs).entries()) /** @type {any} */ (g).id = `01MADJC70GSD1TRYG0AA8X000${i}`;
  font.glyphs.o.id = font.glyphs.n.id;
  const fs = createMemoryFS();
  await saveProject(fs, font);
  const files = new Map();
  for (const path of await fs.list()) files.set(path, await fs.read(path));
  const bytes = await zipTree(files);

  const el = fakeElement();
  /** @type {string[]} */
  const said = [], told = /** @type {string[]} */ ([]);
  /** @type {any[]} */
  const failed = [];
  const menu = mountFileControls({ session: createSession({ font: createSampleFont(), glyph: 'n' }), el, tell: (/** @type {string} */ m) => told.push(m), onStatus: (m) => said.push(m), onFailed: (f) => failed.push(f) });
  t.after(() => menu.dispose());
  const target = { files: [{ name: 'Copied.stemma.zip', arrayBuffer: async () => bytes.slice().buffer }], value: 'Copied.stemma.zip' };
  await el.querySelector('[data-act="zip-input"]').onchange({ target });
  assert.deepEqual(failed, []);
  assert.deepEqual(said, ['Opened Stemma Test from Copied.stemma.zip · 1 glyph had the Stemma glyph id of another glyph: o had n\'s']);
  // The first save says it goes ahead with what was read, and only the first (#737).
  await el.querySelector('[data-act="save"]').onclick();
  assert.match(said[1], /^1 file kept as it was in originals\/ · Saved [^·]*$/);
  assert.deepEqual([said[1].match(/saved/gi)?.length, said[1].match(/kept/g)?.length], [1, 1]);
  assert.match(told.filter(Boolean).join('|'), /^1 thing changed or left out on opening is now saved that way\. 1 file is kept as it was in originals\/[^|]*$/, 'the page is told once, whole');
  await el.querySelector('[data-act="save"]').onclick();
  assert.doesNotMatch(said[2], /saved that way/);
});

test('a saved project that the browser cannot read keeps the browser\'s own reason beside the download (#1093)', async (t) => {
  const store = createProjectStore(createMemoryFS());
  await store.save({ font: createSampleFont() });
  // With no worker the store runs on the page, and its errors arrive as they are: a DOMException's message cannot be set.
  const failed = /** @type {any[]} */ ([]), said = /** @type {string[]} */ ([]), el = fakeElement(), list = el.querySelector('[data-act="projects"]');
  globals(t, { window: new EventTarget(), document: Object.assign(new EventTarget(), { documentElement: fakeElement() }), Worker: workerOf(store) });
  const row = { dataset: { project: '' }, textContent: 'Stemma Test', onclick: async () => {} };
  list.querySelectorAll = (/** @type {string} */ sel) => (sel === '[data-project]' ? [row] : []);
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const menu = mountFileControls({ session, el, onStatus: (m) => said.push(m), onFailed: (f) => failed.push(f) });
  t.after(() => menu.dispose());
  const settled = async () => { for (let i = 0; i < 50; i++) await new Promise((done) => setImmediate(done)); };
  await settled();
  row.dataset.project = 'some-project';
  t.mock.method(session.tools, 'project', async () => { throw new DOMException('The file could not be read.', 'NotReadableError'); });
  await row.onclick(); await settled();
  const reason = 'The file could not be read. The Stemma menu now has Download Stemma Test, which hands over its files as they are';
  assert.equal(said.at(-1), reason);
  assert.deepEqual([failed[0].error.message, failed[0].error.name, failed[0].error.cause.name], [reason, 'NotReadableError', 'NotReadableError']);
});

test('a saved project that does not open can be downloaded as it is, and one that opens has no such row (#1093)', async (t) => {
  const fs = createMemoryFS(), store = createProjectStore(fs);
  const { projectId } = await store.save({ font: createSampleFont() });
  const glif = (await fs.list()).find((/** @type {string} */ p) => p.endsWith('/glyphs/n.glif')) ?? '';
  const damaged = new TextDecoder().decode(await fs.read(glif)).repeat(2);
  await fs.write(glif, damaged);
  globals(t, { window: new EventTarget(), document: Object.assign(new EventTarget(), { documentElement: fakeElement(), createElement: () => ({ click() { files.push(this); } }) }), Worker: workerOf(store) });
  t.mock.method(console, 'info', () => {});
  const files = /** @type {any[]} */ ([]), failed = /** @type {any[]} */ ([]), said = /** @type {string[]} */ ([]), blobs = /** @type {Blob[]} */ ([]);
  t.mock.method(URL, 'createObjectURL', (/** @type {Blob} */ b) => { blobs.push(b); return 'blob:x'; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const el = fakeElement(), list = el.querySelector('[data-act="projects"]');
  // The rows are only text here, so make a button of each.
  const rows = () => [...list.innerHTML.matchAll(/data-(project|download)="([^"]*)"[^>]*>([^<]*)</g)].map(([, kind, id, textContent]) => ({ dataset: { [kind]: id }, textContent }));
  let made = /** @type {any[]} */ ([]);
  list.querySelectorAll = (/** @type {string} */ sel) => { if (sel === '[data-project]') made = rows(); return made.filter((b) => sel.slice(6, -1) in b.dataset); };
  const settled = async () => { for (let i = 0; i < 50; i++) await new Promise((done) => setImmediate(done)); };
  const menu = mountFileControls({ session: createSession({ font: createSampleFont(), glyph: 'n' }), el, onStatus: (m) => said.push(m), onFailed: (f) => failed.push(f) });
  t.after(() => menu.dispose());
  await settled();
  assert.deepEqual(made.map((b) => b.textContent), ['Stemma Test'], 'nothing to download before an open fails');
  await made[0].onclick(); await settled();
  assert.match(failed[0].error.message, /n\.glif: holds more than one glyph.*as it is\. The Stemma menu now has Download Stemma Test, which/);
  assert.deepEqual(made.map((b) => b.textContent), ['Stemma Test', 'Download Stemma Test']);
  await made[1].onclick(); await settled();
  assert.equal(said.at(-1), 'Downloaded StemmaTest.stemma.zip');
  const tree = await unzipTree(new Uint8Array(await blobs[0].arrayBuffer()));
  assert.equal(new TextDecoder().decode([...tree].find(([p]) => p.endsWith('/glyphs/n.glif') && glif.endsWith(p))?.[1]), damaged, 'the file as it was');
  // A download that fails goes to Problems with its reason (#1090).
  const request = store.request;
  store.request = async (/** @type {string} */ method, /** @type {any} */ args) => { if (method === 'exportZip') throw new Error('The files are too large for one zip'); return request(method, args); };
  await made[1].onclick(); await settled();
  store.request = request;
  assert.equal(failed.length, 2);
  assert.deepEqual([failed[1].action, failed[1].file, failed[1].error.message], ['export', 'Stemma Test (.stemma.zip)', 'The files are too large for one zip']);
  await fs.write(glif, damaged.slice(0, damaged.length / 2));
  await made[0].onclick(); await settled();
  assert.deepEqual(made.map((b) => b.textContent), ['Stemma Test (open)'], 'it opens again, and the row goes');
});
