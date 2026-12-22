import assert from 'node:assert/strict';

export async function checkRoutes(page, base) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 320, height: 820 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const live = page.locator('#state-live .kit-live');
  const values = page.locator('#state-live .route-notes dd');
  const reset = page.locator('[data-reset-route]');
  // This macOS WebKit runner skips ordinary buttons with Tab alone.
  const tab = process.platform === 'darwin' && page.context().browser().browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
  async function start(key) {
    await page.locator('[data-route=' + key + ']').press('Enter');
    await reset.press('Enter');
    assert.equal(await live.getAttribute('data-example'), key);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  }
  async function step(key, selector, expected) {
    await page.keyboard.press(key === 'Tab' ? tab : key);
    const target = live.locator(selector);
    await target.and(page.locator(':focus')).waitFor();
    assert.deepEqual(await values.allTextContents(), expected);
  }
  // Leave a second palette in the component library with its last result list intact.
  await page.goto(base + '/design-system/?kit=commands.proof&states=glyphs.3#states');
  await live.locator('[data-glyph=n]').waitFor();
  assert.equal(await values.first().textContent(), 'Outside');
  const n = '[data-glyph=n]', o = '[data-glyph=o]';
  await reset.press('Enter');
  await page.keyboard.press('Tab');
  await live.locator(n + ':focus').waitFor();
  assert.deepEqual(await values.allTextContents(), ['n', 'n', 'n']);
  await step('ArrowRight', o, ['o', 'n', 'n']);
  await step('Space', o, ['o', 'o', 'n']);
  await step('ArrowLeft', n, ['n', 'o', 'n']);
  await step('Space', n, ['n', 'n', 'n']);
  assert.ok(await live.locator(n).evaluate(el => el.matches('[aria-selected=true][data-agent-mark=ended]:focus-visible')));
  await step('Tab', 'button', ['Undo edit', 'n', 'n']);
  await step('Enter', 'button', ['Simulate edit', 'n', '—']);

  await start('segments');
  await step('Tab', '[value=m-bold]', ['Bold', 'Bold', '700']);
  await step('ArrowLeft', '[value=m-light]', ['Light', 'Bold', '700']);
  await step('Space', '[value=m-light]', ['Light', 'Light', '300']);

  await start('buttons');
  await step('Tab', '.primary', ['Apply', 'Pending', 'Unavailable']);
  await step('Enter', '.icon-btn', ['Undo', 'Applied', 'Available']);
  await step('Space', '.link-btn', ['Reset', 'Undone', 'Unavailable']);
  await step('Enter', '.primary', ['Apply', 'Pending', 'Unavailable']);
  await step('Tab', 'button', ['Reject', 'Pending', 'Unavailable']);
  await step('Enter', '.link-btn', ['Reset', 'Rejected', 'Unavailable']);

  const kit = page.locator('#kit-demo .kit-live');
  await kit.locator('.cmdk-open').press('Enter');
  await page.keyboard.press('Escape');
  await kit.locator('dialog').waitFor({ state: 'hidden' });
  // Simulate moving on immediately after dismissal, before the close event arrives.
  assert.ok(await kit.evaluate(async host => {
    const trigger = host.querySelector('.cmdk-open');
    const dialog = host.querySelector('dialog');
    const next = document.querySelector('[data-route=commands]');
    trigger.focus();
    trigger.click();
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    dialog.close();
    next.focus();
    await closed;
    return document.activeElement === next;
  }));
  await start('commands');
  await step('Tab', 'summary', ['View', 'Closed', 'Closed']);
  await step('ArrowDown', '[data-guide]', ['Metrics', 'Open', 'Closed']);
  await step('Escape', 'summary', ['View', 'Closed', 'Closed']);
  await step('Tab', '.cmdk-open', ['Go, do or ask', 'Closed', 'Closed']);
  await step('Enter', '[role=combobox]', ['Find a sample command', 'Closed', 'Open']);
  const active = () => live.locator('[role=combobox]').evaluate(input => {
    const id = input.getAttribute('aria-activedescendant');
    return document.querySelectorAll('#' + id).length === 1 &&
      document.getElementById(id) === input.closest('dialog').querySelector('[aria-selected=true]');
  });
  assert.ok(await active());
  await page.keyboard.press('ArrowDown');
  assert.ok(await active());
  await live.locator('[role=combobox]').fill('n');
  assert.ok(await active());
  await step('Escape', '.cmdk-open', ['Go, do or ask', 'Closed', 'Closed']);
  assert.ok(await kit.locator('dialog').isHidden());

  await start('feedback');
  await step('Tab', '[data-problems]', ['Problems, 1 new', '1', 'Hidden']);
  await step('Tab', '[data-view]', ['View', '1', 'Hidden']);
  await step('Enter', '.problem-row', ['Preview failed', '0', 'Hidden']);
  await step('Enter', '.problem-row', ['Preview failed', '0', 'Visible']);
  await step('Tab', '[data-step]', ['Retry preview', '0', 'Visible']);
  await step('Enter', '[data-step]', ['Start again', '0', 'Hidden']);
  assert.equal(await live.locator('[role=status]').textContent(), 'Preview ready.');
  assert.deepEqual(errors, []);
}
