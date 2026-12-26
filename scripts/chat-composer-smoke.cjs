#!/usr/bin/env node
// The chat composer's buttons, in the browser (docs/design/screen-layout.md, "The composer").
// Needs Playwright with Chromium (not a dependency of this repo). Start the server first,
// replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/chat-composer-smoke.cjs [url] [--shots DIR]
// In the light and the dark theme it checks: Image is an icon-only button named "Add an image"
// with a tooltip; Send is named Send while the agent is idle; while a turn runs (the gateway's
// answer is held) the same button, in the same place and size, is named "Stop the agent" and
// shows the stop mark with a turning ring; a row between the feed and the composer says that the message was sent,
// and goes with the turn; Enter does not send a second message then; a
// double-click stops the turn without sending the draft, and the button is Send again; a click
// sends when idle and Enter on the button stops; a double-click on Send sends once and keeps
// the turn; with reduced motion the ring does not turn. Then, with a scripted model in place of the
// gateway: an answer that made two edits ends with "2 edits" and Undo all; from the keyboard that
// undoes both, and Redo all keeps the focus and brings them back; with a later edit of the
// designer's, it changes nothing and names the edit; an answer without edits has no such line.
// A rejected export starts no answer: a line says so, a message whose turn fails keeps it, the next one that is
// answered takes it to the agent, once. A rejected edit still starts an answer.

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
  check(await page.getByRole('button', { name: 'Send', exact: true }).isVisible() && await send.locator('.icon-arrow-up').isVisible(), `${tag}: idle, the arrow is named Send`);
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
  const row = page.locator('#chat [data-chat-working]');
  check(await row.isVisible() && (await row.innerText()).startsWith('Sent, waiting for the agent'), `${tag}: busy, the row under the feed says the message was sent`);
  const rowBox = await row.boundingBox(), logBox = await page.locator('#chat [data-chat-log]').boundingBox(), formBox = await form.boundingBox();
  check(rowBox.y >= logBox.y + logBox.height - 0.5 && rowBox.y + rowBox.height <= formBox.y + 0.5, `${tag}: the row stands between the feed and the composer`);
  const dots = await row.locator('.working-dots i').first().evaluate((el) => getComputedStyle(el).animationName);
  check(reducedMotion === 'reduce' ? dots === 'none' : dots === 'working-dot', `${tag}: its dots ${reducedMotion === 'reduce' ? 'stand still' : 'move'}`);
  if (shots) await page.locator('#chat').screenshot({ path: `${shots}/${scheme}-working.png` });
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
  check(!(await row.isVisible()), `${tag}: the row goes with the turn`);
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

/** The line under an answer that changed the font (docs/design/undo-authors.md). */
async function turnLine(browser, scheme) {
  const { turnEvents, toSSE } = await import('../test/support/sse.js');
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const edit = (id, width, why) => ({ type: 'tool_use', id, name: 'edit', input: { steps: [{ op: 'setWidth', args: { width } }], why } });
  const answers = [
    turnEvents([edit('t1', 610, 'Tighten the n'), edit('t2', 612, 'A little more')], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'Tightened.' }]),
    turnEvents([{ type: 'text', text: 'Nothing to change.' }]),
    turnEvents([{ type: 'tool_use', id: 't3', name: 'history', input: { action: 'undo' } }], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'Taken back.' }]),
    turnEvents([{ type: 'tool_use', id: 't4', name: 'history', input: { action: 'redo' } }], { stopReason: 'tool_use' }),
    turnEvents([{ type: 'text', text: 'Brought back.' }]),
  ];
  await page.route('**/api/messages', (r) => r.fulfill({ contentType: 'text/event-stream', body: toSSE(answers.shift()) }));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  await page.evaluate(() => document.querySelector('#tab-chat')?.click());
  const send = async (text, reply) => {
    await page.fill('#chat textarea', text);
    await page.press('#chat textarea', 'Enter');
    await page.getByText(reply).waitFor({ timeout: 5000 });
    await page.waitForFunction(() => !document.getElementById('chat').classList.contains('busy'), null, { timeout: 5000 });
  };
  const width = () => page.evaluate(() => { const { font, glyph, master } = stemma.session.state; return font.glyphs[glyph].layers[master].width; });
  const row = page.locator('#chat .turn-line');
  const says = () => row.evaluate((el) => [...el.children].filter((c) => !c.hidden).map((c) => c.textContent).filter(Boolean).join(' | '));
  const was = await width();
  await send('tighten the n', 'Tightened.');
  check(await says() === '2 edits | Undo all' && await width() === 612, `${scheme}: an answer with two edits ends with "2 edits" and Undo all (${await says()})`);
  if (shots) await row.screenshot({ path: `${shots}/${scheme}-turn.png` });
  await row.getByRole('button').focus();
  await page.keyboard.press('Enter');
  check(await says() === '2 edits undone | Redo all' && await width() === was, `${scheme}: Undo all takes both back (${await says()})`);
  check(await row.getByRole('button').evaluate((b) => b === document.activeElement), `${scheme}: the button keeps the focus`);
  await page.keyboard.press('Enter');
  check(await says() === '2 edits | Undo all' && await width() === 612, `${scheme}: Redo all brings both back`);
  await page.evaluate(() => stemma.run('edit setWidth width=700 -- Wider by hand'));
  await row.getByRole('button').click();
  check(/"Wider by hand" came after that answer's edits, so undo it first/.test(await says()) && await width() === 700, `${scheme}: a later edit in the way is named and nothing changes (${await says()})`);
  if (shots) await row.screenshot({ path: `${shots}/${scheme}-turn-blocked.png` });
  await page.evaluate(() => stemma.run('undo'));
  check(await says() === '2 edits | Undo all', `${scheme}: once that edit is undone the line is as before`);
  await send('anything else?', 'Nothing to change.');
  check(await row.count() === 1, `${scheme}: an answer without edits has no such line`);
  await send('take that back', 'Taken back.');
  const last = row.last();
  check(/^The agent undid "/.test(await last.innerText()), `${scheme}: an answer that only undid a step says so (${await last.innerText()})`);
  await page.evaluate(() => stemma.run('redo'));
  check(await last.isHidden(), `${scheme}: once that step is redone the line goes`);
  await page.evaluate(() => stemma.run('undo'));
  check(await last.isVisible(), `${scheme}: undone again, the line is back`);
  await send('bring that back', 'Brought back.');
  check(await row.count() === 3 && /^The agent redid "/.test(await row.last().innerText()), `${scheme}: an answer that only redid a step says so (${await row.last().innerText()})`);
  check(!errors.length, `${scheme}: no page errors ${errors.join('; ')}`);
  await context.close();
}

// The preview may restart while the designer still has a draft in a replay tab.
async function reconnect(browser) {
  const page = await browser.newPage();
  const model = 'sample';
  let mode = 'replay', sent = 0;
  await page.route('**/api/messages', route => { sent++; return route.abort(); });
  await page.route('**/api/status', route => mode === 'offline' ? route.abort() : route.fulfill({
    json: { mode, model, effort: 'medium', choices: { models: [{ id: model, label: 'Sample' }, { id: 'other', label: 'Other' }], efforts: ['low', 'medium', 'high'] } },
  }));
  await page.goto(url);
  const label = page.locator('[data-chat-mode]'), draft = page.locator('#chat textarea');
  await label.filter({ hasText: 'replay' }).waitFor();
  mode = 'offline';
  await draft.focus();
  await label.filter({ hasText: 'offline' }).waitFor();
  await draft.fill('Unsent draft');
  await draft.blur();
  mode = 'live';
  await draft.focus();
  await page.locator('[data-chat-model]').waitFor();
  check((await label.innerText()).includes('Sample') && await draft.inputValue() === 'Unsent draft' && sent === 0,
    'Chat reconnects from replay through offline to live without sending or losing a draft');
  const pick = page.getByRole('combobox', { name: 'Model and effort' });
  check(await pick.locator('option').count() === 6 && await pick.inputValue() === '1', 'one menu shows the allowed pairs and selects the gateway default');
  await pick.selectOption({ label: 'Other · High' });
  check((await label.innerText()).includes('Other · High') && await draft.inputValue() === 'Unsent draft' && sent === 0, 'changing both settings keeps the draft unsent');
  await page.reload();
  await pick.waitFor();
  check(await pick.locator('option:checked').innerText() === 'Other · High', 'the combined pick survives reload');
  for (const [name, expected] of [['status', 'Light'], ['inspect', 'n16'], ['metrics', 'Width'], ['check', 'No outline warnings.']]) {
    if (name !== 'status') await page.reload();
    await page.locator('[data-chat-model]').waitFor();
    if (name === 'inspect') await page.evaluate(() => stemma.session.canvas.setSelection(['n16']));
    await draft.fill('Unsent draft');
    await page.click('[data-start=' + name + ']');
    const output = page.locator('[data-chat-log] .msg.tool');
    await output.waitFor({ timeout: 4000 });
    check((await output.innerText()).includes(expected) && await draft.inputValue() === 'Unsent draft' &&
      sent === 0 && await page.locator('.chat-start').isHidden(), '/' + name + ' runs locally and keeps the draft');
  }
  await page.close();
}

/** A rejected export waits for the person's next message; a rejected edit does not. */
async function rejected(browser) {
  const { turnEvents, toSSE } = await import('../test/support/sse.js');
  const page = await browser.newPage();
  /** @type {string[]} */
  const sent = [];
  let fails = false, wait = Promise.resolve();
  await page.route('**/api/messages', async (r) => {
    sent.push(JSON.stringify(r.request().postDataJSON().messages.at(-1)));
    await wait;
    return fails ? r.fulfill({ status: 400, json: { error: { type: 'invalid_request_error', message: 'No' } } }) : r.fulfill({ contentType: 'text/event-stream', body: toSSE(turnEvents([{ type: 'text', text: `Answer ${sent.length}.` }])) });
  });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  await page.evaluate(() => document.querySelector('#tab-chat')?.click());
  const idle = () => page.waitForFunction(() => !document.getElementById('chat').classList.contains('busy'), null, { timeout: 5000 });
  const say = async (/** @type {string} */ text) => { const n = sent.length; await page.fill('#chat textarea', text); await page.press('#chat textarea', 'Enter'); while (sent.length === n) await page.waitForTimeout(20); await idle(); };
  const reject = async () => { await page.locator('#chat').getByRole('button', { name: /^Reject/ }).last().click(); await page.waitForTimeout(400); };
  const propose = () => page.evaluate(async () => { const s = window.stemma.session; await s.asAgent(() => s.tools.project({ action: 'export', format: 'ufo' }, { by: 'agent' })); });
  await propose();
  await reject();
  const line = page.locator('#chat .msg.attached', { hasText: 'The agent hears this with your next message to it.' });
  check(sent.length === 0 && await line.count() === 1 && /^I rejected /.test(await line.innerText()), `a rejected export starts no answer, and a line says so (${sent.length} sent)`);
  fails = true;
  await say('try');
  fails = false;
  await page.fill('#chat textarea', '');
  await say('hello');
  check(/I rejected /.test(sent.at(-1) ?? '') && /hello/.test(sent.at(-1) ?? ''), 'the next message that is answered carries it, after one that failed');
  await say('again');
  check(!/I rejected /.test(sent.at(-1) ?? ''), 'and it is said once');
  // Rejected while the agent answers: that message cannot carry it, the next one does.
  let go = () => {};
  wait = new Promise((r) => { go = () => r(undefined); });
  await page.fill('#chat textarea', 'slow');
  await page.press('#chat textarea', 'Enter');
  await page.waitForFunction(() => document.getElementById('chat').classList.contains('busy'));
  await propose(); // now, as sending a message folds the open cards
  await reject();
  go();
  await idle();
  const slow = sent.at(-1) ?? '';
  await say('after');
  check(!/I rejected /.test(slow) && /I rejected /.test(sent.at(-1) ?? ''), 'one rejected while the agent answers goes with the message after');
  const n = sent.length;
  await page.evaluate(() => { const s = window.stemma.session; s.asAgent(() => s.tools.edit([{ op: 'setWidth', args: { width: 640 } }], { why: 'Wider', propose: true })); });
  await reject();
  await idle();
  check(sent.length === n + 1 && /I rejected .*Wider/.test(sent.at(-1) ?? ''), 'a rejected edit starts an answer at once');
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await reconnect(browser);
    await rejected(browser);
    for (const scheme of ['light', 'dark']) await run(browser, scheme, 'no-preference');
    await run(browser, 'dark', 'reduce');
    await Promise.all(['light', 'dark'].map((scheme) => turnLine(browser, scheme)));
  } finally { await browser.close(); }
})().catch((err) => { fail(err.message); });
