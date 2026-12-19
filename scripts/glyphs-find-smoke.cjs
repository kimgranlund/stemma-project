#!/usr/bin/env node
// Glyphs and Find panes smoke test (docs/design/screen-layout.md, the rail panes).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/glyphs-find-smoke.cjs [url]
// In the light and the dark theme it checks: the Glyphs header counts the glyphs; the filter narrows the cells by
// part of a name, by a character and by U+ code point, the header says how many it leaves, a filter that matches
// nothing says so, and Escape clears it; the category menu lists the glyphs' categories, narrows with the filter, and falls back to all when
// its last glyph goes; Find runs a find from its Run button, lists the matches as a row per glyph
// with its count, and each row opens the glyph and selects its matches in the master in view, also after another row; the
// rows follow a deleted point, a renamed glyph and a deleted glyph, and an edit that changes none writes nothing; a
// command that is not a find hides the matches, and so does opening another project; an example row fills the field with its whole line; there are no page errors; and all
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
  // The category menu: what the glyphs have, with the filter, and back to all when its last glyph is deleted.
  const change = async (steps) => { await page.evaluate((st) => window.stemma.session.tools.edit(st, { why: 'Smoke' }), steps); await frames(); };
  const menu = () => page.evaluate(() => { const m = document.querySelector('#glyph-category'); return `${[...m.options].map((o) => o.text).join(', ')} | ${m.value}`; });
  await change([{ op: 'createGlyph', args: { char: '!' } }]);
  const offered = await menu();
  await page.selectOption('#glyph-category', 'Punctuation');
  await frames();
  const marks = await state();
  const both = await filtered('o');
  await page.press('#glyph-filter', 'Escape');
  await page.selectOption('#glyph-category', 'Letter');
  const letters = await filtered('o');
  await page.press('#glyph-filter', 'Escape');
  await page.selectOption('#glyph-category', 'Punctuation');
  await change([{ op: 'deleteGlyph', args: { glyph: 'exclam' } }]);
  const after = await state();
  // A category from a file can be any text: a long one is cut off in the menu and does not widen the pane.
  await change([{ op: 'createGlyph', args: { glyph: 'odd', category: 'A very long category name for a menu this wide' } }]);
  const wide = await page.evaluate(() => { const b = document.querySelector('#glyph-category').closest('.pane-body'); return `${b.scrollWidth} in ${b.clientWidth}`; });
  check(wide.split(' in ')[0] === wide.split(' in ')[1], `${scheme}: a long category name does not widen the pane`, wide);
  await change([{ op: 'deleteGlyph', args: { glyph: 'odd' } }]);
  check(offered === `All categories, Letter (${total}), Punctuation (1) | ` && marks.cells === 'exclam' && marks.count === `1 of ${total + 1}` && both.none && letters.cells === 'o'
    && after.count === String(total) && await menu() === `All categories, Letter (${total}) | `, `${scheme}: the category menu narrows with the filter and goes back to all when its last glyph does`, JSON.stringify({ offered, marks, both, letters, after }));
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
  // The rows follow the font (#576): a deleted point leaves its row, a renamed glyph keeps it, a deleted glyph has none.
  const edit = async (steps) => { await page.evaluate((st) => window.stemma.session.tools.edit(st, { why: 'Smoke' }), steps); await frames(); };
  const shown = () => page.evaluate(() => `${document.querySelector('#find-matches .section-count')?.textContent} | ${[...document.querySelectorAll('#find-matches [data-find-glyph]')].map((b) => `${b.dataset.findGlyph}:${b.querySelector('.row-value')?.textContent}`).join(' ')}`);
  await page.focus('#find-matches [data-find-glyph="v"]');
  await page.evaluate(() => { window.smokeWrites = 0; new MutationObserver((m) => { window.smokeWrites += m.length; }).observe(document.querySelector('#find-matches'), { childList: true, subtree: true, characterData: true }); });
  await edit([{ op: 'moveNodes', glyph: 'v', args: { ids: ['n4'], dx: 0, dy: 4 } }]);
  check(await page.evaluate(() => window.smokeWrites) === 0, `${scheme}: an edit that changes no match row writes nothing to the live region`);
  await edit([{ op: 'deleteNodes', glyph: 'v', args: { ids: ['n4'] } }]);
  const fewer = await shown();
  const focus = await page.evaluate(() => /** @type {any} */ (document.activeElement)?.dataset?.findGlyph);
  check(fewer === '18 in 2 glyphs | n:7 of 14 v:2 of 4' && focus === 'v', `${scheme}: a deleted point leaves its match row, which keeps focus`, `${fewer}; focus ${focus}`);
  await edit([{ op: 'renameGlyph', args: { glyph: 'v', to: 'v.alt' } }]);
  const renamed = await shown();
  await page.click('#find-matches [data-find-glyph="v.alt"]', { timeout: 2000 }).catch(() => {});
  await frames();
  const reopened = await page.evaluate(() => `${window.stemma.session.state.glyph} ${[...window.stemma.session.state.selection].sort().join(' ')}`);
  check(renamed === '18 in 2 glyphs | n:7 of 14 v.alt:2 of 4' && reopened === 'v.alt n6 n8', `${scheme}: a renamed glyph keeps its match row, which opens it`, `${renamed}; ${reopened}`);
  await edit([{ op: 'deleteGlyph', args: { glyph: 'v.alt' } }]);
  const gone = await shown();
  check(gone === '14 in 1 glyph | n:7 of 14', `${scheme}: a deleted glyph has no match row`, gone);
  await page.fill('#cli-input', 'help moveHandle');
  await page.press('#cli-input', 'Enter');
  await page.waitForFunction(() => /moveHandle/.test(document.querySelector('#cli-out')?.textContent ?? ''));
  check(await page.isHidden('#find-matches'), `${scheme}: a command that is not a find hides the matches`);
  const example = await page.evaluate(() => { const b = document.querySelector('#examples .row-pick'); b.click(); return [b.title, b.textContent]; });
  check(await page.inputValue('#cli-input') === example[0] && example[1] === example[0], `${scheme}: an example row shows its whole line and fills the field`, JSON.stringify(example));

  // The finds run here are listed, newest first; a command that is not a find, and one that fails, are not. A row fills the field.
  const recents = () => page.evaluate(() => [...document.querySelectorAll('#recent-finds .row-pick')].map((b) => b.textContent).join(' | '));
  const submit = async (line) => { await page.fill('#cli-input', line); await page.press('#cli-input', 'Enter'); await page.waitForFunction((l) => document.querySelector('#cli-out')?.textContent.startsWith(`> ${l}`), line); await frames(); };
  await submit('find n / all >> handle');
  await submit('find n / all >> nonsense[');
  await submit('find all / all >> corner[sharp]');
  const listed = await recents();
  await page.click('#recent-finds li:nth-child(2) .row-pick');
  const filled = await page.evaluate(() => `${document.querySelector('#cli-input').value} ${document.activeElement?.id}`);
  check(listed === 'find all / all >> corner[sharp] | find n / all >> handle' && filled === 'find n / all >> handle cli-input', `${scheme}: Find lists its recent lines, each once, and a row fills the field`, `${listed}; ${filled}`);
  await page.focus('#recent-finds li:nth-child(2) .row-pick');
  await page.evaluate(() => window.stemma.session.canvas.addRecentFinds(['find n / all >> handle']));
  await frames();
  const kept = await page.evaluate(() => `${document.activeElement?.textContent} at ${[...document.querySelectorAll('#recent-finds .row-pick')].indexOf(document.activeElement)}`);
  check(kept === 'find n / all >> handle at 0', `${scheme}: a recent row that moves up keeps keyboard focus`, kept);
  // A find that ends after another project opened is not that project's.
  await page.evaluate(() => { const { session } = window.stemma, find = session.tools.find; session.tools.find = async (...a) => { session.tools.find = find; session.loadFont(structuredClone(session.font), { glyph: 'n' }); return find.apply(session.tools, a); }; });
  await submit('find o / all >> handle');
  check(await page.isHidden('#recent-finds'), `${scheme}: a find that ends in another project is not listed there`, await recents());
  await submit('find all / all >> corner[sharp]');
  await contrast('Find with recent lines');

  // Another project opened while another pane shows, then a find of the agent's with the same handle: the old rows are over.
  await page.fill('#cli-input', 'find all / all >> corner[sharp]');
  await page.click('[data-cli-run]');
  await page.waitForSelector('#find-matches:not([hidden])');
  await openPane(page, 'glyphs');
  await page.evaluate(async () => { const { session } = window.stemma; session.loadFont(structuredClone(session.font), { glyph: 'n' }); for (let i = 0; i < 4; i++) await session.tools.find('n / all >> handle'); });
  await openPane(page, 'find');
  await frames();
  check(await page.isHidden('#find-matches'), `${scheme}: opening another project ends the matches`);
  check(await page.isHidden('#recent-finds'), `${scheme}: and its recent lines`);

  check(!errors.length, `${scheme}: no page errors`, errors.join('; '));
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); } finally { await browser.close(); }
  console.log(failed ? `${failed} failure(s)` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
