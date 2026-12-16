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
    const digest = answer();
    const font = createSampleFont();
    const session = createSession({ font: createSampleFont(), glyph: 'n' });
    const atOpen = await hashes(async () => {
      session.loadFont(font, { digest });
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
