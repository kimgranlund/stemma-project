#!/usr/bin/env node
// Keys while a dialog covers the canvas (issue #1128; docs/design/bezier-editor-spec.md, "Keyboard shortcuts"): no key
// changes the font, the selection, the tool or a path the Pen is drawing. No unit test has a real modal dialog.
// Needs a server in replay mode: npm start -- --replay gateway/replay
//   node scripts/dialog-keys-smoke.cjs [url] [--webkit]
// For each dialog, with a control in it focused and with the focus fallen to the page (as in WebKit after an undo in a
// text field): every kind of canvas key, first with points selected, then with a Pen path begun. Then the dialog closes,
// and the same keys work.

const playwright = require('playwright');

const args = process.argv.slice(2);
const url = args.find((a) => /^https?:/.test(a)) ?? 'http://localhost:5173/';
const KEYS = ['Delete', 'Backspace', 'ArrowLeft', 'Shift+ArrowUp', 'j', 'h', 'Meta+z', 'Control+z', 'Meta+a', 'Control+a', 'Meta+2', 'Control+2', 'Enter', 'Escape'];
const DIALOGS = { 'the shortcuts': '[data-open-shortcuts]', '⌘K': '#cmdk-open', 'Report a problem': null };

(async () => {
  const browser = await playwright[args.includes('--webkit') ? 'webkit' : 'chromium'].launch();
  let failed = false;
  const check = (ok, msg) => { console.log(ok ? 'ok' : 'FAIL', msg); if (!ok) failed = true; };
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => check(false, e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  /** What a key could change, once the canvas has drawn it. */
  const state = () => page.evaluate(async () => {
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const s = stemma.session;
    return JSON.stringify([s.font.glyphs.n, [...s.state.selection], s.state.master, s.state.cutMode, document.querySelector('#scene-area').dataset.tool, document.querySelector('.stage .pen-draft')?.outerHTML]);
  });
  /** Open a dialog as a person does; the report's button is in a menu, so that one is opened by its own method. */
  const show = async (opener) => {
    await page.evaluate((q) => { if (q) /** @type {HTMLElement} */ (document.querySelector(q)).click(); else /** @type {HTMLDialogElement} */ (document.querySelector('#report-dialog')).showModal(); }, opener);
    await page.waitForSelector('dialog:modal');
  };
  const close = () => page.evaluate(() => { /** @type {HTMLDialogElement | null} */ (document.querySelector('dialog:modal'))?.close(); });
  const point = (dx, dy) => page.evaluate(([x, y]) => { const r = document.querySelector('.stage').getBoundingClientRect(); return [r.left + r.width / 2 + x, r.top + r.height / 2 + y]; }, [dx, dy]);
  await page.evaluate(() => { const s = stemma.session; s.canvas.setGlyph?.('n'); s.tools.edit([{ op: 'setWidth', glyph: 'n', args: { width: 640 } }], { why: 'a step to undo' }); s.canvas.setSelection(s.font.glyphs.n.layers[s.state.master].paths[0].points.slice(0, 3).map((p) => p.id)); });

  for (const pen of [false, true]) {
    if (pen) {
      await page.keyboard.press('p');
      for (const [x, y] of [[-150, -90], [-60, -120], [20, -80]]) { const [px, py] = await point(x, y); await page.mouse.click(px, py); }
    }
    const what = pen ? 'a Pen path begun' : 'points selected', before = await state();
    if (pen) check(await page.locator('.stage .pen-draft').count() === 1, 'the Pen has a path begun');
    for (const [name, opener] of Object.entries(DIALOGS)) {
      for (const at of ['the page', 'a button']) {
        for (const key of KEYS) {
          await show(opener);
          await page.evaluate((onPage) => {
            const d = document.querySelector('dialog:modal');
            const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'x' });
            if (onPage) /** @type {HTMLElement} */ (document.activeElement).blur(); else { d.append(b); b.focus(); setTimeout(() => b.remove(), 0); }
          }, at === 'the page');
          await page.keyboard.press(key);
          await close();
          const after = await state();
          if (after !== before) { check(false, `${name}, focus on ${at}, ${what}: ${key} changed the canvas`); await browser.close(); process.exit(1); }
        }
      }
      check(true, `${name}, ${what}: no key reaches the canvas`);
    }
    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).blur());
    await page.keyboard.press(pen ? 'Enter' : 'ArrowLeft');
    check(await state() !== before, `with the dialog closed the keys work again (${what})`);
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
