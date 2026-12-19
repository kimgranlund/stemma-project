#!/usr/bin/env node
// Masters scene inspector smoke test (GitHub issue #65, docs/design/masters-and-axes.md).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/inspector-smoke.cjs [url]
// Builds the issue's G3 fixture through edits (a 100 x 500 stem whose Bold copy
// starts two corners later), turns the inspector on from the Masters pane, and
// checks: the stage draws a first-node ring and an arrow per source, four
// displaced-landmark rings and a collapsed midpoint after the masters; at two
// zoom levels a click on Bold's lower-left node selects that node and the pane
// names it and the point it pairs with, by address and coordinates; a click on
// a guide (which takes no pointer), the two switches and a new comparison
// source change no point; turning it on from Masters refits to the midpoint;
// Stop clears it; the
// pane's repair is one proposal, and once accepted the midpoint is 50,000 units²
// with nothing collapsing; Undo takes the repair back on its own; text keeps 4.5:1
// contrast; no page errors.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');
const { contrastReport } = require('./smoke-contrast.cjs');

const url = process.argv[2] ?? 'http://localhost:5173/';
let failed = 0;
const fail = (msg) => { failed++; console.error(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok ${msg}`);
const check = (cond, msg, detail = '') => (cond ? ok(msg) : fail(`${msg}${detail ? ` (${detail})` : ''}`));

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  const run = (line) => page.evaluate((l) => window.stemma.run(l), line);

  // The fixture, through the same edits a designer or the agent makes.
  await run('edit createGlyph name=stem -- Stem');
  await page.evaluate(() => { window.stemma.session.canvas.setGlyph('stem'); window.stemma.session.canvas.setMaster('m-bold'); });
  await run('edit addRectangle x=50 y=0 width=100 height=500 -- The stem');
  const p = await run('edit setStartNode id=n4 --this-master -- Start two corners later');
  if (p.proposal) await run(`accept ${p.proposal}`);
  const ids = await page.evaluate(() => window.stemma.session.font.glyphs.stem.layers['m-bold'].paths[0].points.map((q) => `${q.id}@${q.x},${q.y}`).join(' '));
  check(ids === 'n4@150,500 n5@50,500 n2@50,0 n3@150,0', 'Bold starts two corners later', ids);

  // Start from the Masters scene itself, already fitted without the midpoint, so turning the inspector on must refit.
  await page.click('[data-scene="masters"]');
  await page.waitForTimeout(200);
  await openPane(page, 'masters');
  const P = '[data-subpane="masters"]';
  await page.click(`${P} [data-inspect-start]`);
  await page.waitForTimeout(300);
  const inStage = await page.evaluate(() => {
    const st = document.getElementById('stage').getBoundingClientRect();
    const labels = [...document.querySelectorAll('#stage .scene-label')].filter((t) => /^Midpoint/.test(t.textContent));
    return labels.length === 1 && labels.every((t) => { const r = t.getBoundingClientRect(); return r.left >= st.left && r.right <= st.right && r.top >= st.top && r.bottom <= st.bottom; });
  });
  check(inStage, 'turning the inspector on in Masters refits, so the midpoint and its label are in view');
  check(await page.evaluate(() => window.stemma.session.state.scene) === 'masters', 'Inspect opens the Masters scene');
  const count = (sel) => page.locator(`#stage ${sel}`).count();
  check(await count('.insp-first') === 2 && await count('.insp-arrow') === 2, 'a first-node ring and an arrow per source');
  check(await count('.insp-displaced') === 4, 'four displaced-landmark rings on Bold');
  check(await count('.context.midpoint.collapsed') === 1, 'the actual midpoint draws, collapsed');
  check(/collapses/.test(await page.textContent(`${P} [data-inspect-midpoint]`)), 'the pane says the midpoint collapses');
  const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5);
  check(!low.length, 'all visible text at 4.5:1 or more with the inspector on', low.map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`).join('; '));

  const fontNow = () => page.evaluate(() => { window.__font ??= window.stemma.session.font; return window.__font === window.stemma.session.font; });
  await fontNow();
  const screen = (x, y) => page.evaluate(([x, y]) => {
    const r = document.getElementById('stage').getBoundingClientRect();
    const q = window.stemma.view.toScreen(x, y);
    return { x: q.x + r.left, y: q.y + r.top, zoom: window.stemma.view.zoom };
  }, [x, y]);

  // Two zoom levels: the fit, then three times closer around the middle of Bold's stem, so both its ends stay on the stage.
  for (const step of ['fit', 'zoomed']) {
    if (step === 'zoomed') {
      await page.evaluate(() => {
        const v = window.stemma.view, q = v.toScreen(100, 250);
        v.zoomAt(3, q.x, q.y); window.stemma.requestRender();
      });
      await page.waitForTimeout(100);
    }
    await page.evaluate(() => window.stemma.session.canvas.setSelection([]));
    const at = await screen(50, 0);
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(150);
    const sel = await page.evaluate(() => [...window.stemma.session.state.selection]);
    const node = await page.textContent(`${P} [data-inspect-node]`);
    check(sel.length === 1 && sel[0] === 'n2', `zoom ${at.zoom.toFixed(2)} (${step}): a click on Bold's lower left selects n2`, sel.join(','));
    check(node.includes('stem/Bold/p1/n2 (50, 0)') && node.includes('pairs with stem/Light/p1/n4 (150, 500)') && node.includes('fits stem/Light/p1/n2 (50, 0)'),
      `zoom ${at.zoom.toFixed(2)} (${step}): the pane names the pair and where the shape fits`, node);
    // The path-order number beside Bold's first node is a guide off the outline. Font space takes no pointer
    // (src/canvas/render.js), so the stage beneath takes it, and a drag from it moves no point and switches no master.
    const num = await page.evaluate(() => {
      const t = [...document.querySelectorAll('#stage .insp-order')].map((e) => e.getBoundingClientRect()).find((r) => r.width);
      const st = document.getElementById('stage').getBoundingClientRect();
      const bold = window.stemma.view.toScreen(150, 500);
      // The number drawn nearest Bold's first node.
      const all = [...document.querySelectorAll('#stage .insp-order')].map((e) => e.getBoundingClientRect());
      const r = all.sort((a, b) => Math.hypot(a.x + a.width / 2 - bold.x - st.left, a.y + a.height / 2 - bold.y - st.top) - Math.hypot(b.x + b.width / 2 - bold.x - st.left, b.y + b.height / 2 - bold.y - st.top))[0] ?? t;
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, onStage: y > st.top && y < st.bottom && x > st.left && x < st.right, guide: !!hit?.closest('.insp-guides'), stage: !!hit?.closest('#stage') };
    });
    check(num.onStage && num.stage && !num.guide, `zoom ${at.zoom.toFixed(2)} (${step}): the guide takes no pointer; the stage beneath does`, JSON.stringify(num));
    await page.evaluate(() => window.stemma.session.canvas.setSelection([]));
    await page.mouse.move(num.x, num.y); await page.mouse.down(); await page.mouse.move(num.x + 4, num.y + 3); await page.mouse.up();
    await page.waitForTimeout(100);
    const after = await page.evaluate(() => ({ master: window.stemma.session.state.master }));
    check(await fontNow() && after.master === 'm-bold', `zoom ${at.zoom.toFixed(2)} (${step}): a drag from a guide moves no point and stays in Bold`, JSON.stringify(after));
  }

  await page.uncheck(`${P} [data-inspect-segments]`);
  await page.waitForTimeout(100);
  const segs = await count('.insp-seg');
  await page.uncheck(`${P} [data-inspect-landmarks]`);
  await page.waitForTimeout(100);
  check(segs === 0 && await count('.insp-displaced') === 0 && await count('.insp-first') === 2, 'segment types and landmarks switch off on their own');
  await page.check(`${P} [data-inspect-segments]`);
  await page.waitForTimeout(100);
  check(await count('.insp-seg') === 8 && await count('.insp-displaced') === 0, 'segment types come back without the landmarks');
  await page.selectOption(`${P} [data-inspect-compare]`, 'm-bold');
  await page.waitForTimeout(100);
  check(await page.evaluate(() => window.stemma.session.state.inspect.compare) === 'm-bold' && await fontNow(), 'picking Bold from the list sets it, and the switches and the pick change no point');
  await run('scene inspect compare auto');
  await page.waitForTimeout(100);
  check(await page.inputValue(`${P} [data-inspect-compare]`) === '', 'the list follows a source set from the CLI');

  await page.click(`${P} [data-inspect-repair]`);
  await page.waitForTimeout(150);
  const proposals = await page.evaluate(() => [...window.stemma.session.state.proposals.keys()]);
  check(proposals.length === 1 && await fontNow(), 'the repair waits as one proposal', proposals.join(','));
  await run(`accept ${proposals[0]}`);
  await page.waitForTimeout(200);
  const mid = await page.textContent(`${P} [data-inspect-midpoint]`);
  check(/50000 units² at the midpoint/.test(mid) && await count('.context.midpoint.collapsed') === 0, 'after the repair the midpoint is 50,000 units²', mid);
  const light = await page.evaluate(() => JSON.stringify(window.stemma.session.font.glyphs.stem.layers['m-light']));
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(150);
  const back = await page.evaluate(() => window.stemma.session.font.glyphs.stem.layers['m-bold'].paths[0].points.map((q) => q.id).join(' '));
  check(back === 'n4 n5 n2 n3' && light === await page.evaluate(() => JSON.stringify(window.stemma.session.font.glyphs.stem.layers['m-light'])), 'Undo takes the repair back alone; Light never changed', back);

  await page.click(`${P} [data-inspect-stop]`);
  await page.waitForTimeout(150);
  check(await count('.insp-guides') === 0 && await count('.context.midpoint') === 0 && await page.locator(`${P} [data-inspect-start]`).count() === 1, 'Stop inspecting clears the guides and the midpoint');
  check(!errors.length, 'no page errors', errors.join(' | '));
  await browser.close();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('inspector smoke passed');
})().catch((err) => { console.error(err); process.exit(1); });
