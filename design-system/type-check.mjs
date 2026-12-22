import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registry } from '../src/kernel/index.js';
import { validate } from '../src/core/schema.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { compileFonts } from '../src/export/compile.js';
import { hintsOf } from '../test/fixtures/cffHints.js';
import { measures } from '../src/measure/index.js';
import { treatments } from '../src/treatments/index.js';
import { EXPORT_FORMATS } from '../src/export/formats.js';
import { uiManifest } from '../src/ui/uiManifest.js';
import { PANELS } from '../src/ui/panels/index.js';
import { VIEW_PARTS } from '../src/core/scenes.js';
import { guides, references } from './tool-catalog.js';
import { stemBands } from './tool-studies.js';

async function checkCatalog() {
  const entries = [...guides, ...references];
  assert.equal(new Set(entries.map(e => e.id)).size, entries.length);
  for (const e of entries) {
    for (const key of ['id', 'group', 'name', 'where', 'action', 'status']) assert.ok(e[key]?.trim(), e.id + ' ' + key);
    if (guides.includes(e)) {
      assert.ok(['Editor', 'Command', 'Limited', 'Proposed'].includes(e.status), e.id);
      assert.ok(e.look?.trim(), e.id);
    }
    if (e.status === 'Proposed') assert.equal(e.source, undefined);
    else {
      assert.match(e.source, /^src\/[\w/.-]+\.js$/);
      assert.ok(existsSync(new URL('../' + e.source, import.meta.url)), e.source);
    }
    if (e.status === 'Operation') assert.deepEqual(validate(registry.describe(e.name).args, e.example.args), [], e.name);
  }
  const expected = Object.entries(uiManifest(PANELS)).flatMap(([type, items]) => items.map(e => type + '/' + e.id));
  expected.push(...VIEW_PARTS.map(e => 'view/' + e.id), ...registry.list().map(e => 'operation/' + e.name));
  for (const [type, table] of Object.entries({ measure: measures, treatment: treatments, format: EXPORT_FORMATS })) {
    expected.push(...Object.keys(table).map(id => type + '/' + id));
  }
  assert.deepEqual(references.map(e => e.id).sort(), expected.sort());

  // The diagram samples ink. Compare it with an independent reading of actual CFF charstrings.
  const font = createSampleFont();
  for (const m of font.masters) m.zones = { baseline: -12, xHeight: 12, capHeight: 12, ascender: 12, descender: -12 };
  const output = await compileFonts(font, { format: 'otf', masters: true, autohint: true });
  assert.deepEqual(output.failed, []);
  assert.equal(output.fonts.length, 2);
  for (const result of output.fonts) {
    const o = hintsOf(result.bytes).glyphs.o;
    const layer = font.glyphs.o.layers['m-' + result.target.styleName.toLowerCase()];
    assert.deepEqual(stemBands(layer), { Horizontal: o.h, Vertical: o.v });
  }
}

export async function checkTypeTools(browser, base) {
  await checkCatalog();
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (!r.url().startsWith(base + '/') || r.url().includes('/api/')) errors.push(r.url()); });
  page.setDefaultTimeout(5000);
  const guide = base + '/design-system/';
  const read = () => page.innerText('.study-read');
  const choose = name => page.getByRole('button', { name, exact: true }).and(page.locator('.study-picker button')).click();
  const change = (key, value) => page.selectOption('[data-param=' + key + ']', value);
  const details = () => page.innerText('#tool-info');
  try {
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
    await page.goto(guide + '#type-tools');
    await page.waitForSelector('#evidence[data-review-state]');
    const grip = page.locator('[data-grip]');
    const pos = await grip.boundingBox();
    const before = await read();
    await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2);
    await page.mouse.down();
    await page.mouse.move(pos.x - 40, pos.y + 20, { steps: 3 });
    await page.mouse.up();
    assert.notEqual(await read(), before);
    assert.match(await read(), /Left handle 140/);
    await change('coupling', 'Mirror');
    const lengths = (await read()).match(/\d+/g);
    assert.equal(lengths[0], lengths[1]);
    await page.press('[data-param=rise]', 'End');
    const sheet = await page.locator('.study-sheet svg').boundingBox();
    assert.ok((await grip.boundingBox()).y >= sheet.y);
    await page.click('[data-reset-study]');
    assert.equal(await read(), before);
    await choose('Overlap');
    for (const [op, count] of Object.entries({ Union: 2, Subtract: 1, Intersect: 1, Exclude: 3 })) {
      await change('operation', op);
      assert.ok((await read()).includes(op + ' on right · ' + count + ' contour'));
    }
    await choose('Counters');
    assert.match(await read(), /135,581/);
    await change('letter', 'n');
    assert.match(await read(), /142,614/);
    await change('master', 'Bold');
    assert.match(await read(), /98,672/);
    await change('view', 'Ink only');
    assert.equal(await page.locator('.study-sheet path[opacity]').count(), 0);
    await choose('Hints');
    await change('master', 'Bold');
    await change('band', 'Vertical');
    assert.match(await read(), /40 to 160 \/ 440 to 560/);
    await change('band', 'Zones');
    assert.match(await read(), /-12 to 0 \/ 500 to 512/);
    await choose('Spacing');
    assert.match(await read(), /2240/);
    await page.press('[data-param=left]', 'ArrowRight');
    assert.match(await read(), /2242/);
    await change('master', 'Bold');
    assert.equal(await page.inputValue('[data-param=left]'), '40');
    await choose('Proof');
    for (const effect of ['Reverse', 'Mirror', 'Blur']) {
      await change('effect', effect);
      assert.ok((await read()).includes(effect));
    }
    await page.setViewportSize({ width: 320, height: 840 });
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.fill('#tool-search', 'negative space');
    assert.match(await details(), /Negative space map/);
    await page.click('#tool-info a');
    assert.match(await read(), /Counter/);
    await page.click('#study-related');
    assert.equal(await page.inputValue('#tool-group'), 'study/Counters');
    assert.equal(await page.locator('[data-entry=white-map]').count(), 1);
    await page.click('#clear-tools');
    await page.fill('#tool-search', 'bezier handles');
    assert.match(await details(), /Steer Bézier handles/);
    await page.fill('#tool-search', 'knife');
    assert.match(await details(), /Proposed/i);
    await page.selectOption('#tool-status', 'Editor');
    assert.match(await details(), /No matches/);
    await page.click('#clear-tools');
    await page.click('.tool-shortcuts button:text("Optical balance")');
    await page.selectOption('#tool-status', 'Proposed');
    assert.ok(await page.locator('#tool-list button').count() >= 10);
    await page.press('#tool-list button[tabindex="0"]', 'ArrowDown');
    assert.equal(await page.locator('#tool-list button:nth-child(2):focus[aria-pressed=true]').count(), 1);
    await page.click('#clear-tools');
    await page.fill('#tool-search', 'breakAt');
    assert.match(await details(), /openPathAtNode/);
    await page.click('#tool-info button');
    const url = await page.evaluate(() => window.copied);
    assert.equal(new URL(url).searchParams.get('tool'), 'operation/openPathAtNode');
    assert.equal(new URL(url).hash, '#tool-index');
    await page.goto(url);
    // The guide awaits the editor’s dynamic imports. The static tool-info host can still be empty at load.
    await page.waitForSelector('#tool-info button');
    assert.match(await details(), /openPathAtNode/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await page.goto(guide + '?tool=missing&study=constructor#tool-index');
    await page.waitForSelector('#tool-info button');
    assert.match(await page.innerText('#tool-count'), /Unknown/);
    assert.equal(await read(), before);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}
