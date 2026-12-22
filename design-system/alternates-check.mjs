import assert from 'node:assert/strict';

export async function checkAlternates(page, base) {
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  const url = base + '/design-system/';
  await page.goto(url + '#alternates');
  const root = page.locator('#alternates');
  const select = root.locator('[data-alt-preset]');
  const mode = root.locator('[data-alt-mode]');
  const undo = root.locator('[data-alt-undo]');
  const trace = root.locator('[data-alt-trace-text]');
  const letters = () => root.locator('.at-letters code').allTextContents();
  const widths = () => root.locator('[data-alt-width]').allTextContents();
  const origins = () => root.locator('.at-info td').allTextContents();
  const current = () => root.locator('[data-position][aria-pressed=true]').getAttribute('data-position');
  await mode.waitFor();
  assert.deepEqual(await letters(), ['v', 'o.ss01', 'o', 'v.ss01']);
  assert.deepEqual(await widths(), ['2280', '2120']);
  assert.equal(await current(), '2');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 870 });
    const layout = await root.evaluate(el => {
      const a = el.querySelector('.at-proof'), b = el.querySelector('.at-editor');
      return {
        fits: [el, a, b, ...a.querySelectorAll('button')].every(n => n.scrollWidth <= n.clientWidth + 1),
        row: a.offsetTop === b.offsetTop,
        field: el.querySelector('[data-alt-defaults]').clientWidth > 60,
      };
    });
    assert.deepEqual(layout, { fits: true, row: width > 760, field: true });
  }

  await root.locator('[data-position="3"]').press('Space');
  assert.equal(await current(), '3');
  assert.match(await root.locator('.at-result').textContent(), /after o.ss01 stays o/);
  assert.deepEqual(await origins(), ['1140', '1140', '1060', '1060']);
  await mode.selectOption('repeat');
  assert.deepEqual(await widths(), ['2280', '2120']);
  await root.locator('[data-alt-cancel]').click();
  assert.equal(await mode.inputValue(), 'class');
  await trace.fill('vv');
  await root.locator('.alternates-trace li').nth(2).waitFor({ state: 'detached' });
  assert.equal(await root.locator('.alternates-trace li').count(), 2);
  assert.deepEqual(await letters(), ['v', 'o.ss01', 'o', 'v.ss01']);
  await select.selectOption('repeat');
  assert.equal(await trace.inputValue(), '');
  assert.deepEqual(await letters(), ['v', 'o', 'o.ss01', 'v']);
  assert.deepEqual(await origins(), ['1140', '1060', '1060', '1020']);
  await root.locator('[data-alt-kern]').click();
  assert.deepEqual(await origins(), ['1140', '1140', '1060', '1060']);
  await root.locator('[data-alt-master=m-light] svg').click({ position: { x: 20, y: 20 } });
  assert.equal(await current(), '1');
  await root.locator('[data-alt-copy]').click();
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied, url + '?alternates=repeat.1#alternates');
  await root.locator('[data-alt-reset]').click();
  assert.ok(await undo.isDisabled());
  assert.equal(await root.locator('[data-alt-defaults]').inputValue(), '');
  await page.goto(copied);
  await mode.waitFor();
  assert.equal(await current(), '1');
  assert.deepEqual(await widths(), ['2200', '2080']);
  await undo.press('Enter');
  assert.deepEqual(await widths(), ['2280', '2120']);
  await undo.press('Enter');
  assert.deepEqual(await letters(), ['v', 'o', 'o', 'v']);
  assert.ok(await root.locator('[data-alt-preview]').evaluate(b => document.activeElement === b));
  await page.goto(url + '?alternates=class.9#alternates');
  await mode.waitFor();
  assert.match(await root.locator('.at-notice').textContent(), /Unknown/);
  assert.equal(await current(), '2');
  assert.deepEqual(errors, []);
}
