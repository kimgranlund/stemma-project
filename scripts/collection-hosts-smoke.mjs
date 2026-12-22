// #830 offline host parity. Run with Playwright Chromium installed. Route app modules from this
// checkout in memory, with no dev server, model key, font cache or external network requests.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { openHost } from '../bin/host.mjs';
import { hostCollection, projectWith, snapshot } from '../test/fixtures/hostCollection.js';

const base = await mkdtemp(join(tmpdir(), 'stemma-hosts-'));
const origin = 'http://localhost:5173';
const blocked = [];
async function browser(action, input) {
  const context = await chromium.launchPersistentContext(join(base, 'profile'), { serviceWorkers: 'block' });
  try {
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div></div>' });
        if (/^\/src\/[a-z0-9./_-]+\.(js|json)$/i.test(url.pathname)) {
          const body = await readFile(new URL('..' + url.pathname, import.meta.url));
          return route.fulfill({ body, contentType: url.pathname.endsWith('.js') ? 'text/javascript' : 'application/json' });
        }
      }
      blocked.push(url.pathname);
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(async () => {
      const { createSession } = await import('/src/agent/session.js');
      const { createSampleFont } = await import('/src/data/sampleFont.js');
      const { mountFileControls } = await import('/src/ui/fileMenu.js');
      const { browserCollections } = await import('/src/ui/browserCollections.js');
      const session = createSession({ font: createSampleFont(), glyph: 'n' });
      const { files, store } = mountFileControls({ session, el: document.querySelector('div') });
      Object.assign(window, { files, store, registry: session.numerals, operator: browserCollections() });
    });
    return await page.evaluate(action, input);
  } finally {
    await context.close();
  }
}

try {
  const { root, pin, files, approval, row } = await hostCollection(base);
  const { folder } = await projectWith(base, pin);
  process.env.STEMMA_COLLECTIONS = root;
  const original = await snapshot(folder);
  const { session } = await openHost({ folder });
  const expected = session.numerals.observations(pin);
  assert.deepEqual(expected, [row]);
  const first = await browser(async ({ pin, approval, slots, project }) => {
    const unpack = list => list.map(([path, bytes]) => [path, Uint8Array.from(bytes)]);
    const pkg = { pin, files: new Map(unpack(slots)) };
    const { browserCollections } = await import('/src/ui/browserCollections.js');
    await operator.install(pkg, approval);
    const pending = operator.install(pkg, approval);
    browserCollections().revoke(pin.digest);
    let revoked = false;
    try { await pending; } catch (error) { revoked = /revoked/.test(error.message); }
    if (!revoked) throw new Error('A revoked installation finished');
    try { operator.collectionContext(pin); throw new Error('A stale grant returned'); }
    catch (error) { if (!/No trusted approval/.test(error.message)) throw error; }
    await operator.install(pkg, approval);
    const { problems } = await files.openFiles({ files: unpack(project), name: 'Fixture.stemma' });
    const rows = registry.observations(pin);
    const saved = await store.readFiles({ projectId: files.projectId, prefix: '', bytes: true });
    return { problems, project: files.projectId, pins: registry.pins, rows, cursor: registry.cursorScope,
      saved: saved.map(([path, bytes]) => [path, Array.from(bytes)]) };
  }, { pin, approval, slots: [...files].map(([k, v]) => [k, [...v]]), project: original.map(([k, v]) => [k, [...v]]) });
  assert.deepEqual(first.problems, []);
  assert.deepEqual(first.pins, [pin]);
  assert.deepEqual(first.rows, expected);
  assert.ok(first.saved.length);
  const second = await browser(async ({ pin, project, cursor, id }) => {
    const { problems } = await files.open({ project });
    let stale = false, revoked = false;
    try { registry.assertCursor(cursor); } catch { stale = true; }
    const rows = registry.observations(pin);
    const rgba = [...registry.preview(pin, id).rgba];
    const saved = await store.readFiles({ projectId: project, prefix: '', bytes: true });
    operator.revoke(pin.digest);
    try { registry.preview(pin, id); } catch { revoked = true; }
    const denied = await files.open({ project });
    await operator.remove(pin.digest);
    const remaining = await store.readCollection({ digest: pin.digest, limits: { observations: 1, bytes: 16384 } });
    return { problems, rows, rgba, stale, revoked, pins: registry.pins, denied: denied.problems, remaining: remaining.size,
      saved: saved.map(([path, bytes]) => [path, Array.from(bytes)]) };
  }, { pin, project: first.project, cursor: first.cursor, id: row.id });
  assert.deepEqual(second.problems, []);
  assert.deepEqual(second.rows, expected);
  assert.deepEqual(second.pins, [pin]);
  assert.deepEqual(second.rgba, [...session.numerals.preview(pin, row.id).rgba]);
  assert.ok(second.stale && second.revoked);
  assert.match(second.denied[0].problem, /approval/);
  assert.equal(second.remaining, 0);
  assert.deepEqual(second.saved, first.saved);
  assert.deepEqual(await snapshot(folder), original);
  assert.deepEqual(blocked, []);
  console.log('Offline Node and Chromium matched across restart. Stale cursor, revocation, removal and unchanged project bytes verified.');
} finally {
  await rm(base, { recursive: true, force: true });
}
