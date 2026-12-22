import assert from 'node:assert/strict';

export async function checkShell(page, base) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 320, height: 740 });
  const sample = page.locator('#kit-demo .kit-live .kit-shell');
  const get = selector => sample.locator(selector);
  const focused = locator => locator.evaluate(el => el.matches(':focus'));
  await page.goto(base + '/design-system/?kit=commands.open#kit');
  async function start(key) {
    const [family, preset] = key.split('.');
    const button = page.locator('#kit-demo [data-family=' + family + ']');
    if (await button.getAttribute('aria-pressed') !== 'true') await button.press('Enter');
    if (key !== 'commands.open') await page.locator('#kit-demo [data-preset=' + preset + ']').press('Enter');
    assert.equal(new URL(page.url()).searchParams.get('kit'), key);
    await sample.waitFor();
    assert.ok(await sample.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth === 320));
  }
  await start('commands.open');
  await get('[data-fill]').press('Space');
  assert.equal(await get('.ks-ink').evaluate(el => getComputedStyle(el).fill), 'none');
  await page.keyboard.press('ArrowDown');
  assert.ok(await focused(get('[data-reset-view]')));
  await page.keyboard.press('Enter');
  assert.ok(await focused(get('summary')));
  assert.ok(await get('[data-fill]').isChecked());
  await page.keyboard.press('ArrowDown');
  assert.ok(await focused(get('[data-guide]')));
  await page.keyboard.press('Escape');
  assert.ok(await focused(get('summary')));

  for (const [state, result] of [['proof', 'Show Proof'], ['unmatched', 'Ask the agent']]) {
    await start('commands.' + state);
    await get('.cmdk-open').press('Enter');
    const option = get('[aria-selected=true]');
    assert.ok((await option.textContent()).includes(result));
    await page.keyboard.press('Enter');
    await get('dialog').waitFor({ state: 'hidden' });
    assert.ok((await get('[role=status]').textContent()).includes(result));
    await get('.cmdk-open').press('Enter');
    await page.keyboard.press('Escape');
    await get('dialog').waitFor({ state: 'hidden' });
    assert.ok(await focused(get('.cmdk-open')));
  }

  for (const mode of ['docked', 'floating', 'closed']) {
    await start('navigation.' + mode);
    const pane = get('.ks-pane');
    assert.equal(await pane.isVisible(), mode !== 'closed');
    const width = async () => (await get('svg.ks-letter').boundingBox()).width;
    await get('[data-rail=selection]').press('Enter');
    assert.equal(await pane.locator('summary').textContent(), 'Selection');
    const open = await width();
    await page.keyboard.press('Enter');
    assert.equal(await width() === open, mode === 'floating');
    await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowRight');
    assert.ok(await focused(get('[role=tab][aria-selected=true]')));
    assert.equal(await get('[role=tabpanel]').textContent(), 'No proposals to review.');
  }

  await start('feedback.empty');
  const step = get('[data-step]');
  await step.press('Enter');
  assert.match(await get('[role=status]').textContent(), /Waiting/);
  await step.press('Enter');
  assert.ok(await get('.badge').isVisible());
  await get('[data-view]').press('Enter');
  assert.ok(await get('.badge').isHidden());
  assert.ok(await focused(get('.problem-row')));
  await page.keyboard.press('Enter');
  assert.ok(await get('.trace').isVisible());
  await step.press('Enter');
  assert.equal(await get('[role=status]').textContent(), 'Preview ready.');
  assert.deepEqual(errors, []);
}
