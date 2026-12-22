// Check the preset, its readout and the actual host side by side. coordinate-check.mjs compares both to the editor.
import assert from 'node:assert/strict';

export async function checkKit(page, base) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  const kit = page.locator('#kit-demo');
  const press = selector => kit.locator(selector).press('Enter');
  const choose = id => press('[data-sheet=' + id + ']');
  const preset = id => press('[data-preset="' + id + '"]');
  const search = kit.locator('.kit-find input');
  const get = key => kit.locator('[data-' + key + ']');
  const y = kit.locator('[data-axis=y]');
  const guide = base + '/design-system/';
  async function point(draft, stored, steps) {
    await page.waitForFunction(value => document.querySelector('#kit-demo [data-draft]')?.textContent === String(value), draft);
    assert.deepEqual(await kit.locator('dd[data-draft], dd[data-bold], dd[data-light], dd[data-steps]').allTextContents(),
      [draft, stored, 505, steps].map(String));
  }
  const width = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  const family = id => press('[data-family=' + id + ']');
  const live = kit.locator('.kit-live');
  const active = () => live.getAttribute('data-example');
  const names = kit.locator('[data-family]:visible');
  assert.equal(await names.count(), 12);
  for (const [query, ids] of [
    ['Y', ['selection']], ['height', ['selection', 'drawing']], ['coordinate', ['selection']],
    ['Undo', ['buttons', 'selection', 'apply']], ['Apply', ['buttons', 'apply']], ['toolbar Undo', ['buttons']], ['Unknown', []],
    ['search', ['entry', 'commands']], ['slider', ['adjust']], ['handle', ['drawing']], ['no local match', ['commands']],
  ]) {
    await search.fill(query);
    assert.deepEqual(await names.evaluateAll(bs => bs.map(b => b.dataset.family)), ids, query);
    if (query === 'toolbar Undo') assert.equal(await active(), 'toolbar');
  }
  assert.equal(new URL(page.url()).searchParams.get('kit'), 'commands.unmatched');
  await press('.kit-find button');
  await page.setViewportSize({ width: 320, height: 840 });
  for (const name of await names.evaluateAll(bs => bs.map(b => b.dataset.family))) {
    await family(name);
    assert.equal(await active(), name);
    const role = await kit.locator('[data-foundation]').textContent();
    await page.locator('#inventory-list [data-foundation="' + role + '"]').waitFor({ state: 'attached' });
    const source = await kit.locator('[data-file]').evaluate(a => a.href);
    assert.equal((await page.request.get(source)).status(), 200, source);
    await width();
  }
  await family('buttons');
  const action = label => live.getByRole('button', { name: label, exact: true });
  const outline = () => live.locator('.kit-letter path').getAttribute('d');
  const start = await outline();
  assert.ok(await action('Undo').isDisabled());
  await action('Apply').press('Enter');
  assert.ok(await action('Apply').isDisabled());
  assert.notEqual(await outline(), start);
  assert.match(await live.locator('output').textContent(), /575/);
  assert.ok(await action('Undo').evaluate(node => node.matches(':focus')));
  await page.keyboard.press('Space');
  assert.equal(await outline(), start);
  await action('Reset').press('Enter');
  await action('Reject').press('Enter');
  assert.equal(await outline(), start);
  assert.ok(await action('Undo').isDisabled());
  await family('segments');
  const light = action('Light');
  await action('Bold').press('ArrowLeft');
  assert.ok(await light.evaluate(el => el === document.activeElement));
  assert.equal(await light.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Space');
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
  assert.notEqual(await outline(), start);
  for (const example of ['tools', 'scenes']) {
    await preset(example);
    await live.locator('button').first().press('End');
    await page.keyboard.press('Enter');
    assert.equal(await live.locator('button').last().getAttribute('aria-pressed'), 'true');
    assert.ok(await live.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  await family('selection');
  for (const id of ['selection', 'info']) {
    await choose(id);
    const blank = id === 'selection' ? 525 : 0;
    const count = id === 'selection' ? 1 : 2;
    const undone = id === 'selection' ? 515 : 525;
    await preset('start');
    await point(515, 515, 0);
    assert.ok(await get('undo').isDisabled());
    await kit.locator('[data-axis=x]').press('Tab');
    assert.ok(await y.evaluate(el => {
      const face = el.closest('.field-in') ?? el;
      return el.matches(':focus-visible') && parseFloat(getComputedStyle(face).outlineWidth) > 0;
    }));
    await y.fill('525');
    await point(525, 515, 0);
    await y.press('Enter');
    await point(525, 525, 1);
    await y.fill('');
    await y.press('Tab');
    await point(blank, blank, count);
    await press('[data-undo]');
    await point(undone, undone, count - 1);
    assert.deepEqual(await kit.locator('.kit-current td').allTextContents(), [525, blank, undone].map(String));
    for (const [state, draft, stored, steps] of [
      ['draft', 525, 515, 0], ['commit', 525, 525, 1], ['zero', 0, 0, 2],
      ['undo', undone, undone, count - 1], ['blank', blank, blank, count],
    ]) {
      await preset(state);
      await point(draft, stored, steps);
      assert.equal(page.url(), guide + '?kit=' + id + '.' + state + '#kit');
    }
    await width();
  }
  await page.reload();
  await point(0, 0, 2);
  await page.goBack();
  await point(525, 525, 1);
  await page.goForward();
  await point(0, 0, 2);
  await family('apply');
  await preset('480');
  await width();
  await press('[data-act=show]');
  await press('[data-accept]');
  await press('[data-act=undo]');
  assert.equal(page.url(), guide + '?kit=undo.applied.undone#kit');
  await page.reload();
  await kit.getByRole('button', { name: 'Replay edit' }).waitFor();
  await press('[data-compare]');
  await page.locator('#specimen').getByRole('button', { name: 'Replay edit' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('kit'), 'undo.applied.undone');
  await preset('later');
  assert.equal(await kit.locator('[data-act=undo]').count(), 0);
  await kit.getByRole('button', { name: 'Undo later move' }).press('Enter');
  await press('[data-act=undo]');
  await family('buttons');
  await choose('toolbar');
  await press('.icon-btn');
  assert.equal(page.url(), guide + '?control=undo.applied.undone&kit=toolbar.empty#kit');
  await press('.icon-btn');
  assert.equal(await kit.locator('.kit-live [role=status]').textContent(), 'Nothing to undo');
  await page.goto(guide + '?kit=info.12345#kit');
  await point(515, 515, 0);
  assert.match(await kit.locator('.kit-status').innerText(), /Unknown preset/);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(url) { window.presetURL = url; } } });
  });
  await choose('info');
  await preset('draft');
  await press('[data-copy-kit]');
  const url = await page.evaluate(() => window.presetURL);
  assert.equal(url, guide + '?kit=info.draft#kit');
  await page.goto(url);
  await point(525, 515, 0);
  assert.ok(await kit.locator('.coordinate-window').evaluate(el => el.inert));
  assert.deepEqual(errors, []);
}
