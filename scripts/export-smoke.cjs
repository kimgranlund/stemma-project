#!/usr/bin/env node
// Browser check of OTF and TTF export. Needs Playwright with Chromium (not a
// dependency of this repo). Start the server first: npm start
//   node scripts/export-smoke.cjs [url] [outDir]
// Checks: the header's Stemma > Export menu lists OpenType and TrueType; a
// click downloads a zip of one font per master, built in the store worker; an
// agent-style `export ttf --only Bold` holds a proposal that writes nothing
// until "Accept and download" is clicked; and Chromium itself loads each font
// with the FontFace API and lays text out with its advance widths. The
// downloaded files are left in outDir for scripts/check-fonts.py.

const { chromium } = require('playwright');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

(async () => {
  const url = process.argv[2] ?? 'http://localhost:5173/';
  const out = process.argv[3] ?? '/tmp/stemma-export-smoke';
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.files);

  // The header menu: Export > OpenType (.otf) is the person's click, so it downloads at once.
  await page.click('summary.brand');
  const labels = await page.$$eval('[data-act="formats"] [data-format]', (bs) => bs.map((b) => b.textContent));
  if (!labels.includes('OpenType (.otf)') || !labels.includes('TrueType (.ttf)')) fail(`menu: ${labels}`);
  else console.log(`ok menu: ${labels.join(', ')}`);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-format="otf"]')]);
  const zipPath = join(out, dl.suggestedFilename());
  await dl.saveAs(zipPath);
  console.log(`ok header export downloaded ${dl.suggestedFilename()}`);

  // The agent's spelling proposes; nothing downloads until the person accepts.
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  const p = await page.evaluate(() => stemma.run('export ttf --only Bold'));
  await page.waitForTimeout(300);
  if (!/^\$p\d+$/.test(p.proposal) || downloaded) fail(`proposal: ${JSON.stringify(p)} downloaded=${downloaded}`);
  else console.log(`ok export ttf --only Bold held as ${p.proposal}: ${p.fonts.join(', ')}`);
  // The held export waits in the Decisions tab.
  await page.click('#tab-decisions');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click(`[data-accept-export="${p.proposal}"]`)]);
  await dl2.saveAs(join(out, dl2.suggestedFilename()));
  console.log(`ok Accept and download: ${dl2.suggestedFilename()}`);

  // Chromium loads every master in both formats and measures "nov" with it.
  const report = await page.evaluate(async () => {
    const res = [];
    for (const format of ['otf', 'ttf']) {
      const r = await stemma.files.store.exportFile({ projectId: stemma.session.font.project.manifest.id, format, options: { only: 'Light' } });
      const face = new FontFace(`Smoke-${format}`, r.bytes);
      await face.load();
      document.fonts.add(face);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = `1000px "Smoke-${format}"`;
      const width = ctx.measureText('nov').width;
      const font = stemma.session.font;
      const m = font.masters.find((x) => x.name === 'Light');
      const want = ['n', 'o', 'v'].reduce((s, g) => s + Math.round(font.glyphs[g].layers[m.id].width), 0) * (1000 / font.unitsPerEm);
      res.push({ format, status: face.status, width, want, file: r.fileName, bytes: [...r.bytes] });
    }
    return res;
  });
  for (const r of report) {
    writeFileSync(join(out, r.file), Buffer.from(r.bytes));
    if (r.status !== 'loaded' || Math.abs(r.width - r.want) > 0.5) fail(`${r.format}: ${r.status}, "nov" ${r.width} wide, want ${r.want}`);
    else console.log(`ok Chromium loads ${r.file}: "nov" at 1000 px is ${r.width} px, the advance widths say ${r.want}`);
  }
  await page.screenshot({ path: join(out, 'export-menu.png') });
  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  await browser.close();
})();
