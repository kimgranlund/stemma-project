// Exercise the guide's disposable sessions through the controls a reviewer sees.
import assert from 'node:assert/strict';

export async function checkReview(browser, base) {
  const url = base + '/design-system/';
  const errors = [];
  const fresh = async () => {
    const page = await browser.newPage({ viewport: { width: 320, height: 840 }, colorScheme: 'light' });
    page.setDefaultTimeout(4000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => { if (req.url().startsWith(base + '/api/')) errors.push(req.url()); });
    return page;
  };
  const page = await fresh();
  // The empty card container is in index.html. Wait for the replayed decision before reading its result.
  const reloadDecision = async () => {
    await page.reload();
    await page.locator('#card [data-decision]').waitFor();
  };
  const press = selector => page.locator(selector).press('Enter');
  const focus = selector => page.waitForSelector(selector + ':focus');
  const path = p => p.locator('#outline .outline').first().getAttribute('d');
  const metric = async y => assert.equal(await page.innerText('#metric'), 'y = ' + y, page.url());
  const trace = async () => (await page.locator('#sequence b').allTextContents()).map(Number);
  const undo = '#proposal [data-act=undo]';
  const width = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, page.url());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(link) { window.copied = link; } } });
  });
  await page.goto(url);
  await page.click('a[href="#colour"]');
  await page.selectOption('#theme', 'dark');
  assert.equal(new URL(page.url()).hash, '#colour');
  await page.click('a[href="#proposal"]');
  for (const [master, start, advance] of [['bold', 515, 600], ['light', 505, 560]]) {
    await press('[data-master=m-' + master + ']');
    for (const decisions of [false, true]) {
      let original, moved;
      for (const id of ['simple', 'moved', 'later', 'gone', 'partial']) {
        await press('[data-id=' + id + ']');
        const initial = start + (id === 'moved' ? 10 : 0);
        await metric(initial);
        const before = await path(page);
        if (id === 'simple') original = before;
        if (id === 'gone' || id === 'partial') assert.notEqual(before, original, 'a point was deleted');
        if (decisions) {
          await press('#proposal [data-act=show]');
          await focus('[data-accept]');
        }
        await width();
        await press(decisions ? '[data-accept]' : '#proposal [data-act=accept]');
        await focus(id === 'gone' ? '#reset' : undo);
        if (id === 'gone') {
          assert.match(await page.innerText('#card'), /Not applied/);
          assert.equal(await page.locator(undo).count(), 0);
          assert.equal(await path(page), before);
          continue;
        }
        await metric(id === 'partial' ? start : initial + 60);
        if (id === 'moved') moved = await path(page);
        if (id === 'later') {
          await press('#later');
          await focus('#rewind');
          await metric(start + 70);
          assert.equal(await path(page), moved, 'same outline, different order');
          await reloadDecision();
          assert.match(await page.innerText('#card'), /later edits first/);
          assert.equal(await page.locator(undo).count(), 0);
          await press('#rewind');
          await focus(undo);
          await metric(start + 60);
        }
        if (id === 'partial') {
          assert.match(await page.innerText('#card'), /n left out/);
          assert.equal(await path(page), before);
          assert.deepEqual(await trace(), [advance, advance, advance + 90]);
        }
        await press(undo);
        await focus('#reset');
        await width();
        await metric(initial);
        assert.equal(await path(page), before, 'Undo preserves the prior move or deletion');
        if (id === 'partial') assert.deepEqual(await trace(), [advance, advance, advance + 90, advance]);
      }
      await press('#reset');
      if (decisions) await press('#proposal [data-act=show]');
      await press(decisions ? '[data-reject]' : '#proposal [data-act=reject]');
      await focus('#reset');
      await reloadDecision();
      assert.match(await page.innerText('#card'), /Rejected/);
    }
  }

  // Restore a copied URL in a separate browser context, without the original session's history.
  await press('[data-id=moved]');
  await press('#proposal [data-act=show]');
  await press('#copy');
  const link = await page.evaluate(() => window.copied);
  assert.equal(new URL(link).search, '?example=moved.light.dark.decisions.open');
  const other = await fresh();
  await other.goto(link);
  await other.waitForSelector('.dark #proposals [data-accept]');
  assert.equal(await path(other), await path(page));
  await other.close();
  await press('[data-accept]');
  await focus(undo);
  await page.goBack();
  await page.waitForSelector('#proposals [data-accept]');
  await metric(515);
  await page.goForward();
  await page.waitForSelector(undo);
  await metric(575);
  await press(undo);
  await reloadDecision();
  await metric(515);
  assert.match(await page.innerText('#card'), /Undone/);
  // A longer explanation beside the drawing must not change its magnification.
  await page.setViewportSize({ width: 970, height: 900 });
  await press('[data-master=m-bold]');
  await press('[data-id=simple]');
  const stageHeight = () => page.locator('.sheet').evaluate(sheet => sheet.clientHeight);
  const height = await stageHeight();
  await press('[data-id=moved]');
  assert.equal(await stageHeight(), height);
  await page.goto(url + '?example=gone.bold.dark.chat.undone');
  assert.ok(await page.innerText('#notice'));
  await page.waitForSelector('#proposal [data-act=accept]');
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  assert.deepEqual(errors, []);
  await page.close();
}
