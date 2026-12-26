#!/usr/bin/env node
// A save in Safari's engine, read back from the browser's storage (docs/design/stemma-project-folder.md, decision of
// 25 December 2026). Safari's createWritable() writes the whole buffer behind a view, so every glyph's file once held
// most of the font; Chromium does not. Needs Playwright's WebKit (npx playwright install webkit). Start the server first,
// replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/webkit-save-smoke.cjs [url]
// It saves the sample project under a new name, reads every glyph file from storage and checks that each holds one glyph
// and no two the same one, and takes the project out of storage again.

const { webkit } = require('playwright');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const url = process.argv[2] ?? 'http://localhost:5173/';
const fail = (/** @type {string} */ msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const check = (/** @type {unknown} */ cond, /** @type {string} */ msg) => (cond ? console.log('ok', msg) : fail(msg));

/** Every .glif in the browser's storage: its path, its size and the glyph names it opens. */
const glifs = async () => {
  /** @type {{ path: string, size: number, names: string[] }[]} */
  const out = [];
  const walk = async (/** @type {any} */ dir, /** @type {string} */ at) => {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') { await walk(h, `${at}/${name}`); continue; }
      if (!name.endsWith('.glif')) continue;
      const f = await h.getFile(), text = await f.text();
      out.push({ path: `${at}/${name}`, size: f.size, names: [...text.matchAll(/<glyph name="([^"]*)"/g)].map((m) => m[1]) });
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  return out;
};

(async () => {
  // Storage in WebKit needs a profile on disk.
  const profile = mkdtempSync(join(tmpdir(), 'stemma-webkit-save-'));
  const browser = await webkit.launchPersistentContext(profile, {});
  try {
    const page = await browser.newPage();
    await page.goto(url);
    await page.waitForFunction(() => /** @type {any} */ (window).stemma?.session?.font);
    // This WebKit keeps storage from one run to the next, whatever the profile, so the name is new and only its files count.
    const name = `Webkit Smoke ${Date.now()}`;
    await page.evaluate((n) => /** @type {any} */ (window).stemma.session.tools.project({ action: 'copy', name: n }, { by: 'person' }), name);
    const files = (await page.evaluate(glifs)).filter((f) => f.path.includes(`/${name.replaceAll(' ', '')}.stemma/`));
    check(files.length > 0, `the save wrote ${files.length} glyph files`);
    const wrong = files.filter((f) => f.names.length !== 1);
    check(!wrong.length, `each holds one glyph${wrong.length ? `; ${wrong[0].path} holds ${wrong[0].names.length} in ${wrong[0].size} bytes` : ''}`);
    const folder = (/** @type {{ path: string }} */ f) => f.path.slice(0, f.path.lastIndexOf('/'));
    check(new Set(files.map((f) => `${folder(f)} ${f.names[0]}`)).size === files.length, 'and no two in one folder hold the same glyph');
    const [, projects, id] = files[0]?.path.split('/') ?? [];
    if (projects === 'projects' && id) await page.evaluate(async ([dir, own]) => (await (await navigator.storage.getDirectory()).getDirectoryHandle(dir)).removeEntry(own, { recursive: true }), [projects, id]);
  } finally { await browser.close(); rmSync(profile, { recursive: true, force: true }); }
})().catch((err) => fail(err.stack ?? String(err)));
