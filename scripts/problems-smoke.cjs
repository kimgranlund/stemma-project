#!/usr/bin/env node
// Problems and diagnostics smoke test (docs/design/problems-and-diagnostics.md).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/problems-smoke.cjs [url] [--shots DIR]
// In the light and the dark theme it makes one problem of every source (a page
// error, an unhandled rejection, a worker task that fails, a chat command that
// fails, the gateway unreachable, a frame that throws) and a storm of 38
// repeats, then checks: the bell's count and the one notice; the Problems tab
// lists every source with the storm as one row ×38 and clears the count; a
// trace unfolds; the report form opens from the tab, a row and the Stemma
// menu, previews JSON and issue text, follows its checkboxes, and returns
// focus on Escape; Copy JSON and Export all give reports that pass the
// schema; Clear list hides rows but Export all keeps them; and all visible
// text keeps 4.5:1 contrast.

const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const { contrastReport } = require('./smoke-contrast.cjs');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const ok = (msg) => console.log('ok', msg);
const INJECTED = /smoke:|Unknown worker task|Unknown command|not reachable|Failed to fetch|ERR_FAILED|net::/;

async function run(browser, scheme, schemaCheck) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => { if (!INJECTED.test(e.message)) errors.push(e.message); });
  page.on('console', (m) => { if (m.type() === 'error' && !INJECTED.test(m.text())) errors.push(m.text()); });
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `problems-${scheme}-${name}.png`) }); };
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.problems);
  await page.click('#tab-chat');

  // One of each source.
  await page.evaluate(() => { setTimeout(() => { throw new Error('smoke: injected page error'); }); Promise.reject(new Error('smoke: injected rejection')); });
  await page.evaluate(() => stemma.pool?.run({ type: 'nope' }).catch(() => {}));
  await page.fill('#chat textarea', '>bogus');
  await page.press('#chat textarea', 'Enter');
  await page.route('**/api/messages', (r) => r.abort());
  await page.fill('#chat textarea', 'hello');
  await page.press('#chat textarea', 'Enter');
  await page.waitForFunction(() => !stemma.chat.busy);
  await page.unroute('**/api/messages');
  await page.evaluate(() => new Promise((done) => {
    const live = stemma.session.live;
    stemma.session.live = () => { throw new Error('smoke: render failure'); };
    stemma.session.canvas.setSelection(['n2']);
    requestAnimationFrame(() => requestAnimationFrame(() => { stemma.session.live = live; stemma.session.canvas.setSelection([]); done(); }));
  }));
  await page.waitForTimeout(100);
  const beforeStorm = await page.evaluate(() => stemma.diagnostics.unseen());
  await page.evaluate(() => { for (let i = 0; i < 38; i++) stemma.diagnostics.record({ source: 'render', message: 'smoke: storm NaN in path data' }); });
  await page.waitForTimeout(100);

  // Bell and notice.
  const badge = await page.textContent('#problems-bell .badge');
  const unseen = await page.evaluate(() => stemma.diagnostics.unseen());
  if (Number(badge) !== unseen || unseen !== beforeStorm + 38 || beforeStorm < 6) fail(`${scheme}: bell shows ${badge}, buffer has ${unseen} unseen (${beforeStorm} before the storm, want 6 or more)`);
  else ok(`${scheme}: the bell counts ${badge} unseen errors`);
  const notices = await page.locator('#problem-notice:not([hidden])').count();
  const noticeText = await page.textContent('#problem-notice [data-text]');
  if (notices !== 1 || !/^\d+ errors/.test(noticeText)) fail(`${scheme}: notice "${noticeText}" (${notices} shown)`); else ok(`${scheme}: one notice: "${noticeText}"`);
  await shot('notice');

  // The tab, from the notice's View.
  await page.click('#problem-notice [data-act="view"]');
  if ((await page.getAttribute('#tab-problems', 'aria-selected')) !== 'true') fail(`${scheme}: View did not open the Problems tab`);
  if (!(await page.isHidden('#problems-bell .badge'))) fail(`${scheme}: the count stayed after opening the tab`);
  const rows = await page.$$eval('#problems-list .problem', (els) => els.map((e) => ({ src: e.querySelector('.source').textContent, msg: e.querySelector('.message').textContent, n: e.querySelector('.repeats').textContent })));
  const sources = new Set(rows.map((r) => r.src));
  const missing = ['page', 'worker', 'tool', 'gateway', 'render'].filter((s) => !sources.has(s));
  if (missing.length) fail(`${scheme}: no ${missing.join(', ')} row; rows: ${JSON.stringify(rows)}`); else ok(`${scheme}: rows from every source (${rows.length} rows)`);
  if (!rows.some((r) => /storm/.test(r.msg) && r.n === '×38')) fail(`${scheme}: the storm is not one row ×38`); else ok(`${scheme}: the storm is one row ×38`);
  await page.click('#problems-list .problem.error .problem-row:not([disabled])');
  if (!(await page.locator('#problems-list .trace').count())) fail(`${scheme}: no trace unfolded`); else ok(`${scheme}: a trace unfolds`);
  await shot('tab');

  // The form from the tab's foot.
  await page.click('.problems-foot [data-act="report"]');
  await page.waitForSelector('#report-dialog[open]');
  await page.waitForTimeout(150);
  let pv = JSON.parse(await page.textContent('#report-dialog [data-preview]'));
  if (schemaCheck(pv).length || !pv.errors?.length || !pv.chat) fail(`${scheme}: preview ${JSON.stringify(schemaCheck(pv))}`); else ok(`${scheme}: the preview is a valid report with ${pv.errors.length} errors`);
  await page.uncheck('#report-dialog [name="inc-errors"]');
  await page.fill('#report-dialog [name="expected"]', 'k, i and m drawn side by side');
  await page.waitForTimeout(150);
  pv = JSON.parse(await page.textContent('#report-dialog [data-preview]'));
  if (pv.errors || pv.expected !== 'k, i and m drawn side by side') fail(`${scheme}: the preview did not follow the form`); else ok(`${scheme}: the preview follows the checkboxes and fields`);
  await page.click('#report-dialog [data-view="issue"]');
  await page.waitForTimeout(150);
  if (!(await page.textContent('#report-dialog [data-preview]')).startsWith('### What happened')) fail(`${scheme}: issue text preview`); else ok(`${scheme}: issue text preview`);
  await page.click('#report-dialog [data-view="json"]');
  await page.check('#report-dialog [name="inc-errors"]');
  await page.click('#report-dialog [data-act="copy-json"]');
  const clip = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  if (schemaCheck(clip).length || clip.expected !== 'k, i and m drawn side by side') fail(`${scheme}: Copy JSON gave ${JSON.stringify(schemaCheck(clip))}`); else ok(`${scheme}: Copy JSON gives a valid report`);
  await shot('form');
  for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) fail(`${scheme}: form text under 4.5:1: ${r.sel} "${r.text}" ${r.ratio}:1`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#report-dialog').open);
  await page.waitForTimeout(50);
  const focused = await page.evaluate(() => document.activeElement?.dataset.act ?? document.activeElement?.id);
  if (focused !== 'report') fail(`${scheme}: focus after Escape is on ${focused}`); else ok(`${scheme}: Escape closes the form and focus returns to Report…`);

  // Report just this.
  await page.click('#problems-list .problem [data-act="report-one"]');
  await page.waitForTimeout(150);
  pv = JSON.parse(await page.textContent('#report-dialog [data-preview]'));
  if (pv.errors?.length !== 1) fail(`${scheme}: Report just this has ${pv.errors?.length} errors`); else ok(`${scheme}: Report just this includes one error`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#report-dialog').open);

  // From the Stemma menu; focus goes back to the menu's name.
  await page.click('[data-menu="app"] summary');
  await page.click('[data-extra="report-problem"]');
  await page.waitForSelector('#report-dialog[open]');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#report-dialog').open);
  // The dialog's close event, which moves focus, comes a task after open turns false.
  const back = await page.waitForFunction(() => document.activeElement?.matches('[data-menu="app"] summary'), null, { timeout: 2000 }).then(() => true, () => false);
  if (!back) fail(`${scheme}: focus did not return to the Stemma menu`); else ok(`${scheme}: the Stemma menu opens the form`);

  // A ticket the agent drafted: its card opens the form filled in, focus on the title, nothing opened.
  const draft = { kind: 'feature', title: 'Line-fill treatment', fields: { problem: 'Strands are drawn by hand.', proposal: 'A live lineFill treatment.' }, labels: ['area:treatments'] };
  await page.evaluate(() => { window.__opened = 0; window.__open = window.open; window.open = () => { window.__opened++; return null; }; });
  await page.evaluate((d) => stemma.run(`ticket ${JSON.stringify(d)}`), draft);
  await page.evaluate(() => stemma.layout.selectTab('chat'));
  await page.locator('#chat button', { hasText: 'Review and file…' }).last().click();
  await page.waitForSelector('#report-dialog[open]');
  const filled = await page.evaluate(() => {
    const f = document.querySelector('#report-dialog form');
    return { type: f.elements.type.value, title: f.elements.title.value, details: f.elements.details.value, labels: f.elements.labels.value,
      chat: f.elements['inc-chat'].checked, expectedHidden: document.querySelector('[data-expected]').hidden, expectedShown: getComputedStyle(document.querySelector('[data-expected]')).display !== 'none',
      focus: document.activeElement === f.elements.title, opened: window.__opened };
  });
  if (filled.type !== 'feature' || filled.title !== draft.title || !filled.details.startsWith('### Problem') || filled.labels !== 'enhancement, area:treatments' || filled.chat || filled.expectedShown || !filled.focus || filled.opened) fail(`${scheme}: the draft's form: ${JSON.stringify(filled)}`);
  else ok(`${scheme}: a drafted ticket opens the form filled in, focus on the title, nothing sent`);
  await page.evaluate(() => { window.open = window.__open; });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#report-dialog').open);
  // The next plain report gets the person's boxes back.
  await page.evaluate(() => stemma.problems.openForm({}));
  const restored = await page.evaluate(() => document.querySelector('#report-dialog form').elements['inc-chat'].checked);
  if (!restored) fail(`${scheme}: after a draft, a plain report lost the chat box`); else ok(`${scheme}: after a draft, a plain report has the person's boxes back`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#report-dialog').open);
  await page.evaluate(() => stemma.layout.selectTab('problems'));

  // Clear list, then Export all still has everything.
  const all = await page.evaluate(() => stemma.diagnostics.all().length);
  await page.click('.problems-foot [data-act="clear"]');
  const left = await page.locator('#problems-list .problem').count();
  const hiddenNote = await page.textContent('#problems-hidden');
  if (left !== 0 || !/still in Export all/.test(hiddenNote)) fail(`${scheme}: Clear list left ${left} rows, note "${hiddenNote}"`); else ok(`${scheme}: Clear list: "${hiddenNote}"`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('.problems-foot [data-act="export"]')]);
  const file = await download.path();
  const exported = JSON.parse(fs.readFileSync(file, 'utf8'));
  const name = download.suggestedFilename();
  if (!/^stemma-diagnostics-\d{4}-\d\d-\d\d-\d{4}\.json$/.test(name) || schemaCheck(exported).length || exported.kind !== 'export' || exported.errors.length !== all) fail(`${scheme}: export ${name}: ${exported.errors?.length} of ${all} errors, ${JSON.stringify(schemaCheck(exported))}`);
  else ok(`${scheme}: Export all saved ${name} with all ${all} problems`);
  if (/sk-ant-|\/Users\/|\/home\//.test(JSON.stringify(exported))) fail(`${scheme}: the export holds a key or a disk path`);

  // Contrast with the Problems tab showing and the notice up.
  await page.evaluate(() => stemma.diagnostics.record({ source: 'page', message: 'smoke: one more for the list' }));
  await page.click('#tab-chat');
  await page.evaluate(() => stemma.diagnostics.record({ source: 'page', message: 'smoke: one more for the notice' }));
  await page.waitForTimeout(100);
  const low = [];
  for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) low.push(`${r.sel} "${r.text}" ${r.ratio}:1`);
  await page.click('#problems-bell');
  for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) low.push(`${r.sel} "${r.text}" ${r.ratio}:1`);
  if (low.length) fail(`${scheme}: text under 4.5:1:\n  ${[...new Set(low)].join('\n  ')}`); else ok(`${scheme}: all visible text at 4.5:1 or more`);
  await shot('end');

  if (errors.length) fail(`${scheme}: unexpected page errors: ${errors.join(' | ')}`); else ok(`${scheme}: no page errors besides the injected ones`);
  await context.close();
}

(async () => {
  const { validate } = await import('../src/core/schema.js');
  const { reportSchema } = await import('../src/diag/reportSchema.js');
  const schemaCheck = (r) => validate(reportSchema, r, 'report');
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme, schemaCheck); } finally { await browser.close(); }
})();
