import assert from 'node:assert/strict';

export async function checkAccents(page, base) {
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  const url = base + '/design-system/';
  await page.goto(url + '#accents');
  const root = page.locator('#accents');
  const live = root.locator('[data-ac-sample=live]');
  const manual = root.locator('[data-ac-sample=manual]');
  const undo = live.locator('[data-ac-undo]');
  const preset = root.locator('[data-ac-preset]');
  const values = sample => sample.locator('dd').allTextContents();
  const field = (sample, axis) => sample.locator('[data-placement-row]:has([data-source=o]) [data-offset=' + axis + ']');
  await field(live, 'x').waitFor();
  assert.deepEqual(await values(live), ['420', '420', '0', '1']);
  assert.deepEqual(await values(manual), ['420', '300', '120', '1']);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    const layout = await root.evaluate(el => {
      const cards = [...el.querySelectorAll('[data-ac-sample]')];
      return {
        fits: [el, ...cards].every(n => n.scrollWidth <= n.clientWidth),
        row: cards[0].offsetTop === cards[1].offsetTop,
        fields: [...el.querySelectorAll('[data-offset]')].filter(n => n.offsetWidth >= 30).length,
      };
    });
    assert.deepEqual(layout, { fits: true, row: width > 760, fields: 8 });
  }
  const guides = root.locator('[data-ac-guides]');
  await guides.uncheck();
  assert.equal(await root.locator('[data-ac-anchor]').count(), 0);
  assert.ok(await root.locator('.ac-key').isHidden());
  await guides.check();
  assert.equal(await root.locator('[data-ac-anchor]').count(), 4);
  await undo.press('Enter');
  assert.ok(await field(live, 'x').evaluate(el => document.activeElement === el));
  assert.deepEqual(await values(live), ['300', '300', '0', '0']);
  assert.deepEqual(await values(manual), ['420', '300', '120', '1']);
  await field(manual, 'y').fill('90');
  await field(manual, 'y').press('Enter');
  assert.deepEqual(await values(manual), ['420', '300', '150', '2']);
  await field(live, 'x').fill('-450');
  await field(live, 'x').press('Enter');
  const frames = await root.locator('.ac-art svg').evaluateAll(nodes => nodes.map(n => n.getAttribute('viewBox')));
  assert.equal(frames[0], frames[1]);
  assert.ok(Number(frames[0].split(' ')[0]) < -400);

  await preset.selectOption('both');
  assert.deepEqual(await values(live), ['400', '400', '0', '1']);
  assert.deepEqual(await values(manual), ['400', '280', '120', '1']);
  await root.locator('[data-ac-copy]').click();
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied, url + '?accents=both.light#accents');
  await root.locator('[data-ac-reset]').click();
  assert.ok(await undo.isDisabled());
  assert.equal(await root.locator('[data-components-back]').count(), 2);
  await page.goto(copied);
  await field(live, 'x').waitFor();
  assert.deepEqual(await values(live), ['400', '400', '0', '1']);
  assert.ok(await root.locator('[data-ac-all]').isChecked());
  await live.locator('[data-source=acutecomb]').press('Enter');
  await live.locator('[data-components-back]:focus').waitFor();
  await page.keyboard.press('Enter');
  await live.locator('[data-source=acutecomb]:focus').waitFor();
  await live.locator('[data-decompose]').last().press('Enter');
  await live.locator('[data-ac-undo]:focus').waitFor();
  assert.deepEqual(await values(live), ['400', '—', '—', '2']);
  await live.locator('[data-decompose]').press('Enter');
  await live.locator('[data-ac-undo]:focus').waitFor();
  assert.deepEqual(await values(live), ['—', '—', '—', '3']);
  assert.equal(await live.locator('[data-ac-part]').count(), 0);
  assert.equal(await live.locator('[data-components-status]').textContent(), '');
  assert.ok(await live.locator('.ac-art svg g path').nth(1).getAttribute('d'));
  await undo.press('Enter');
  await undo.press('Enter');
  assert.deepEqual(await values(live), ['400', '400', '0', '1']);
  await page.goto(url + '?accents=unknown#accents');
  await field(live, 'x').waitFor();
  assert.match(await root.locator('.ac-notice').textContent(), /Unknown/);
  assert.deepEqual(await values(live), ['420', '420', '0', '1']);
  assert.deepEqual(errors, []);
}
