#!/usr/bin/env node
// The message over the canvas (src/ui/canvasNote.js; docs/design/originals.md, "What is told"), in the browser at 1280 px: what the
// first save kept in originals/ and that a zip holds it, read whole in Letter and in Proof, in the light and the dark theme.
// Needs Playwright's Chromium (npx playwright install chromium). Start the server first (npm start), then:
//   node scripts/canvas-note-smoke.cjs [url] [folder for screenshots]
const { chromium } = require('playwright');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { tmpdir } = require('node:os');

const N = 'sources/StemmaTest-Light.ufo/glyphs/n.glif';

/** The sample font's project folder with a comment in one glyph, on disk. */
async function madeProject(dir) {
  const { createMemoryFS } = await import('../src/store/fs.js');
  const { saveProject } = await import('../src/store/project.js');
  const { createSampleFont } = await import('../src/data/sampleFont.js');
  const fs = createMemoryFS();
  await saveProject(fs, createSampleFont());
  for (const [p, d] of fs.files) {
    if (p.includes('/cache/')) continue;
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), p.endsWith(N) ? new TextDecoder().decode(d).replace('<outline>', '<!-- mine --><outline>') : d);
  }
  return join(dir, 'StemmaTest.stemma');
}

let failed = 0;
const check = (ok, what, got) => { console.log(`${ok ? 'ok' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };

(async () => {
  const url = process.argv[2] ?? 'http://localhost:5173/', shots = process.argv[3];
  const dir = mkdtempSync(join(tmpdir(), 'stemma-note-'));
  const browser = await chromium.launch();
  try {
    const project = await madeProject(dir);
    for (const scheme of ['light', 'dark']) for (const scene of ['letter', 'proof']) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, acceptDownloads: true });
      const page = await context.newPage(), errors = [], at = `${scene}, ${scheme}`;
      page.on('pageerror', (e) => errors.push(e.message));
      /** What a person can read of the message, and of the status line up to where it is cut. */
      const read = () => page.evaluate(() => {
        const note = document.querySelector('.canvas-note:not([hidden])'), text = note?.querySelector('[data-text]');
        const box = note?.getBoundingClientRect(), wrap = document.getElementById('canvas-wrap').getBoundingClientRect();
        const line = document.getElementById('status'), edge = line.getBoundingClientRect().right, r = document.createRange();
        let shown = 0;
        for (const t = line.firstChild; t && shown < t.length; shown++) { r.setStart(t, shown); r.setEnd(t, shown + 1); if (r.getBoundingClientRect().right > edge) break; }
        const hit = box && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return {
          text: text?.textContent ?? null, whole: !!text && text.scrollWidth <= text.clientWidth + 1 && text.scrollHeight <= text.clientHeight + 1,
          inside: !!box && box.left >= wrap.left && box.right <= wrap.right && box.top >= wrap.top && box.bottom <= wrap.bottom, onTop: !!hit && note.contains(hit),
          live: note?.closest('[role="status"]')?.id ?? null, mark: !!note?.querySelector('.warn-mark'),
          status: line.checkVisibility() ? line.textContent.slice(0, shown) : null,
          problems: [window.stemma.problems?.list?.().length ?? 0, document.querySelector('#problems-bell .badge').hidden, document.getElementById('problem-notice').hidden],
        };
      });
      const told = async (what, body, lead) => {
        await page.waitForSelector('.canvas-note:not([hidden])', { timeout: 8000 }).catch(() => {});
        const r = await read();
        check(body.test(r.text ?? '') && r.whole && r.inside && r.onTop, `${at}: ${what} is told over the canvas and read whole`, r);
        check(r.live === 'canvas-note' && !r.mark && r.problems[1] && r.problems[2], `${at}: it is announced, and is no problem`, r);
        if (scene === 'letter') check(lead.test(r.status ?? ''), `${at}: the status line says so where it can be read`, r.status);
      };
      await page.goto(url);
      await page.waitForFunction(() => window.stemma?.session?.font && window.stemma?.files);
      const live = await page.evaluate(() => document.getElementById('canvas-note')?.checkVisibility() ?? null);
      check(live === true, `${at}: the live region is there before a message is`, live);
      await page.setInputFiles('[data-act="dir-input"]', project);
      await page.waitForFunction(() => window.stemma.session.font.project?.manifest?.id);
      await page.click(`button[data-scene="${scene}"]`);
      await page.evaluate(() => { window.stemma.session.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { glyph: 'n', why: 'wider' }); });
      await page.keyboard.press('ControlOrMeta+s');
      await told('what the save kept', /^This save left out parts of 1 file .* 1 file is kept as it was in originals\/\. Git ignores that folder; a cloud folder or an upload does not\./, /^1 file kept as it was in originals\//);
      if (shots) await page.screenshot({ path: join(shots, `note-save-${scene}-${scheme}.png`) });
      if (scene === 'letter') for (const other of ['line', 'masters', 'grid', 'table', 'letter']) {
        await page.click(`button[data-scene="${other}"]`);
        await page.waitForTimeout(300);
        const r = await read();
        check(r.whole && r.inside && r.onTop, `${at}: it is still there and read whole in ${other}`, r);
      }
      // From the keyboard: Escape on its button closes it, and the focus goes back.
      await page.focus('#problems-bell');
      await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('.canvas-note button'))?.focus());
      await page.keyboard.press('Escape');
      const after = await page.evaluate(() => [document.querySelector('.canvas-note')?.hidden, document.activeElement?.id]);
      check(after[0] === true && after[1] === 'problems-bell', `${at}: Escape closes it and gives the focus back`, after);
      await page.click('.app-menu summary');
      await Promise.all([page.waitForEvent('download'), page.click('[data-format="zip"]')]);
      await told('what the zip holds', /^This zip holds 1 file in originals\/, .* can read it\.$/, /^Exported StemmaTest\.stemma\.zip · This zip holds 1 file in originals\//);
      if (shots) await page.screenshot({ path: join(shots, `note-zip-${scene}-${scheme}.png`) });
      // An error's notice stands under it; neither covers the other.
      await page.evaluate(() => { setTimeout(() => { throw new Error('made for the smoke'); }); });
      await page.waitForSelector('#problem-notice:not([hidden])');
      const [note, error] = await page.evaluate(() => ['.canvas-note', '#problem-notice'].map((q) => { const b = document.querySelector(q)?.getBoundingClientRect(); return b && [b.top, b.bottom]; }));
      check(!!note?.[1] && note[1] <= error[0], `${at}: an error's notice and the message do not cover each other`, [note, error]);
      check(errors.splice(0).join() === 'made for the smoke', `${at}: only the error made here`);
      await page.click('.canvas-note button', { timeout: 2000 }).catch(() => {});
      check(await page.evaluate(() => document.querySelector('.canvas-note')?.hidden === true), `${at}: its button closes it`);
      // Another project ends it.
      await page.click('.app-menu summary');
      await Promise.all([page.waitForEvent('download'), page.click('[data-format="zip"]')]);
      await page.waitForSelector('.canvas-note:not([hidden])', { timeout: 8000 }).catch(() => {});
      const up = await page.evaluate(() => { const n = document.querySelector('.canvas-note'); return n && !n.hidden; });
      const was = await page.evaluate(() => window.stemma.session.font.project.manifest.id);
      await page.evaluate(() => window.stemma.run('new Another --discard'));
      check(up && await page.evaluate((id) => window.stemma.session.font.project?.manifest?.id !== id && document.querySelector('.canvas-note').hidden, was), `${at}: another project takes it away`);
      check(!errors.length, `${at}: no page errors`, errors);
      await context.close();
    }
  } finally { await browser.close(); rmSync(dir, { recursive: true, force: true }); }
  if (failed) process.exitCode = 1; else console.log('ok canvas note smoke');
})().catch((e) => { console.error('FAIL', e.message); process.exitCode = 1; });
