// Local browser check for the guide. No editor projects or keys are needed.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createAppServer } from '../scripts/serve.mjs';
import { checkReview } from './review-check.mjs';
import { checkHosts } from './host-check.mjs';
import { COLORS } from '../src/ui/uiColors.js';

const app = createAppServer({ port: 0, replay: 'gateway/replay' });
const browser = await chromium.launch();
try {
  const base = 'http://127.0.0.1:' + await app.listen();
  const page = await browser.newPage({ viewport: { width: 1340, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    if (req.url().startsWith(base + '/api/')) errors.push(req.url());
  });
  page.setDefaultTimeout(4000);
  await page.addInitScript(() => localStorage.setItem('stemma.theme.v1', 'dark'));
  await page.goto(base + '/design-system/');
  const outline = () => page.locator('#outline .outline').first().getAttribute('d');
  const before = await outline();
  const suggestion = await page.locator('.ghost').getAttribute('d');
  assert.notEqual(before, suggestion);
  assert.equal(await page.locator('.node.selected').count(), 2);
  await page.focus('[data-act=accept]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-act=undo]:focus');
  assert.equal(await outline(), suggestion);
  assert.equal(await page.locator('.ghost').count(), 0);
  await page.keyboard.press('Space');
  await page.waitForSelector('#reset:focus');
  assert.equal(await outline(), before);
  await page.keyboard.press('Enter');
  await page.click('[data-act=reject]');
  await page.waitForSelector('.decision.link');
  assert.equal(await outline(), before);
  assert.equal(await page.locator('.ghost, [data-act=undo]').count(), 0);
  await page.click('#reset');
  await page.click('[data-act=show]');
  await page.waitForSelector('#proposals [data-accept]:focus');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-act=show]:focus');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-act=undo]:focus');
  assert.equal(await outline(), suggestion);
  await page.focus('[data-master="m-bold"]');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  await page.waitForSelector('[data-master="m-light"][aria-pressed=true]');
  assert.notEqual(await outline(), before);
  await page.click('[data-master="m-bold"]');
  assert.equal(await outline(), before);

  const style = (p, selector, property, pseudo = null) => p.locator(selector).first().evaluate(
    (node, [key, part]) => getComputedStyle(node, part).getPropertyValue(key), [property, pseudo]);
  const editor = await browser.newPage();
  await editor.goto(base);
  await editor.waitForSelector('.node');
  for (const scheme of ['light', 'dark']) {
    await page.selectOption('#theme', scheme);
    assert.equal(await page.evaluate(() => localStorage.getItem('stemma.theme.v1')), 'dark');
    await editor.emulateMedia({ colorScheme: scheme });
    await editor.waitForFunction(value => matchMedia('(prefers-color-scheme: dark)').matches === (value === 'dark'), scheme);
    for (const token of ['--agent', '--selection', '--text-ui', '--text-read', '--control-h']) {
      assert.equal(await style(page, 'html', token), await style(editor, 'html', token), scheme + ' ' + token);
    }
    assert.equal(await style(page, '.outline', 'stroke'), await style(editor, '.outline', 'stroke'));
    assert.equal(await style(page, '.chat-log', 'font-size'), await style(editor, '.chat-log', 'font-size'));
  }
  await editor.close();
  await page.click('summary');
  assert.equal(await page.locator('#roles > div:visible').count(), COLORS.length);
  await page.fill('input[type=search]', '--agent');
  assert.equal(await page.locator('#roles > div:visible').count(), COLORS.filter(([t]) => t.startsWith('--agent')).length);
  await page.selectOption('#theme', 'light');
  const agent = page.locator('#roles [data-token="--agent"]');
  await page.fill('input[type=search]', await agent.textContent());
  assert.equal(await agent.isVisible(), true);
  await page.selectOption('#theme', 'dark');
  assert.equal(await agent.isVisible(), false, 'an exact light value must stop matching the dark role');
  assert.equal(await page.locator('#total').innerText(), '(' + await page.locator('#roles > div:visible').count() + ' of ' + COLORS.length + ')');
  await page.fill('input[type=search]', '');
  for (const width of [1440, 900, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'horizontal overflow');
    // Give the renderer its ResizeObserver callback before measuring the transformed outline.
    await page.waitForFunction(() => {
      const svg = document.querySelector('.stage');
      const r = svg.getBoundingClientRect();
      const box = svg.querySelector('.ghost').getBoundingClientRect();
      return box.width > 0 && box.left >= r.left && box.right <= r.right && box.top >= r.top && box.bottom <= r.bottom;
    });
  }
  await page.click('[data-act=show]');
  await page.click('[data-reject]');
  assert.equal(await outline(), before);
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await page.emulateMedia({ reducedMotion, contrast: 'more' });
    await page.click('#reply');
    const cell = '.glyph-cell';
    assert.equal(await page.getAttribute(cell, 'data-agent-mark'), 'running');
    await page.click('#reply');
    assert.equal(await page.getAttribute(cell, 'data-agent-mark'), 'ended');
    assert.equal(await style(page, cell, 'border-style', '::after'), 'dashed');
    assert.equal(await style(page, cell, 'transition-duration', '::before') === '0s', reducedMotion === 'reduce');
    await page.click('#reply');
    assert.equal(await page.getAttribute(cell, 'data-agent-mark'), null);
  }
  await page.emulateMedia({ forcedColors: 'active' });
  await page.waitForSelector('#theme:disabled');
  for (const link of await page.locator('a').evaluateAll(links => links.map(a => a.href))) {
    const url = new URL(link);
    if (url.hash) assert.equal(await page.locator(url.hash).count(), 1, link);
    else assert.equal((await page.request.get(link)).status(), 200, link);
  }
  assert.deepEqual(errors, []);
  await checkReview(browser, base);
  await checkHosts(browser, base);
  console.log('Design system passed in Chromium ' + browser.version());
} finally {
  await browser.close();
  app.server.close();
}
