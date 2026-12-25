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
// and Enter in Table open the glyph in Letter; Grid's Copy names, refused and
// allowed (the fallback text, its focus and clearing, the message); Copy and Paste of an outline say so over the
// canvas in Proof, Grid and Table, and on the status line alone beside a letter canvas; each canvas scene keeps its own
// zoom; Split puts a proof, grid or table beside the canvas, a click focuses a
// half and the buttons change that half; the split half as a second editing
// canvas (Masters beside Letter): both stages draw the glyph, the bar moves to
// the half you work in, a drag there moves the point in both and is one undo
// step, a key acts once, a key that edits the outline does nothing where no
// letter canvas shows (a plain one is the page's; Backspace and one with Cmd, Ctrl
// or Alt are kept from the browser, so an unsaved edit stays), a drag whose canvas
// goes or moves ends where it was, whatever comes back, each half zooms on its own, and a two-stage drag frame
// fits the 4 ms budget; the scene and split are kept across a reload; every visible piece of text in each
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
  const proof = await page.evaluate(() => ({ glyphs: document.querySelectorAll('#scene-view .proof-glyph').length, missing: document.querySelectorAll('#scene-view .proof-missing').length, note: document.querySelector('#scene-view .proof-bar > span').textContent, focused: document.activeElement?.matches('[data-proof-text]') }));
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

  // Grid's Copy names: refused by the browser, the text shows selected and focused, and goes when the format changes;
  // allowed, the message says what was copied and the focus is back on Copy.
  await scene('grid');
  const bar = '#scene-view [data-grid-copy]';
  const glyphCount = await page.evaluate(() => Object.keys(stemma.session.font.glyphs).length);
  const label = await page.textContent(`${bar} [data-grid-copy-go]`);
  await page.selectOption(`${bar} select`, 'python');
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('refused')); });
  await page.click(`${bar} [data-grid-copy-go]`);
  await page.waitForTimeout(100);
  const fallback = await page.evaluate(() => {
    const box = document.querySelector('#scene-view [data-grid-copied]');
    return { text: box?.value, focused: document.activeElement === box, selected: box ? box.selectionEnd - box.selectionStart : 0 };
  });
  const firstPython = await page.evaluate(() => `"${Object.keys(stemma.session.font.glyphs)[0]}",`);
  // An edit to the font drops the stale text; then refuse again, and a new format drops it too.
  const setV = (unicodes) => page.evaluate((u) => stemma.session.act('edit', { steps: [{ op: 'setUnicodes', args: { glyph: 'v', unicodes: u } }], why: 'smoke' }), unicodes);
  await setV(['0076', '1D42F']);
  await page.waitForTimeout(100);
  const afterEdit = await page.evaluate(() => !!document.querySelector('#scene-view [data-grid-copied]'));
  await setV(['0076']);
  await page.click(`${bar} [data-grid-copy-go]`);
  await page.waitForTimeout(100);
  await page.focus(`${bar} select`);
  await page.selectOption(`${bar} select`, 'comma');
  const cleared = await page.evaluate(() => ({ box: !!document.querySelector('#scene-view [data-grid-copied]'), focus: document.activeElement?.matches('[data-grid-copy] select') }));
  let copied = null;
  await page.exposeFunction('smokeCopied', (t) => { copied = t; });
  await page.evaluate(() => { navigator.clipboard.writeText = (t) => { window.smokeCopied(t); return Promise.resolve(); }; });
  await page.click(`${bar} [data-grid-copy-go]`);
  await page.waitForTimeout(100);
  const success = await page.evaluate(() => ({ message: document.querySelector('#scene-view [data-grid-bar-message]').textContent, focused: document.activeElement?.matches('[data-grid-copy-go]'), box: !!document.querySelector('#scene-view [data-grid-copied]') }));
  const want = `Copy ${glyphCount} glyph${glyphCount === 1 ? '' : 's'}`;
  if (label.trim() !== want || !fallback.text?.startsWith(firstPython) || !fallback.focused || fallback.selected !== fallback.text.length || afterEdit || cleared.box || !cleared.focus
    || !copied?.endsWith(', ') || success.message !== `Copied ${glyphCount} glyph${glyphCount === 1 ? '' : 's'} (comma-separated).` || !success.focused || success.box) {
    fail(`${scheme}: Grid copy names ${JSON.stringify({ label, fallback, afterEdit, cleared, copied: copied?.slice(-20), success })}`);
  } else ok(`${scheme}: Grid's Copy names counts the glyphs; refused, its text shows selected and goes with an edit or a new format; copied, the focus stays on Copy`);
  await scene('letter');

  // Copy and Paste of the outline (#920): over the canvas where no scene in view has the status line, else on that line
  // alone. Neither is said twice.
  const told = [];
  for (const [main, split] of [['proof', null], ['grid', null], ['table', null], ['proof', 'table'], ['letter', null], ['letter', 'proof'], ['proof', 'letter']]) {
    await page.evaluate(([m, s]) => {
      const { canvas } = stemma.session;
      canvas.setGlyph('n'); canvas.setSplit(null); canvas.setScene(m);
      if (s) canvas.setSplit(s);
      canvas.setSelection(stemma.session.layer.paths.flatMap((p) => p.points.map((q) => q.id)));
    }, [main, split]);
    await page.waitForTimeout(120);
    const line = main === 'letter' || split === 'letter', seen = [];
    for (const [key, want] of [['c', 'Copied 1 run from n'], ['v', 'Pasted 1 path into n']]) {
      await page.keyboard.press(`ControlOrMeta+${key}`);
      await page.waitForTimeout(120);
      const r = await page.evaluate(() => {
        const note = document.querySelector('.canvas-note'), status = document.getElementById('status'), b = note.getBoundingClientRect();
        return { note: note.hidden ? null : note.querySelector('[data-text]').textContent, onTop: note.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)), status: status.checkVisibility() ? status.textContent : null };
      });
      if (line ? r.note !== null || !r.status?.startsWith(want) : !r.note?.startsWith(want) || !r.onTop || r.status !== null) seen.push({ want, ...r });
    }
    const paths = await page.evaluate(() => stemma.session.layer.paths.length);
    if (seen.length || paths !== 2) told.push({ main, split, paths, seen });
    if (!line) { await contrast(); await shot(`paste-${main}${split ? `-${split}` : ''}`); await page.click('.canvas-note button', { timeout: 1000 }).catch(() => {}); }
    await page.evaluate(() => stemma.session.tools.history('undo'));
  }
  if (told.length) fail(`${scheme}: Copy and Paste of an outline ${JSON.stringify(told)}`);
  else ok(`${scheme}: Copy and Paste of an outline say so over the canvas in Proof, Grid and Table, and on the status line alone beside a letter canvas`);
  await page.evaluate(() => { stemma.session.canvas.setSplit(null); stemma.session.canvas.setGlyph('o'); });
  await scene('letter');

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
  // At the docked minimum the second scene has about 180 px. The controls still need to work.
  await page.setViewportSize({ width: 1050, height: 800 });
  await page.waitForFunction(() => {
    const bar = document.querySelector('#split-view .proof-bar');
    return bar?.clientWidth > 0 && bar.clientWidth < 250;
  });
  const narrowProof = await page.evaluate(() => {
    const bar = document.querySelector('#split-view .proof-bar');
    const input = bar.querySelector('[data-proof-text]');
    return { input: input.clientWidth, bar: bar.clientWidth, masters: bar.querySelector(':scope > span').clientWidth, scroll: bar.scrollWidth };
  });
  if (narrowProof.input < narrowProof.bar / 2 || !narrowProof.masters || narrowProof.scroll > narrowProof.bar) fail(`${scheme}: split Proof squeezed out the text field or master names ${JSON.stringify(narrowProof)}`);
  await page.click('#split-half', { position: { x: 30, y: 300 } });
  await page.click('[data-scene="grid"]');
  await page.waitForTimeout(150);
  const f = await page.evaluate(() => ({ scene: stemma.session.state.scene, split: stemma.session.state.split, focus: stemma.session.state.focus, letterOn: !document.querySelector('[data-scene="letter"]').disabled, edge: getComputedStyle(document.getElementById('split-half'), '::after').boxShadow }));
  if (f.scene !== 'letter' || f.split !== 'grid' || f.focus !== 'split' || !f.letterOn || !/inset/.test(f.edge)) fail(`${scheme}: focused split ${JSON.stringify(f)}`);
  else ok(`${scheme}: clicking the split half focuses it (accent edge), Grid then changes that half, and the editing scenes stay on there`);
  await contrast();
  const copyFits = await page.locator('#split-view [data-grid-copy]').evaluate((row) => {
    const box = row.querySelector('select').getBoundingClientRect();
    return box.right <= row.getBoundingClientRect().right + 1 && box.width >= row.clientWidth / 2;
  });
  if (!copyFits) fail(`${scheme}: split Grid clipped the copy format`);
  await scene('table');
  const pinned = await page.locator('#split-view').evaluate((view) => {
    view.scrollLeft = view.scrollWidth;
    const edge = view.getBoundingClientRect().left;
    return view.scrollLeft > 0 && ['thead th', 'tbody th'].every((q) => {
      const cell = view.querySelector(q);
      const rect = cell.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return Math.abs(rect.left - edge) <= 1 && cell.contains(hit);
    });
  });
  if (!pinned) fail(`${scheme}: split Table lost its glyph column at the far edge`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await scene('grid');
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

  // The split half as a second editing canvas: Masters beside Letter, one glyph, one history.
  await scene('letter');
  await page.evaluate(() => { stemma.session.canvas.setGlyph('n'); stemma.session.canvas.setSelection([]); });
  await page.click('#split-toggle');
  await page.waitForTimeout(150);
  await page.click('#split-half', { position: { x: 30, y: 300 } });
  await scene('masters');
  await page.waitForTimeout(250);
  const two = await page.evaluate(() => ({
    scene: stemma.session.state.scene, split: stemma.session.state.split,
    shown: getComputedStyle(document.getElementById('stage-split')).display !== 'none' && document.getElementById('split-view').hidden,
    main: document.querySelectorAll('#nodes > *').length, second: document.querySelectorAll('#split-nodes > *').length,
    labels: document.querySelectorAll('#split-context .scene-label').length,
    bar: document.querySelector('.axis-bar').parentElement.id,
  }));
  if (two.scene !== 'letter' || two.split !== 'masters' || !two.shown || !two.main || two.main !== two.second || two.labels < 2 || two.bar !== 'canvas-wrap') fail(`${scheme}: second editing canvas ${JSON.stringify(two)}`);
  else ok(`${scheme}: Masters edits in the split half beside Letter: both stages draw the n's ${two.main} points`);
  await shot('split-edit');
  // Drag a node in the split half: it moves in both halves, as one undo step.
  const target = await page.evaluate(() => {
    const layer = stemma.session.layer, h = stemma.halves.split, r = document.getElementById('stage-split').getBoundingClientRect();
    const p = layer.paths[0].points.find((q) => q.kind === 'node');
    const sp = h.view.toScreen(p.x, p.y);
    return { id: p.id, x: p.x, y: p.y, sx: r.left + sp.x, sy: r.top + sp.y, undo: stemma.session.state.undoStack.length };
  });
  await page.evaluate(() => { stemma.frames.length = 0; });
  await page.mouse.move(target.sx, target.sy);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) { await page.mouse.move(target.sx + i * 2, target.sy); await page.waitForTimeout(16); }
  await page.mouse.up();
  await page.waitForTimeout(150);
  const moved = await page.evaluate((t) => {
    const at = (svgId, h) => { const el = document.querySelector(`#${svgId}`); const n = [...el.querySelectorAll('[data-layer="nodes"] > *')]; return n.length; };
    const p = stemma.session.layer.paths[0].points.find((q) => q.id === t.id);
    const ms = stemma.frames.filter((f) => f.halves === 2).map((f) => f.ms).sort((a, b) => a - b);
    return { x: p.x, undo: stemma.session.state.undoStack.length - t.undo, frames: ms.length, median: ms[ms.length >> 1] ?? null, main: at('stage'), second: at('stage-split') };
  }, target);
  if (!(moved.x > target.x) || moved.undo !== 1 || moved.main !== moved.second) fail(`${scheme}: drag in the split half ${JSON.stringify(moved)}`);
  else ok(`${scheme}: a drag in the split half moves ${target.id} by ${Math.round(moved.x - target.x)} in both halves as one undo step`);
  if (!moved.frames || !(moved.median < 4)) fail(`${scheme}: two-stage drag frames ${JSON.stringify(moved)}`);
  else ok(`${scheme}: ${moved.frames} drag frames drew both stages, median ${moved.median.toFixed(2)} ms (budget 4 ms)`);
  // A key acts once, in the half you work in; undo from there takes back the one step.
  await page.evaluate((id) => stemma.session.canvas.setSelection([id]), target.id);
  const x0 = await page.evaluate((id) => stemma.session.layer.paths[0].points.find((q) => q.id === id).x, target.id);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(100);
  const x1 = await page.evaluate((id) => stemma.session.layer.paths[0].points.find((q) => q.id === id).x, target.id);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.waitForTimeout(100);
  const x2 = await page.evaluate((id) => stemma.session.layer.paths[0].points.find((q) => q.id === id).x, target.id);
  if (x1 - x0 !== 1 || x2 !== x0) fail(`${scheme}: a nudge in two halves moved ${x1 - x0}, undo left ${x2 - x0}`);
  else ok(`${scheme}: an arrow key nudges once and undo takes back one step, with two editing halves`);
  await page.evaluate(() => stemma.session.tools.history('undo')); // and the drag, so later scenes draw the n as it was
  // Each half zooms on its own.
  const z0 = await page.evaluate(() => [stemma.halves.main.view.zoom, stemma.halves.split.view.zoom]);
  const sr = await page.locator('#stage-split').boundingBox();
  await page.mouse.move(sr.x + sr.width / 2, sr.y + sr.height / 3);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await page.waitForTimeout(100);
  const z1 = await page.evaluate(() => [stemma.halves.main.view.zoom, stemma.halves.split.view.zoom]);
  if (z1[0] !== z0[0] || !(z1[1] > z0[1])) fail(`${scheme}: zoom ${JSON.stringify({ z0, z1 })}`);
  else ok(`${scheme}: zooming the split half leaves the main half's zoom`);
  await contrast();
  // With a proof in the main half, the bar moves to the split half, which still edits.
  await page.click('#canvas-wrap', { position: { x: 200, y: 200 } });
  await scene('proof');
  await page.waitForTimeout(150);
  const moves = await page.evaluate(() => ({ bar: document.querySelector('.axis-bar').parentElement.id, second: document.querySelectorAll('#split-nodes > *').length }));
  if (moves.bar !== 'split-half' || !moves.second) fail(`${scheme}: with a proof in the main half ${JSON.stringify(moves)}`);
  else ok(`${scheme}: with a proof in the main half, the tool bar moves to the editing split half`);
  await shot('split-proof-beside-edit');
  await scene('letter');
  await page.click('#split-toggle');
  await page.waitForTimeout(150);
  const back = await page.evaluate(() => document.querySelector('.axis-bar').parentElement.id);
  if (back !== 'canvas-wrap') fail(`${scheme}: the bar stayed in ${back} after the split closed`);

  // The keys that edit the outline (#950): with no letter canvas on screen they change nothing, and the page gets the
  // plain ones but Backspace; beside one, in either half, they act.
  await page.evaluate(() => { window.addEventListener('keydown', (e) => { window.lastKey = e; }, { capture: true }); });
  const wrong = [], pressed = ['Backspace', 'ArrowRight', 'Enter', 'ControlOrMeta+Shift+KeyR', 'ControlOrMeta+Shift+KeyT', 'ControlOrMeta+Shift+KeyO', 'Control+Alt+Digit1', 'pen Enter'];
  for (const [main, split] of [['proof', null], ['grid', null], ['table', null], ['proof', 'table'], ['letter', 'proof'], ['grid', 'letter']]) {
    for (const k of pressed) {
      await page.evaluate(([m, s, key]) => {
        const { session } = stemma, { canvas } = session;
        canvas.setSplit(null); canvas.setGlyph('n'); canvas.setScene('letter');
        window.depth = session.state.undoStack.length;
        // Something for the key to do: a turned path, a node to spare on a line, a bar across the n.
        if (/KeyR/.test(key)) canvas.commitSteps([{ op: 'reversePath', args: { path: session.layer.paths[0].id } }], 'smoke');
        if (/KeyT/.test(key)) canvas.commitSteps([{ op: 'insertNode', args: { segment: 's3', at: { arc: 0.5 } } }], 'smoke');
        if (/KeyO/.test(key)) canvas.commitSteps([{ op: 'addRectangle', args: { x: 60, y: 200, width: 200, height: 60 } }], 'smoke');
        canvas.setSelection(/KeyO/.test(key) ? session.layer.paths.flatMap((p) => p.points.map((q) => q.id)) : /Digit/.test(key) ? ['h5'] : ['n10']);
        if (s === 'letter') { canvas.setScene(m); canvas.setSplit(s); }
      }, [main, split, k]);
      if (k === 'pen Enter') {
        await page.click('[data-tool="pen"]');
        const box = await page.locator(split === 'letter' ? '#stage-split' : '#stage').boundingBox();
        for (const [x, y] of [[60, 60], [120, 100], [80, 180]]) await page.mouse.click(box.x + x, box.y + y);
      }
      await page.evaluate(([m, s]) => { const { canvas, font } = stemma.session; canvas.setScene(m); canvas.setSplit(s); window.fontWas = font; window.proposalsWere = stemma.session.state.proposals.size; }, [main, split]);
      await page.keyboard.press(k.replace('pen ', ''));
      const r = await page.evaluate(() => ({ edited: stemma.session.font !== window.fontWas || stemma.session.state.proposals.size > window.proposalsWere, taken: window.lastKey.defaultPrevented }));
      const acts = main === 'letter' || split === 'letter';
      if (r.edited !== acts || r.taken !== (acts || k.includes('+') || k === 'Backspace')) wrong.push({ main, split, k, ...r });
      await page.evaluate(() => {
        const { session } = stemma;
        /** @type {HTMLElement} */ (document.querySelector('[data-tool="select"]')).click(); // the bar is hidden in these scenes
        for (const id of [...session.state.proposals.keys()]) session.tools.commit(id, { reject: true });
        while (session.state.undoStack.length > window.depth) session.tools.history('undo');
      });
    }
  }
  if (wrong.length) fail(`${scheme}: keys that edit the outline ${JSON.stringify(wrong)}`);
  else ok(`${scheme}: ${pressed.length} keys that edit the outline do nothing in Proof, Grid and Table, where the plain ones but Backspace are the page's, and act beside a letter canvas`);
  // In Table with an edit not saved, the keys that reload the page or go back in a browser (Backspace in WebKit). A
  // scripted key makes Chromium do neither, so what this shows is that the event is prevented; the page and the edit are checked as well.
  await page.evaluate(() => {
    const { canvas } = stemma.session;
    canvas.setSplit(null); canvas.setScene('letter'); canvas.setGlyph('n'); canvas.setSelection(['n16']);
    canvas.commitSteps([{ op: 'nudgeNodes', args: { ids: ['n16'], dx: 7, dy: 0 } }], 'smoke');
    canvas.setScene('table');
    window.samePage = true; window.fontWas = stemma.session.font;
  });
  const lost = [];
  for (const k of ['ControlOrMeta+Shift+KeyR', 'ControlOrMeta+ArrowLeft', 'Alt+ArrowLeft', 'Backspace', 'Shift+Backspace']) {
    await page.evaluate(() => { window.lastKey = null; });
    await page.keyboard.press(k);
    await page.waitForTimeout(150);
    const r = await page.evaluate(() => ({ samePage: window.samePage === true, edit: window.stemma?.session?.font === window.fontWas, prevented: window.lastKey?.defaultPrevented === true }));
    if (!r.samePage || !r.edit || !r.prevented) lost.push({ k, ...r });
  }
  if (lost.length) fail(`${scheme}: in Table with an edit not saved ${JSON.stringify(lost)}`);
  else ok(`${scheme}: in Table with an edit not saved, Cmd-Shift-R, Cmd-Left, Alt-Left and Backspace are kept from the browser, and the page and the edit stay`);
  // A text field there keeps them: the event is not prevented.
  await scene('proof');
  await page.focus('#scene-view [data-proof-text]');
  const field = [];
  for (const k of ['Backspace', 'Alt+ArrowLeft', 'ControlOrMeta+ArrowLeft']) { await page.keyboard.press(k); field.push(await page.evaluate(() => window.lastKey.defaultPrevented)); }
  if (field.some(Boolean)) fail(`${scheme}: the Proof text lost Backspace, Alt-Left or Cmd-Left ${field}`);
  else ok(`${scheme}: the Proof text keeps Backspace, Alt-Left and Cmd-Left`);
  await page.evaluate(() => { stemma.session.tools.history('undo'); const { canvas } = stemma.session; canvas.setSplit(null); canvas.setSelection([]); });

  // A drag whose canvas goes off the screen or moves under it (issue #958): 20 px, the change, 20 px more, let go.
  const midDrag = [];
  for (const [change, back] of [['none'], ['proof'], ['proof', 'back'], ['proof', 'back at once'], ['line'], ['split'], ['split', 'back at once'], ['narrow']]) {
    await page.setViewportSize({ width: 1280, height: 800 });
    const from = await page.evaluate(() => {
      const { canvas } = stemma.session;
      canvas.setSplit(null); canvas.setScene('letter'); canvas.setGlyph('n'); canvas.setSelection([]); canvas.requestUi({ tool: 'select' });
      return new Promise((done) => setTimeout(() => {
        canvas.requestUi({ zoom: 'fit' });
        const q = stemma.session.layer.paths[0].points.find((z) => z.id === 'n16'), { svg, view } = stemma.halves.main, r = svg.getBoundingClientRect(), at = view.toScreen(q.x, q.y);
        done({ x: r.left + at.x, y: r.top + at.y, unit: 20 / view.zoom, px: q.x, py: q.y, undo: stemma.session.state.undoStack.length });
      }, 400)); // past a double click's time since the last press
    });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y, { steps: 4 });
    if (change === 'narrow') await page.setViewportSize({ width: 1000, height: 800 });
    else await page.evaluate((c) => { const { canvas } = stemma.session; if (c === 'split') canvas.setSplit('letter'); else if (c !== 'none') canvas.setScene(c); }, change);
    await page.waitForTimeout(150);
    if (back === 'back at once') { await page.evaluate(() => { const { canvas } = stemma.session; canvas.setSplit(null); canvas.setScene('letter'); }); await page.waitForTimeout(150); }
    await page.mouse.move(from.x + 40, from.y, { steps: 4 });
    if (back === 'back') { await page.evaluate(() => stemma.session.canvas.setScene('letter')); await page.waitForTimeout(150); await page.mouse.move(from.x + 40, from.y + 1); await page.mouse.move(from.x + 40, from.y); }
    await page.mouse.up();
    const got = await page.evaluate(() => { const q = stemma.session.layer.paths[0].points.find((z) => z.id === 'n16'); return { x: q.x, y: q.y, undo: stemma.session.state.undoStack.length }; });
    const want = { x: Math.round(from.px + from.unit * (change === 'none' ? 2 : 1)), y: from.py, undo: from.undo + 1 };
    if (JSON.stringify(got) !== JSON.stringify(want)) midDrag.push({ change, back, got, want });
    await page.evaluate(() => stemma.session.tools.history('undo'));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  // A press on empty canvas let go in another scene is no click on what stands there now.
  const beside = await page.evaluate(() => new Promise((done) => {
    stemma.session.canvas.setScene('letter');
    setTimeout(() => { stemma.session.canvas.requestUi({ zoom: 'fit' }); const { svg, view } = stemma.halves.main, r = svg.getBoundingClientRect(), at = view.toScreen(760, 250); done({ x: r.left + at.x, y: r.top + at.y }); }, 400);
  }));
  await page.mouse.move(beside.x, beside.y);
  await page.mouse.down();
  const editing = await page.evaluate(() => { const s = stemma.session; const at = `${s.state.glyph} ${s.state.master}`; s.canvas.setScene('masters'); return at; });
  await page.waitForTimeout(150);
  await page.mouse.up();
  const thenOn = await page.evaluate(() => `${stemma.session.state.glyph} ${stemma.session.state.master}`);
  if (thenOn !== editing) midDrag.push({ change: 'a press on empty canvas, then Masters', got: thenOn, want: editing });
  await page.evaluate(() => { const { canvas } = stemma.session; canvas.setSplit(null); canvas.setScene('letter'); canvas.setSelection([]); });
  if (midDrag.length) fail(`${scheme}: a drag whose canvas went or moved ${JSON.stringify(midDrag)}`);
  else ok(`${scheme}: a drag whose canvas goes (Proof), changes (Line, Split) or moves (a narrower window) ends where it was, as one undo step, and does not go on when it is back`);

  // A drag of n2 of n in Light with another glyph or master brought into view (issue #963): 20 px, the change, 20 px more, let go.
  const elsewhere = [];
  for (const [to, back] of [['Bold'], ['v'], ['v', 'back at once']]) {
    const from = await page.evaluate(() => {
      const { canvas } = stemma.session;
      canvas.setGlyph('n'); canvas.setMaster('m-light'); canvas.setSelection([]);
      return new Promise((done) => setTimeout(() => {
        canvas.requestUi({ zoom: 'fit' });
        const q = stemma.session.layer.paths[0].points.find((z) => z.id === 'n2'), { svg, view } = stemma.halves.main, r = svg.getBoundingClientRect(), at = view.toScreen(q.x, q.y);
        done({ x: r.left + at.x, y: r.top + at.y, unit: 20 / view.zoom, undo: stemma.session.state.undoStack.length });
      }, 400)); // past a double click's time since the last press
    });
    const n2 = () => page.evaluate(() => { const g = stemma.session.font.glyphs, x = (glyph, master) => g[glyph].layers[master].paths[0].points.find((z) => z.id === 'n2').x; return { Light: x('n', 'm-light'), Bold: x('n', 'm-bold'), v: x('v', 'm-light') }; });
    const was = await n2();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y, { steps: 4 });
    const drawn = await page.evaluate(([to, back]) => {
      const { canvas, state } = stemma.session;
      if (to === 'Bold') canvas.setMaster('m-bold'); else canvas.setGlyph(to);
      const still = !!state.preview;
      if (back) canvas.setGlyph('n');
      return still;
    }, [to, back]);
    await page.waitForTimeout(100);
    await page.mouse.move(from.x + 40, from.y, { steps: 4 });
    await page.mouse.up();
    const got = { ...await n2(), drawn, undo: await page.evaluate(() => stemma.session.state.undoStack.length) - from.undo };
    const want = { ...was, Light: Math.round(was.Light + from.unit), drawn: false, undo: 1 };
    if (JSON.stringify(got) !== JSON.stringify(want)) elsewhere.push({ to, back, got, want });
    await page.evaluate(() => stemma.session.tools.history('undo'));
  }
  await page.evaluate(() => { const { canvas } = stemma.session; canvas.setGlyph('n'); canvas.setMaster('m-light'); canvas.setSelection([]); });
  if (elsewhere.length) fail(`${scheme}: a drag with another glyph or master brought into view ${JSON.stringify(elsewhere)}`);
  else ok(`${scheme}: a drag with another glyph or master brought into view keeps what it had, where it began, and is not drawn in the other`);

  // The view turned in the middle of a drag of n16 (issue #968): by the agent's zoom or a rename's fit the drag ends; by the person's own zoom keys it goes on.
  const turned = [];
  for (const by of ['the agent\'s zoom', 'a rename', 'the zoom key', 'the fit key']) {
    const from = await page.evaluate(() => {
      const { canvas } = stemma.session;
      canvas.setGlyph('n'); canvas.setSelection([]);
      return new Promise((done) => setTimeout(() => {
        canvas.requestUi({ zoom: 'fit' });
        const { svg, view } = stemma.halves.main, r = svg.getBoundingClientRect();
        view.zoomAt(1.5, r.width / 2, r.height / 2);
        const q = stemma.session.layer.paths[0].points.find((z) => z.id === 'n16'), at = view.toScreen(q.x, q.y);
        done({ x: r.left + at.x, y: r.top + at.y, want: [Math.round(q.x + 20 / view.zoom), q.y], undo: stemma.session.state.undoStack.length });
      }, 400)); // past a double click's time since the last press
    });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y, { steps: 4 });
    if (by.endsWith('key')) await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+${by === 'the fit key' ? '0' : '='}`);
    else await page.evaluate((rename) => { const { canvas, tools } = stemma.session; if (rename) tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'n.alt' } }], { why: 'Rename' }); else canvas.requestUi({ zoom: 1 }); }, by === 'a rename');
    await page.waitForTimeout(150);
    await page.mouse.move(from.x + 40, from.y, { steps: 4 });
    const under = await page.evaluate(([x, y]) => { const { svg, view } = stemma.halves.main, r = svg.getBoundingClientRect(), q = view.toModel(x - r.left, y - r.top); return [Math.round(q.x), Math.round(q.y)]; }, [from.x + 40, from.y]);
    await page.mouse.up();
    const got = await page.evaluate(() => { const q = stemma.session.layer.paths[0].points.find((z) => z.id === 'n16'); return [q.x, q.y]; });
    const want = by.endsWith('key') ? under : from.want;
    if (`${got}` !== `${want}`) turned.push({ by, got, want });
    await page.evaluate((undo) => { while (stemma.session.state.undoStack.length > undo) stemma.session.tools.history('undo'); }, from.undo);
  }
  await page.evaluate(() => { const { canvas } = stemma.session; canvas.setGlyph('n'); canvas.setSelection([]); canvas.requestUi({ zoom: 'fit' }); });
  if (turned.length) fail(`${scheme}: a drag with the view turned under it ${JSON.stringify(turned)}`);
  else ok(`${scheme}: a drag ends where it was when the agent's zoom or a rename's fit turns the view, and goes on through the person's own zoom keys`);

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
