import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { pathToD } from '../src/core/svgpath.js';

async function checkExamples(root, expected) {
  const command = await root.locator('[data-cj-cli]').textContent();
  const calls = await root.locator('[data-cj-js]').textContent();
  const expressions = [...command.matchAll(/-e '([^']+)'/g)].map(match => match[1]);
  assert.deepEqual(expressions.slice(-3), ['continuity', 'x', 'y'].map(m => 'measure ' + m + ' o/Bold/p1/n8'));
  const session = createSession({ font: createSampleFont(), glyph: 'o', master: 'm-bold' });
  // Reapply the displayed JSON, never evaluate DOM strings.
  for (const [, steps] of calls.matchAll(/session\.tools\.edit\((\[.*\]),/g)) {
    session.tools.edit(JSON.parse(steps), { why: 'Replay a join' });
  }
  assert.equal(session.state.undoStack.length, expressions.length - 3);
  const path = await root.locator('[data-cj-current] [data-cj-ink]').getAttribute('d');
  assert.equal(session.layer.paths.map(pathToD).join(''), path);

  const tmp = await mkdtemp(join(tmpdir(), 'continuity-check-'));
  const run = (...args) => execFileSync(process.execPath, args, {
    env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }, encoding: 'utf8', stdio: 'pipe',
  });
  try {
    const folder = run('design-system/tension-sample.mjs').trim();
    const out = run('bin/stemma.mjs', folder, ...expressions.flatMap(line => ['-e', line]));
    const results = JSON.parse('[' + out.trim().replace(/\}\s*\n\{/g, '},{') + ']').slice(-3);
    assert.deepEqual(results.map(m => m.perMaster.Bold.n8), expected);
    assert.deepEqual(results.map(m => m.perMaster.Light.n8), ['G2', 280, 510]);
    for (const result of results) {
      assert.deepEqual(session.tools.measure(result.measure, 'o/Bold/p1/n8').perMaster, result.perMaster);
    }
  } finally { await rm(tmp, { recursive: true, force: true }); }
}

export async function checkContinuity(page, base) {
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText(url) { window.copied = url; } } }));
  const url = base + '/design-system/';
  const root = page.locator('#continuity');
  const get = q => root.locator(q);
  const enter = q => get(q).press('Enter');
  const current = () => get('[data-cj-current] dd').allTextContents();
  const ready = () => get('[data-cj-current] [data-cj-ink]').waitFor();
  await page.goto(url + '#continuity');
  await ready();
  assert.deepEqual(await current(), ['G2', '359', '0.30%']);
  await checkExamples(root, ['G2', 359, 512]);
  await enter('.cj-code summary');
  for (const width of [320, 900, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    const layout = await root.evaluate(el => {
      const [a, b] = el.querySelectorAll('.cj-pair > div > svg');
      // Editor rows extend into the panel padding by design.
      const panel = el.querySelector('.cj-panel').getBoundingClientRect();
      const inside = n => n.getBoundingClientRect().left >= panel.left && n.getBoundingClientRect().right <= panel.right;
      return {
        fits: [el, ...el.querySelectorAll('pre, .cj-panel')].every(n => n.scrollWidth <= n.clientWidth + 1)
          && [...el.querySelectorAll('.pane-row, .inspector input')].every(inside),
        stacked: a.getBoundingClientRect().top !== b.getBoundingClientRect().top,
        scales: a.getScreenCTM().a === b.getScreenCTM().a,
      };
    });
    assert.deepEqual(layout, { fits: true, stacked: width === 320, scales: true });
  }
  await get('[data-cj-guides]').uncheck();
  assert.equal(await get('.cj-handle, .cj-old').count(), 0);
  assert.equal(await get('.cj-gap').count(), 2);
  await get('[data-cj-guides]').check();
  assert.equal(await get('.cj-handle').count(), 4);
  await enter('[data-cj-tune="75"]');
  await enter('[data-node-type=g2]');
  assert.deepEqual(await current(), ['G2', '341', '1.13%']);
  await checkExamples(root, ['G1', 341, 512]);
  await enter('[data-node-type=smooth]');
  const x = get('[data-axis=x]');
  await x.fill('353');
  await x.press('Enter');
  assert.equal(await get('[data-cj-current] [data-cj-x]').textContent(), '353');
  await checkExamples(root, ['G1', 353, 512]);
  for (const kind of ['cli', 'js']) {
    await enter('[data-cj-copy=' + kind + ']');
    assert.equal(await page.evaluate(() => window.copied), await get('[data-cj-' + kind + ']').textContent());
  }
  await enter('[data-cj-weight=light]');
  await enter('[data-cj-link]');
  const link = await page.evaluate(() => window.copied);
  assert.equal(link, url + '?continuity=75.g2.smooth.x12.light#continuity');
  await page.goto(url + '?continuity=80.invalid.bold#continuity');
  await get('.cj-notice:not(:empty)').waitFor();
  assert.deepEqual(await current(), ['G2', '359', '0.30%']);
  await page.goto(link);
  await ready();
  assert.deepEqual(await current(), ['Smooth', '280', '0.00%']);
  assert.equal(await x.inputValue(), '353');
  await enter('[data-cj-weight=bold]');
  for (const value of [341, 341, 300, 300]) {
    await enter('[data-cj-undo]');
    assert.equal(await x.inputValue(), String(value));
  }
  assert.ok(await get('[data-cj-undo]').isDisabled());
  await get('[data-node-type=smooth]:focus').waitFor();
  assert.deepEqual(errors, []);
}
