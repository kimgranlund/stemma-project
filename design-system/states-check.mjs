import assert from 'node:assert/strict';

async function appearance(locator) {
  return locator.evaluateAll(nodes => nodes.map(node => {
    const css = getComputedStyle(node);
    return {
      width: node.offsetWidth, height: node.offsetHeight, face: css.backgroundColor, ink: css.color,
      edge: css.border, bottom: css.borderBottom, outline: css.outline, offset: css.outlineOffset, shadow: css.boxShadow,
      ...(node.dataset.glyph && {
        mark: getComputedStyle(node, '::after').border, selected: node.getAttribute('aria-selected'),
        glyph: node.querySelector('path').getAttribute('d'),
      }),
    };
  }));
}

export async function checkStates(page, base) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(5000);
  const url = base + '/design-system/?states=';
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  await page.goto(url + 'glyphs.3#states');
  const root = page.locator('#state-demo');
  const live = root.locator('#state-live');
  const result = root.locator('.state-result');
  const steps = root.locator('[data-frame]');
  const route = key => root.locator('[data-route=' + key + ']').press('Enter');
  const shown = key => root.locator('[data-appearance="' + key + '"]');
  const modes = ['light', 'dark', 'light-more', 'dark-more'];
  if (page.context().browser().browserType().name() === 'chromium') modes.push('system');
  for (const mode of modes) {
    await page.emulateMedia({
      colorScheme: mode.startsWith('dark') ? 'dark' : 'light',
      contrast: mode.endsWith('more') ? 'more' : 'no-preference',
      forcedColors: mode === 'system' ? 'active' : 'none', reducedMotion: 'reduce',
    });
    await shown(mode).waitFor();
    assert.equal(await root.locator('[data-appearance]').count(), mode === 'system' ? 1 : 5);
    await live.locator('[data-glyph=n]').press('ArrowRight');
    assert.deepEqual(await appearance(shown(mode).locator('.glyph-cell')), await appearance(live.locator('.glyph-cell')), mode);
  }
  await page.emulateMedia({ colorScheme: 'light', contrast: 'no-preference', forcedColors: 'none' });
  await shown('light').waitFor();
  await steps.last().press('Enter');
  assert.equal(page.url(), url + 'glyphs.6#states');
  assert.deepEqual(await result.locator('b').allTextContents(), ['n', 'n', 'n']);
  await root.locator('[data-mask]').check();
  assert.equal(await result.locator('b').count(), 0);
  await root.locator('[data-mask]').uncheck();
  await page.goBack();
  await root.locator('[data-frame="3"][aria-pressed=true]').waitFor();
  assert.deepEqual(await result.locator('b').allTextContents(), ['o', 'n', 'n']);
  await page.goForward();
  await root.locator('[data-frame="6"][aria-pressed=true]').waitFor();

  await route('segments');
  await live.locator('[value=m-bold]').press('ArrowLeft');
  assert.deepEqual(await appearance(shown('light').locator('button')), await appearance(live.locator('button')));
  await route('commands');
  await steps.nth(5).press('Enter');
  await live.locator('.cmdk-open').press('Enter');
  // The frozen detail shows one palette result in a narrower column.
  const palette = async host => (await appearance(host.locator('.cmdk > input, .cmdk-list [aria-selected=true]')))
    .map(({ width, ...rest }) => rest);
  const expected = await palette(live);
  assert.equal(expected.length, 2);
  assert.deepEqual(await palette(shown('light')), expected);
  await page.keyboard.press('Escape');
  await route('buttons');
  const apply = live.locator('.primary');
  const matrix = root.locator('.state-cells figure');
  const primary = i => matrix.nth(i).locator('.primary');
  await page.mouse.move(1, 1);
  assert.deepEqual(await appearance(primary(0)), await appearance(apply));
  await apply.hover();
  assert.deepEqual(await appearance(primary(1)), await appearance(apply));
  await page.mouse.down();
  assert.deepEqual(await appearance(primary(2)), await appearance(apply));
  await page.mouse.up();
  assert.deepEqual(await appearance(primary(6)), await appearance(apply));
  assert.deepEqual(await appearance(primary(5)), await appearance(primary(6)), 'Disabled hover changed the button');

  await page.setViewportSize({ width: 320, height: 840 });
  const row = root.locator('[data-row]');
  for (const name of await row.locator('option').evaluateAll(opts => opts.map(o => o.value))) {
    await row.selectOption(name);
    assert.ok(await matrix.count() >= 4);
    assert.ok(await matrix.evaluateAll(figures => figures.every(figure => {
      const host = figure.firstElementChild;
      const proof = host.shadowRoot?.firstElementChild;
      return proof?.inert && proof.childElementCount && figure.scrollWidth <= figure.clientWidth + 1;
    })), name);
  }
  await root.locator('[data-mode]').selectOption('dark-more');
  assert.ok(await matrix.first().locator('.proof-root.dark.contrast-more').count());
  await page.goto(url + 'unknown.0#states');
  assert.match(await root.locator('.state-message').innerText(), /Unknown step/);
  for (const key of ['glyphs', 'buttons', 'segments', 'commands', 'feedback']) {
    await route(key);
    const count = await live.locator('.route-keys kbd').count();
    assert.equal(await steps.count(), count + 1);
    for (let i = 0; i <= count; i++) {
      await steps.nth(i).press('Enter');
      assert.equal(page.url(), url + key + '.' + (i + 1) + '#states');
      assert.equal(await result.locator('b').count(), 3);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    }
  }
  await root.locator('[data-copy-state]').press('Enter');
  const copied = await page.evaluate(() => window.copied);
  assert.equal(copied, url + 'feedback.7#states');
  await page.goto(copied);
  await root.locator('[data-route=feedback][aria-pressed=true]').waitFor();
  assert.equal(await result.locator('b').first().innerText(), 'Start again');
  assert.deepEqual(errors, []);
}
