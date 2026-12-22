import assert from 'node:assert/strict';

export async function checkDrawing(page, base) {
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 320, height: 820 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const kit = page.locator('#kit-demo .kit-live');
  let host;
  const open = async preset => {
    const [family, key] = preset.split('.');
    const address = base + '/design-system/?kit=' + preset + '#kit';
    if (host === family) {
      await press(page.locator('#kit-demo [data-preset=' + key + ']'));
      assert.equal(page.url(), address);
    } else {
      await page.goto(address);
      host = family;
    }
    await kit.locator('.kit-mark-tools button').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  };
  const mark = kit.locator('.kit-marks');
  const press = locator => locator.press('Enter');
  for (const [name, selector] of Object.entries({
    smooth: '.smooth', corner: '.corner', handle: '.handle', tangent: '.tangent', crowded: '.corner, .handle',
  })) {
    await open('drawing.' + name);
    const selected = mark.locator(':is(' + selector + ').selected');
    const count = name === 'crowded' ? 3 : 1;
    assert.equal(await selected.count(), count);
    const before = await mark.locator('.outline').first().getAttribute('d');
    await mark.locator('[data-agent]').press('Space');
    assert.equal(await mark.locator(':is(' + selector + ').selected.agent').count(), count);
    assert.match(await mark.locator('output').innerText(), /^Agent/);
    const line = mark.locator('.metric.baseline');
    await mark.locator('[data-fit]').check();
    await mark.locator('[data-guides]').press('Space');
    assert.ok(await line.isHidden());
    assert.equal(await mark.locator('[data-layer=metrics]').evaluate(el => el.style.display), 'none');
    await press(mark.locator('button'));
    assert.match(await mark.innerText(), /75 units above/);
    assert.notEqual(await mark.locator('.outline').first().getAttribute('d'), before);
    await press(mark.locator('button'));
    assert.equal(await mark.locator('.outline').first().getAttribute('d'), before);
    assert.match(await mark.innerText(), /15 units above/);
  }
  const cells = kit.locator('.kit-glyphs');
  const n = cells.locator('[data-glyph=n]'), o = cells.locator('[data-glyph=o]');
  for (const state of ['tiles', 'list', 'grid']) {
    await open('glyphs.' + state);
    await n.waitFor();
    assert.equal(await cells.locator('[role=gridcell]').count(), 3);
    assert.equal(await cells.locator('.glyph-cells-list').count(), state === 'list' ? 1 : 0);
    assert.equal(await cells.locator('.grid-cell').count(), state === 'grid' ? 3 : 0);
    assert.equal(await n.getAttribute('data-agent-mark'), 'ended');
    await n.press(state === 'list' ? 'ArrowDown' : 'ArrowRight');
    assert.ok(await o.evaluate(el => el === document.activeElement));
    assert.equal(await n.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Space');
    assert.equal(await o.getAttribute('aria-selected'), 'true');
    if (state === 'grid') {
      await press(o);
      assert.match(await cells.locator('output').innerText(), /Advance 600 units/);
    }
    const shape = () => n.locator('svg').innerHTML();
    const edited = await shape();
    for (const phase of [null, 'running', 'ended']) {
      await press(cells.locator('button'));
      assert.equal(await n.getAttribute('data-agent-mark'), phase);
      assert.equal(await shape() === edited, !!phase);
    }
  }
  assert.deepEqual(errors, []);
}
