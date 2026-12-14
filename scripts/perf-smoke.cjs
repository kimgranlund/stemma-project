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
// under 5 s, each export under 10 s.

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
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session?.font && window.stemma?.files);
  const before = await page.evaluate(() => window.stemma.session.font.project?.manifest?.id ?? null);

  let t = Date.now();
  await page.setInputFiles('[data-act=glyphs-input]', file);
  await page.waitForFunction((b) => (window.stemma.session.font.project?.manifest?.id ?? null) !== b, before, { timeout: 120000 });
  const open = Date.now() - t;
  const info = await page.evaluate(() => {
    const f = window.stemma.session.font;
    return { glyphs: (f.glyphOrder ?? Object.keys(f.glyphs ?? {})).length, masters: (f.masters ?? []).length };
  });
  console.log(`open ${open} ms (${info.glyphs} glyphs, ${info.masters} masters)`);
  if (open > BUDGET.open) fail(`open took ${open} ms, budget ${BUDGET.open} ms`);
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
    if (ms > BUDGET.export) fail(`export ${format} took ${ms} ms, budget ${BUDGET.export} ms`);
  }
  if (errors.length) fail(`page errors: ${errors.join('; ')}`);
  await browser.close();
  if (!process.exitCode) console.log('ok perf smoke within budget');
})();
