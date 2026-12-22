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
  const search = kit.locator('input[type=search]');
  const get = key => kit.locator('[data-' + key + ']');
  const y = kit.locator('[data-axis=y]');
  const guide = base + '/design-system/';
  async function point(draft, stored, steps) {
    await page.waitForFunction(value => document.querySelector('#kit-demo [data-draft]')?.textContent === String(value), draft);
    assert.deepEqual(await kit.locator('dd[data-draft], dd[data-bold], dd[data-light], dd[data-steps]').allTextContents(),
      [draft, stored, 505, steps].map(String));
  }
  const width = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  for (const [query, ids] of [
    ['Y', ['selection', 'info']], ['height', ['selection', 'info']], ['coordinate', ['selection', 'info']],
    ['Undo', ['undo', 'toolbar']], ['Apply', ['apply', 'accept']], ['toolbar Undo', ['toolbar']], ['Unknown', []],
  ]) {
    await search.fill(query);
    assert.deepEqual(await kit.locator('[data-sheet]:visible').evaluateAll(bs => bs.map(b => b.dataset.sheet)), ids);
  }
  await press('.kit-find button');
  await page.setViewportSize({ width: 320, height: 840 });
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
  await choose('apply');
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
