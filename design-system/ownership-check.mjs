// Compare the actual selected point with the guide's two disposable sessions.
import assert from 'node:assert/strict';

export async function checkOwnership(browser, base) {
  const guide = base + '/design-system/';
  const page = await browser.newPage({ viewport: { width: 1180, height: 860 } });
  const editor = await browser.newPage();
  const errors = [];
  for (const p of [page, editor]) {
    p.setDefaultTimeout(6000);
    p.on('pageerror', error => errors.push(error.message));
  }
  const demo = page.locator('#owner-demo');
  const numbers = () => demo.locator('.owner-numbers strong').allTextContents();
  const panels = demo.locator('.owner-scene');
  const marks = () => demo.locator('.selected').evaluateAll(nodes => nodes.map(el => {
    const { x, y, width, height } = el.getBBox();
    return [el.tagName, x, y, width, height];
  }));
  const style = el => {
    const css = getComputedStyle(el);
    return [css.stroke, css.fill, css.strokeWidth, el.getAttribute('r'), css.strokeDasharray];
  };
  try {
    await Promise.all([page.goto(guide + '#ownership'), editor.goto(base)]);
    await editor.waitForFunction(() => window.stemma?.session);
    await editor.evaluate(() => {
      const { canvas } = stemma.session;
      canvas.setGlyph('n');
      canvas.setMaster('m-bold');
    });
    await page.waitForSelector('#owner-mode');
    assert.deepEqual(await numbers(), ['8.42', '9.28', '10', 'Below target']);
    assert.match(await demo.innerText(), /accepted exceptions/);
    const original = await marks();
    assert.deepEqual(original[0], original[1]);
    assert.equal(await panels.first().locator('code').innerText(), 'n16 · Y 515');
    for (const colorScheme of ['dark', 'light']) {
      for (const contrast of ['more', 'no-preference']) {
        const mode = colorScheme + (contrast === 'more' ? '-contrast' : '');
        await page.selectOption('#owner-mode', mode);
        await editor.emulateMedia({ colorScheme, contrast });
        await editor.waitForFunction(({ scheme, more }) =>
          matchMedia('(prefers-color-scheme: dark)').matches === (scheme === 'dark') &&
          matchMedia('(prefers-contrast: more)').matches === more, { scheme: colorScheme, more: contrast === 'more' });
        assert.equal((await numbers()).at(-1), mode === 'dark-contrast' ? 'Below target' : 'Meets target');
        for (const byAgent of [false, true]) {
          // The editor's selection signal tracks IDs. Measure a fresh selection for each owner.
          await editor.evaluate(() => stemma.session.canvas.setSelection([]));
          await editor.waitForFunction(() => !document.querySelector('.node.selected'));
          await editor.evaluate(byAgent => stemma.session.canvas.setSelection(['n16'], { byAgent }), byAgent);
          const live = editor.locator('.node.selected' + (byAgent ? '.agent' : ':not(.agent)')).first();
          await live.waitFor();
          const example = panels.nth(+byAgent).locator('.node.selected');
          // The side-by-side study always shows the sRGB source.
          if (!await editor.evaluate(() => matchMedia('(color-gamut: p3)').matches)) {
            assert.deepEqual(await example.evaluate(style), await live.evaluate(style), mode);
          }
        }
      }
    }
    await page.check('#owner-mono');
    await page.check('#owner-ghost');
    await demo.locator('[data-cue=label]').press('Enter');
    assert.deepEqual(await panels.locator('b').allTextContents(), ['You', 'Agent']);
    assert.equal(await demo.locator('.owner-rings circle').count(), 0);
    await demo.locator('[data-cue=ring]').press('Space');
    assert.deepEqual(await marks(), original);
    assert.equal(await demo.locator('.ghost').count(), 2);
    assert.equal(await demo.locator('.ghost-point').count(), 12);
    assert.equal(await demo.locator('.owner-rings circle').evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    for (const [key, count] of [['corner', 1], ['handle', 1], ['pair', 2], ['dense', 3]]) {
      await page.selectOption('#owner-point', key);
      assert.equal(await panels.first().locator('.selected').count(), count);
      assert.equal(await panels.last().locator('.selected.agent').count(), count);
      assert.equal(await panels.last().locator('.owner-rings circle').count(), count);
      assert.deepEqual((await marks()).slice(0, count), (await marks()).slice(count));
    }
    await page.selectOption('#theme', 'dark');
    await page.reload();
    await page.waitForSelector('.owner-rings circle');
    assert.equal(await page.inputValue('#owner-point'), 'dense');
    assert.equal(await page.isChecked('#owner-ghost'), true);
    assert.equal(await page.isChecked('#owner-mono'), true);
    await demo.locator('summary').click();
    await demo.locator('[data-foundation="--agent"]').first().click();
    const row = page.locator('#inventory-list [data-foundation="--agent"]');
    await row.locator('summary').click();
    assert.match(await row.innerText(), /\.node\.selected\.agent/);
    assert.match(await row.innerText(), /\.ghost/);
    await page.setViewportSize({ width: 320, height: 740 });
    await page.emulateMedia({ forcedColors: 'active' });
    await page.goto(guide + '?owner=unknown.dark.off.0.0#ownership');
    await page.waitForSelector('#owner-status');
    assert.match(await page.innerText('#owner-status'), /Unknown proof/);
    await page.selectOption('#owner-point', 'dense');
    await demo.locator('[data-cue=ring]').click();
    await demo.locator('summary').click();
    assert.ok(await demo.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await editor.close();
  }
}
