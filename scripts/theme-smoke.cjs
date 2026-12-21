#!/usr/bin/env node
// The theme chosen in the File menu, in the browser (src/ui/theme.js; docs/design/ui-colors.md, decision of
// 21 December 2026). Needs Playwright's Chromium and a running server: npm start, then
//   node scripts/theme-smoke.cjs [url]
// Checks:
// - System follows the OS, light and dark.
// - A forced theme is on the root before the first paint (the first frame's page colour is already the chosen one).
// - A forced theme is kept over a reload, and wins over the OS.
// - Choosing System takes the key out.
// - Under a forced theme the OS's request for more contrast still gives the higher-contrast twin.
// - The rows work by keyboard: Up and Down move without choosing, Space chooses, and Home goes to the menu's first item.

const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const check = (ok, msg) => (ok ? console.log('ok', msg) : fail(msg));

/** What the page shows: its root classes, the page colour, a token, a shadow and the key kept. */
const read = (page) => page.evaluate(() => {
  const css = getComputedStyle(document.documentElement);
  return {
    classes: [...document.documentElement.classList].sort().join(' '),
    bg: getComputedStyle(document.documentElement).backgroundColor,
    selection: css.getPropertyValue('--selection').trim(),
    shadow: css.getPropertyValue('--shadow-popup').trim(),
    kept: localStorage.getItem('stemma.theme.v1'),
    scheme: css.colorScheme,
  };
});

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('#tool-palette button');

  // System, on a light OS and then a dark one.
  const light = await read(page);
  check(light.classes === '' && light.kept === null, `System puts no class on the root (${light.classes || 'none'})`);
  await page.emulateMedia({ colorScheme: 'dark' });
  const dark = await read(page);
  check(dark.bg !== light.bg && dark.selection !== light.selection && dark.shadow !== light.shadow, 'System follows the OS to dark: page, tokens and shadows');
  await page.emulateMedia({ colorScheme: 'light' });

  // Choose Dark from the File menu on a light OS.
  await page.click('[data-menu="app"] summary');
  await page.check('input[name="stemma-theme"][value="dark"]');
  const forced = await read(page);
  check(forced.classes === 'dark' && forced.kept === 'dark', `Dark puts .dark on the root and keeps it (${forced.classes}, ${forced.kept})`);
  check(forced.bg === dark.bg && forced.selection === dark.selection && forced.shadow === dark.shadow && forced.scheme === 'dark', 'forced dark on a light OS shows what a dark OS shows');
  check(await page.evaluate(() => document.querySelector('[data-menu="app"]').open), 'choosing a theme leaves the menu open');
  check(await page.evaluate(() => window.stemma.session.tools.history().undo.length) === 0, 'a theme is no undo step');
  await page.keyboard.press('Escape');

  // Before the first paint: the first frame after a reload already has the dark page.
  await page.addInitScript(() => {
    window.__firstFrame = null;
    requestAnimationFrame(() => { window.__firstFrame = { classes: document.documentElement.className, bg: getComputedStyle(document.documentElement).backgroundColor }; });
  });
  await page.reload();
  await page.waitForSelector('#tool-palette button');
  const first = await page.evaluate(() => window.__firstFrame);
  check(first && first.classes.includes('dark') && first.bg === dark.bg, `the first frame after a reload is already dark (${JSON.stringify(first)})`);
  const kept = await read(page);
  check(kept.classes === 'dark' && kept.bg === dark.bg, 'a forced theme is kept over a reload');

  // More contrast from the OS reaches a forced theme, and leaves with it.
  await page.emulateMedia({ colorScheme: 'light', contrast: 'more' });
  // The OS's change reaches the page as a matchMedia change event, a task later.
  await page.waitForFunction(() => document.documentElement.classList.contains('contrast-more'), null, { timeout: 2000 }).catch(() => {});
  const more = await read(page);
  check(more.classes === 'contrast-more dark', `the OS's more contrast adds .contrast-more to a forced dark (${more.classes})`);
  const osMore = await (async () => {
    const p = await context.newPage();
    await p.addInitScript(() => localStorage.removeItem('stemma.theme.v1'));
    await p.emulateMedia({ colorScheme: 'dark', contrast: 'more' });
    await p.goto(url);
    await p.waitForSelector('#tool-palette button');
    const r = await read(p);
    await p.close();
    return r;
  })();
  check(more.selection === osMore.selection && more.bg === osMore.bg, `forced dark with more contrast is the OS's dark with more contrast (${more.selection} vs ${osMore.selection})`);
  await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference' });
  await page.waitForFunction(() => !document.documentElement.classList.contains('contrast-more'), null, { timeout: 2000 }).catch(() => {});
  check((await read(page)).classes === 'dark', 'contrast-more comes off with the OS request');

  // The keyboard: open the menu, reach the theme rows, Up and Down move without choosing, Space chooses.
  await page.focus('[data-menu="app"] summary');
  await page.keyboard.press('ArrowUp');
  let guard = 0;
  while (guard++ < 60 && !(await page.evaluate(() => document.activeElement?.matches?.('input[name="stemma-theme"]')))) await page.keyboard.press('ArrowUp');
  const at = await page.evaluate(() => document.activeElement?.value);
  check(Boolean(at), `Up reaches a theme row (${at})`);
  const before = (await read(page)).classes;
  await page.keyboard.press('ArrowUp');
  const moved = await page.evaluate(() => document.activeElement?.value);
  check(moved !== at && (await read(page)).classes === before, `Up moves to another row without choosing it (${at} → ${moved})`);
  while (guard++ < 80 && (await page.evaluate(() => document.activeElement?.value)) !== 'system') await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Space');
  const system = await read(page);
  check(system.classes === '' && system.kept === null && system.bg === light.bg, `Space on System takes the class and the key away (${system.classes || 'none'}, ${system.kept})`);

  // Home and End take a row to the ends of the menu, as they do any item (APG menu); a radio is no text field.
  await page.evaluate(() => { document.querySelector('[data-menu="app"]').open = true; });
  await page.focus('input[name="stemma-theme"][value="light"]');
  await page.keyboard.press('Home');
  check(await page.evaluate(() => document.activeElement?.dataset.act) === 'save', 'Home on a theme row goes to the first item, Save');
  check((await read(page)).classes === '', 'Home chooses nothing');
  await page.keyboard.press('Escape');

  check(errors.length === 0, `no page errors (${errors.join('; ')})`);
  await browser.close();
})().catch((err) => { fail(err.stack ?? String(err)); process.exit(1); });
