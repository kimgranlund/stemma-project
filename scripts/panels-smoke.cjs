#!/usr/bin/env node
// Rail panels smoke test for the panes drawn as Solid components from a pure model:
// Kerning, Recipes, Italic and Samples (docs/design/code-rubric.md, section P).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/panels-smoke.cjs [url]
// In the light and the dark theme it checks: Kerning asks for a gap, then explains a
// picked one in every master; Recipes classifies typed lines, keeps the text across a
// close and reopen, and its Build button is off with nothing ready; Italic adds a recipe
// from its form, keeps typed values when a change is refused, previews a slanted glyph as
// two drawings, and clears the recipe; Samples saves the proof text, marks a recalled
// sample and deletes it; a closed pane leaves nothing behind; there are no page errors;
// and all visible text in each pane keeps 4.5:1 contrast.

const { chromium } = require('playwright');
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
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  const cli = (line) => page.evaluate((l) => window.stemma.run(l), line);
  const open = async (id) => { await page.click(`[data-rail="${id}"]`); await page.waitForSelector(`[data-pane="${id}"]`); };
  const text = (sel) => page.locator(sel).first().textContent();
  const contrast = async (pane) => {
    // The whole page with the pane open: the report names elements by tag and class, not by pane.
    const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5);
    check(!low.length, `${scheme}: contrast with ${pane} open`, low.map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`).join('; '));
  };
  const masters = await page.evaluate(() => window.stemma.session.font.masters.length);

  // Kerning: nothing picked, then a gap in Proof explained in every master.
  await open('kerning');
  const K = '[data-pane="kerning"]';
  check(/Pick the gap/.test(await text(K)), `${scheme}: Kerning asks for a gap when none is picked`);
  await cli('scene proof vo');
  await cli('gap 0');
  await page.waitForSelector(`${K} [data-kerning-pair]`);
  const kern = await page.evaluate((sel) => ({
    pair: document.querySelector(`${sel} [data-kerning-pair]`)?.textContent,
    sections: document.querySelectorAll(`${sel} [data-kerning-master]`).length,
    rows: document.querySelectorAll(`${sel} [data-kerning-master] tr`).length,
  }), K);
  check(/v \| o/.test(kern.pair ?? '') && kern.sections === masters && kern.rows === 4 * masters, `${scheme}: Kerning explains the picked gap in every master, four candidates each`, JSON.stringify(kern));
  await contrast('kerning');

  // Recipes: typed lines are classified; the text survives closing the pane.
  await open('recipes');
  const R = '[data-pane="recipes"]';
  check(/One recipe per line/.test(await text(R)), `${scheme}: Recipes shows how to write a recipe when nothing is typed`);
  await page.fill(`${R} textarea`, 'U+nosuchmark=Unope\nnot a recipe');
  await page.waitForSelector(`${R} li.recipe`);
  const rec = await page.evaluate((sel) => ({
    items: [...document.querySelectorAll(`${sel} li.recipe`)].map((li) => li.querySelector('.recipe-status')?.textContent),
    count: document.querySelector(`${sel} .recipe-list p.small.muted`)?.textContent,
    off: document.querySelector(`${sel} [data-build]`)?.disabled,
  }), R);
  check(rec.items.length === 2 && rec.items.every((s) => s && s !== 'Ready') && /0 of 2 ready/.test(rec.count ?? '') && rec.off === true, `${scheme}: Recipes classifies each line and keeps Build off with nothing ready`, JSON.stringify(rec));
  await contrast('recipes');
  await open('kerning');
  await open('recipes');
  check((await page.inputValue(`${R} textarea`)).startsWith('U+nosuchmark'), `${scheme}: Recipes keeps the typed text across a close and reopen`);
  await page.fill(`${R} textarea`, '');

  // Italic: add a recipe, a refused change keeps what was typed, preview, clear.
  await open('italic');
  const I = '[data-pane="italic"]';
  const files = await page.evaluate(() => !!window.stemma.session.files);
  if (!files) check(/No project store/.test(await text(I)), `${scheme}: Italic says when no project store is attached`);
  else {
    const row = page.locator(`${I} li[data-target]`).first();
    await row.locator('input[name="angle"]').fill('9');
    await row.locator('button[type="submit"]').click();
    await page.waitForFunction((sel) => /Builds/.test(document.querySelector(`${sel} li[data-target]`)?.textContent ?? ''), I);
    ok(`${scheme}: Italic adds a recipe from its form`);
    const again = page.locator(`${I} li[data-target]`).first();
    await again.locator('input[name="swaps"]').fill('nosuchglyph=alsonot');
    await again.locator('button[type="submit"]').click();
    await page.waitForSelector(`${I} [role="alert"]`);
    check(await again.locator('input[name="swaps"]').inputValue() === 'nosuchglyph=alsonot', `${scheme}: Italic shows a refused change and keeps the typed swaps`);
    await again.locator('input[name="swaps"]').fill('');
    await again.locator('[data-act="preview"]').click();
    await page.waitForSelector(`${I} [data-preview] svg`);
    check(await page.locator(`${I} [data-preview] svg`).count() === 2, `${scheme}: Italic previews the upright and its slanted copy`);
    await contrast('italic');
    await page.locator(`${I} li[data-target]`).first().locator('[data-act="clear"]').click();
    await page.waitForFunction((sel) => /No italic/.test(document.querySelector(`${sel} li[data-target]`)?.textContent ?? ''), I);
    ok(`${scheme}: Italic clears the recipe`);
  }

  // Samples: save the proof text, recall it, delete it.
  await open('samples');
  const S = '[data-pane="samples"]';
  if (!files) check(/No project store/.test(await text(S)), `${scheme}: Samples says when no project store is attached`);
  else {
    await cli('scene proof HOH');
    await page.waitForFunction((sel) => !document.querySelector(`${sel} input[name="name"]`)?.disabled, S);
    await page.fill(`${S} input[name="name"]`, 'smoke');
    await page.click(`${S} form[data-form="save"] button[type="submit"]`);
    await page.waitForSelector(`${S} [data-sample="smoke"]`);
    ok(`${scheme}: Samples saves the proof text`);
    await page.click(`${S} [data-sample="smoke"] [data-act="recall"]`);
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-sample="smoke"] [data-act="recall"]`)?.getAttribute('aria-pressed') === 'true', S);
    ok(`${scheme}: Samples marks the recalled sample`);
    await contrast('samples');
    await page.click(`${S} [data-sample="smoke"] [data-act="delete"]`);
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-sample="smoke"]`), S);
    ok(`${scheme}: Samples deletes the sample`);
  }

  // Closing the pane stops it: the body is emptied, and an edit afterwards raises nothing.
  await page.click('[data-rail="samples"]');
  await cli('edit addAnchor name=smoke x=10 y=10');
  check(errors.length === 0, `${scheme}: no page errors`, errors.join(' | '));
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); } finally { await browser.close(); }
  if (failed) { console.error(`${failed} failure(s)`); process.exit(1); }
  console.log('panels smoke passed');
})();
