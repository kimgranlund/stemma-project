#!/usr/bin/env node
// Scenes smoke test (docs/design/screen-layout.md). Needs Playwright with
// Chromium (not a dependency of this repo). Start the server first: npm start
//   node scripts/scenes-smoke.cjs [url] [--shots DIR]
// Checks, in the light and the dark theme: the six scene buttons; Letter, Line
// and Masters draw on the stage and Proof, Grid and Table cover it; typing a
// line sets the text line, and a click on a glyph of the line edits it with
// the view held still; a click on another master in Masters edits that master,
// and a selected point shows a linked mark in the other master; the proof
// draws what is typed and names what the font lacks; a double-click in Grid
// and Enter in Table open the glyph in Letter; each canvas scene keeps its own
// zoom; Split puts a proof, grid or table beside the canvas, a click focuses a
// half and the buttons change that half; the scene and split are kept across a reload; every visible piece of text in each
// scene has 4.5:1 contrast; no page errors.

const { chromium } = require('playwright');
const path = require('node:path');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const ok = (msg) => console.log('ok', msg);
const { contrastReport } = require('./smoke-contrast.cjs');

async function run(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.evaluate(() => localStorage.removeItem('stemma.scenes.v1'));
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  const st = () => page.evaluate(() => ({ scene: stemma.session.state.scene, glyph: stemma.session.state.glyph, master: stemma.session.state.master, zoom: stemma.view.zoom, tx: stemma.view.tx, ty: stemma.view.ty }));
  const scene = async (id) => { await page.click(`[data-scene="${id}"]`); await page.waitForTimeout(120); };
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${scheme}-${name}.png`) }); };
  const low = [];
  const contrast = async () => { for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) low.push(`${r.sel} "${r.text}" ${r.ratio}:1`); };

  // The buttons.
  const labels = await page.$$eval('#scenes [data-scene]', (bs) => bs.map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`));
  if (labels.join() !== 'Letter:true,Line:false,Masters:false,Proof:false,Grid:false,Table:false') fail(`${scheme}: scene buttons ${labels}`);
  else ok(`${scheme}: six scene buttons, Letter pressed`);
  await contrast();

  // Each scene shows the right surface.
  for (const id of ['letter', 'line', 'masters', 'proof', 'grid', 'table']) {
    await scene(id);
    const v = await page.evaluate(() => ({ stage: getComputedStyle(document.getElementById('stage')).display !== 'none', view: !document.getElementById('scene-view').hidden, line: !document.getElementById('line-bar').hidden }));
    const canvas = ['letter', 'line', 'masters'].includes(id);
    if (v.stage !== canvas || v.view === canvas || v.line !== (id === 'line')) fail(`${scheme}: ${id} shows stage ${v.stage}, view ${v.view}, line bar ${v.line}`);
    await contrast();
    await shot(`scene-${id}`);
  }
  ok(`${scheme}: Letter, Line and Masters draw on the stage; Proof, Grid and Table cover it`);

  // Line: type a line, then click the o. The o stays where it was on screen.
  await scene('line');
  await page.fill('#line-text', 'nov');
  await page.waitForTimeout(150);
  const inView = await page.evaluate(() => stemma.session.glyphsInView().join(''));
  if (inView !== 'nov') fail(`${scheme}: the line should be nov, is ${inView}`);
  const oBox = await page.evaluate(() => { const p = [...document.querySelectorAll('#context path')][0].getBoundingClientRect(); return { x: p.x + p.width / 2, y: p.y + p.height / 2, left: p.x }; });
  await page.mouse.click(oBox.x, oBox.y);
  await page.waitForTimeout(150);
  const afterLine = await st();
  const oNow = await page.evaluate(() => Math.min(...[...document.querySelectorAll('#outline > path')].map((p) => p.getBoundingClientRect().x)));
  if (afterLine.glyph !== 'o') fail(`${scheme}: clicking the o in the line should edit it, edits ${afterLine.glyph}`);
  else if (Math.abs(oNow - oBox.left) > 2) fail(`${scheme}: the o moved ${Math.round(oNow - oBox.left)} px when it became the glyph being edited`);
  else ok(`${scheme}: typing sets the line; clicking the o edits it, and it stays put`);

  // Masters: select a node, see its twin marked; click the other master to edit it.
  await page.evaluate(() => stemma.session.canvas.setGlyph('n'));
  await scene('masters');
  await page.evaluate(() => stemma.session.canvas.setSelection(['n2']));
  await page.waitForTimeout(120);
  const marks = await page.$$eval('#context .linked-mark', (m) => m.length);
  const names = await page.$$eval('#context .scene-label', (t) => t.map((x) => x.textContent));
  if (marks !== 1 || names.length !== 2) fail(`${scheme}: Masters shows ${marks} linked marks and labels ${names}`);
  const other = await page.evaluate(() => { const p = document.querySelector('#context path').getBoundingClientRect(); return { x: p.x + p.width / 2, y: p.y + p.height / 2 }; });
  const before = await st();
  await page.mouse.click(other.x, other.y);
  await page.waitForTimeout(150);
  const afterM = await st();
  if (afterM.master === before.master) fail(`${scheme}: clicking the other master should edit it`);
  else ok(`${scheme}: Masters labels both masters, links the selected point, and a click edits the other master`);
  await page.evaluate((m) => stemma.session.canvas.setMaster(m), before.master);

  // Proof: what is typed is drawn in every master; a missing character is named.
  await scene('proof');
  await page.fill('#scene-view [data-proof-text]', 'nov x');
  await page.waitForTimeout(150);
  const proof = await page.evaluate(() => ({ glyphs: document.querySelectorAll('#scene-view .proof-glyph').length, missing: document.querySelectorAll('#scene-view .proof-missing').length, note: document.querySelector('#scene-view .proof-bar span').textContent, focused: document.activeElement?.matches('[data-proof-text]') }));
  const masters = await page.evaluate(() => stemma.session.font.masters.length);
  if (proof.glyphs !== 3 * 3 * masters || proof.missing !== 3 * masters || !/not in this font: x/.test(proof.note) || !proof.focused) fail(`${scheme}: proof ${JSON.stringify(proof)}`);
  else ok(`${scheme}: the proof draws what is typed at three sizes in ${masters} masters, names x as missing, and keeps the focus`);
  await contrast();
  // A gap between two letters (#72): Enter on it picks it, keeps the focus there and marks it; the
  // Kerning button redraws without kerning; the same gap in another master moves the pick there.
  await page.locator('#scene-view .proof-gap[tabindex]').first().focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  const gap = await page.evaluate(() => ({ index: stemma.session.state.proofGap?.index, pressed: document.activeElement?.getAttribute('aria-pressed'), carets: document.querySelectorAll('#scene-view .proof-gap-caret').length, readout: document.querySelector('#scene-view [data-proof-readout]')?.textContent ?? '' }));
  await page.click('#scene-view [data-proof-kerning]');
  await page.waitForTimeout(100);
  const off = await page.evaluate(() => ({ kerning: stemma.session.state.proofKerning, pressed: document.querySelector('#scene-view [data-proof-kerning]').getAttribute('aria-pressed'), focused: document.activeElement?.matches('[data-proof-kerning]') }));
  await page.click('#scene-view [data-proof-kerning]');
  if (gap.index !== 0 || gap.pressed !== 'true' || gap.carets !== 3 * masters || !/n \| o in /.test(gap.readout) || off.kerning !== false || off.pressed !== 'false' || !off.focused) fail(`${scheme}: proof gap ${JSON.stringify({ gap, off })}`);
  else ok(`${scheme}: a gap picked with Enter keeps the focus, is marked in every master and explained; the Kerning button draws without kerning`);
  await page.evaluate(() => stemma.session.canvas.setProofGap(null));

  // Grid: double-click v opens it in Letter. Table: Enter on o opens it.
  await scene('grid');
  await page.dblclick('#scene-view .grid-cell[data-glyph="v"]');
  await page.waitForTimeout(120);
  let s = await st();
  if (s.scene !== 'letter' || s.glyph !== 'v') fail(`${scheme}: double-clicking v in Grid gave ${s.scene} ${s.glyph}`);
  await scene('table');
  await page.focus('#scene-view tr[data-glyph="o"]');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(120);
  s = await st();
  if (s.scene !== 'letter' || s.glyph !== 'o') fail(`${scheme}: Enter on o in Table gave ${s.scene} ${s.glyph}`);
  else ok(`${scheme}: a double-click in Grid and Enter in Table open the glyph in Letter`);

  // Each canvas scene keeps its zoom while the glyph stays.
  await page.evaluate(() => { stemma.view.zoomAt(2, 300, 300); });
  const zoomed = (await st()).zoom;
  await scene('grid');
  await scene('letter');
  if (Math.abs((await st()).zoom - zoomed) > 1e-9) fail(`${scheme}: Letter lost its zoom after a trip to Grid`);
  else ok(`${scheme}: Letter keeps its zoom across a scene switch`);

  // Split: a proof beside the canvas at 55% and 45%; the buttons change the focused half.
  await scene('letter');
  await page.click('#split-toggle');
  await page.waitForTimeout(200);
  const halves = await page.evaluate(() => ({ a: document.getElementById('canvas-wrap').getBoundingClientRect().width, b: document.getElementById('split-half').getBoundingClientRect().width, split: stemma.session.state.split, focus: stemma.session.state.focus, glyphs: document.querySelectorAll('#split-view .proof-glyph').length }));
  const share = halves.a / (halves.a + halves.b);
  if (halves.split !== 'proof' || halves.focus !== 'main' || Math.abs(share - 0.55) > 0.02 || !halves.glyphs) fail(`${scheme}: split ${JSON.stringify(halves)}`);
  else ok(`${scheme}: Split puts a proof beside the canvas, ${Math.round(halves.a)} and ${Math.round(halves.b)} px wide`);
  await contrast();
  await shot('split-proof');
  await page.click('#split-half', { position: { x: 30, y: 300 } });
  await page.click('[data-scene="grid"]');
  await page.waitForTimeout(150);
  const f = await page.evaluate(() => ({ scene: stemma.session.state.scene, split: stemma.session.state.split, focus: stemma.session.state.focus, letterOff: document.querySelector('[data-scene="letter"]').disabled, edge: getComputedStyle(document.getElementById('split-half'), '::after').boxShadow }));
  if (f.scene !== 'letter' || f.split !== 'grid' || f.focus !== 'split' || !f.letterOff || !/inset/.test(f.edge)) fail(`${scheme}: focused split ${JSON.stringify(f)}`);
  else ok(`${scheme}: clicking the split half focuses it (accent edge), Grid then changes that half, and the editing scenes are off there`);
  await contrast();
  await shot('split-grid');
  await page.dblclick('#split-view .grid-cell[data-glyph="v"]');
  await page.waitForTimeout(150);
  s = await st();
  const focus = await page.evaluate(() => stemma.session.state.focus);
  if (s.glyph !== 'v' || s.scene !== 'letter' || focus !== 'main') fail(`${scheme}: double-click in the split grid gave ${s.scene} ${s.glyph}, focus ${focus}`);
  else ok(`${scheme}: a double-click in the split grid opens the glyph in the main half`);
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  const kept = await page.evaluate(() => stemma.session.state.split);
  if (kept !== 'grid') fail(`${scheme}: the split was not kept across a reload (${kept})`);
  await page.click('#split-toggle');
  await page.waitForTimeout(150);
  const closed = await page.evaluate(() => ({ hidden: document.getElementById('split-half').hidden, split: stemma.session.state.split }));
  if (!closed.hidden || closed.split) fail(`${scheme}: Split did not close`); else ok(`${scheme}: the split is kept across a reload and closes again`);

  // The scene survives a reload.
  await scene('table');
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  s = await st();
  if (s.scene !== 'table') fail(`${scheme}: after a reload the scene is ${s.scene}`); else ok(`${scheme}: the scene is kept across a reload`);
  await scene('letter');

  const lowUnique = [...new Set(low)];
  if (lowUnique.length) fail(`${scheme}: text under 4.5:1:\n  ${lowUnique.join('\n  ')}`); else ok(`${scheme}: all visible text at 4.5:1 or more in every scene`);
  if (errors.length) fail(`${scheme}: page errors: ${errors.join(' | ')}`); else ok(`${scheme}: no page errors`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); } finally { await browser.close(); }
})();
