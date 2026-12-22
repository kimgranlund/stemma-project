// The guide must show the recorded points and save the same frame at another aspect ratio.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function checkMaterials(browser, base) {
  const url = base + '/design-system/';
  const page = await browser.newPage({ viewport: { width: 1040, height: 850 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(6000);
  const press = page.locator('#press');
  const button = name => press.getByRole('button', { name, exact: true });
  const slider = press.getByRole('slider');
  const pixels = () => press.locator('.plate-stage canvas').evaluate(c => c.toDataURL());
  try {
    await page.goto(url + '#materials');
    await press.locator('[data-plate]').first().waitFor();
    assert.equal(await slider.inputValue(), '66');
    const read = () => press.locator('.plate-readout').innerText();
    const first = await pixels();
    assert.equal(await read(), 'Y · n16 575   n7 485 u');
    await button('Before').press('Enter');
    assert.equal(await read(), 'Y · n16 515   n7 425 u');
    const before = await pixels();
    assert.ok(before !== first);
    await button('Undo').press('Space');
    assert.ok(await pixels() === before);
    await button('Play').press('Enter');
    await page.waitForFunction(() => document.querySelector('#press input[type=range]').value < 144);
    await button('Pause').press('Enter');

    const samples = new Set();
    for (const b of await press.locator('[data-plate]').all()) {
      await b.click();
      await button('Applied').click();
      samples.add(await pixels());
    }
    assert.equal(samples.size, 6);
    await page.selectOption('#plate-view', 'macro');
    await page.selectOption('#plate-format', 'tall');
    await slider.press('ArrowLeft');
    await press.getByRole('checkbox').uncheck();
    await page.selectOption('#theme', 'dark');
    assert.equal(new URL(page.url()).searchParams.get('plate'), 'silk.macro.tall.65.0');
    const saved = await pixels();
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: s => { window.copiedFrame = s; } }, configurable: true,
    }));
    await button('Copy frame link').click();
    const link = await page.evaluate(() => window.copiedFrame);
    assert.equal(link, url + '?plate=silk.macro.tall.65.0#materials');
    await page.goto(link);
    await press.locator('.plate-stage canvas').waitFor();
    assert.ok(await pixels() === saved);
    await page.selectOption('#plate-view', 'mask');
    assert.equal(await press.getByRole('checkbox').isDisabled(), true);
    const [download] = await Promise.all([page.waitForEvent('download'), button('Save PNG').click()]);
    const png = await readFile(await download.path());
    assert.equal(download.suggestedFilename(), 'Stemma-silk-mask-tall-065-clean.png');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 1920]);
    assert.deepEqual(await page.evaluate(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas').getContext('2d');
      c.drawImage(img, 0, 0, 100, 100);
      const alpha = x => c.getImageData(x, 50, 1, 1).data[3];
      return [alpha(0), alpha(20), alpha(50)];
    }, 'data:image/png;base64,' + png.toString('base64')), [0, 255, 0]);

    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto(url + '?plate=carbon.stock.tall.145.0#materials');
    await page.waitForSelector('#plate-status');
    assert.match(await page.innerText('#plate-status'), /Unknown frame/);
    for (const mode of ['field', 'stock', 'glyph']) {
      await page.selectOption('#plate-view', mode);
      assert.equal(await press.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
