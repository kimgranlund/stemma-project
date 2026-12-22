// Query the inspector by task, then check the live part independently of its enlarged copy.
import assert from 'node:assert/strict';

export async function checkInspector(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.setDefaultTimeout(4000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (req.url().startsWith(base + '/api/')) errors.push(req.url()); });
  const press = selector => page.locator(selector).press('Enter');
  const choose = id => press(`#matches [data-control="${id}"]`);
  const state = id => press(`#variants [data-state="${id}"]`);
  const sample = page.locator('#specimen');
  const query = page.locator('#find-control');
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { async writeText(link) { window.copied = link; } } });
    });
    const url = base + '/design-system/';
    await page.goto(url + '?example=moved.bold.light.chat.applied#controls');
    for (const [text, ids] of [
      ['Undo', ['toolbar', 'undo']], ['Apply', ['accept', 'apply']], ['accept', ['accept', 'apply']],
      ['In Decisions', ['apply']], ['Simulate edit', ['ring']], ['ring', ['ring']], ['unmatched phrase', []],
    ]) {
      await query.fill(text);
      const matches = page.locator('#matches button:visible');
      assert.deepEqual(await matches.evaluateAll(nodes => nodes.map(b => b.dataset.control).sort()), ids, text);
    }
    await query.fill('');
    assert.equal(await page.locator('#matches button:visible').count(), 7);

    for (const [id, selector] of [['apply', '[data-act=accept]'], ['accept', '[data-accept]']]) {
      await choose(id);
      for (const width of [280, 360, 480]) {
        await state(width);
        assert.equal((await sample.locator('.pane-sample').boundingBox()).width, width);
        // Wait for the guide's scheduled measurement before comparing the display to the unscaled target.
        const rect = await sample.locator(selector).evaluate(async button => {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const { width, height } = button.getBoundingClientRect();
          return [width, height].map(n => +n.toFixed(2));
        });
        const shown = (await page.innerText('#size')).match(/[\d.]+/g).map(Number);
        assert.deepEqual(shown, rect, id + ' bounds at ' + width);
        assert.ok(await page.locator('#detail-copy').evaluate(node => node.inert && node.childElementCount > 0));
      }
    }
    await page.locator('#bounds').uncheck();
    await page.locator('#measure-box').waitFor({ state: 'hidden' });
    await page.locator('#bounds').check();
    await page.locator('#measure-box').waitFor();
    await choose('undo');
    await state('later');
    assert.equal(await sample.locator('[data-act=undo]').count(), 0);
    assert.match(await sample.innerText(), /later edits first/);
    await state('recovered');
    await sample.locator('[data-act=undo]').press('Space');
    assert.equal(await page.innerText('#metric'), 'y = 585');
    await page.reload();
    await sample.locator('.decision.undone').waitFor();
    assert.equal(await page.innerText('#metric'), 'y = 585');
    await page.locator('#card [data-act=undo]').press('Space');
    assert.equal(await page.innerText('#metric'), 'y = 525');

    await page.setViewportSize({ width: 320, height: 840 });
    for (const id of ['apply', 'accept', 'toolbar', 'undo', 'ghost', 'master', 'ring']) {
      await choose(id);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, id);
    }
    const n = sample.locator('[data-glyph=n]');
    const o = sample.locator('[data-glyph=o]');
    const reply = () => sample.locator('[data-reply]').press('Enter');
    await state('idle');
    await reply();
    assert.equal(await n.getAttribute('data-agent-mark'), 'running');
    await press('#control-link');
    const link = new URL(await page.evaluate(() => window.copied));
    assert.equal(link.searchParams.get('control'), 'ring.running');
    assert.equal(link.hash, '#controls');
    await page.goto(link.href);
    await page.reload();
    await n.waitFor();
    assert.equal(await n.getAttribute('data-agent-mark'), 'running');
    await n.press('ArrowRight');
    assert.ok(await o.evaluate(node => node.matches(':focus-visible')));
    assert.equal(await n.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('Space');
    assert.equal(await o.getAttribute('aria-selected'), 'true');
    await page.reload();
    await o.waitFor();
    assert.equal(await o.getAttribute('aria-selected'), 'true');
    assert.equal(await n.getAttribute('data-agent-mark'), 'running');
    await page.emulateMedia({ reducedMotion: 'reduce', contrast: 'more' });
    await reply();
    assert.equal(await o.getAttribute('aria-selected'), 'true');
    assert.equal(await n.getAttribute('data-agent-mark'), 'ended');
    assert.equal(await n.evaluate(node => getComputedStyle(node, '::before').transitionDuration), '0s');
    assert.equal(await n.evaluate(node => getComputedStyle(node, '::after').borderStyle), 'dashed');
    await n.press('Space');
    assert.ok(await n.evaluate(node => node.matches(':focus-visible[aria-selected=true][data-agent-mark=ended]')));
    await reply();
    assert.equal(await n.getAttribute('data-agent-mark'), null);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await reply();
    await reply();
    assert.notEqual(await n.evaluate(node => getComputedStyle(node, '::before').transitionDuration), '0s');
    await page.goto(url + '?control=master.bold#controls');
    await sample.locator('[aria-pressed=true]').press('ArrowLeft');
    await page.keyboard.press('Space');
    assert.equal(await sample.locator('[aria-pressed=true]').innerText(), 'Light');
    await choose('ghost');
    await state('moved');
    await sample.locator('.ghost').waitFor();
    assert.equal(await page.locator('#proposal .node.selected').count(), 2);
    await page.goBack();
    await page.locator('#variants [data-state=simple][aria-pressed=true]').waitFor();
    await page.goForward();
    await page.locator('#variants [data-state=moved][aria-pressed=true]').waitFor();
    await page.goto(url + '?control=undo.later.undone#controls');
    // The notice exists in the HTML before the inspector has restored its fallback.
    await page.locator('#variants [data-state=moved][aria-pressed=true]').waitFor();
    assert.match(await page.innerText('#inspect-notice'), /Unknown/);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
