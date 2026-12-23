// Exercise the controls in a narrow pane. Compare interpolated endpoints to the stored master paths.
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { layerToD } from '../src/core/svgpath.js';

export async function checkInputs(page, base) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 320, height: 840 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const sample = page.locator('#kit-demo .kit-live .kit-inputs');
  const status = sample.locator('[role=status]');
  const url = key => base + '/design-system/?kit=' + key + '#kit';
  async function open(key) {
    await page.goto(url(key));
    await sample.waitFor();
    assert.equal(await sample.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth === 320), true);
  }

  await open('entry.empty');
  const search = sample.getByRole('searchbox');
  assert.match(await status.textContent(), /No glyph matches/);
  await search.press('Escape');
  assert.equal(await status.textContent(), '3 matches');
  await search.fill('U+006F');
  assert.equal(await sample.locator('svg').getAttribute('aria-label'), 'o at weight 700');
  await search.fill('v'.repeat(180));
  assert.match(await status.textContent(), /No glyph matches/);
  assert.equal(page.url(), url('entry.empty'));
  await open('entry.line');
  await sample.getByRole('textbox').fill('nono');
  assert.match(await status.textContent(), /^2400 units/);
  await sample.getByRole('textbox').fill('nono!');
  assert.equal(await sample.locator('svg:visible').count(), 0);
  await open('entry.notes');
  await sample.getByRole('textbox').fill('One\nTwo\nThree');
  assert.match(await status.textContent(), /3 lines/);
  await sample.getByRole('button', { name: 'Clear' }).press('Enter');
  assert.equal(await sample.locator('textarea:focus').count(), 1);

  await open('choices.single');
  assert.ok(await sample.getByRole('combobox').evaluate(select =>
    select.getBoundingClientRect().height === parseFloat(getComputedStyle(select).getPropertyValue('--control-h'))),
  'A native picker keeps the control height');
  await sample.getByRole('combobox').selectOption('Bold');
  await sample.getByRole('button', { name: 'Split' }).press('Space');
  assert.deepEqual(await sample.locator('figcaption').allTextContents(), ['Bold', 'Light']);
  assert.match(await status.textContent(), /Bold only/);
  await sample.getByRole('radio', { name: 'Fill' }).press('ArrowRight');
  assert.equal(await sample.locator('g[fill=none]').count(), 2);
  await sample.getByRole('checkbox').press('Space');
  assert.match(await status.textContent(), /both masters/);

  await page.emulateMedia({ contrast: 'more', colorScheme: 'dark' });
  await open('adjust.middle');
  const slider = sample.getByRole('slider');
  const reset = sample.getByRole('button', { name: 'Reset' });
  const font = createSampleFont();
  assert.equal(await slider.inputValue(), '500');
  assert.match(await sample.locator('[data-advance]').textContent(), /^2320 units/);
  for (const [key, master, value] of [['Home', 'm-light', '300'], ['End', 'm-bold', '700']]) {
    await slider.press(key);
    assert.equal(await sample.locator('output').textContent(), value);
    assert.equal(await reset.isDisabled(), key === 'Home');
    assert.deepEqual(await sample.locator('svg path').evaluateAll(paths => paths.map(path => path.getAttribute('d'))),
      [...'noon'].map(name => layerToD(font.glyphs[name].layers[master])));
  }
  await reset.press('Enter');
  assert.equal(await slider.inputValue(), '300');
  assert.equal(await sample.locator('input:focus').count(), 1);
  assert.deepEqual(errors, []);
}
