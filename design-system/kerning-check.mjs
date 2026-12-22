import assert from 'node:assert/strict';

export async function checkKerning(page, base) {
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  const url = base + '/design-system/';
  await page.goto(url + '#kerning');
  const root = page.locator('#kerning');
  const field = root.locator('[data-kern-pair="v o"] input');
  const select = root.locator('[data-kr-preset]');
  const undo = root.locator('[data-kr-undo]');
  const count = () => root.locator('[data-kr-edits]').textContent();
  const widths = () => root.locator('[data-kr-width]').allTextContents();
  const gap = (weight, index) => root.locator('[data-kr-master=m-' + weight + '] [data-kr-gap="' + index + '"]');
  await field.waitFor();
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 840 });
    const layout = await root.evaluate(el => {
      const a = el.querySelector('.kr-proofs'), b = el.querySelector('.kr-editor');
      return {
        fits: [el, a, b].every(n => n.scrollWidth <= n.clientWidth),
        row: a.offsetTop === b.offsetTop,
        visible: [...el.querySelectorAll('tr input')].filter(n => n.offsetWidth >= 30).length,
      };
    });
    assert.deepEqual(layout, { fits: true, row: width === 1280, visible: 2 });
  }

  await gap('bold', 2).press('Enter');
  assert.equal(await gap('bold', 2).getAttribute('aria-pressed'), 'true');
  await gap('bold', 2).press('Space');
  assert.equal(await root.locator('.kr-pick').count(), 0);
  await gap('light', 0).press('Enter');
  assert.equal(await root.locator('[data-kr-title]').textContent(), 'Edit Light');
  assert.equal(await root.locator('[data-kerning-master]:visible').getAttribute('data-kerning-master'), 'm-light');
  assert.equal(await field.count(), 0);
  const group = root.locator('[data-kern-pair="@V @round"] input');
  await group.fill('-20');
  await group.press('Enter');
  assert.deepEqual(await widths(), ['2220', '2080']);
  await undo.press('Enter');
  assert.deepEqual(await widths(), ['2220', '2040']);
  assert.ok(await root.locator('[data-kr-toggle]').evaluate(b => document.activeElement === b));
  await gap('bold', 0).click();
  await field.fill('-0.5');
  await field.press('Enter');
  assert.match(await root.locator('.kr-result').textContent(), /1 unit shorter/);
  await field.fill('-1150');
  await field.press('Enter');
  const first = await gap('bold', 0).boundingBox(), second = await gap('bold', 2).boundingBox();
  assert.ok(first.x + first.width < second.x);

  for (const [name, bold, light, edits] of [
    ['zero', '2280', '2040', '1'], ['delete', '2120', '2040', '2'], ['off', '2280', '2120', '2'],
  ]) {
    await select.selectOption(name);
    assert.deepEqual(await widths(), [bold, light]);
    assert.equal(await count(), edits);
    assert.equal(await root.locator('.kr-pane').count(), 1);
    assert.equal(await root.locator('[data-kerning-list]').count(), 1);
    assert.equal(page.url(), url + '?kerning=' + name + '#kerning');
  }
  await root.locator('[data-kr-copy]').click();
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied, url + '?kerning=off#kerning');
  await root.locator('[data-kr-reset]').click();
  assert.equal(await count(), '0');
  assert.ok(await undo.isDisabled());
  await page.goto(copied);
  await undo.waitFor();
  assert.deepEqual(await widths(), ['2280', '2120']);
  await undo.click();
  assert.equal(await field.inputValue(), '0');
  assert.equal(await count(), '1');
  assert.equal(await root.locator('[data-kr-toggle]').getAttribute('aria-pressed'), 'false');
  await page.goto(url + '?kerning=unknown#kerning');
  await field.waitFor();
  assert.match(await root.locator('.kr-notice').textContent(), /Unknown/);
  assert.deepEqual(await widths(), ['2220', '2040']);
  assert.deepEqual(errors, []);
}
