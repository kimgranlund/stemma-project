#!/usr/bin/env node
// Keys while a dialog covers the canvas (issue #1128; docs/design/bezier-editor-spec.md, 26 December 2026): no key
// changes the font, the selection, the tool or a path the Pen is drawing. No unit test has a real modal dialog.
// Needs a server in replay mode: npm start -- --replay gateway/replay
//   node scripts/dialog-keys-smoke.cjs [url] [--webkit]
// For each dialog, with the focus on a button in it, on its text (a real click) and on the page: every kind of canvas
// key, with points selected and with a Pen path begun. The keys that would leave the page or undo behind the dialog must
// be kept from the browser. The key that closes a dialog, held down, goes no
// further. With no dialog the keys work. Last, undo and redo in a field of a dialog nobody typed in leave the fields behind
// it alone, and their own undo and redo work after it (issue #1132); a field typed in keeps its undo.

const playwright = require('playwright');

const args = process.argv.slice(2);
const url = args.find((a) => /^https?:/.test(a)) ?? 'http://localhost:5173/';
const cmd = process.platform === 'darwin' ? 'Meta' : 'Control';
const KEPT = ['Backspace', `${cmd}+z`, `${cmd}+ArrowLeft`];
const KEYS = { select: ['Delete', ...KEPT, 'ArrowUp', 'j', 'h', `${cmd}+a`, `${cmd}+2`, 'Enter', 'Escape'], pen: [`${cmd}+z`, `${cmd}+2`, 'Enter', 'Escape'] };
/** Each dialog, and a line of its text to click. */
const DIALOGS = { 'the shortcuts': ['dialog:has(dl)', 'h2, h3'], '⌘K': ['#cmdk', '.cmdk-foot'], 'Report a problem': ['#report-dialog', 'h2'], 'Save as': ['[data-act="copy-dialog"]', 'h2'] };

(async () => {
  const browser = await playwright[args.includes('--webkit') ? 'webkit' : 'chromium'].launch();
  let failed = false;
  const check = (ok, msg) => { console.log(ok ? 'ok' : 'FAIL', msg); if (!ok) failed = true; };
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => check(false, e.message));
  // Marks a press as held on from an earlier one, before the app hears it.
  await page.addInitScript(() => window.addEventListener('keydown', (e) => { if (window.holding) Object.defineProperty(e, 'repeat', { value: true }); }, { capture: true }));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  await page.evaluate(() => {
    const s = stemma.session;
    s.tools.edit([{ op: 'setWidth', glyph: 'n', args: { width: 640 } }], { why: 'a step to undo' });
    s.canvas.setSelection(s.font.glyphs.n.layers[s.state.master].paths[0].points.slice(0, 3).map((p) => p.id));
    window.addEventListener('keydown', (e) => { window.lastKey = e; }, { capture: true });
    window.presses = 0;
    document.querySelector('#cmdk-open').addEventListener('click', () => { window.presses++; });
  });
  /** What a key could change, once the canvas has drawn it. */
  const state = () => page.evaluate(async () => {
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const s = stemma.session;
    return JSON.stringify([s.font.glyphs.n, [...s.state.selection], s.state.master, !!s.state.cutMode, document.querySelector('#scene-area').dataset.tool, document.querySelector('.stage .pen-draft')?.outerHTML]);
  });
  const show = (dialog) => page.evaluate((q) => /** @type {HTMLDialogElement} */ (document.querySelector(q)).showModal(), dialog);
  const close = () => page.evaluate(() => { document.querySelector('[data-smoke]')?.remove(); /** @type {HTMLDialogElement | null} */ (document.querySelector('dialog:modal'))?.close(); });
  /** Put the focus on a button added to the dialog, on the dialog by a click on its text, or on the page. */
  const focus = async (at, [dialog, text]) => {
    if (at === 'its text') await page.locator(dialog).locator(text).first().click();
    else await page.evaluate(([where, q]) => {
      if (where === 'the page') { /** @type {HTMLElement} */ (document.activeElement).blur(); return; }
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'x' });
      b.dataset.smoke = '';
      document.querySelector(q).append(b);
      b.focus();
    }, [at, dialog]);
    return page.evaluate(() => document.activeElement?.tagName);
  };
  const wants = { 'a button': 'BUTTON', 'its text': 'DIALOG', 'the page': 'BODY' };

  for (const pass of ['select', 'pen']) {
    if (pass === 'pen') {
      await page.keyboard.press('p');
      const r = await page.locator('.stage').first().boundingBox();
      for (const [x, y] of [[-150, -90], [-60, -120], [20, -80]]) await page.mouse.click(r.x + r.width / 2 + x, r.y + r.height / 2 + y);
    }
    const what = pass === 'pen' ? 'a Pen path begun' : 'points selected', before = await state();
    if (pass === 'pen') check(await page.locator('.stage .pen-draft').count() === 1, 'the Pen has a path begun');
    for (const [name, dialog] of Object.entries(DIALOGS)) {
      const wrong = [];
      for (const at of Object.keys(wants)) for (const key of KEYS[pass]) {
        await show(dialog[0]);
        const on = await focus(at, dialog);
        if (on !== wants[at]) wrong.push(`the focus is on ${on}, not on ${at}`);
        await page.keyboard.press(key);
        const kept = await page.evaluate(() => window.lastKey.defaultPrevented);
        await close();
        if (KEPT.includes(key) && !kept) wrong.push(`${key} on ${at} is left to the browser`);
        if (await state() !== before) { wrong.push(`${key} on ${at} changed the canvas`); break; }
      }
      check(!wrong.length, `${name}, ${what}: no key reaches the canvas${wrong.length ? `, but ${wrong.join('; ')}` : ''}`);
      if (wrong.length) { await browser.close(); process.exit(1); }
    }
    // Escape held: the first press closes the sheet, the rest come to the page.
    await show(DIALOGS['the shortcuts'][0]);
    for (let i = 0; i < 3; i++) await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    await close();
    check(await state() === before, `Escape held on from the sheet goes no further (${what})`);
    // Enter held on from ⌘K, with the button that opened it focused by its click: it presses the button no more, and does nothing to the drawing.
    await page.locator('#cmdk-open').click();
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    const presses = await page.evaluate(() => { window.holding = true; return window.presses; });
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
    check(await page.evaluate(() => { window.holding = false; return window.presses; }) === presses && await state() === before, `Enter held on from ⌘K presses nothing and goes no further (${what})`);
    if (pass === 'select') {
      await page.keyboard.down('j'); await page.keyboard.down('j'); await page.keyboard.up('j');
      check(await page.evaluate(() => stemma.session.state.cutMode), 'J held turns treatment editing on once');
      await page.keyboard.press('j');
    }
    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
    await page.keyboard.press(pass === 'pen' ? 'Enter' : 'ArrowUp');
    check(await state() !== before, `with no dialog the keys work (${what})`);
    if (pass === 'select') {
      await page.keyboard.press(`${cmd}+z`);
      check(await state() === before, 'and undo takes the nudge back');
    }
  }
  const chat = page.getByLabel('Message the agent'), filter = page.locator('#glyph-filter');
  const [undo, redo] = [`${cmd}+z`, `${cmd}+Shift+z`];
  const values = () => Promise.all([chat, filter].map((f) => f.inputValue()));
  for (const [name, dialog, inside] of [['⌘K', '#cmdk', '#cmdk-input'], ['Report a problem', '#report-dialog', '[name="details"]']]) {
    await page.reload(); // no history yet
    await page.waitForFunction(() => window.stemma?.session);
    for (const [f, text] of [[filter, 'n'], [chat, 'hello']]) { await f.click(); await page.keyboard.type(text); }
    for (const time of ['first', 'second']) {
      await show(dialog);
      const field = page.locator(dialog).locator(inside), was = await field.inputValue(), wrong = [];
      await field.click();
      for (const key of [undo, undo, redo, undo]) {
        await page.keyboard.press(key);
        const now = await values(), on = await field.evaluate((el) => el === document.activeElement);
        if (now.join() !== 'hello,n' || !on || await field.inputValue() !== was) wrong.push(`${key}: ${now.join()}${on ? '' : ', the focus gone'}`);
      }
      check(!wrong.length, `undo and redo in ${name}, open the ${time} time and not typed in, change no field${wrong.length ? `, but ${wrong.join('; ')}` : ''}`);
      await close();
    }
    await chat.click();
    await page.keyboard.press(redo);
    check(await chat.inputValue() === 'hello', `then a redo in the chat box writes nothing twice (${name})`);
    await page.keyboard.press(undo);
    check((await chat.inputValue()).length < 5, `undo works there (${name})`);
    for (let i = 0; i < 6; i++) await page.keyboard.press(redo);
    check(await chat.inputValue() === 'hello', `and redo brings the message back (${name}): "${await chat.inputValue()}"`);
    await show(dialog);
    const field = page.locator(dialog).locator(inside);
    await field.click();
    await page.keyboard.type('ab');
    await page.keyboard.press(undo);
    check(!(await field.inputValue()).endsWith('ab'), `a field typed in keeps its undo (${name})`);
    await close();
    await chat.click();
    await page.keyboard.type('!');
    await show(dialog);
    await field.click();
    await page.keyboard.press(undo);
    check(await chat.inputValue() === 'hello!', `opened again, it counts as not typed in (${name}): "${await chat.inputValue()}"`);
    await close();
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
