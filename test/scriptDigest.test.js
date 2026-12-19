// The saved script's "# from" digest is taken when a saved file first needs it, not when a font opens
// (docs/design/opening-compiled-fonts.md, decision of 16 December 2026; src/agent/script.js digestLater):
// opening hashes nothing, and the digest taken late equals the one an eager pass took at the open,
// after every call of evals/geometric.json and after glyph ids are filled in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSession } from '../src/agent/session.js';
import { digestLater } from '../src/agent/script.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { modelDigest } from '../src/core/digest.js';
import { ensureGlyphIds } from '../src/core/ids.js';
import { loadCases, runCase } from '../evals/run.mjs';
import { createMemoryFS } from '../src/store/fs.js';
import { createProjectStore } from '../src/store/store.js';
import { createFileService } from '../src/store/files.js';
import { runCommand } from '../src/agent/cli.js';

/** A saved project, and a session whose store (one that remembers, as the worker's does) notes the requests of a reopen. */
async function reopening() {
  const store = createProjectStore(createMemoryFS(), { remember: true, locks: null });
  /** @type {string[]} */
  const asked = [];
  /** @type {Promise<string | null>[]} */
  const digests = [];
  const noting = { ...store };
  for (const m of ['readFiles', 'save', 'digest']) noting[m] = (/** @type {any} */ a) => { asked.push(m); const r = store[m](a); if (m === 'digest') digests.push(r.then((/** @type {any} */ d) => d.digest)); return r; };
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  let t = 1765465200000;
  const files = createFileService({ store: noting, session, download: () => {}, now: () => (t += 1000), newSessionId: () => 'test0001' });
  const run = (/** @type {string} */ line) => runCommand(session, line);
  await run('edit moveNodes ids=n2 dx=10 dy=0 -- Widen');
  await run('save');
  const name = (await run('projects'))[0].name;
  asked.length = 0;
  return { session, files, run, asked, digests, open: () => run(`open "${name}"`) };
}

test('a reopen asks for the font\'s digest once, after everything the opening reads', async () => {
  const { session, run, asked, digests, open } = await reopening();
  await open();
  assert.ok(asked.filter((m) => m === 'readFiles').length >= 3, asked.join());
  assert.equal(asked.indexOf('digest'), asked.length - 1, `the digest is the last request: ${asked.join()}`);
  const eager = await modelDigest({ ...session.font, project: null });
  await run('edit moveNodes ids=n2 dx=1 dy=0 -- After');
  await run('save');
  assert.equal(asked.filter((m) => m === 'digest').length, 1);
  assert.deepEqual(await Promise.all(digests), [eager]);
});

test('a save while the project is still opening asks for the digest first, and waits on nothing that waits on it', async () => {
  for (const edit of [true, false]) {
    const { session, files, run, asked, digests, open } = await reopening();
    let eager = null;
    files.hooks.afterOpen.unshift(async () => {
      eager = await modelDigest({ ...session.font, project: null });
      if (edit) await run('edit moveNodes ids=n2 dx=1 dy=0 -- During the open');
      await files.save();
    });
    await open();
    assert.ok(asked.indexOf('digest') < asked.indexOf('save'), asked.join());
    assert.deepEqual(await Promise.all(digests), [eager], 'the worker still held the font as it was opened');
  }
});

/** Count SHA-256 passes (Web Crypto's digest) while fn runs. */
async function hashes(fn) {
  const subtle = globalThis.crypto.subtle;
  const digest = subtle.digest;
  let n = 0;
  subtle.digest = function (...a) { n++; return digest.apply(this, a); };
  try { await fn(); } finally { subtle.digest = digest; }
  return n;
}

test('a new session and opening a font take no digest of the model', async () => {
  const n = await hashes(async () => {
    const session = createSession({ font: createSampleFont(), glyph: 'n' });
    session.loadFont(createSampleFont());
    await new Promise((r) => setTimeout(r, 0));
  });
  assert.equal(n, 0);
  // The worker's digest answered null, or failed: the open still hashes nothing, and the first saved
  // file takes the digest here, of the font opened.
  for (const answer of [() => Promise.resolve(null), () => Promise.reject(new Error('worker gone'))]) {
    const font = createSampleFont();
    const session = createSession({ font: createSampleFont(), glyph: 'n' });
    const atOpen = await hashes(async () => {
      session.loadFont(font, { digest: answer });
      await new Promise((r) => setTimeout(r, 0));
    });
    assert.equal(atOpen, 0, 'no digest at the open when the worker answers null or fails');
    const eager = await modelDigest({ ...session.font, project: null });
    session.canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n2'], dx: 4, dy: 0 } }], 'Drag');
    const file = await session.scriptFile({ project: null });
    assert.equal(/^# from (\S+)$/m.exec(file?.text ?? '')?.[1], eager, 'the saved file starts from the font opened');
  }
});

test('a digest taken late is the one taken at the start, though glyph ids were filled in place since', async () => {
  const font = createSampleFont();
  for (const g of Object.values(font.glyphs)) delete g.id;
  const eager = await modelDigest({ ...font, project: null });
  const later = digestLater(font);
  assert.ok(ensureGlyphIds(font) > 0, 'ids were filled on the same glyph records');
  assert.equal(await later(), eager);
  assert.notEqual(await modelDigest({ ...font, project: null }), eager, 'the fill changed the font\'s digest');
});

test('after every call of the geometric evals, the saved script starts from the digest the font had when it opened', async () => {
  let checked = 0;
  const wrong = [];
  for (const c of loadCases()) {
    let session = null, eager = null;
    await runCase(c, {
      beforeCall: (s) => {
        if (session) return;
        session = s;
        // The font as it is before the first scored call opens again, so the script starts from it.
        s.loadFont(s.font);
        eager = modelDigest({ ...s.font, project: null });
      },
    });
    if (!session) continue;
    ensureGlyphIds(session.font);
    const file = await session.scriptFile({ project: null });
    if (!file) continue;
    checked++;
    const from = /^# from (\S+)$/m.exec(file.text)?.[1];
    if (from !== await eager) wrong.push(c.id);
  }
  assert.ok(checked > 250, `${checked} cases saved a script`);
  assert.deepEqual(wrong, []);
});
