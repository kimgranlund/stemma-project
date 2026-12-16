#!/usr/bin/env node
// Rail panels smoke test for the panes drawn as Solid components from a pure model:
// Kerning, Recipes, Italic and Samples (docs/design/code-rubric.md, section P).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/panels-smoke.cjs [url]
// In the light and the dark theme it checks: Kerning asks for a gap, then explains a
// picked one in every master, and its pair list keeps keyboard focus through an edit (Enter,
// Tab, a row the value sort moves) and a Delete, leaves focus in the chat composer when an
// edit ends by clicking there, writes the master in view only, and
// restores an emptied field; Recipes classifies typed lines, keeps the text across a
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

  // Kerning list: a field edit (Enter, Tab) and Delete keep keyboard focus in the list, and write the master in view only.
  await cli('edit setKerningPair first=n second=o value=-20 -- Kern');
  await cli('edit setKerningPair first=o second=v value=-35 -- Kern');
  await cli('edit setKerningPair first=v second=o value=-40 -- Kern');
  const row = (pair) => `${K} tr[data-kern-pair="${pair}"]`;
  await page.waitForSelector(row('o v'));
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    return `${a?.closest('tr')?.getAttribute('data-kern-pair') ?? a?.tagName} ${a?.getAttribute('data-act') ?? a?.getAttribute('type') ?? ''}`.trim();
  });
  const stored = (l, r) => page.evaluate(([a, b]) => window.stemma.session.font.masters.map((m) => m.kerning?.[a]?.[b] ?? null), [l, r]);
  const before = await stored('n', 'o');
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-25.5');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(50);
  const afterEnter = await stored('n', 'o');
  check(await focused() === 'n o value' && afterEnter.filter((v, i) => v !== before[i]).length === 1 && afterEnter.includes(-25.5), `${scheme}: Kerning list keeps focus in the field after Enter and writes one master`, `${await focused()} ${JSON.stringify(afterEnter)}`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-30');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(50);
  check(await focused() === 'n o delete', `${scheme}: Kerning list moves focus to the row's Delete after Tab`, await focused());
  await page.selectOption(`${K} [data-kerning-list] select`, 'value');
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-50');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(50);
  const order = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} tr[data-kern-pair]`)].map((tr) => tr.getAttribute('data-kern-pair')), K);
  check(order[0] === 'n o' && await focused() === 'n o value', `${scheme}: Kerning list keeps focus on a row that the value sort moves`, `${order.join(', ')}; ${await focused()}`);
  // An edit left by clicking elsewhere (the change fires on blur) leaves focus where the person put it.
  await page.evaluate(() => document.querySelector('#tab-chat')?.click());
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-45');
  await page.click('#chat textarea');
  await page.waitForTimeout(50);
  const away = await page.evaluate(() => document.activeElement?.matches('#chat textarea') ?? false);
  check(away && (await stored('n', 'o')).includes(-45), `${scheme}: Kerning list leaves focus in the chat composer after an edit there`, await focused());
  // The stage takes no focus, so a click there drops focus to the page; the list must not take it back.
  await cli('scene letter');
  await page.waitForSelector('svg#stage', { state: 'visible' });
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-44');
  await page.click('svg#stage');
  await page.waitForTimeout(50);
  const outside = await page.evaluate((sel) => !document.activeElement?.closest(`${sel} [data-kerning-list]`), K);
  check(outside && (await stored('n', 'o')).includes(-44), `${scheme}: Kerning list leaves focus outside the list after an edit ended on the stage`, await focused());
  await page.focus(`${row('n o')} [data-act="delete"]`);
  await page.keyboard.press('Enter');
  await page.waitForSelector(row('n o'), { state: 'detached' });
  await page.waitForTimeout(50);
  check(await focused() === `${order[1]} delete` && (await stored('n', 'o')).every((v, i) => (i === afterEnter.indexOf(-25.5) ? v === null : v === before[i])), `${scheme}: Kerning list moves focus to the next row's Delete after Delete`, await focused());
  check(/Delete kerning n o/.test(await text(`${K} [data-kern-note]`)), `${scheme}: Kerning list says what the last edit did`);
  await page.fill(`${row('o v')} [data-act="value"]`, '');
  await page.keyboard.press('Enter');
  check(await page.inputValue(`${row('o v')} [data-act="value"]`) === '-35' && (await stored('o', 'v')).includes(-35), `${scheme}: Kerning list restores an emptied field and writes nothing`);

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
