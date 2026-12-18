#!/usr/bin/env node
// Masters beyond two smoke test: the axis form and the order repair (docs/design/masters-and-axes.md, decisions of 16 December 2026).
// Needs Playwright with Chromium. Start the server first, replaying so no key is needed:
// npm start -- --replay gateway/replay
//   node scripts/masters-axis-smoke.cjs [url]
// In both colour schemes, on the sample font made three masters (a blended Regular, the default):
// the Masters pane's Add an axis form adds wdth 50 to 100 with the map 50 25, 100 100 as one undo
// step, and every master sits at design 100; a malformed map is refused in the pane with no undo
// step; the axis' Edit form changes the map as one step; Add a master then puts Condensed at wdth 25
// (it was refused before the axis existed); a swapped o in Bold gets one order repair from the
// inspector, which leaves one proposal; text keeps 4.5:1 contrast; no page errors.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');
const { contrastReport } = require('./smoke-contrast.cjs');

const url = process.argv[2] ?? 'http://localhost:5173/';
let failed = 0;
const fail = (msg) => { failed++; console.error(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok ${msg}`);
const check = (cond, msg, detail = '') => (cond ? ok(msg) : fail(`${msg}${detail ? ` (${detail})` : ''}`));

async function scheme(browser, colorScheme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  const run = (line) => page.evaluate((l) => window.stemma.run(l), line);
  const depth = () => page.evaluate(() => window.stemma.session.state.undoStack.length);
  const say = (m) => `${colorScheme}: ${m}`;

  await run('edit addMaster name=Regular id=m-regular location.wght=400 copy=interpolate -- A third master');
  await run('edit setDefaultMaster master=Regular -- Regular is the default');
  await openPane(page, 'masters');
  const P = '[data-subpane="masters"]';

  // Add an axis, through the form.
  const before = await depth();
  await page.click(`${P} [data-add-axis] summary`);
  const form = `${P} [data-add-axis] form`;
  await page.fill(`${form} [name="tag"]`, 'wdth');
  await page.fill(`${form} [name="minimum"]`, '50');
  await page.fill(`${form} [name="default"]`, '100');
  await page.fill(`${form} [name="maximum"]`, '100');
  await page.fill(`${form} [name="map"]`, '50 25 100');
  await page.click(`${form} button[type="submit"]`);
  await page.waitForTimeout(150);
  check(await depth() === before && /not a pair/.test(await page.textContent(`${P} [role="status"]`)), say('a malformed map is refused in the pane, with no undo step'));
  await page.fill(`${form} [name="map"]`, '50 25, 100 100');
  await page.click(`${form} button[type="submit"]`);
  await page.waitForTimeout(200);
  const axis = await page.evaluate(() => { const a = window.stemma.session.font.designspace.axes.find((x) => x.tag === 'wdth'); return a ? { tag: a.tag, minimum: a.minimum, default: a.default, maximum: a.maximum } : null; });
  const at100 = await page.evaluate(() => window.stemma.session.font.masters.every((m) => m.location.wdth === 100));
  check(await depth() === before + 1 && axis && at100, say('Add axis adds wdth as one undo step, every master at design 100'), JSON.stringify(axis));
  check(await page.locator(`${P} [data-axis-row]`).count() === 2, say('the pane lists both axes'));

  // Edit its map.
  const row = `${P} [data-axis-row]:last-of-type`;
  await page.click(`${row} summary`);
  await page.fill(`${row} [name="map"]`, '50 30, 100 100');
  await page.click(`${row} button[type="submit"]`);
  await page.waitForTimeout(200);
  const map = await page.evaluate(() => window.stemma.session.font.designspace.axes.find((a) => a.tag === 'wdth').inner);
  check(await depth() === before + 2 && /uservalue="50"[^>]*designvalue="30"|input="50"[^>]*output="30"/.test(map), say('the axis Edit form changes the map as one step'), map);

  // Add a master on the new axis, through the existing form.
  await page.click(`${P} details:has(> summary:text("Add a master")) summary`);
  const mform = `${P} details:has(> summary:text("Add a master")) form`;
  await page.fill(`${mform} [name="name"]`, 'Condensed');
  await page.fill(`${mform} [name="loc-wdth"]`, '25');
  await page.click(`${mform} button[type="submit"]`);
  await page.waitForTimeout(250);
  check(await page.evaluate(() => window.stemma.session.font.masters.some((m) => m.name === 'Condensed' && m.location.wdth === 25)), say('Add a master puts Condensed at wdth 25'));

  // The order repair from the inspector, on a Bold o whose contours are swapped.
  await page.evaluate(() => { window.stemma.session.canvas.setGlyph('o'); window.stemma.session.canvas.setMaster('m-bold'); });
  const swap = await page.evaluate(() => window.stemma.run('edit [{"op":"setPathOrder","args":{"order":["p14","p1"]},"glyph":"o","master":"Bold","scope":"this"}] -- Swap the contours'));
  if (swap?.proposal) await run(`accept ${swap.proposal}`);
  await page.click(`${P} [data-inspect-start]`);
  await page.waitForTimeout(300);
  const findings = await page.textContent(`${P} [data-inspect-findings]`).catch(() => '');
  check(/order/.test(findings ?? ''), say('the inspector names the order mismatch'), findings);
  await page.click(`${P} [data-inspect-repair]`);
  await page.waitForTimeout(200);
  const proposals = await page.evaluate(() => [...window.stemma.session.state.proposals.keys()]);
  check(proposals.length === 1, say('the order repair waits as one proposal'), proposals.join(','));
  await run(`accept ${proposals[0]}`);
  const order = await page.evaluate(() => window.stemma.session.font.glyphs.o.layers['m-bold'].paths.map((p) => p.id).join(' '));
  check(order === 'p1 p14', say('accepted, Bold is in Regular\'s order'), order);

  const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5).map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`);
  check(!low.length, say('text keeps 4.5:1 contrast'), low.join(' | '));
  check(!errors.length, say('no page errors'), errors.join(' | '));
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  for (const s of ['light', 'dark']) await scheme(browser, s);
  await browser.close();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('masters smoke passed');
})().catch((err) => { console.error(err); process.exit(1); });
