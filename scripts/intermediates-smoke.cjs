#!/usr/bin/env node
// Intermediate layers on the canvas smoke test (GitHub issue #251, docs/design/masters-and-axes.md).
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/intermediates-smoke.cjs [url] [--shots DIR]
// In the light and the dark theme it gives n an intermediate layer at wght 500
// (setup, through the session), then checks: the Layers pane nests {500} under
// Light and a click puts it in view, pressing Light on the master bar with the
// layer named; a real mouse drag of a node there moves the node in that layer
// only, as one undo step, and Undo takes it back; the Info pane's address names
// Light~i1; opening a glyph with no {500} layer falls back to Light with one
// status line; the Masters pane's glyph button opens n at {500} again; a pending
// proposal that deletes the layer in view leaves the canvas drawing; there are
// no page errors; and all visible text keeps 4.5:1 contrast.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');
const { contrastReport } = require('./smoke-contrast.cjs');

const args = process.argv.slice(2);
const shotsAt = args.indexOf('--shots');
const shots = shotsAt >= 0 ? args.splice(shotsAt, 2)[1] : null;
const url = args[0] ?? 'http://localhost:5173/';
let failed = 0;
const fail = (msg) => { failed++; console.error(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok ${msg}`);

async function run(browser, scheme) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, deviceScaleFactor: shots ? 2 : 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  // Setup: n gets its own drawing at wght 500 in Light, through the same op the Masters pane uses.
  const im = await page.evaluate(() => {
    const s = stemma.session;
    s.canvas.setGlyph('n');
    const light = s.font.masters[0];
    const [tag] = Object.keys(light.location); // the sample font: wght 300 and 700
    const lo = light.location[tag], hi = s.font.masters[s.font.masters.length - 1].location[tag];
    s.tools.edit([{ op: 'addIntermediate', args: { glyph: 'n', master: light.id, location: { [tag]: Math.round((lo + hi) / 2) } } }], { why: 'Brace layer for n (smoke setup)' });
    const x = s.font.designspace.intermediates.at(-1);
    return { target: `${light.id}~${x.id}`, name: x.name, light: light.id, lightName: light.name };
  });

  await openPane(page, 'layers');
  const L = '[data-subpane="layers"]';
  const btn = `${L} [data-master="${im.target}"]`;
  await page.waitForSelector(btn, { timeout: 2000 }).catch(() => fail(`${scheme}: the Layers pane does not list ${im.name} under ${im.lightName}`));
  const marked = await page.evaluate(([b, light]) => ({ im: document.querySelector(b)?.getAttribute('data-intermediate'), master: document.querySelector(`[data-subpane="layers"] [data-master="${light}"]`)?.hasAttribute('data-intermediate') }), [btn, im.light]);
  if (marked.im !== '' || marked.master !== false) fail(`${scheme}: the Layers pane should mark ${im.name}'s row, and only it, as an intermediate layer: ${JSON.stringify(marked)}`);
  else ok(`${scheme}: the Layers pane marks ${im.name}'s row, nested under ${im.lightName}, as an intermediate layer`);
  await page.click(btn);
  await page.waitForTimeout(100);
  const inView = await page.evaluate(() => stemma.session.state.master);
  const bar = await page.evaluate((light) => { const b = document.querySelector(`#master-axis [data-master="${light}"]`); return { pressed: b?.getAttribute('aria-pressed'), text: b?.textContent }; }, im.light);
  if (inView !== im.target || bar.pressed !== 'true' || !bar.text.includes(im.name)) fail(`${scheme}: a click on ${im.name} should put it in view (${inView}) with ${im.lightName} pressed and named (${JSON.stringify(bar)})`);
  else ok(`${scheme}: the Layers pane puts ${im.name} in view; the master bar shows "${bar.text}"`);

  // A real drag of the first node on the canvas.
  await page.evaluate(() => stemma.halves.main.view && window.stemma.requestRender());
  await page.waitForTimeout(150);
  const node = await page.evaluate(() => { const n = stemma.session.layer.paths[0].points.find((q) => q.kind === 'node'); return { id: n.id, x: n.x, y: n.y }; });
  const at = await page.evaluate(([x, y]) => { const r = document.getElementById('stage').getBoundingClientRect(); const q = stemma.view.toScreen(x, y); return { x: q.x + r.left, y: q.y + r.top }; }, [node.x, node.y]);
  const before = await page.evaluate((t) => ({ undo: stemma.session.state.undoStack.length, light: JSON.stringify(stemma.session.font.glyphs.n.layers[t.split('~')[0]]) }), im.target);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 30, at.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const after = await page.evaluate(([t, id]) => {
    const s = stemma.session, g = s.font.glyphs.n, iid = t.split('~')[1];
    const p = g.intermediates[iid].paths.flatMap((x) => x.points).find((q) => q.id === id);
    return { x: p.x, undo: s.state.undoStack.length, light: JSON.stringify(g.layers[t.split('~')[0]]) };
  }, [im.target, node.id]);
  if (!(after.x > node.x) || after.undo !== before.undo + 1 || after.light !== before.light) fail(`${scheme}: the drag should move ${node.id} in ${im.name} only, as one step: ${JSON.stringify({ from: node.x, to: after.x, steps: after.undo - before.undo, lightSame: after.light === before.light })}`);
  else ok(`${scheme}: a drag moved ${node.id} from ${node.x} to ${after.x} in ${im.name} only, as one undo step`);
  if (shots) await page.screenshot({ path: `${shots}/${scheme}-intermediate-in-view.png` });

  // The Info pane names the layer in the point's address.
  await page.evaluate((id) => stemma.session.canvas.setSelection([id]), node.id);
  await page.waitForTimeout(100);
  const info = await page.textContent('#info').catch(() => '');
  if (!info.includes(`n/${im.lightName}~`)) fail(`${scheme}: the Info pane should give the address n/${im.lightName}~…, saw "${info.slice(0, 120)}"`); else ok(`${scheme}: the Info pane names the intermediate layer`);
  await page.evaluate(() => stemma.session.canvas.setSelection([]));

  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(150);
  const undone = await page.evaluate(([t, id]) => stemma.session.font.glyphs.n.intermediates[t.split('~')[1]].paths.flatMap((x) => x.points).find((q) => q.id === id).x, [im.target, node.id]);
  if (undone !== node.x) fail(`${scheme}: Undo should put ${node.id} back at ${node.x}, saw ${undone}`); else ok(`${scheme}: Undo takes the drag back`);

  // Another glyph with no layer there: the view falls back to the master, with one status line.
  const other = await page.evaluate(() => Object.keys(stemma.session.font.glyphs).find((n) => n !== 'n' && !stemma.session.font.glyphs[n].intermediates));
  await page.evaluate((g) => stemma.session.canvas.setGlyph(g), other);
  await page.waitForTimeout(150);
  const fell = await page.evaluate(() => ({ master: stemma.session.state.master, status: document.getElementById('status').textContent }));
  if (fell.master !== im.light || !fell.status.includes(`${other} has no ${im.name} layer; showing ${im.lightName}.`)) fail(`${scheme}: opening ${other} should fall back to ${im.lightName} with a note: ${JSON.stringify(fell)}`);
  else ok(`${scheme}: opening ${other} falls back to ${im.lightName} and says so`);
  if (shots) await page.screenshot({ path: `${shots}/${scheme}-fallback.png` });

  // The Masters pane's glyph button opens n at the intermediate layer again.
  await openPane(page, 'masters');
  const open = `[data-subpane="masters"] [data-intermediate-row] [data-open-glyph="n"]`;
  await page.waitForSelector(open, { timeout: 2000 }).catch(() => fail(`${scheme}: the Masters pane lists no n under ${im.name}`));
  await page.click(open);
  await page.waitForTimeout(150);
  const back = await page.evaluate(() => ({ glyph: stemma.session.state.glyph, master: stemma.session.state.master }));
  if (back.glyph !== 'n' || back.master !== im.target) fail(`${scheme}: the Masters pane's n should open n at ${im.name}: ${JSON.stringify(back)}`); else ok(`${scheme}: the Masters pane opens n at ${im.name}`);

  // A pending proposal that takes out the layer in view: the canvas keeps drawing (no ghost for it).
  const drawnBefore = await page.evaluate(() => stemma.frames.length);
  const prop = await page.evaluate((t) => stemma.session.tools.edit([{ op: 'deleteIntermediate', args: { id: t.split('~')[1], glyph: 'n' } }], { why: 'Drop {500} from n (smoke)', propose: true }), im.target);
  await page.evaluate(() => stemma.requestRender());
  await page.waitForTimeout(200);
  const drawnAfter = await page.evaluate(() => stemma.frames.length);
  if (!prop?.proposal || drawnAfter <= drawnBefore) fail(`${scheme}: with a proposal deleting the layer in view, the canvas should keep drawing (${JSON.stringify({ proposal: prop?.proposal, frames: [drawnBefore, drawnAfter] })})`);
  else ok(`${scheme}: a pending proposal deleting the layer in view leaves the canvas drawing`);
  await page.evaluate((id) => stemma.session.tools.commit(id, { reject: true }), prop.proposal);

  await openPane(page, 'layers');
  await page.waitForTimeout(100);
  const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5);
  if (low.length) fail(`${scheme}: text under 4.5:1: ${low.map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`).join('; ')}`); else ok(`${scheme}: contrast`);
  if (shots) await page.locator(L).screenshot({ path: `${shots}/${scheme}-layers-pane.png` });
  if (errors.length) fail(`${scheme}: page errors: ${errors.join(' | ')}`); else ok(`${scheme}: no page errors`);
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const scheme of ['light', 'dark']) await run(browser, scheme);
  } finally { await browser.close(); }
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log('intermediates smoke passed');
})();
