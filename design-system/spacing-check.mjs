import assert from 'node:assert/strict';

export async function checkSpacing(page, base) {
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  const url = base + '/design-system/';
  await page.goto(url + '#spacing');
  const root = page.locator('#spacing');
  const nudge = root.locator('[data-run=nudge]');
  const left = nudge.locator('[data-spacing=left] input');
  const values = query => root.locator(query).allTextContents();
  const light = () => values('[data-weight=light] [data-lsb]');
  await left.waitFor();
  assert.deepEqual(await light(), ['90', '60']);
  assert.deepEqual(await values('[data-weight=bold] [data-lsb]'), ['60', '60']);
  assert.deepEqual(await values('.sp-line span'), ['1710 u', '1620 u']);
  assert.match(await root.locator('.sp-difference').textContent(), /90 units/);
  for (const width of [320, 1200]) {
    await page.setViewportSize({ width, height: 840 });
    const layout = await root.evaluate(el => {
      const cards = [...el.querySelectorAll('[data-run]')];
      return {
        row: cards[0].offsetTop === cards[1].offsetTop,
        fits: el.scrollWidth <= el.clientWidth && cards.every(c => c.scrollWidth <= c.clientWidth),
        fields: [...el.querySelectorAll('.sp-panel input')].filter(n => n.offsetWidth >= 30).length,
      };
    });
    assert.deepEqual(layout, { row: width === 1200, fits: true, fields: 6 }, String(width));
  }
  await nudge.locator('[data-undo]').press('Enter');
  assert.ok(await left.evaluate(el => document.activeElement === el));
  assert.deepEqual(await light(), ['80', '60']);
  await left.fill('-15');
  await left.press('Enter');
  assert.deepEqual(await light(), ['-15', '60']);
  assert.equal(await nudge.locator('.sp-bearing').getAttribute('x'), '-15');
  for (const query of ['.sp-detail', '.sp-line svg']) {
    const boxes = await root.locator(query).evaluateAll(nodes => nodes.map(n => n.getAttribute('viewBox')));
    assert.equal(boxes[0], boxes[1]);
  }
  // A very negative right bearing can push the third origin behind the first.
  const right = nudge.locator('[data-spacing=right] input');
  await right.fill('-900');
  await right.press('Enter');
  const advance = Number(await nudge.locator('[data-weight=light] [data-width]').textContent());
  assert.ok(advance < 0);
  assert.ok(await nudge.locator('.sp-line svg').evaluate(svg => svg.viewBox.baseVal.x) < 3 * advance);
  await root.locator('[data-all]').uncheck();
  assert.deepEqual(await light(), ['-15', '60']);
  await root.locator('[data-sp-replay]').click();
  assert.deepEqual(await light(), ['80', '80']);
  assert.deepEqual(await values('[data-edits]'), ['1', '1']);
  await root.locator('[data-sp-copy]').click();
  assert.equal(await page.evaluate(() => window.copied), url + '?spacing=single.light.result#spacing');
  await root.locator('[data-preview=bold]').click();
  assert.deepEqual(await values('.sp-line span'), ['1830 u', '1830 u']);
  await root.locator('[data-sp-reset]').click();
  assert.deepEqual(await values('[data-edits]'), ['0', '0']);
  assert.equal(page.url(), url + '?spacing=single.bold.start#spacing');
  await page.goto(await page.evaluate(() => window.copied));
  await left.waitFor();
  assert.deepEqual(await light(), ['80', '80']);
  assert.deepEqual(await values('[data-edits]'), ['1', '1']);
  await page.goto(url + '?spacing=unknown#spacing');
  await left.waitFor();
  assert.deepEqual(await light(), ['90', '60']);
  assert.match(await root.locator('[data-sp-message]').textContent(), /Unknown/);
  assert.deepEqual(errors, []);
}
