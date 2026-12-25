// Compare the guide's drawing with both mounted hosts and the model with the running editor.
import assert from 'node:assert/strict';

async function bounds(page, kind, token) {
  const mount = page.locator('#coordinate-demo [data-coordinate=' + kind + ']');
  await mount.locator('[data-axis=x]').press('Tab');
  const box = await mount.locator('[data-axis=y]').evaluate((input, token) => {
    const hit = input.closest('label') ?? input;
    const style = getComputedStyle(hit);
    const { x, y, width, height } = hit.getBoundingClientRect();
    const scroller = hit.closest('.pane-body, .pane-foot');
    const pane = scroller.getBoundingClientRect();
    const ring = parseFloat(style.outlineWidth);
    const left = x - pane.x - scroller.clientLeft, top = y - pane.y - scroller.clientTop;
    const clearance = Math.min(left, top, scroller.clientWidth - left - width, scroller.clientHeight - top - height);
    return {
      width, height, focused: input.matches(':focus-visible'),
      fits: ring > 0 && clearance >= ring + parseFloat(style.outlineOffset),
      role: parseFloat(style.getPropertyValue(token)), focus: parseFloat(style.getPropertyValue('--focus-w')), ring,
    };
  }, token);
  assert.ok(box.focused && box.ring > 0, kind + ' must paint a focus ring');
  assert.equal(box.height, box.role);
  assert.equal(box.ring, box.focus);
  return box;
}

export async function checkGeometry(browser, base) {
  // Also exercise a 640 device-pixel window at 320 CSS px. Native zoom controls are outside this check.
  const guide = await browser.newPage({ viewport: { width: 1300, height: 920 }, deviceScaleFactor: 2 });
  const editor = await browser.newPage();
  const errors = [];
  try {
    for (const page of [guide, editor]) {
      page.setDefaultTimeout(6000);
      page.on('pageerror', error => errors.push(error.message));
    }
    const url = base + '/design-system/';
    await Promise.all([guide.goto(url + '#geometry'), editor.goto(base)]);
    const root = guide.locator('#geometry');
    const press = (key, w) => root.locator('[data-' + key + '="' + w + '"]').press('Enter');
    const inspect = async () => {
      const boxes = [await bounds(guide, 'selection', '--control-h'), await bounds(guide, 'info', '--control-h')];
      for (const [i, box] of boxes.entries()) {
        const target = root.locator('.geo-diagram svg').nth(i).locator('rect').nth(1);
        assert.equal(Number(await target.getAttribute('width')), box.width);
        assert.equal(Number(await target.getAttribute('height')), box.height);
        assert.ok(box.fits, 'The entire ring should fit');
        assert.equal(await root.locator('.geo-diagram strong').nth(i).isVisible(), !box.fits);
      }
      return boxes;
    };
    await press('measure', 160);
    await guide.locator('#coordinate-demo [data-width="280"]').press('Enter');
    assert.equal(new URL(guide.url()).searchParams.get('geometry'), '280.976.number.0');
    await guide.goBack();
    assert.equal(await root.locator('[data-measure][aria-pressed=true]').textContent(), '240 px');
    await guide.goForward();
    assert.equal(await root.locator('[data-measure][aria-pressed=true]').textContent(), '280 px');
    for (const w of [160, 240, 280, 360]) {
      await press('measure', w);
      await guide.selectOption('#theme', 'light');
      const light = await inspect();
      await guide.selectOption('#theme', 'dark');
      assert.deepEqual(await inspect(), light, 'Changing theme moved the hit target at ' + w);
    }
    for (const [width, fit] of [[320, 'float'], [975, 'float'], [976, 'slim'], [1047, 'slim'], [1048, 'full']]) {
      await editor.setViewportSize({ width, height: 860 });
      await editor.waitForSelector('.layout[data-pane-fit=' + fit + ']');
      await press('window', width);
      const bar = root.locator('.geo-window');
      assert.equal(await bar.getAttribute('data-fit'), fit);
      const [canvas, right] = await bar.evaluate(el => Array.from(el.children, child =>
        child.getBoundingClientRect().width / el.getBoundingClientRect().width).slice(2));
      const expected = (await editor.locator('#canvas-wrap').boundingBox()).width;
      assert.ok(Math.abs(canvas * width - expected) < 1, 'canvas proportion at ' + width);
      if (fit === 'float') assert.equal(right, 0, 'closed right pane');
    }
    await guide.setViewportSize({ width: 320, height: 820 });
    await press('measure', 160);
    await root.locator('select').selectOption('decimal');
    // Stacking gives the decimal more room at 160 than two columns at 240.
    const fitReadout = root.locator('.geo-diagram p').first();
    assert.match(await fitReadout.textContent(), /spare/);
    await press('measure', 240);
    assert.match(await fitReadout.textContent(), /spare/);
    await root.locator('select').selectOption('script');
    assert.match(await fitReadout.textContent(), /over/);
    await press('measure', 160);
    await root.getByRole('checkbox').check();
    await guide.reload();
    assert.equal(await root.locator('select').inputValue(), 'script');
    assert.ok(await root.getByRole('checkbox').isChecked());
    assert.equal(await root.locator('[data-measure][aria-pressed=true]').textContent(), '160 px');
    await root.locator('h3').first().evaluate(el => { el.textContent = 'Coordonnées des points sélectionnés · 선택한 점의 좌표'; });
    assert.deepEqual(await guide.evaluate(() => [document.documentElement.scrollWidth, devicePixelRatio]), [320, 2]);
    await root.locator('[data-foundation=arrow-u-up-left]').click();
    const uses = guide.locator('#inventory-list li:not([hidden])');
    assert.equal(await uses.count(), 1);
    assert.match(await uses.textContent(), /Undo in toolbar/);
    assert.match(await uses.textContent(), /Back to glyph/);
    await guide.goto(url + '?geometry=0.0.unknown.0#geometry');
    await root.getByText(/Unknown geometry proof/).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
