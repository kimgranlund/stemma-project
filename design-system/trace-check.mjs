// Prove the route through the cascade even when two tokens have the same colour.
import assert from 'node:assert/strict';

export async function checkTrace(browser, base) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.goto(base + '/design-system/?control=apply.360#controls');
    const trace = page.locator('#trace');
    const apply = page.locator('#specimen [data-act=accept]');
    const search = page.locator('#inventory-guide input');
    const swatches = trace.locator('.trace-fills strong');
    await swatches.first().waitFor();
    for (const colorScheme of ['light', 'dark']) {
      for (const contrast of ['no-preference', 'more']) {
        await page.emulateMedia({ colorScheme, contrast });
        await page.waitForFunction(({ colorScheme, contrast }) => {
          const mode = colorScheme === 'light' ? 'Light' : 'Dark';
          return document.querySelector('.trace-results p').textContent.startsWith(mode +
            (contrast === 'more' ? ' · Higher contrast' : ' · sRGB'));
        }, { colorScheme, contrast });
        const tokens = [['--solid-face', '--accent'], ['--solid-hover-face', '--accent-hover'], ['--solid-pressed-face', '--accent-active']];
        for (const [i, [face, token]] of tokens.entries()) {
          if (i === 1) await apply.hover();
          if (i === 2) await page.mouse.down();
          await page.waitForFunction(value => document.querySelector('#part-token').textContent === value, face);
          const read = node => [getComputedStyle(node).backgroundColor, getComputedStyle(node).color];
          const actual = await apply.evaluate(read);
          if (!await page.evaluate(() => matchMedia('(color-gamut: p3)').matches)) {
            assert.deepEqual(actual, await swatches.nth(i).evaluate(read), face);
          }
          assert.deepEqual(actual, await apply.evaluate((button, name) => {
            const sample = document.createElement('span');
            sample.style.cssText = 'background:var(' + name + ');color:var(--accent-ink)';
            document.body.append(sample);
            const values = [getComputedStyle(sample).backgroundColor, getComputedStyle(sample).color];
            sample.remove();
            return values;
          }, token), face);
          assert.equal(await apply.evaluate((button, name) => {
            const style = document.documentElement.style;
            style.setProperty(name, 'rgb(17, 32, 51)');
            const colour = getComputedStyle(button).backgroundColor;
            style.removeProperty(name);
            return colour;
          }, token), 'rgb(17, 32, 51)', token);
        }
        await page.mouse.move(0, 0);
        await page.mouse.up();
        await page.waitForFunction(() => document.querySelector('#part-token').textContent === '--solid-face');
      }
    }
    assert.match(await trace.innerText(), /sRGB 8\.42 \(below minimum\) · Display P3 9\.28 \(below minimum\)/);
    await trace.locator('select').selectOption('light');
    assert.doesNotMatch(await trace.innerText(), /below minimum/);
    await page.locator('#part-token').click();
    assert.equal(await search.inputValue(), '--solid-face');
    await trace.locator('[data-foundation="--accent-hover"]').click();
    assert.equal(await search.inputValue(), '--accent-hover');
    assert.equal(await page.locator('#inventory-guide [data-foundation="--accent-hover"]:visible').count(), 1);
    await page.selectOption('#theme', 'dark');
    await trace.getByRole('link', { name: 'Try Apply' }).press('Enter');
    assert.equal(await page.inputValue('#theme'), 'dark');
    assert.equal(new URL(page.url()).hash, '#controls');
    await apply.focus();
    // Let the focus measurement finish so only the key press can report the held state.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.keyboard.down('Space');
    await page.waitForFunction(() => {
      const button = document.querySelector('#specimen [data-act=accept]');
      return button.matches(':active') && document.querySelector('#part-token').textContent === '--solid-pressed-face';
    });
    await page.keyboard.up('Space');
    await page.waitForSelector('#specimen [data-act=undo]');
  } finally {
    await page.close();
  }
}
