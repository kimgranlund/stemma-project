// Local browser check for the guide. No editor projects or keys are needed.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createAppServer } from '../scripts/serve.mjs';
import { checkTypeTools } from './type-check.mjs';
import { checkInspector } from './inspect-check.mjs';
import { checkReview } from './review-check.mjs';
import { checkCoordinates, checkInspectorWidths } from './coordinate-check.mjs';
import { checkInputs } from './kit-inputs-check.mjs';
import { checkShell } from './kit-shell-check.mjs';
import { checkDrawing } from './kit-drawing-check.mjs';
import { checkKeyHosts } from './keys-host-check.mjs';
import { checkDrag } from './drag-check.mjs';
import { checkDragHosts } from './drag-host-check.mjs';
import { checkContinuity } from './continuity-check.mjs';
import { checkContinuityHosts } from './continuity-host-check.mjs';
import { checkTension } from './tension-check.mjs';
import { checkTensionHosts } from './tension-host-check.mjs';
import { checkShared } from './shared-check.mjs';
import { checkSharedHosts } from './shared-host-check.mjs';
import { checkAccents } from './accents-check.mjs';
import { checkAccentsHosts } from './accents-host-check.mjs';
import { checkAlternates } from './alternates-check.mjs';
import { checkAlternatesHosts } from './alternates-host-check.mjs';
import { checkKerning } from './kerning-check.mjs';
import { checkKerningHosts } from './kerning-host-check.mjs';
import { checkSpacingHosts } from './spacing-host-check.mjs';
import { checkSpacing } from './spacing-check.mjs';
import { checkKeys } from './keys-check.mjs';
import { checkRoutes } from './key-routes-check.mjs';
import { checkStates } from './states-check.mjs';
import { checkStateHosts } from './state-host-check.mjs';
import { checkKit } from './kit-check.mjs';
import { checkOwnership } from './ownership-check.mjs';
import { checkGeometry } from './geometry-check.mjs';
import { checkSurfaces } from './surfaces-check.mjs';
import { checkMaterials } from './materials-check.mjs';
import { checkIdentity } from './identity-check.mjs';
import { checkInventory } from './inventory-check.mjs';
import { checkTrace } from './trace-check.mjs';
import { checkLinks } from './replay-check.mjs';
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
  const suggestion = await page.locator('#proposal .ghost').getAttribute('d');
  assert.notEqual(before, suggestion);
  assert.equal(await page.locator('#proposal .node.selected').count(), 2);
  await page.focus('#proposal [data-act=accept]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#proposal [data-act=undo]:focus');
  assert.equal(await outline(), suggestion);
  assert.equal(await page.locator('#proposal .ghost').count(), 0);
  await page.keyboard.press('Space');
  await page.waitForSelector('#reset:focus');
  assert.equal(await outline(), before);
  await page.keyboard.press('Enter');
  await page.click('#proposal [data-act=reject]');
  await page.waitForSelector('#proposal .decision.link');
  assert.equal(await outline(), before);
  assert.equal(await page.locator('#proposal .ghost, #proposal [data-act=undo]').count(), 0);
  await page.click('#reset');
  await page.click('#proposal [data-act=show]');
  await page.waitForSelector('#proposals [data-accept]:focus');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#proposal [data-act=show]:focus');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#proposal [data-act=undo]:focus');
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
  await page.fill('#colour input[type=search]', '--agent');
  assert.equal(await page.locator('#roles > div:visible').count(), COLORS.filter(([t]) => t.startsWith('--agent')).length);
  await page.selectOption('#theme', 'light');
  const agent = page.locator('#roles [data-token="--agent"]');
  await page.fill('#colour input[type=search]', await agent.textContent());
  assert.equal(await agent.isVisible(), true);
  await page.selectOption('#theme', 'dark');
  assert.equal(await agent.isVisible(), false, 'an exact light value must stop matching the dark role');
  assert.equal(await page.locator('#total').innerText(), '(' + await page.locator('#roles > div:visible').count() + ' of ' + COLORS.length + ')');
  await page.fill('#colour input[type=search]', '');
  for (const width of [1440, 900, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'horizontal overflow');
    // Give the renderer its ResizeObserver callback before measuring the transformed outline.
    await page.waitForFunction(() => {
      const svg = document.querySelector('#proposal .stage');
      const r = svg.getBoundingClientRect();
      const box = svg.querySelector('.ghost').getBoundingClientRect();
      return box.width > 0 && box.left >= r.left && box.right <= r.right && box.top >= r.top && box.bottom <= r.bottom;
    });
  }
  await page.click('#proposal [data-act=show]');
  await page.click('[data-reject]');
  assert.equal(await outline(), before);
  await page.emulateMedia({ forcedColors: 'active' });
  await page.waitForSelector('#theme:disabled');
  await page.waitForSelector('#evidence[data-review-state="unverified"]');
  await page.selectOption('#review-filter', 'gap');
  assert.equal(await page.locator('#evidence article:visible').count(), 2);
  await page.selectOption('#review-filter', 'all');
  await checkLinks(page, base + '/');
  assert.deepEqual(errors, []);
  await checkReview(browser, base);
  await checkInspector(browser, base);
  await checkHosts(browser, base);
  await checkTrace(browser, base);
  await checkCoordinates(browser, base);
  await checkInspectorWidths(browser, base);
  await checkInventory(browser, base);
  await checkTypeTools(browser, base);
  await checkIdentity(browser, base);
  await checkMaterials(browser, base);
  await checkOwnership(browser, base);
  await checkGeometry(browser, base);
  await checkSurfaces(browser, base);
  const kit = await browser.newPage();
  await kit.goto(base + '/design-system/');
  await checkKit(kit, base);
  await kit.close();
  await checkStateHosts(browser, base);
  await checkKeyHosts(browser, base);
  await checkSpacingHosts(browser, base);
  await checkKerningHosts(browser, base);
  await checkAlternatesHosts(browser, base);
  await checkAccentsHosts(browser, base);
  await checkSharedHosts(browser, base);
  await checkTensionHosts(browser, base);
  await checkContinuityHosts(browser, base);
  await checkDragHosts(browser, base);
  for (const check of [checkInputs, checkShell, checkDrawing, checkStates, checkRoutes, checkKeys, checkSpacing, checkKerning, checkAlternates, checkAccents, checkShared, checkTension, checkContinuity, checkDrag]) {
    const page = await browser.newPage();
    await check(page, base);
    await page.close();
  }
  console.log('Design system passed in Chromium ' + browser.version());
} finally {
  await browser.close();
  app.server.close();
}
