import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { ink } from './tension-proof.js';

// Read the actual arguments on the page. Run the commands without sending page text to a shell.
async function checkRecipe(root) {
  const read = q => root.locator(q).textContent();
  const command = await read('[data-tn-cli]');
  const calls = await read('[data-tn-js]');
  const expressions = [...command.matchAll(/-e '([^']+)'/g)].map(match => match[1]);
  assert.deepEqual(expressions, [
    'edit setTension segments=s8 tension=0.8 --glyph o --all-masters',
    'edit setTension segments=s8 tension=0.4 --glyph o --master Bold',
    'measure tension o/Bold/p1/s8',
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'tension-check-'));
  const run = (...args) => execFileSync(process.execPath, args, {
    env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir }, encoding: 'utf8', stdio: 'pipe',
  });
  try {
    const folder = run('design-system/tension-sample.mjs').trim();
    const result = run('bin/stemma.mjs', folder, ...expressions.flatMap(expression => ['-e', expression]));
    const values = JSON.parse(result.slice(result.lastIndexOf('\n{'))).perMaster;
    assert.deepEqual(values, { Light: { s8: [0.8, 0.8] }, Bold: { s8: [0.4, 0.4] } });
  } finally { await rm(dir, { recursive: true, force: true }); }
  const session = createSession({ font: createSampleFont(), glyph: 'o', master: 'm-bold' });
  for (const match of calls.matchAll(/session\.tools\.edit\((\[.*\]),/g)) {
    session.tools.edit(JSON.parse(match[1]), { why: 'Replay the displayed edit' });
  }
  for (const weight of ['bold', 'light']) {
    const actual = await root.locator('[data-tn-glyph=' + weight + '] [data-tn-ink]').getAttribute('d');
    assert.equal(actual, ink(session.glyph.layers['m-' + weight]));
  }
}

export async function checkTension(page, base) {
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  const url = base + '/design-system/';
  const root = page.locator('#tension');
  const get = q => root.locator(q);
  const input = get('[data-tn-slider] input');
  const enter = q => get(q).press('Enter');
  const read = q => get(q).textContent();
  const original = '[data-tn-value="0"]';
  await page.goto(url + '#tension');
  await input.waitFor();
  assert.equal(await read('[data-tn-span]'), '147.9 u');
  await enter('summary');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    const layout = await root.evaluate(el => {
      const [whole, zoom] = el.querySelectorAll('.tn-art svg');
      return {
        fits: [el, ...el.querySelectorAll('pre, .tn-samples button')].every(n => n.scrollWidth <= n.clientWidth + 1),
        stacked: whole.getBoundingClientRect().top !== zoom.getBoundingClientRect().top,
      };
    });
    assert.deepEqual(layout, { fits: true, stacked: width === 320 });
  }
  await get('[data-tn-guides]').uncheck();
  assert.equal(await get('.tn-handle, .tn-before, .tn-measure').count(), 0);
  await get('[data-tn-guides]').check();
  assert.equal(await get('.tn-handle').count(), 2);
  await enter(original);
  assert.equal(await read('[data-tn-span]'), '119.3 u');
  await input.press('ArrowRight');
  await get('[data-tn-slider] input:focus').waitFor();
  assert.equal(await input.inputValue(), '0.6');
  assert.equal(await read('[data-tn-edits]'), '1');
  await enter('[data-tn-undo]');
  assert.ok(await input.evaluate(n => document.activeElement === n));
  for (const [key, value] of [['Home', '0.3'], ['End', '1']]) {
    await input.press(key);
    await get('[data-tn-slider] input:focus').waitFor();
    assert.equal(await input.inputValue(), value);
    await enter('[data-tn-undo]');
  }
  await input.scrollIntoViewIfNeeded();
  const box = await input.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, y);
  assert.equal(await read('[data-tn-status]'), 'Preview');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await read('[data-tn-edits]'), '0');
  assert.equal(await read('[data-tn-span]'), '119.3 u');

  const all = get('[data-tn-all]');
  await all.check();
  await enter('[data-tn-value="0.8"]');
  await all.uncheck();
  await enter('[data-tn-value="0.4"]');
  await checkRecipe(root);
  for (const kind of ['cli', 'js', 'measure']) {
    await enter('[data-tn-copy=' + kind + ']');
    assert.equal(await page.evaluate(() => window.copied), await read('[data-tn-' + kind + ']'));
  }
  await enter('[data-tn-link]');
  const link = await page.evaluate(() => window.copied);
  assert.equal(link, url + '?tension=40-80.bold#tension');
  await page.goto(url + '?tension=wrong#tension');
  await get('.tn-notice:not(:empty)').waitFor();
  assert.equal(await read('[data-tn-span]'), '147.9 u');
  await page.goto(link);
  await input.waitFor();
  assert.equal(await read('[data-tn-span]'), '92.5 u');
  assert.match(await read('[data-tn-light]'), /65\.4 u/);
  assert.equal(await all.isChecked(), false);
  await enter('[data-tn-undo]');
  await enter('[data-tn-undo]');
  assert.equal(await read('[data-tn-span]'), '119.3 u');
  await enter('[data-tn-value="0.8"]');
  await all.check();
  await page.reload();
  await input.waitFor();
  assert.ok(await all.isChecked());
  assert.match(await read('[data-tn-light]'), /39\.2 u/);
  assert.deepEqual(errors, []);
}
