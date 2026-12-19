#!/usr/bin/env node
// Masters pane smoke test (docs/design/masters-and-axes.md).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/masters-smoke.cjs [url]
// In the light and the dark theme it opens the Masters pane from the rail and
// checks: a click on a master puts it in view and keeps its row (rows update in
// place); a value typed in "Add a master" survives a master switch; a master
// without a location is refused in the pane with nothing changed, then added
// with one; a rename keeps the Edit form open and Undo takes it back; Delete is
// off on the default master; an instance is added and deleted, and while it
// exists the scrubber's slider redraws the preview, an instance button jumps to
// it, Compare draws a row whose slots can be hidden, and a line of text at the
// scrub place reports its advance (#68); an intermediate layer is added to the glyph in
// view at the scrub position, listed, and deleted from it; there are no page
// errors; and all visible text in the pane keeps 4.5:1 contrast.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');
const { contrastReport } = require('./smoke-contrast.cjs');

const url = process.argv[2] ?? 'http://localhost:5173/';
let failed = 0;
const check = (cond, msg, detail = '') => (cond ? ok(msg) : fail(`${msg}${detail ? ` (${detail})` : ''}`));
const fail = (msg) => { failed++; console.error(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok ${msg}`);

async function run(browser, scheme) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForSelector('[data-rail="designspace"]');
  await openPane(page, 'masters');
  const P = '[data-subpane="masters"]';
  await page.waitForSelector(`${P} [data-master-row]`);
  const status = () => page.locator(`${P} [role=status]`).textContent();
  const rows = () => page.locator(`${P} [data-master-row]`).count();
  const ids = await page.locator(`${P} [data-master]`).evaluateAll((els) => els.map((e) => e.dataset.master));
  if (ids.length < 2) return fail(`${scheme}: the sample font should have two masters, saw ${ids.length}`);
  const [first, second] = ids;
  const row = `${P} [data-master-row="${second}"]`;

  await page.evaluate((sel) => { window.__row = document.querySelector(sel); }, row);
  await page.click(`${row} [data-master]`);
  await page.waitForTimeout(100);
  const pressed = await page.getAttribute(`${row} [data-master]`, 'aria-pressed');
  const same = await page.evaluate((sel) => window.__row === document.querySelector(sel), row);
  if (pressed !== 'true' || !same) fail(`${scheme}: a master click should put it in view (${pressed}) and keep its row (${same})`); else ok(`${scheme}: a master click puts it in view and keeps its row`);

  // The pane anatomy (panel redesign step 7): the sections run as a designspace is built, axes first; a master is a row
  // with its location, the one in view tinted, the default marked by a badge.
  await page.mouse.move(0, 0);
  const layout = await page.evaluate(([sel, inView]) => {
    const pane = document.querySelector(sel);
    const probe = document.createElement('div'); probe.style.backgroundColor = 'var(--row-selected)'; pane.append(probe);
    const tint = getComputedStyle(probe).backgroundColor; probe.remove();
    const head = (r) => r?.querySelector(':scope > .pane-row');
    return {
      sections: [...pane.querySelectorAll(':scope .section-head .section-title')].map((t) => t.textContent).filter((t) => ['Axes', 'Masters', 'Instances', 'Intermediate layers', 'Preview', 'Compare masters'].includes(t)).join(),
      tinted: getComputedStyle(head(pane.querySelector(`[data-master-row="${inView}"]`))).backgroundColor === tint,
      badges: pane.querySelectorAll('[data-master-row] [data-default-master]').length,
      location: /\d/.test(head(pane.querySelector(`[data-master-row="${inView}"]`))?.querySelector('.row-value')?.textContent ?? ''),
      // A long location (mapped, several axes) truncates and leaves the name readable (self-review).
      // Both the master in view and the default master, whose badge shares the row (review).
      nameKept: [pane.querySelector(`[data-master-row="${inView}"]`), pane.querySelector('[data-default-master]')?.closest('[data-master-row]')].every((r) => {
        const row = head(r), v = row.querySelector('.row-value'), was = v.textContent;
        v.textContent = 'wght 80 (user 400), wdth 100 (user 100), opsz 12 (user 12), slnt 0 (user 0)';
        const n = row.querySelector('.row-name'), w = n.getBoundingClientRect().width, whole = n.scrollWidth <= n.clientWidth; v.textContent = was;
        return whole && w >= row.getBoundingClientRect().width * 0.3;
      }),
    };
  }, [P, second]);
  check(layout.sections === 'Axes,Masters,Instances,Intermediate layers,Preview,Compare masters' && layout.tinted && layout.badges === 1 && layout.location && layout.nameKept, `${scheme}: Masters runs axes first, tints the master in view, marks one default and shows each location without hiding the name`, JSON.stringify(layout));

  await page.locator(`${P} summary`, { hasText: 'Add a master' }).click();
  const before = await rows();
  await page.click(`${P} button:has-text("Add master")`);
  await page.waitForTimeout(100);
  if (await rows() !== before || !/location/.test(await status())) fail(`${scheme}: a master with no location should be refused in the pane`); else ok(`${scheme}: a master with no location is refused`);
  const loc = page.locator(`${P} input[name^="loc-"]`).last();
  await loc.fill('900');
  await page.click(`${P} [data-master="${first}"]`);
  await page.waitForTimeout(100);
  if (await loc.inputValue() !== '900') fail(`${scheme}: a typed location was lost when the master in view changed`); else ok(`${scheme}: typed values survive a master switch`);
  await page.click(`${P} button:has-text("Add master")`);
  await page.waitForTimeout(150);
  if (await rows() !== before + 1) fail(`${scheme}: Add master did not add a row: ${await status()}`); else ok(`${scheme}: Add master adds one`);
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(150);
  if (await rows() !== before) fail(`${scheme}: Undo did not take the new master back`);

  await page.locator(`${row} summary`).click();
  await page.fill(`${row} input[name="name"]`, 'Smoke');
  await page.click(`${row} button[type=submit]`);
  await page.waitForTimeout(150);
  const name = await page.textContent(`${row} [data-master]`);
  const open = await page.locator(`${row} details`).evaluate((d) => d.open);
  if (name !== 'Smoke' || !open) fail(`${scheme}: rename gave "${name}", Edit form open ${open}`); else ok(`${scheme}: rename updates the row in place`);
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(150);
  if ((await page.textContent(`${row} [data-master]`)) === 'Smoke') fail(`${scheme}: Undo did not take the rename back`);

  const del = page.locator(`${P} [data-master-row]`).filter({ has: page.locator('[data-default-master]') }).locator('button[aria-label^="Delete master"]');
  if (!(await del.isDisabled())) fail(`${scheme}: Delete should be off on the default master`); else ok(`${scheme}: Delete is off on the default master`);

  await page.locator(`${P} summary`, { hasText: 'Add an instance' }).click();
  await page.fill(`${P} input[name="styleName"]`, 'Smoke');
  await page.click(`${P} button:has-text("Add instance")`);
  await page.waitForTimeout(150);
  const inst = page.locator(`${P} [data-instance-row]`);
  if (await inst.count() !== 1) fail(`${scheme}: Add instance gave ${await inst.count()} rows: ${await status()}`);

  const S = `${P} section.scrub`;
  const cap = () => page.locator(`${S} [data-scrub-preview] figcaption`).textContent();
  const shape = () => page.locator(`${S} [data-scrub-preview] path`).getAttribute('d');
  await page.waitForFunction((sel) => document.querySelector(sel)?.getAttribute('d'), `${S} [data-scrub-preview] path`, { timeout: 3000 }).catch(() => {});
  const d0 = await shape();
  const slider = page.locator(`${S} input[type=range]`).first();
  await slider.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  const d1 = await shape();
  if (!d0 || !d1 || d0 === d1) fail(`${scheme}: moving the scrub slider should redraw the preview (${!!d0}, ${!!d1}): ${await cap()}`); else ok(`${scheme}: the scrub slider redraws the preview`);
  const jump = page.locator(`${S} [data-scrub-instance]`).first();
  if (await jump.count()) {
    await jump.click();
    await page.waitForTimeout(300);
    if (!/\d/.test(await cap() ?? '')) fail(`${scheme}: an instance button should label the place: ${await cap()}`); else ok(`${scheme}: an instance button jumps the scrubber`);
  } else fail(`${scheme}: the scrubber shows no instance buttons`);
  await page.click(`${S} button:has-text("Compare the instances")`);
  await page.waitForTimeout(300);
  if (!(await page.locator(`${S} [data-scrub-compare] svg`).count())) fail(`${scheme}: Compare the instances drew nothing`); else ok(`${scheme}: Compare the instances draws a row`);
  // #68: a hidden slot stays hidden; a line of text at the scrub place reports its advance.
  const slot = page.locator(`${S} [data-scrub-compare] figure`).first();
  await slot.locator('button').click();
  await page.waitForTimeout(150);
  if (await slot.getAttribute('data-slot') !== 'hidden') fail(`${scheme}: Hide should mark the slot hidden`); else ok(`${scheme}: a slot of the instance row can be hidden`);
  await page.fill(`${S} input[name="scrub-line"]`, 'nnnn');
  await page.waitForTimeout(300);
  if (!/4 glyphs; advance \d/.test(await cap() ?? '')) fail(`${scheme}: a line at the scrub place should report its advance: ${await cap()}`); else ok(`${scheme}: a line of text is set at the scrub place`);
  await page.fill(`${S} input[name="scrub-line"]`, '');
  await page.click(`${S} button:has-text("Stop comparing")`);
  await inst.first().locator('button[aria-label^="Delete instance"]').click();
  await page.waitForTimeout(150);
  if (await inst.count() !== 0) fail(`${scheme}: Delete instance left a row`); else ok(`${scheme}: an instance is added and deleted`);

  // Intermediate layers (#234): add one to the glyph in view at the scrub position, then delete it.
  const imRows = page.locator(`${P} [data-intermediate-row]`);
  const imBefore = await imRows.count();
  // Halfway along the first axis, where no master sits.
  await slider.evaluate((el) => { el.value = String((Number(el.min) + Number(el.max)) / 2); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator(`${P} summary`, { hasText: 'Add an intermediate layer to' }).click();
  await page.click(`${P} [data-add-intermediate] button:has-text("Use the scrub position")`);
  await page.click(`${P} [data-add-intermediate] button:has-text("Add intermediate layer")`);
  await page.waitForTimeout(150);
  if (await imRows.count() !== imBefore + 1) fail(`${scheme}: Add intermediate layer gave ${await imRows.count()} rows: ${await status()}`);
  else {
    const added = imRows.last();
    ok(`${scheme}: an intermediate layer is added at the scrub position (${(await added.textContent()).trim().slice(0, 40)})`);
    await added.locator('summary').click();
    await added.locator('button[aria-label$="intermediate layer"], button:has-text("Delete from")').first().click();
    await page.waitForTimeout(150);
    if (await imRows.count() !== imBefore) fail(`${scheme}: deleting the intermediate layer left a row: ${await status()}`); else ok(`${scheme}: the intermediate layer is deleted from the glyph`);
  }

  const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5);
  if (low.length) fail(`${scheme}: text under 4.5:1: ${low.map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`).join('; ')}`); else ok(`${scheme}: contrast`);
  // Zones: each master is a section whose header counts the nodes outside a zone; a node is a row that selects it.
  await openPane(page, 'zones');
  await page.evaluate(() => {
    // o's round tops and bottoms overshoot the baseline and x-height, so with zones set they are listed.
    const s = window.stemma.session;
    s.tools.edit(s.font.masters.map((m) => ({ op: 'setMaster', args: { master: m.id, zones: { baseline: -14, xHeight: 14 } } })), { why: 'Zones smoke' });
    s.canvas.setGlyph('o');
  });
  await page.waitForSelector('[data-subpane="zones"] [data-zones-master]');
  const zones = await page.evaluate(() => {
    const secs = [...document.querySelectorAll('[data-subpane="zones"] [data-zones-master]')];
    return { heads: secs.map((x) => x.querySelector('.section-head .section-count')?.textContent ?? null), rows: secs.flatMap((x) => [...x.querySelectorAll('.pane-row [data-zone-node]')].map((b) => b.dataset.zoneNode)), toggle: !!document.querySelector('[data-subpane="zones"] .pane-row [data-zones-show]') };
  });
  check(zones.heads.length > 0 && zones.heads.every((h) => h === '' || /^\d+ outside$/.test(h)) && zones.toggle, `${scheme}: Zones shows each master as a section with its outside count and the canvas switch as a row`, JSON.stringify(zones));
  check(zones.rows.length > 0, `${scheme}: Zones lists o's nodes in the zones as rows`, JSON.stringify(zones));
  if (zones.rows.length) {
    const id = zones.rows[0];
    await page.click(`[data-subpane="zones"] [data-zone-node="${id}"]`);
    check(await page.evaluate((n) => [...window.stemma.session.state.selection].join() === n, id), `${scheme}: a Zones row selects its node`);
  }
  if (errors.length) fail(`${scheme}: page errors: ${errors.join(' | ')}`);
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); } finally { await browser.close(); }
  if (failed) { console.error(`${failed} failure(s)`); process.exit(1); }
  console.log('masters smoke passed');
})();
