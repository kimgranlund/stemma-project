import assert from 'node:assert/strict';

export async function checkShared(page, base) {
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  const url = base + '/design-system/';
  await page.goto(url + '#shared');
  const root = page.locator('#shared');
  const get = q => root.locator(q);
  const preset = get('[data-sh-preset]');
  const peaks = () => get('[data-sh-peak]').allTextContents();
  const enter = q => get(q).press('Enter');
  const focused = q => get(q + ':focus').waitFor();
  await get('[data-sh-source]').waitFor();
  assert.deepEqual(await peaks(), ['300', '735', '850']);
  assert.equal(await get('.sh-before').count(), 2);
  await get('[data-sh-guides]').uncheck();
  assert.equal(await get('.sh-before, [data-sh-point]').count(), 0);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    const layout = await root.evaluate(el => {
      const [source, o, n] = el.querySelectorAll('[data-sh-glyph]');
      return {
        fits: [el, source, o, n, ...el.querySelectorAll('.sh-panes > div')].every(node => node.scrollWidth <= node.clientWidth),
        paired: o.offsetTop === n.offsetTop && o.querySelector('svg').getScreenCTM().a === n.querySelector('svg').getScreenCTM().a,
        stacked: source.offsetTop !== o.offsetTop,
      };
    });
    assert.deepEqual(layout, { fits: true, paired: true, stacked: width === 320 });
  }
  await enter('[data-sh-reset]');
  assert.equal(await get('[data-sh-point]').count(), 1);
  assert.deepEqual(await peaks(), ['185', '735', '735']);
  await enter('[data-host=oacute]');
  await focused('[data-source=acutecomb]');
  await enter('[data-decompose]:visible');
  await focused('[data-sh-undo]');
  await enter('[data-components-back]');
  await focused('[data-sh-pick]');
  await page.keyboard.press('Enter');
  await focused('[data-axis=y]');
  await get('[data-axis=y]').fill('305');
  assert.deepEqual(await peaks(), ['185', '735', '735']);
  await page.keyboard.press('Enter');
  await focused('[data-axis=y]');
  assert.deepEqual(await peaks(), ['305', '735', '855']);
  await enter('[data-sh-undo]');
  await enter('[data-sh-undo]');
  await focused('[data-sh-pick]');
  assert.ok(await get('[data-sh-undo]').isDisabled());
  assert.deepEqual(await peaks(), ['185', '735', '735']);

  await preset.selectOption('shared');
  assert.deepEqual(await peaks(), ['300', '850', '850']);
  await preset.selectOption('detached');
  assert.equal(await get('[data-host]').count(), 1);
  assert.deepEqual(await peaks(), ['185', '735', '735']);
  await preset.selectOption('both');
  assert.deepEqual(await peaks(), ['285', '710', '825']);
  await enter('[data-sh-undo]');
  await enter('[data-sh-copy]');
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied, url + '?shared=both.light#shared');
  await page.goto(url + '?shared=invalid#shared');
  await get('.sh-notice:not(:empty)').waitFor();
  assert.deepEqual(await peaks(), ['300', '735', '850']);
  await page.goto(copied);
  await get('[data-sh-source]').waitFor();
  assert.ok(await get('[data-sh-all]').isChecked());
  assert.equal(await get('[data-components-back]').count(), 1);
  assert.deepEqual(await peaks(), ['285', '710', '825']);
  assert.deepEqual(errors, []);
}
