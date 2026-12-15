#!/usr/bin/env node
// The chrome's controls in the browser (docs/design/ui-components.md). Needs Playwright's Chromium and a running
// server: npm start, then
//   node scripts/controls-smoke.cjs [url]
// Checks the keyboard of <ui-segmented>, <ui-menu-button> and the agent's tabs (WAI-ARIA APG), and that every state
// of a button shows: hover, held and disabled faces differ from rest in light and dark, the focus ring on a solid face
// has its inner gap, and in forced colours a pressed segment is Highlight.

const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const check = (ok, msg) => (ok ? console.log('ok', msg) : fail(msg));

async function keyboard(page) {
  const focused = () => page.evaluate(() => document.activeElement?.dataset.tool ?? document.activeElement?.textContent?.trim() ?? '');
  // One tab stop per group: only the pressed tool is tabbable.
  const stops = await page.evaluate(() => [...document.querySelectorAll('#tool-palette button')].filter((b) => b.tabIndex === 0).map((b) => b.dataset.tool));
  check(stops.length === 1 && stops[0] === 'select', `the tool group has one tab stop, the pressed tool (${stops})`);
  await page.focus('#tool-palette [data-tool="select"]');
  await page.keyboard.press('ArrowRight');
  check(await focused() === 'lasso', 'Right moves to the next tool');
  await page.keyboard.press('End');
  const last = await page.evaluate(() => [...document.querySelectorAll('#tool-palette button')].at(-1).dataset.tool);
  check(await focused() === last, 'End goes to the last tool');
  await page.keyboard.press('ArrowRight');
  check(await focused() === 'select', 'Right from the last wraps to the first');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  check(await page.evaluate((t) => document.querySelector(`#tool-palette [data-tool="${t}"]`).getAttribute('aria-pressed'), last) === 'true', 'Space presses the focused tool');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');

  // A tool chosen by a click keeps the arrows for the canvas: focus stays, but Right does not move it.
  await page.click('#tool-palette [data-tool="select"]');
  await page.keyboard.press('ArrowRight');
  check(await focused() === 'select', 'after a click, Right is the canvas’s (nudge), not the group’s');

  // The app menu: Down opens it on its first item, Down and Up move, Escape closes and returns focus.
  await page.focus('[data-menu="app"] > summary');
  await page.keyboard.press('ArrowDown');
  check(await page.evaluate(() => document.querySelector('[data-menu="app"]').open), 'Down opens the menu');
  const first = await page.evaluate(() => document.activeElement?.getAttribute('role'));
  check(first === 'menuitem', `focus is on a menu item (${first})`);
  const a = await page.evaluate(() => document.activeElement?.textContent);
  await page.keyboard.press('ArrowDown');
  const b = await page.evaluate(() => document.activeElement?.textContent);
  check(a !== b && (await page.evaluate(() => document.activeElement?.getAttribute('role'))) === 'menuitem', 'Down moves to the next item');
  await page.keyboard.press('ArrowUp');
  check(await page.evaluate(() => document.activeElement?.textContent) === a, 'Up moves back');
  await page.keyboard.press('Escape');
  check(!(await page.evaluate(() => document.querySelector('[data-menu="app"]').open)), 'Escape closes the menu');
  check(await page.evaluate(() => document.activeElement?.matches('[data-menu="app"] > summary')), 'and returns focus to its trigger');
  await page.keyboard.press('ArrowUp');
  check(await page.evaluate(() => document.activeElement?.matches('[data-menu="app"] [role="menuitem"]:last-of-type, [data-menu="app"] [role="menuitem"]') && document.querySelector('[data-menu="app"]').open), 'Up opens the menu on an item');
  await page.keyboard.press('Escape');

  // Tabs: Right selects the next tab and focuses it.
  await page.focus('#tab-chat');
  await page.keyboard.press('ArrowRight');
  check(await page.evaluate(() => document.activeElement?.id === 'tab-decisions' && document.activeElement.getAttribute('aria-selected') === 'true'), 'Right selects the next tab');
  await page.keyboard.press('Home');
}

async function states(page, scheme) {
  // A neutral button: rest, hover and held faces differ. The ⌘K button is a plain button in the bar.
  const btn = page.locator('.cmdk-open');
  const face = () => btn.evaluate((el) => getComputedStyle(el).backgroundColor);
  const rest = await face();
  await btn.hover();
  await page.waitForTimeout(150);
  const hover = await face();
  const box = await btn.boundingBox();
  await page.mouse.down();
  const held = await face();
  await page.mouse.up();
  await page.keyboard.press('Escape');
  check(rest !== hover && hover !== held && rest !== held, `${scheme}: a button's rest, hover and held faces differ (${rest} / ${hover} / ${held})`);
  check(box && (await btn.boundingBox()).width === box.width, `${scheme}: no state moves the box`);
  // Disabled: the label takes the subtle ink.
  const dis = await page.evaluate(() => {
    const b = document.createElement('button'); b.className = 'primary'; b.textContent = 'x'; b.disabled = true; document.body.append(b);
    const on = document.createElement('button'); on.className = 'primary'; on.textContent = 'x'; document.body.append(on);
    const r = [getComputedStyle(b).backgroundColor, getComputedStyle(on).backgroundColor, getComputedStyle(b).cursor];
    b.remove(); on.remove(); return r;
  });
  check(dis[0] !== dis[1] && dis[2] === 'default', `${scheme}: a disabled primary drops its solid face (${dis[0]} vs ${dis[1]})`);
  // Focus on a solid face: the ring outside, the gap inside.
  await page.focus('#tool-palette [aria-pressed="true"]');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  const ring = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return { outline: cs.outlineStyle, shadow: cs.boxShadow }; });
  check(ring.outline === 'solid' && ring.shadow.includes('inset'), `${scheme}: a focused solid segment has a ring and an inner gap (${ring.shadow})`);
}

(async () => {
  const browser = await chromium.launch();
  for (const scheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector('#tool-palette button');
    if (scheme === 'light') await keyboard(page);
    await states(page, scheme);
    check(errors.length === 0, `${scheme}: no page errors ${errors.join(' | ')}`);
    await page.close();
  }
  const forced = await browser.newPage({ viewport: { width: 1440, height: 900 }, forcedColors: 'active' });
  await forced.goto(url);
  await forced.waitForSelector('#tool-palette button');
  const pressed = await forced.evaluate(() => {
    const probe = document.createElement('span'); probe.style.color = 'Highlight'; document.body.append(probe);
    const highlight = getComputedStyle(probe).color; probe.remove();
    return [getComputedStyle(document.querySelector('#tool-palette [aria-pressed="true"]')).backgroundColor, highlight];
  });
  check(pressed[0] === pressed[1], `forced colours: the pressed segment is Highlight (${pressed[0]})`);
  const tab = await forced.evaluate(() => getComputedStyle(document.querySelector('#tab-chat')).borderBottomColor !== getComputedStyle(document.querySelector('#tab-changes')).borderBottomColor);
  check(tab, 'forced colours: the selected tab is told from the others');
  await browser.close();
})();
