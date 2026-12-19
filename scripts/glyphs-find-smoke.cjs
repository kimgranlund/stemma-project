#!/usr/bin/env node
// Glyphs and Find panes smoke test (docs/design/screen-layout.md, the rail panes).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/glyphs-find-smoke.cjs [url]
// In the light and the dark theme it checks: the Glyphs header counts the glyphs; the filter narrows the cells by
// part of a name, by a character and by U+ code point, the header says how many it leaves, a filter that matches
// nothing says so, and Escape clears it; Find runs a find from its Run button, lists the matches as a row per glyph
// with its count, and each row opens the glyph and selects its matches in the master in view, also after another row; a command that is not a
// find hides the matches; an example row fills the field with its whole line; there are no page errors; and all
// visible text keeps 4.5:1 contrast.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');
const { contrastReport } = require('./smoke-contrast.cjs');

const url = process.argv[2] ?? 'http://localhost:5173/';
let failed = 0;
const fail = (msg) => { failed++; console.error(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok ${msg}`);
const check = (cond, msg, detail = '') => (cond ? ok(msg) : fail(`${msg}${detail ? ` (${detail})` : ''}`));

async function run(browser, scheme) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session?.font);
  const contrast = async (pane) => {
    const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5);
    check(!low.length, `${scheme}: contrast with ${pane} open`, low.map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`).join('; '));
  };
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  // Glyphs: the count, then the filter.
  await openPane(page, 'glyphs');
  await page.waitForSelector('#glyph-list [data-glyph]');
  const G = '[data-pane="glyphs"]';
  const state = () => page.evaluate((sel) => ({
    count: document.querySelector(`${sel} .pane-count`)?.textContent,
    cells: [...document.querySelectorAll('#glyph-list [data-glyph]')].map((c) => c.dataset.glyph).join(' '),
    none: document.querySelector('.glyph-filter-empty').checkVisibility(),
  }), G);
  const total = await page.evaluate(() => Object.keys(window.stemma.session.font.glyphs).length);
  const all = await state();
  check(all.count === String(total) && all.cells.split(' ').length === total && !all.none, `${scheme}: Glyphs counts its glyphs in the header`, JSON.stringify(all));
  const filtered = async (q) => { await page.fill('#glyph-filter', q); await frames(); return state(); };
  const byName = await filtered('O');
  const byChar = await filtered('v');
  const byCode = await filtered('U+006E');
  check(byName.cells === 'o' && byName.count === `1 of ${total}` && byChar.cells === 'v' && byCode.cells === 'n', `${scheme}: the filter narrows by name, character and code point`, JSON.stringify([byName, byChar, byCode]));
  const nothing = await filtered('zz');
  check(nothing.cells === '' && nothing.none && nothing.count === `0 of ${total}`, `${scheme}: a filter that matches nothing says so`, JSON.stringify(nothing));
  await page.press('#glyph-filter', 'Escape');
  await frames();
  const cleared = await state();
  check(await page.inputValue('#glyph-filter') === '' && cleared.count === String(total), `${scheme}: Escape clears the filter`, JSON.stringify(cleared));
  await contrast('Glyphs');

  // Find: Run, the matches, a row that opens and selects.
  await openPane(page, 'find');
  await page.fill('#cli-input', 'find all / all >> corner[sharp]');
  await page.click('[data-cli-run]');
  await page.waitForSelector('#find-matches:not([hidden]) [data-find-glyph]');
  const matches = await page.evaluate(() => ({
    count: document.querySelector('#find-matches .section-count')?.textContent,
    rows: [...document.querySelectorAll('#find-matches [data-find-glyph]')].map((b) => `${b.dataset.findGlyph}:${b.querySelector('.row-value')?.textContent}`).join(' '),
  }));
  check(matches.count === '20 in 2 glyphs' && matches.rows === 'n:7 of 14 v:3 of 6', `${scheme}: Find lists a find's matches as a row per glyph`, JSON.stringify(matches));
  await page.click('#find-matches [data-find-glyph="v"]');
  await frames();
  const picked = await page.evaluate(() => ({ glyph: window.stemma.session.state.glyph, selected: [...window.stemma.session.state.selection].sort().join(' ') }));
  check(picked.glyph === 'v' && picked.selected === 'n4 n6 n8', `${scheme}: a match row opens the glyph and selects its matches in the master in view`, JSON.stringify(picked));
  await page.click('#find-matches [data-find-glyph="n"]');
  await frames();
  const second = await page.evaluate(() => ({ glyph: window.stemma.session.state.glyph, selected: window.stemma.session.state.selection.size }));
  check(second.glyph === 'n' && second.selected === 7, `${scheme}: a second match row still selects its glyph's matches`, JSON.stringify(second));
  await contrast('Find with matches');
  await page.fill('#cli-input', 'help moveHandle');
  await page.press('#cli-input', 'Enter');
  await page.waitForFunction(() => /moveHandle/.test(document.querySelector('#cli-out')?.textContent ?? ''));
  check(await page.isHidden('#find-matches'), `${scheme}: a command that is not a find hides the matches`);
  const example = await page.evaluate(() => { const b = document.querySelector('#examples .row-pick'); b.click(); return [b.title, b.textContent]; });
  check(await page.inputValue('#cli-input') === example[0] && example[1] === example[0], `${scheme}: an example row shows its whole line and fills the field`, JSON.stringify(example));

  check(!errors.length, `${scheme}: no page errors`, errors.join('; '));
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); } finally { await browser.close(); }
  console.log(failed ? `${failed} failure(s)` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
