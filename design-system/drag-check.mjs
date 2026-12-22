import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { pathToD } from '../src/core/svgpath.js';

async function replay(root, mode) {
  const get = q => root.locator(q);
  await get('[data-dg-command]').selectOption(mode);
  const cli = await get('[data-dg-cli]').textContent();
  const calls = await get('[data-dg-js]').textContent();
  const lines = [...cli.matchAll(/-e '([^']+)'/g)].map(m => m[1]);
  const session = createSession({ font: createSampleFont(), glyph: 'o', master: 'm-bold' });
  // Replay only the serialized arguments from the sample.
  const steps = JSON.parse(calls.match(/session\.tools\.edit\((\[.*\]),/)[1]);
  session.tools.edit(steps, { why: 'Check drag' });
  for (const weight of ['Bold', 'Light']) {
    const layer = session.glyph.layers['m-' + weight.toLowerCase()];
    const path = get(`[data-dg-mode=${mode}] [data-dg-weight=${weight}] [data-dg-ink]`);
    assert.equal(await path.getAttribute('d'), layer.paths.map(pathToD).join(''));
  }
  const tmp = await mkdtemp(join(tmpdir(), 'drag-check-'));
  const run = (...args) => execFileSync(process.execPath, args, {
    env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }, encoding: 'utf8', stdio: 'pipe',
  });
  try {
    const folder = run('design-system/tension-sample.mjs').trim();
    const out = run('bin/stemma.mjs', folder, ...lines.flatMap(line => ['-e', line]));
    const [edit, ...results] = JSON.parse('[' + out.trim().replace(/}\s*\n\{/g, '},{') + ']');
    assert.equal(edit.applied, true);
    assert.equal(results.length, 4);
    for (const [i, result] of results.entries()) {
      const [, measure, path] = lines[i + 1].split(' ');
      assert.ok(calls.includes(`session.tools.measure('${measure}', '${path}')`));
      assert.deepEqual(result.perMaster, session.tools.measure(measure, path).perMaster);
    }
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

export async function checkDrag(page, base) {
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(6500);
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(v) { window.copied = v; } } }));
  const url = base + '/design-system/';
  await page.goto(url + '#drag');
  const root = page.locator('#drag');
  const get = q => root.locator(q);
  const ready = () => get('[data-dg-grab]').first().waitFor();
  await ready();
  const amount = get('[data-dg-amount]');
  const status = async (state, edits) => {
    assert.equal(await get('[data-dg-status]').textContent(), state);
    assert.equal(await get('[data-dg-edits]').textContent(), String(edits));
  };
  await get('.dg-code summary').press('Enter');
  for (const mode of ['carry', 'leave', 'scale']) await replay(root, mode);
  await get('[data-dg-all]').check();
  await replay(root, 'scale');
  await get('[data-dg-link]').press('Enter');
  const link = await page.evaluate(() => window.copied);
  assert.equal(link, url + '?drag=80.both.release.scale#drag');
  await page.goto(url + '?drag=121.both.release.scale#drag');
  await get('.dg-notice:not(:empty)').waitFor();
  assert.equal(await get('[data-dg-all]').isChecked(), false);
  await page.goto(link);
  await ready();
  await status('Released', 1);
  assert.equal(await get('[data-dg-command]').inputValue(), 'scale');
  assert.equal(await get('[data-dg-all]').isChecked(), true);
  for (const n of [1, 120, 50, 0, 999]) {
    await amount.fill(String(n));
    await amount.press('Enter');
    const expected = n < 1 || n > 120 ? 50 : n;
    assert.equal(await amount.inputValue(), String(expected));
    assert.equal(await get('[data-dg-y]').textContent(), String(512 + expected));
  }
  await get('[data-dg-reset]').press('Enter');
  const grab = get('[data-dg-grab]').nth(1);
  for (const cancel of [true, false]) {
    await grab.scrollIntoViewIfNeeded();
    const box = await grab.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 15, { steps: 3 });
    await status('Preview', 0);
    const next = Number(await amount.inputValue());
    assert.ok(next > 1 && next < 80);
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await status('Released', 1);
    assert.equal(await amount.inputValue(), cancel ? '80' : String(next));
  }
  await get('.dg-code summary').press('Enter');
  await replay(root, 'leave');
  await get('[data-dg-stage=undo]').press('Enter');
  await status('Undone', 0);
  assert.equal(await get('[data-dg-y]').textContent(), '512');
  await get('[data-dg-guides]').uncheck();
  assert.equal(await get('[data-point]').count(), 0);
  await get('[data-dg-guides]').check();
  for (const item of await get('details').all()) await item.evaluate(d => { d.open = true; });
  for (const width of [320, 900, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    const layout = await root.evaluate(el => {
      const boxes = [...el.querySelectorAll('[data-dg-weight=Bold] svg')].map(svg => svg.getBoundingClientRect());
      return {
        fits: [el, ...el.querySelectorAll('pre, [data-dg-mode]')].every(n => n.scrollWidth <= n.clientWidth + 1),
        stacked: boxes[0].top !== boxes[1].top,
        aligned: boxes.every(box => Math.abs(box.width - boxes[0].width) < 1),
      };
    });
    assert.deepEqual(layout, { fits: true, stacked: width === 320, aligned: true });
  }
  assert.deepEqual(errors, []);
}
