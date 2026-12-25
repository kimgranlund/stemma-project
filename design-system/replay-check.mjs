// Exercise the built guide at its real prefix. A copied link must work without the first tab's state.
import assert from 'node:assert/strict';

const local = (url, base) => url.startsWith(base) && !new URL(url).pathname.includes('/api/');

async function openGuide(page, url) {
  const response = await page.goto(url);
  assert.equal(response.status(), 200, url);
  await page.waitForSelector('#evidence[data-review-state]', { state: 'attached' });
  await page.waitForSelector('#inventory-list li');
  await page.waitForSelector('#trace .trace-results');
  assert.equal(await page.innerText('#notice'), '', url);
  assert.equal(await page.innerText('#inspect-notice'), '', url);
}

async function checkFile(page, url) {
  const response = await page.request.get(url.href, { maxRedirects: 0 });
  assert.equal(response.status(), 200, response.status() + ' ' + url.href);
  const html = response.headers()['content-type']?.includes('text/html') ?? false;
  assert.equal(html, /\/(index\.html|design-system\/editors\.html)?$/.test(url.pathname), 'Unexpected content type at ' + url.href);
  // Local editor and asset links have no fragment. Source line links go to the pinned repository.
  assert.equal(url.hash, '', 'Unsupported fragment on ' + url.href);
}

export async function checkLinks(page, base, sha) {
  const guide = new URL('design-system/', base).href;
  const hrefs = await page.locator('a[href]').evaluateAll(nodes => nodes.map(n => n.href));
  // A fragment on this page must never rescue a missing document.
  await assert.rejects(checkTargets(page, base, sha, [guide + 'missing-file.html#controls']), /404 .*missing-file/);
  const comparison = guide + 'editors.html';
  assert.ok(hrefs.includes(comparison), 'The component library links to the editor comparison');
  const study = await page.context().browser().newPage();
  try {
    await study.goto(comparison);
    await study.waitForSelector('article.noise .inspector input');
    assert.equal(await study.locator('article:visible').count(), 3);
    await study.click('#views [data-view="noise"]');
    assert.equal(await study.locator('article:visible').count(), 1);
    assert.ok(await study.locator('article.noise').isVisible());
  } finally { await study.close(); }
  await checkTargets(page, base, sha, new Set(hrefs));
}

async function checkTargets(page, base, sha, hrefs) {
  const guide = new URL('design-system/', base).href;
  const targets = new Map();
  for (const href of hrefs) {
    if (sha && href.startsWith('https://github.com/kimgranlund/stemma-project/blob/' + sha + '/')) continue;
    assert.ok(local(href, base), 'Unexpected link outside the guide build ' + href);
    const url = new URL(href);
    if (url.origin + url.pathname !== guide) {
      await checkFile(page, url);
      continue;
    }
    const destination = guide + url.search;
    if (!targets.has(destination)) targets.set(destination, []);
    if (url.hash) targets.get(destination).push(decodeURIComponent(url.hash.slice(1)));
  }
  for (const [destination, ids] of targets) {
    if (page.url().split('#')[0] !== destination) await openGuide(page, destination);
    for (const id of ids) {
      const count = await page.evaluate(key => document.querySelectorAll('#' + CSS.escape(key)).length, id);
      assert.equal(count, 1, destination + '#' + id);
    }
  }
}

export async function checkReplay(browser, base, sha) {
  const guide = new URL('design-system/', base).href;
  const errors = [];
  async function visit(url, run) {
    const page = await browser.newPage({ viewport: { width: 320, height: 840 }, colorScheme: 'light' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', res => { if (!res.ok()) errors.push(res.status() + ' ' + res.url()); });
    page.on('requestfailed', req => errors.push(req.url()));
    await page.route('**/*', route => {
      if (local(route.request().url(), base)) return route.continue();
      errors.push(route.request().url());
      return route.abort();
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText(link) { window.copied = link; } } });
    });
    try {
      await openGuide(page, url);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, url);
      return await run(page);
    } finally {
      await page.close();
    }
  }

  const context = '?example=partial.bold.dark.chat.open&control=ring.ended';
  await visit(guide + context + '&tool=autohint&study=Counters#type-tools', async page => {
    assert.match(await page.innerText('#tool-info'), /Autohint a static OTF/);
    await page.selectOption('[data-param=letter]', 'n');
    assert.match(await page.innerText('.study-read'), /142,614/);
    await page.click('.study-picker button:text("Overlap")');
    await page.selectOption('[data-param=operation]', 'Exclude');
    assert.match(await page.innerText('.study-read'), /3 contours/);
    await page.click('#tool-info a:text("Hints study")');
    assert.match(await page.innerText('.study-read'), /Horizontal/);
    assert.ok(page.url().includes(context));
    await page.click('nav a[href="#proposal"]');
    assert.equal(await page.inputValue('#theme'), 'dark');
    assert.equal(await page.getAttribute('[data-id=partial]', 'aria-pressed'), 'true');
    await page.click('#clear-tools');
    await page.locator('#tool-list').evaluate(list => {
      list.querySelector('[tabindex="0"]').focus();
      for (let i = 0; i < 115; i++) {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      }
    });
    assert.equal(await page.locator('#tool-list button:nth-child(116):focus[aria-pressed=true]').count(), 1);
  });

  const proposal = await visit(guide, async page => {
    await page.selectOption('#theme', 'dark');
    await page.press('[data-master=m-light]', 'Enter');
    await page.press('[data-id=moved]', 'Enter');
    await page.press('#proposal [data-act=show]', 'Enter');
    await page.press('#copy', 'Enter');
    return page.evaluate(() => window.copied);
  });
  assert.equal(proposal, guide + '?example=moved.light.dark.decisions.open#proposal');
  await visit(proposal, async page => {
    const metric = async y => assert.equal(await page.innerText('#metric'), 'y = ' + y);
    await metric(515);
    await page.press('.dark #proposals [data-accept]', 'Enter');
    await page.waitForSelector('#proposal [data-act=undo]:focus');
    await metric(575);
    await page.keyboard.press('Space');
    await page.waitForSelector('#reset:focus');
    await metric(515);
    assert.match(await page.innerText('#card'), /Undone/);
  });

  const ring = await visit(guide, async page => {
    await page.press('#matches [data-control=ring]', 'Enter');
    await page.press('#variants [data-state=ended]', 'Enter');
    await page.press('#control-link', 'Enter');
    const link = await page.evaluate(() => window.copied);
    // A different valid example would load successfully but contradict the review record.
    const entries = page.locator('#evidence [data-scope~=replay]');
    assert.equal(await entries.getByRole('link', { name: 'Move before Apply' }).evaluate(a => a.href), proposal);
    const simulated = entries.filter({ hasText: 'Simulated reply' });
    assert.equal(await simulated.getByRole('link', { name: 'Changed glyph' }).evaluate(a => a.href), link);
    await checkLinks(page, base, sha);
    return link;
  });
  assert.equal(ring, guide + '?control=ring.ended#controls');
  await visit(ring, async page => {
    await page.waitForSelector('#mode');
    assert.equal(await page.innerText('#mode'), 'Simulated reply');
    const cell = page.locator('#specimen [data-glyph=n][data-agent-mark=ended]');
    await cell.waitFor();
    await page.emulateMedia({ reducedMotion: 'reduce', contrast: 'more' });
    await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce) and (prefers-contrast: more)').matches
      && document.querySelector('.trace-results p').textContent.includes('Higher contrast'));
    assert.equal(await cell.evaluate(n => getComputedStyle(n, '::before').transitionDuration), '0s');
    await page.emulateMedia({ forcedColors: 'active' });
    await page.waitForFunction(() => matchMedia('(forced-colors: active)').matches && document.querySelector('#theme').disabled);
    assert.ok(await cell.evaluate(n => {
      const ring = getComputedStyle(n, '::after');
      return ring.borderStyle === 'dashed' && parseFloat(ring.borderWidth) > 0 && ring.content !== 'none';
    }), 'The agent ring should still be visible in forced colours');
  });
  assert.deepEqual(errors, []);
}
