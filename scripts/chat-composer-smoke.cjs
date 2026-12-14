#!/usr/bin/env node
// The chat composer's buttons, in the browser (docs/design/screen-layout.md, "The composer").
// Needs Playwright with Chromium (not a dependency of this repo). Start the server first,
// replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/chat-composer-smoke.cjs [url] [--shots DIR]
// In the light and the dark theme it checks: Image is an icon-only button named "Add an image"
// with a tooltip; Send is named Send while the agent is idle; while a turn runs (the gateway's
// answer is held) the same button, in the same place and size, is named "Stop the agent" and
// shows the stop mark with a turning ring; Enter does not send a second message then; a
// double-click stops the turn without sending the draft, and the button is Send again; a click
// sends when idle and Enter on the button stops; a double-click on Send sends once and keeps
// the turn; with reduced motion the ring does not turn.

const { chromium } = require('playwright');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const check = (cond, msg) => (cond ? console.log('ok', msg) : fail(msg));

async function run(browser, scheme, reducedMotion) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, reducedMotion, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  const tag = `${scheme}${reducedMotion === 'reduce' ? ' reduced motion' : ''}`;
  await page.goto(url);
  await page.waitForSelector('#chat form.composer');
  await page.evaluate(() => document.querySelector('#tab-chat')?.click());
  const send = page.locator('#chat [data-chat-send]');
  if (await send.count() !== 1) { fail(`${tag}: no [data-chat-send] button`); await context.close(); return; }
  const image = page.locator('#chat [data-chat-image]');
  const form = page.locator('#chat form.composer');

  check(await image.getAttribute('aria-label') === 'Add an image' && !!(await image.getAttribute('title')) && (await image.innerText()).trim() === '', `${tag}: Image is icon-only, named and with a tooltip`);
  check(await send.evaluate((b) => b.textContent.trim()) === 'Send' && !(await send.getAttribute('aria-label')), `${tag}: idle, the button is Send`);
  check(await page.locator('#chat [data-chat-stop]').count() === 0, `${tag}: no separate Stop button`);
  const idleBox = await send.boundingBox();
  if (shots) await form.screenshot({ path: `${shots}/${scheme}-idle.png` });

  // Hold the gateway's answer so the turn keeps running until Stop.
  /** @type {import('playwright').Route[]} */
  const held = [];
  await page.route('**/api/messages', (r) => { held.push(r); });
  await page.fill('#chat textarea', 'hello');
  await page.press('#chat textarea', 'Enter');
  await page.waitForFunction(() => document.getElementById('chat').classList.contains('busy'), null, { timeout: 5000 });
  const users = await page.locator('#chat .msg.user').count();
  check(await send.getAttribute('aria-label') === 'Stop the agent', `${tag}: busy, the button is named Stop the agent`);
  check(await page.locator('#chat .send-stop .stop-mark').isVisible() && !(await page.locator('#chat .send-stop .send-label').isVisible()), `${tag}: busy, the stop mark shows in place of Send`);
  const busyBox = await send.boundingBox();
  check(Math.abs(busyBox.x - idleBox.x) < 0.5 && Math.abs(busyBox.width - idleBox.width) < 0.5 && Math.abs(busyBox.height - idleBox.height) < 0.5, `${tag}: Stop sits where Send was, the same size`);
  const anim = await page.locator('#chat .stop-ring').evaluate((el) => getComputedStyle(el).animationName);
  check(reducedMotion === 'reduce' ? anim === 'none' : anim === 'stop-spin', `${tag}: the ring ${reducedMotion === 'reduce' ? 'stands still' : 'turns'}`);
  await page.fill('#chat textarea', 'again');
  await page.press('#chat textarea', 'Enter');
  check(await page.locator('#chat .msg.user').count() === users, `${tag}: Enter while busy sends nothing more`);
  if (shots) {
    await page.locator('#chat .stop-ring').evaluate((el) => { el.style.animationPlayState = 'paused'; });
    await form.screenshot({ path: `${shots}/${scheme}${reducedMotion === 'reduce' ? '-reduced' : ''}-busy.png` });
  }
  // A double-click on Stop: the first click stops the turn, the second must not send the draft.
  await send.dblclick();
  await page.waitForFunction(() => !document.getElementById('chat').classList.contains('busy'), null, { timeout: 5000 }).catch(() => {}); // the check below says what is wrong
  await page.waitForTimeout(200);
  check(!(await page.evaluate(() => document.getElementById('chat').classList.contains('busy'))) && !(await send.getAttribute('aria-label')), `${tag}: a click stops the turn and the button is Send again`);
  check(await page.locator('#chat .msg.user').count() === users && await page.inputValue('#chat textarea') === 'again', `${tag}: the double-click's second click does not send the draft`);
  // From the keyboard: Enter on the focused button stops a turn too.
  await page.waitForTimeout(400); // past the button's settle window after a turn ends (SETTLE_MS in chatPanel.js)
  await send.click();
  await page.waitForFunction(() => document.getElementById('chat').classList.contains('busy'), null, { timeout: 5000 }).catch(() => {}); // checked below
  await send.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.getElementById('chat').classList.contains('busy'), null, { timeout: 5000 }).catch(() => {}); // checked below
  check(!(await page.evaluate(() => document.getElementById('chat').classList.contains('busy'))) && await page.locator('#chat .msg.user').count() === users + 1, `${tag}: a click sends when idle, and Enter on the button stops the turn`);
  // A double-click on Send sends once and does not stop its own turn.
  await page.waitForTimeout(400);
  await page.fill('#chat textarea', 'once');
  await send.dblclick();
  await page.waitForTimeout(200);
  check(await page.evaluate(() => document.getElementById('chat').classList.contains('busy')) && await page.locator('#chat .msg.user').count() === users + 2, `${tag}: a double-click on Send sends once and the turn keeps running`);
  await send.click();
  await page.waitForFunction(() => !document.getElementById('chat').classList.contains('busy'), null, { timeout: 5000 }).catch(() => {}); // nothing left to check
  check(await page.locator('#chat [data-chat-busy-status]').textContent() === 'Send', `${tag}: the status names the button's job`);
  // A held request the stop already cancelled can't be aborted again; nothing is left to do then.
  for (const r of held) await r.abort().catch(() => {});
  if (shots && reducedMotion !== 'reduce') { await image.hover(); await form.screenshot({ path: `${shots}/${scheme}-image-hover.png` }); }
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const scheme of ['light', 'dark']) await run(browser, scheme, 'no-preference');
    await run(browser, 'dark', 'reduce');
  } finally { await browser.close(); }
})().catch((err) => { fail(err.message); });
