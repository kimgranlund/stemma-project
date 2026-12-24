#!/usr/bin/env node
// Open and export time budget in the browser (GitHub issue #190,
// docs/design/stemma-project-folder.md). Needs Playwright's Chromium (npx
// playwright install chromium). Start the server first (npm start), or run
// npm run smoke:timing, which starts it
//   node scripts/perf-smoke.cjs [url] [glyphCount] [file.glyphs]
// With no file it builds a family the size of Work Sans: every outline glyph of
// test/fixtures/glyphs/GlyphsUnitTestSans3.glyphs (three masters) cloned under
// new names until the font holds glyphCount glyphs (default 1400). It opens the
// file through the Glyphs input, then exports otf, ttf and the variable font
// from the store worker, prints each time and fails above the budget: open
// under 5 s, each export under 10 s. It also counts reads of the step log's
// scrollHeight during the open (docs/design/opening-compiled-fonts.md, decision of 16
// December 2026): a read forces a layout of the whole page, so the open reads none.

const { chromium } = require('playwright');
const { readFileSync, writeFileSync, mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const BUDGET = { open: 5000, export: 10000 };

// Split the top-level entries of the `glyphs = ( … );` list of a Glyphs 3 file.
function glyphEntries(text) {
  const start = text.indexOf('\nglyphs = (\n') + '\nglyphs = (\n'.length;
  const entries = [];
  let depth = 0, from = start, inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) { if (c === '\\') i++; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === '{' || c === '(') { if (depth === 0) from = i; depth++; }
    else if (c === '}' || c === ')') {
      if (depth === 0) return { start, end: i, entries }; // the list's own ')'
      if (--depth === 0) entries.push(text.slice(from, i + 1));
    }
  }
  throw new Error('glyphs list not closed');
}

function bigFamily(glyphCount) {
  const text = readFileSync(join(__dirname, '../test/fixtures/glyphs/GlyphsUnitTestSans3.glyphs'), 'utf8');
  const { start, end, entries } = glyphEntries(text);
  const outline = entries.filter((e) => /\nnodes = \(/.test(e) && !/\nglyphname = "?_/.test(e));
  if (!outline.length) throw new Error('perf-smoke: no outline glyphs found in the fixture to clone');
  const out = [...entries];
  for (let n = 1; out.length < glyphCount; n++) {
    for (const e of outline) {
      if (out.length >= glyphCount) break;
      out.push(e.replace(/\nglyphname = "?([^";\n]+)"?;/, (_, name) => `\nglyphname = "${name}.c${n}";`).replace(/\nunicode = [^;]+;/, ''));
    }
  }
  return `${text.slice(0, start)}${out.join(',\n')}\n${text.slice(end)}`.replace(/\nfamilyName = [^;]+;/, '\nfamilyName = "Perf Sans";');
}

// The step log keeps its newest line in view with no read: its first lines sit at its top when they are few, and
// its last line is in view when they overflow.
async function logLayout(page, fail) {
  await page.click('#tab-changes');
  const edit = (n) => page.evaluate((n) => {
    const s = window.stemma.session, name = Object.keys(s.font.glyphs)[0], m = s.font.masters[0].id;
    for (let i = 0; i < n; i++) s.tools.edit([{ op: 'setWidth', args: { width: s.font.glyphs[name].layers[m].width + 1 } }], { glyph: name });
  }, n);
  const box = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => {
    const log = document.getElementById('log'), text = document.createRange();
    text.selectNodeContents(log);
    const style = getComputedStyle(log), a = log.getBoundingClientRect(), b = text.getBoundingClientRect();
    r({ count: log.textContent.split('\n').filter(Boolean).length, topGap: b.top - a.top - parseFloat(style.paddingTop) - parseFloat(style.borderTopWidth),
      bottomGap: a.bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth) - b.bottom, overflow: log.scrollHeight > log.clientHeight });
  })));
  // The log is only as tall as its lines, so give it free space while the few lines are measured: without it the
  // wrapper's auto margin has nothing to act on and the check could not fail.
  await page.evaluate(() => { window.stemma.session.state.log.length = 0; document.getElementById('log').style.minBlockSize = '20em'; });
  await edit(3);
  const few = await box();
  if (few.count < 3 || Math.abs(few.topGap) > 1) fail(`the lines of three edits should sit at the log's top when it has free space: ${JSON.stringify(few)}`);
  await page.evaluate(() => { document.getElementById('log').style.minBlockSize = ''; });
  await edit(12);
  const many = await box();
  if (!many.overflow || many.bottomGap < -1) fail(`the newest log line should be in view when the lines overflow: ${JSON.stringify(many)}`);
  else console.log(`ok step log: few lines at the top (${few.count} lines), the newest in view when they overflow (${many.count} lines)`);
}

(async () => {
  const url = process.argv[2] ?? 'http://localhost:5173/';
  const glyphCount = Number(process.argv[3] ?? 1400);
  let file = process.argv[4];
  if (!file) {
    file = join(mkdtempSync(join(tmpdir(), 'stemma-perf-')), 'PerfSans.glyphs');
    writeFileSync(file, bigFamily(glyphCount));
  }
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
  // A time limit missed and nothing else wrong exits 3, which timing-smokes.mjs tries once more.
  const slow = (msg) => { console.error('FAIL', msg); process.exitCode ||= 3; };
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session?.font && window.stemma?.files);
  const before = await page.evaluate(() => window.stemma.session.font.project?.manifest?.id ?? null);

  // Count reads of #log's scrollHeight, the forced layout the open used to pay for (a spy on the getter, scoped to #log).
  await page.evaluate(() => {
    const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
    window.__logReads = 0;
    Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get() { if (this.id === 'log') window.__logReads++; return own.get.call(this); } });
  });

  let t = Date.now();
  await page.setInputFiles('[data-act=glyphs-input]', file);
  await page.waitForFunction((b) => (window.stemma.session.font.project?.manifest?.id ?? null) !== b, before, { timeout: 120000 });
  const open = Date.now() - t;
  const logReads = await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(window.__logReads))));
  console.log(`step log scrollHeight reads during the open: ${logReads}`);
  if (logReads) fail(`the open read #log's scrollHeight ${logReads} time(s), forcing a layout; expected none`);
  const info = await page.evaluate(() => {
    const f = window.stemma.session.font;
    return { glyphs: (f.glyphOrder ?? Object.keys(f.glyphs ?? {})).length, masters: (f.masters ?? []).length };
  });
  console.log(`open ${open} ms (${info.glyphs} glyphs, ${info.masters} masters)`);
  if (open > BUDGET.open) slow(`open took ${open} ms, budget ${BUDGET.open} ms`);
  if (!file.includes(process.argv[4] ?? '\0') && info.glyphs < glyphCount) fail(`opened ${info.glyphs} glyphs, expected ${glyphCount}`);

  for (const format of ['otf', 'ttf', 'variable']) {
    t = Date.now();
    const r = await page.evaluate(async (format) => {
      try {
        const out = await window.stemma.files.store.exportFile({ projectId: window.stemma.session.font.project.manifest.id, format, options: { masters: true } });
        return { bytes: out.bytes?.length ?? 0, files: out.files?.length ?? null };
      } catch (e) { return { error: e.message }; }
    }, format);
    const ms = Date.now() - t;
    if (r.error) { fail(`export ${format}: ${r.error}`); continue; }
    console.log(`export ${format} ${ms} ms (${r.bytes ? `${r.bytes} bytes` : `${r.files} files`})`);
    if (ms > BUDGET.export) slow(`export ${format} took ${ms} ms, budget ${BUDGET.export} ms`);
  }
  await logLayout(page, fail);
  if (errors.length) fail(`page errors: ${errors.join('; ')}`);
  await browser.close();
  if (!process.exitCode) console.log('ok perf smoke within budget');
})();
