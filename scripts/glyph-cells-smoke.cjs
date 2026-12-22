#!/usr/bin/env node
// Glyph cells in the browser (src/ui/glyphCells.js; docs/design/ui-components.md, "Glyph cells"): the Glyphs pane and
// the Grid scene draw only the cells in view. It opens a crafted font of 5,000 glyphs (test/fixtures/craftedFont.js)
// through the font input and holds that no long task lands between the input's change and loadFont, and no two animation
// frames over that read are more than 50 ms apart (the page draws between its slices), then counts, not
// times: at most 200 cells and 200 SVG strings built for the open, one
// more string after a one-glyph edit, the last cell drawn after a scroll to the end. Then the APG grid's keyboard,
// copied from ui-grid's manifest keymap (Affine UI, kit/components/grid/grid.manifest.ts, read 16 December 2026), focus
// kept on a cell scrolled away and back, rows in DOM order, a glyph from the canvas scrolled to (also with a cell focused,
// and when the pane or the Grid opens on it), Space on a cell reached by the keyboard and on a clicked one, the Grid's
// Space and Enter, a master change in the Grid keeping its scroll and focus, the forced-colours selected fill, and the
// pane as a list (one column of rows, kept over a reload; every code point back at one width; the filtered count cut
// inside the header with its text in a tooltip; the header in place over a scrolled list, with no cell left under it;
// Space on the header's button by the keyboard and after a click). Needs
// Playwright's Chromium and a running server (npm run smoke:timing starts one).
//   node scripts/glyph-cells-smoke.cjs [url]

const { chromium } = require('playwright');
const { writeFileSync, mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const GLYPHS = 5000;
const CAP = 200;
const FRAME_GAP = 50;
// The read is long enough to prove that bound from here: pages that drew only every 100 ms would show a gap over 50 ms
// in any window of 150 ms. A shorter read is still held to the bound, and says that it proves less.
const PROOF_MS = 3 * FRAME_GAP;

(async () => {
  const url = process.argv[2] ?? 'http://localhost:5173/';
  const { craftedFont } = await import('../test/fixtures/craftedFont.js');
  const file = join(mkdtempSync(join(tmpdir(), 'stemma-cells-')), 'Cells.otf');
  writeFileSync(file, await craftedFont({ count: GLYPHS + 1 }));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let failed = 0;
  const fail = (msg) => { console.error('FAIL', msg); failed++; };
  const ok = (msg) => console.log('ok', msg);
  const frames = (n = 2) => page.evaluate((n) => new Promise((r) => { const step = (k) => (k ? requestAnimationFrame(() => step(k - 1)) : r()); step(n); }), n);
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session?.font && window.stemma?.files);
  if (await page.getAttribute('[data-rail="glyphs"]', 'aria-expanded') !== 'true') await page.click('[data-rail="glyphs"]');
  await frames();
  const counts = () => page.evaluate(() => ({ ...window.stemma.debug.cells }));
  // Whether a glyph's cell is drawn, inside its scroller's view (below the pane's header, which stays in place over the
  // cells), and selected.
  const inView = (scope, name) => page.evaluate(([scope, name]) => {
    const host = document.querySelector(scope), c = host?.querySelector(`[data-glyph="${name}"]`);
    const p = scope === '#glyph-list' ? host?.closest('.pane-body') : document.querySelector('#scene-view');
    if (!c || !p) return false;
    const a = c.getBoundingClientRect(), b = p.getBoundingClientRect();
    const top = scope === '#glyph-list' ? document.querySelector('[data-pane="glyphs"] > .pane-head').getBoundingClientRect().bottom : b.top;
    return a.top >= top - 1 && a.bottom <= b.bottom + 1 && c.getAttribute('aria-selected') === 'true';
  }, [scope, name]);
  const nameAt = (f) => page.evaluate((f) => { const names = Object.keys(window.stemma.session.font.glyphs); return names[Math.floor(names.length * f)]; }, f);
  // The rows in DOM order, by their aria-rowindex: a screen reader reads them in this order (Fable's review of PR #477, finding 4).
  const rowOrder = (scope) => page.evaluate((scope) => [...document.querySelectorAll(`${scope} > [role="row"]`)].map((r) => Number(r.getAttribute('aria-rowindex'))), scope);
  const ascending = (a) => a.length > 0 && a.every((x, i) => i === 0 || x > a[i - 1]);

  // The open: counts of what was built.
  const before = await counts();
  const id = await page.evaluate(() => window.stemma.session.font.project?.manifest?.id ?? null);
  // Long tasks (over 50 ms) from the font input's change until loadFont starts: the page reads the font in slices
  // while the store worker imports it, and the worker's answer carries no font (docs/design/opening-compiled-fonts.md,
  // decision of 17 December 2026), so none lands there; loadFont's own task, which shows the font, is not counted.
  await page.evaluate(() => {
    window.__open = { tasks: [], frames: [], change: null, loadFont: null };
    const frame = (t) => { window.__open.frames.push(t); if (window.__open.loadFont == null) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__open.tasks.push({ start: e.startTime, end: e.startTime + e.duration }); }).observe({ type: 'longtask' });
    document.addEventListener('change', (e) => { if (e.target.matches?.('[data-act=font-input]')) window.__open.change ??= performance.now(); }, { capture: true });
    const s = window.stemma.session, load = s.loadFont;
    s.loadFont = function (...args) { window.__open.loadFont ??= performance.now(); return load.apply(this, args); };
  });
  await page.setInputFiles('[data-act=font-input]', file);
  await page.waitForFunction((id) => (window.stemma.session.font.project?.manifest?.id ?? null) !== id && Object.keys(window.stemma.session.font.glyphs).length > 1000, id, { timeout: 120000 });
  await frames(3);
  const open = await page.evaluate(() => window.__open);
  const before0 = open.tasks.filter((t) => open.change != null && t.end > open.change && t.start < open.loadFont);
  if (open.change == null || open.loadFont == null || before0.length) fail(`long tasks between the font input's change and loadFont: ${JSON.stringify(before0.map((t) => Math.round(t.end - t.start)))} ms (change at ${open.change}, loadFont at ${open.loadFont})`);
  else ok(`no long task between the font input's change and loadFont (${Math.round(open.loadFont - open.change)} ms apart)`);
  // Frames while the page reads: the page draws between slices, so no gap between animation frames over FRAME_GAP ms
  // (Fable's review of PR #480, finding 1: with scheduler.yield as the pause, Chromium drew about every 100 ms).
  const fs = open.frames.filter((t) => open.change != null && open.loadFont != null && t >= open.change && t <= open.loadFont);
  const marks = [open.change, ...fs, open.loadFont];
  const gaps = marks.slice(1).map((t, i) => t - marks[i]);
  const window_ = open.loadFont - open.change, longest = Math.max(0, ...gaps), over = gaps.filter((g) => g > FRAME_GAP);
  if (!Number.isFinite(window_) || window_ <= 0) fail(`no read to time: change at ${open.change}, loadFont at ${open.loadFont}`);
  else if (over.length) fail(`${over.length} frame gaps over ${FRAME_GAP} ms while the page read the font (longest ${Math.round(longest)} ms, ${fs.length} frames in ${Math.round(window_)} ms)`);
  else ok(`the page drew ${fs.length} frames in the ${Math.round(window_)} ms it read the font, none more than ${FRAME_GAP} ms apart (longest ${Math.round(longest)} ms)${window_ < PROOF_MS ? `; a read under ${PROOF_MS} ms is too short to prove the bound` : ''}`);
  const opened = await counts();
  const built = { cells: opened.cells - before.cells, svgs: opened.svgs - before.svgs };
  const glyphs = await page.evaluate(() => Object.keys(window.stemma.session.font.glyphs).length);
  if (built.cells > CAP || built.svgs > CAP || built.cells < 1) fail(`opening ${glyphs} glyphs built ${JSON.stringify(built)}; at most ${CAP} of each`);
  else ok(`opening ${glyphs} glyphs built ${built.cells} cells and ${built.svgs} SVG strings`);

  // The grid's markup: role grid with its counts, rows with their index, cells with aria-selected, one tab stop.
  const aria = await page.evaluate(() => {
    const g = document.getElementById('glyph-list');
    const cells = [...g.querySelectorAll('[role="row"] > [role="gridcell"]')];
    return { role: g.getAttribute('role'), rowcount: Number(g.getAttribute('aria-rowcount')), colcount: Number(g.getAttribute('aria-colcount')), rows: g.querySelectorAll('[role="row"][aria-rowindex]').length, cells: cells.length, selected: cells.filter((c) => c.getAttribute('aria-selected') === 'true').map((c) => c.dataset.glyph), stops: cells.filter((c) => c.tabIndex === 0).length, buttons: g.querySelectorAll('button').length, glyph: window.stemma.session.state.glyph };
  });
  if (aria.role !== 'grid' || aria.rowcount !== Math.ceil(glyphs / aria.colcount) || !aria.rows || aria.stops !== 1 || aria.buttons || aria.selected.join() !== aria.glyph) fail(`grid markup ${JSON.stringify(aria)}`);
  else ok(`role grid, ${aria.rowcount} rows of ${aria.colcount}, ${aria.rows} drawn, one tab stop, the glyph in view selected`);

  // A one-glyph edit builds one string, the edited glyph's.
  await page.evaluate(() => {
    const s = window.stemma.session, m = s.state.master;
    s.tools.edit([{ op: 'setWidth', args: { width: s.font.glyphs[s.state.glyph].layers[m].width + 7 } }], { glyph: s.state.glyph });
  });
  await frames();
  const edited = await counts();
  if (edited.svgs - opened.svgs !== 1 || edited.cells !== opened.cells) fail(`a one-glyph edit built ${edited.svgs - opened.svgs} strings and ${edited.cells - opened.cells} cells; expected 1 and 0`);
  else ok('a one-glyph edit builds one SVG string and no cell');

  // A scroll to the end draws the last cell.
  const last = await page.evaluate(() => Object.keys(window.stemma.session.font.glyphs).at(-1));
  await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = p.scrollHeight; });
  await frames(3);
  const end = await page.evaluate((last) => {
    const c = document.querySelector(`#glyph-list [data-glyph="${last}"]`), p = document.querySelector('#glyph-list').closest('.pane-body');
    if (!c) return { drawn: false };
    const a = c.getBoundingClientRect(), b = p.getBoundingClientRect();
    return { drawn: true, inView: a.top >= b.top - 1 && a.bottom <= b.bottom + 1, cells: document.querySelectorAll('#glyph-list [role="gridcell"]').length };
  }, last);
  if (!end.drawn || !end.inView || end.cells > CAP) fail(`after a scroll to the end ${JSON.stringify(end)}`);
  else ok(`a scroll to the end draws the last cell in view (${end.cells} cells drawn)`);

  // The keyboard: ui-grid's keymap rows on a cell in the middle of the pane. Positions are glyph indexes.
  const cols = aria.colcount;
  const keyCase = async (start, keys, expect, says) => {
    await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = 0; });
    await frames();
    const name = await page.evaluate((i) => Object.keys(window.stemma.session.font.glyphs)[i], start);
    await page.evaluate((name) => { window.stemma.session.canvas.setGlyph(name); }, name);
    await frames(3);
    await page.keyboard.press('Shift'); // the last input is the keyboard, so the cell is marked as reached by it
    await page.focus(`#glyph-list [data-glyph="${name}"]`);
    for (const k of keys) await page.keyboard.press(k);
    await frames();
    const got = await page.evaluate(() => { const a = document.activeElement; return a?.dataset?.glyph ? Object.keys(window.stemma.session.font.glyphs).indexOf(a.dataset.glyph) : -1; });
    if (got !== expect) fail(`${says}: ${keys.join(' ')} from ${start} went to ${got}, expected ${expect}`);
    else ok(`${says} (${keys.join(' ')})`);
  };
  const mid = 2 * cols + 1;
  const page_ = await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'), c = document.querySelector('#glyph-list [role="gridcell"]'); return Math.max(1, Math.floor((p.clientHeight - document.querySelector('[data-pane="glyphs"] > .pane-head').offsetHeight) / (c.getBoundingClientRect().height + parseFloat(getComputedStyle(document.getElementById('glyph-list')).rowGap)))); });
  await keyCase(mid, ['ArrowRight'], mid + 1, 'Right moves to the next cell');
  await keyCase(mid, ['ArrowLeft'], mid - 1, 'Left moves to the previous cell');
  await keyCase(mid, ['ArrowDown'], mid + cols, 'Down moves to the cell in the same column of the next row');
  await keyCase(mid, ['ArrowUp'], mid - cols, 'Up moves to the cell in the same column of the previous row');
  await keyCase(mid, ['Home'], 2 * cols, 'Home moves to the first cell of the row');
  await keyCase(mid, ['End'], 3 * cols - 1, 'End moves to the last cell of the row');
  await keyCase(mid, ['Control+Home'], 0, 'Ctrl+Home moves to the first cell');
  await keyCase(mid, ['Control+End'], glyphs - 1, 'Ctrl+End moves to the last cell, drawing it');
  await keyCase(mid, ['PageDown'], mid + page_ * cols, 'Page Down moves down a visible page');
  await keyCase(mid + 2 * page_ * cols, ['PageUp'], mid + page_ * cols, 'Page Up moves up a visible page');
  // Arrows move focus only; Enter shows the focused glyph.
  await keyCase(mid, ['ArrowRight', 'ArrowRight'], mid + 2, 'two Rights move focus two cells');
  const shown = await page.evaluate((i) => window.stemma.session.state.glyph === Object.keys(window.stemma.session.font.glyphs)[i], mid);
  await page.keyboard.press('Enter');
  await frames();
  const entered = await page.evaluate((i) => window.stemma.session.state.glyph === Object.keys(window.stemma.session.font.glyphs)[i], mid + 2);
  if (!shown || !entered) fail(`arrows should move focus only and Enter show the glyph: ${JSON.stringify({ shown, entered })}`);
  else ok('the arrows move focus only, and Enter shows the focused glyph');

  // Focus stays on its cell while the list scrolls away and back (Fable, plan review note 5).
  const focused = await page.evaluate(() => { const a = document.activeElement; a.__mark = true; return a.dataset.glyph; });
  await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = p.scrollHeight / 2; });
  await frames(3);
  const away = await page.evaluate(() => ({ same: document.activeElement?.__mark === true, cells: document.querySelectorAll('#glyph-list [role="gridcell"]').length }));
  await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = 0; });
  await frames(3);
  const back = await page.evaluate(() => ({ same: document.activeElement?.__mark === true, glyph: document.activeElement?.dataset?.glyph }));
  if (!away.same || !back.same || back.glyph !== focused) fail(`focus left its cell on a scroll: ${JSON.stringify({ away, back, focused })}`);
  else ok('focus stays on its cell, the same element, while the list scrolls away and back');
  const order = await rowOrder('#glyph-list');
  if (!ascending(order)) fail(`after a scroll down and back the rows are out of order in the DOM: ${order.join(',')}`);
  else ok(`the rows stay in row order in the DOM after a scroll down and back (${order.length} rows)`);

  // A change of column count moves the focused cell between rows; it keeps focus and the arrows still move
  // (Fable's review of PR #477, round 2).
  await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = 0; });
  await frames(2);
  const rsName = await page.evaluate(() => Object.keys(window.stemma.session.font.glyphs)[5]);
  await page.keyboard.press('Shift');
  await page.focus(`#glyph-list [data-glyph="${rsName}"]`);
  const colsBefore = await page.evaluate(() => Number(document.getElementById('glyph-list').getAttribute('aria-colcount')));
  // Narrow the list itself (the pane's width is the viewport's only through the layout), so the column count falls.
  await page.evaluate(() => { const h = document.getElementById('glyph-list'); h.style.width = `${Math.floor(h.clientWidth * 0.62)}px`; });
  await frames(4);
  const rs = await page.evaluate(() => ({ cols: Number(document.getElementById('glyph-list').getAttribute('aria-colcount')), glyph: document.activeElement?.dataset?.glyph }));
  await page.keyboard.press('ArrowRight');
  await frames();
  const rsIdx = await page.evaluate((n) => Object.keys(window.stemma.session.font.glyphs).indexOf(n), rsName);
  const rsGot = await page.evaluate(() => Object.keys(window.stemma.session.font.glyphs).indexOf(document.activeElement?.dataset?.glyph));
  await page.evaluate(() => { document.getElementById('glyph-list').style.width = ''; });
  await frames(4);
  if (rs.cols === colsBefore || rs.glyph !== rsName || rsGot !== rsIdx + 1) fail(`a change of column count (${colsBefore} to ${rs.cols}) should keep focus on ${rsName} and ArrowRight should move on: ${JSON.stringify({ rs, rsGot, rsIdx })}`);
  else ok(`a change of column count (${colsBefore} to ${rs.cols}) keeps focus on its cell, and ArrowRight still moves`);

  // A glyph chosen elsewhere is scrolled to also while a cell has focus (Fable's review of PR #477, note 6).
  const whileFocused = await nameAt(0.4);
  await page.evaluate((n) => window.stemma.session.canvas.setGlyph(n), whileFocused);
  await frames(3);
  if (!(await inView('#glyph-list', whileFocused))) fail(`with a cell focused, the glyph chosen elsewhere (${whileFocused}) was not scrolled into view`);
  else ok('with a cell focused, a glyph chosen elsewhere is scrolled into view');

  // Space: on a cell reached by the keyboard it selects and does not arm the canvas's pan; on a cell focused by a
  // click it is the canvas's, to pan (the decision of 15 December 2026; Fable's review of PR #477, finding 1).
  const spaceOn = async () => {
    await page.keyboard.down(' ');
    const r = await page.evaluate(() => ({ glyph: window.stemma.session.state.glyph, panning: window.stemma.halves.main.select.panning }));
    await page.keyboard.up(' ');
    return r;
  };
  const kbCell = await page.evaluate(() => { const names = Object.keys(window.stemma.session.font.glyphs), i = names.indexOf(window.stemma.session.state.glyph); return names[i + 1]; });
  await page.keyboard.press('Shift');
  await page.focus(`#glyph-list [data-glyph="${kbCell}"]`);
  const kbSpace = await spaceOn();
  if (kbSpace.glyph !== kbCell || kbSpace.panning) fail(`Space on a cell reached by the keyboard should select it and not pan: ${JSON.stringify(kbSpace)}`);
  else ok('Space on a cell reached by the keyboard selects it and leaves the pan alone');
  const clicked = await page.evaluate(() => { const names = Object.keys(window.stemma.session.font.glyphs), i = names.indexOf(window.stemma.session.state.glyph); return names[i + 1]; });
  await page.click(`#glyph-list [data-glyph="${clicked}"]`);
  await frames();
  const elsewhere = await page.evaluate(() => { const names = Object.keys(window.stemma.session.font.glyphs), i = names.indexOf(window.stemma.session.state.glyph); const n = names[i - 2]; window.stemma.session.canvas.setGlyph(n); return n; });
  await frames();
  const ptSpace = await spaceOn();
  if (ptSpace.glyph !== elsewhere || !ptSpace.panning) fail(`Space on a cell focused by a click should be the canvas's pan, not a select: ${JSON.stringify({ ...ptSpace, clicked, elsewhere })}`);
  else ok('Space on a cell focused by a click is left to the canvas, which pans');

  // A glyph chosen elsewhere (the canvas, ⌘K, the agent) is scrolled to.
  await page.evaluate(() => { document.activeElement?.blur(); });
  const far = await page.evaluate(() => { const names = Object.keys(window.stemma.session.font.glyphs); const n = names[Math.floor(names.length * 0.7)]; window.stemma.session.canvas.setGlyph(n); return n; });
  await frames(3);
  if (!(await inView('#glyph-list', far))) fail(`the glyph chosen elsewhere (${far}) was not scrolled into view`);
  else ok('a glyph chosen elsewhere is scrolled into view and selected');

  // The pane that opens on a far glyph scrolls to it (note 6).
  await page.click('[data-rail="glyphs"]');
  await frames();
  const onOpen = await nameAt(0.9);
  await page.evaluate((n) => window.stemma.session.canvas.setGlyph(n), onOpen);
  await frames();
  await page.click('[data-rail="glyphs"]');
  await frames(4);
  if (!(await inView('#glyph-list', onOpen))) fail(`the pane opened on ${onOpen} without scrolling to it`);
  else ok('the pane that opens on a far glyph scrolls to it');

  // A glyph picked through the filter is scrolled to once the filter is cleared (review of #575).
  const viaFilter = await nameAt(0.8);
  await page.fill('#glyph-filter', viaFilter);
  await frames();
  await page.click(`#glyph-list [data-glyph="${viaFilter}"]`);
  await page.press('#glyph-filter', 'Escape');
  await frames(4);
  if (!(await inView('#glyph-list', viaFilter))) fail(`after clearing the filter, the glyph picked through it (${viaFilter}) was not scrolled into view`);
  else ok('a glyph picked through the filter is scrolled to when the filter is cleared');
  await page.evaluate((n) => window.stemma.session.canvas.setGlyph(n), onOpen); // the Grid checks below open on it
  await frames();

  // The Grid scene: the same cells; Space selects, Enter opens in Letter.
  await page.click('[data-scene="grid"]');
  await frames(3);
  const grid = await page.evaluate(() => ({ cells: document.querySelectorAll('#scene-view [role="gridcell"].grid-cell').length, role: document.querySelector('#scene-view .scene-grid')?.getAttribute('role') }));
  if (grid.role !== 'grid' || !grid.cells || grid.cells > CAP) fail(`Grid ${JSON.stringify(grid)}`);
  else ok(`the Grid draws ${grid.cells} cells`);
  // On arrival the Grid shows the glyph in view (note 6).
  if (!(await inView('#scene-view .scene-grid', onOpen))) fail(`the Grid opened without scrolling to the glyph in view, ${onOpen}`);
  else ok('the Grid scrolls to the glyph in view on arrival');
  const g2 = await page.evaluate(() => Object.keys(window.stemma.session.font.glyphs)[3]);
  await page.evaluate(() => { document.querySelector('#scene-view').scrollTop = 0; });
  await frames(2);
  await page.keyboard.press('Shift');
  await page.focus(`#scene-view [data-glyph="${g2}"]`);
  await page.keyboard.press(' ');
  await frames();
  const space = await page.evaluate(() => ({ scene: window.stemma.session.state.scene, glyph: window.stemma.session.state.glyph }));
  await page.keyboard.press('Enter');
  await frames();
  const enter = await page.evaluate(() => ({ scene: window.stemma.session.state.scene, glyph: window.stemma.session.state.glyph }));
  if (space.scene !== 'grid' || space.glyph !== g2 || enter.scene !== 'letter') fail(`Grid Space ${JSON.stringify(space)}, Enter ${JSON.stringify(enter)}`);
  else ok('in the Grid, Space selects and Enter opens in Letter');

  // A change of master in the Grid keeps its scroll position and the focused cell (findings 2 and 7).
  await page.evaluate(() => window.stemma.session.tools.edit([{ op: 'addAxis', args: { tag: 'wght', minimum: 100, default: 400, maximum: 900 } }, { op: 'addMaster', args: { name: 'Second', location: { wght: 900 } } }], { why: 'a second master' }));
  await page.click('[data-scene="grid"]');
  await frames(3);
  await page.evaluate(() => { const v = document.querySelector('#scene-view'); v.scrollTop = v.scrollHeight / 2; });
  await frames(3);
  const mid2 = await page.evaluate(() => { const v = document.querySelector('#scene-view'), b = v.getBoundingClientRect(); return [...v.querySelectorAll('[role="gridcell"]')].find((c) => c.getBoundingClientRect().top > b.top + b.height / 3)?.dataset.glyph; });
  await page.keyboard.press('Shift');
  await page.focus(`#scene-view [data-glyph="${mid2}"]`);
  const pre = await page.evaluate(() => { document.activeElement.__mark = true; return { top: document.querySelector('#scene-view').scrollTop, masters: window.stemma.session.font.masters.map((m) => m.id), master: window.stemma.session.state.master }; });
  const other = pre.masters.find((m) => m !== pre.master);
  await page.evaluate((m) => window.stemma.session.canvas.setMaster(m), other);
  await frames(3);
  const post = await page.evaluate(() => ({ top: document.querySelector('#scene-view').scrollTop, kept: document.activeElement?.__mark === true, master: window.stemma.session.state.master }));
  if (!other || post.master !== other || Math.abs(post.top - pre.top) > 1 || !post.kept) fail(`a master change in the Grid should keep the scroll and the focused cell: ${JSON.stringify({ pre, post, other })}`);
  else ok('a master change in the Grid keeps its scroll position and the focused cell');

  // Forced colours: the selected cell is a Highlight fill, so it differs from the focused one, which has only the ring
  // (finding 3). The focused cell is the one above, not selected; the selected one is the glyph in view.
  await page.emulateMedia({ forcedColors: 'active' });
  await frames();
  const fc = await page.evaluate(() => {
    const look = (c) => { const st = getComputedStyle(c); return c ? { bg: st.backgroundColor, outline: `${st.outlineStyle} ${st.outlineColor}` } : null; };
    const focusedCell = document.activeElement, sel = document.querySelector('#scene-view [role="gridcell"][aria-selected="true"]');
    return { focused: focusedCell?.getAttribute('aria-selected') === 'false' ? look(focusedCell) : null, selected: sel ? look(sel) : null };
  });
  await page.emulateMedia({ forcedColors: 'none' });
  if (!fc.focused || !fc.selected || fc.focused.bg === fc.selected.bg) fail(`in forced colours a focused cell and the selected cell should differ by more than the ring: ${JSON.stringify(fc)}`);
  else ok(`in forced colours the selected cell is filled (${fc.selected.bg}), the focused one ringed (${fc.focused.outline})`);

  // Outside forced colours a Grid cell shows the shared cell states (the cascade layers keep the Grid's own cell rules
  // in the panes layer with them, docs/design/ui-components.md, Decisions of 21 December 2026): under the pointer its
  // face and edge change, held its face changes again, and the selected cell has the accent edge.
  const gridLook = (sel) => page.evaluate((sel) => { const c = document.querySelector(sel); if (!c) return null; const s = getComputedStyle(c); return { bg: s.backgroundColor, edge: s.borderTopColor, shadow: s.boxShadow }; }, sel);
  const accent = await page.evaluate(() => { const p = document.createElement('i'); p.style.color = 'var(--accent)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; });
  const idle = await page.evaluate(() => [...document.querySelectorAll('#scene-view .grid-cell[aria-selected="false"]')].find((c) => { const r = c.getBoundingClientRect(), v = document.querySelector('#scene-view').getBoundingClientRect(); return r.top > v.top && r.bottom < v.bottom; })?.dataset.glyph);
  const cellSel = `#scene-view .grid-cell[data-glyph="${idle}"]`;
  await page.mouse.move(1, 1);
  await frames();
  const rest = await gridLook(cellSel);
  await page.hover(cellSel);
  await frames();
  const hover = await gridLook(cellSel);
  await page.mouse.down();
  await frames();
  const held = await gridLook(cellSel);
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await frames();
  const chosen = await gridLook('#scene-view .grid-cell[aria-selected="true"]');
  if (!rest || rest.bg === hover.bg || rest.edge === hover.edge || held.bg === hover.bg || !chosen || chosen.edge !== accent || !chosen.shadow.includes(accent))
    fail(`a Grid cell should show hover, held and selected outside forced colours: ${JSON.stringify({ rest, hover, held, chosen, accent })}`);
  else ok('outside forced colours a Grid cell shows its hover face and edge, its held face, and the selected accent edge');

  // A colour label marks its cell in both lists, follows an edit and its undo, and is named.
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setScene?.('grid'); s.tools.edit([{ op: 'setGlyphProperties', args: { glyph: s.state.glyph, label: 4 } }]); });
  await frames(3);
  const labels = () => page.evaluate(() => [...document.querySelectorAll(`[data-glyph="${window.stemma.session.state.glyph}"] .cell-label`)].map((m) => {
    const a = m.getBoundingClientRect(), c = m.closest('[data-glyph]'), b = c.getBoundingClientRect();
    return { name: m.getAttribute('aria-label'), color: getComputedStyle(m).backgroundColor, inside: a.width > 4 && a.left >= b.left && a.top >= b.top && a.right <= b.right && a.bottom <= b.bottom, title: c.title.includes('(light green label)') };
  }));
  const on = await labels();
  await page.evaluate(() => document.getElementById('undo').click());
  await frames(3);
  const off = await labels();
  if (on.length !== 2 || on.some((m) => m.name !== 'light green label' || m.color !== 'rgb(171, 242, 97)' || !m.inside || !m.title) || off.length) fail(`a colour label should mark its cell in the pane and the Grid, and go with undo: ${JSON.stringify({ on, off })}`);
  else ok('a colour label marks its cell in the pane and the Grid, named, and goes with undo');

  // The pane as a list: the header's button makes one column of rows, the glyph in view stays in view, the keys and the
  // filter are the cells' own, only the rows in view are drawn, and a reload keeps the list. Back to cells the same way.
  const listed = await nameAt(0.6), coded = await page.evaluate(() => { const g = window.stemma.session.font.glyphs; return Object.keys(g).find((n) => g[n].unicodes?.length); });
  await page.evaluate((n) => window.stemma.session.canvas.setGlyph(n), listed);
  await frames(4);
  const shape = () => page.evaluate(() => {
    const host = document.querySelector('#glyph-list'), cs = [...host.querySelectorAll('[data-glyph]')];
    const c = host.querySelector('[aria-selected="true"]'), r = c?.getBoundingClientRect(), w = host.getBoundingClientRect().width;
    const code = c?.querySelector('.grid-code'), name = c?.querySelector('.grid-name');
    return { cols: Number(host.getAttribute('aria-colcount')), drawn: cs.length, wide: !!r && Math.abs(r.width - w) < 1, height: Math.round(r?.height ?? 0), inside: !!c && c.scrollWidth <= c.clientWidth && c.scrollHeight <= c.clientHeight, code: code?.textContent ?? null, order: !!code && !!name && code.getBoundingClientRect().left >= name.getBoundingClientRect().right - 1, pressed: document.querySelector('#glyph-as-list').getAttribute('aria-pressed') };
  });
  const asCells = await shape();
  await page.click('#glyph-as-list');
  await frames(4);
  const asList = await shape(), listShows = await inView('#glyph-list', listed);
  if (asCells.cols < 2 || asCells.code !== null || asList.cols !== 1 || !asList.wide || !asList.inside || !asList.order || asList.pressed !== 'true' || asList.drawn < 5 || asList.drawn > CAP || !listShows)
    fail(`the Glyphs pane as a list: ${JSON.stringify({ asCells, asList, listShows })}`);
  else ok(`the Glyphs pane as a list draws ${asList.drawn} rows of ${asList.height} px and keeps the glyph in view`);
  await page.keyboard.press('Shift');
  await page.focus(`#glyph-list [data-glyph="${listed}"]`);
  await page.keyboard.press('ArrowDown');
  const below = await page.evaluate((n) => { const names = Object.keys(window.stemma.session.font.glyphs); return document.activeElement?.dataset.glyph === names[names.indexOf(n) + 1]; }, listed);
  await page.fill('#glyph-filter', listed);
  await frames(4);
  const narrowed = await page.evaluate((n) => { const cs = [...document.querySelectorAll('#glyph-list [data-glyph]')]; return cs.length > 0 && cs.every((c) => c.dataset.glyph.includes(n)); }, listed);
  await page.fill('#glyph-filter', '');
  await frames(4);
  if (!below || !narrowed) fail(`in the list Down should focus the next glyph (${below}) and the filter narrow the rows (${narrowed})`);
  else ok('in the list Down focuses the next glyph and the filter narrows the rows');
  await page.evaluate((n) => window.stemma.session.canvas.setGlyph(n), coded);
  await frames(4);
  const code = (await shape()).code, unicode = await page.evaluate((n) => window.stemma.session.font.glyphs[n].unicodes[0], coded);
  if (code !== `U+${unicode.toString(16).toUpperCase().padStart(4, '0')}`) fail(`the row of ${coded} shows ${code}`); else ok(`a row shows its glyph's code point (${coded}, ${code})`);
  await page.evaluate((n) => window.stemma.session.canvas.setGlyph(n), listed);
  await frames(4);
  // The header stays in place deep in the list, its button on top of the rows, and a move up never leaves a row under it.
  const headNow = () => page.evaluate(() => {
    const p = document.querySelector('#glyph-list').closest('.pane-body'), h = document.querySelector('[data-pane="glyphs"] > .pane-head').getBoundingClientRect();
    const r = document.querySelector('#glyph-as-list').getBoundingClientRect(), a = document.activeElement?.closest('#glyph-list [data-glyph]')?.getBoundingClientRect();
    // Every px of the header's middle line, but the few the pane's resizer covers: rows are positioned, so without a z-index they paint over it.
    const over = []; for (let x = h.left + 1; x < h.right - 8; x += 4) if (!document.elementFromPoint(x, h.top + h.height / 2)?.closest('.pane-head')) over.push(Math.round(x));
    return { scrolled: p.scrollTop, stuck: Math.abs(h.top - p.getBoundingClientRect().top) < 1, reach: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button')?.id === 'glyph-as-list', over: over.length, below: a ? Math.round(a.top - h.bottom) : null, face: getComputedStyle(document.querySelector('[data-pane="glyphs"] > .pane-head')).backgroundColor };
  });
  await page.keyboard.press('Shift');
  await page.focus(`#glyph-list [data-glyph="${listed}"]`);
  const deep = await headNow(), ups = [];
  for (let i = 0; i < 30; i++) { await page.keyboard.press('ArrowUp'); await frames(1); ups.push((await headNow()).below); }
  // A page is the rows seen below the header, which covers more than one row of the list.
  const at = () => page.evaluate(() => Object.keys(window.stemma.session.font.glyphs).indexOf(document.activeElement?.dataset?.glyph));
  const seen = await page.evaluate(() => { const r = [...document.querySelectorAll('#glyph-list > [role="row"]')].map((e) => e.getBoundingClientRect().top).sort((a, b) => a - b); return Math.floor((document.querySelector('#glyph-list').closest('.pane-body').clientHeight - document.querySelector('[data-pane="glyphs"] > .pane-head').offsetHeight) / Math.min(...r.slice(1).map((y, i) => y - r[i]))); });
  const start = await at();
  await page.keyboard.press('PageUp');
  await frames();
  ups.push((await headNow()).below);
  const paged = start - await at();
  if (deep.scrolled < 1000 || !deep.stuck || !deep.reach || deep.over || /, 0\)$|transparent/.test(deep.face)) fail(`deep in the list the header should stay in place over the rows: ${JSON.stringify(deep)}`);
  else if (ups.some((y) => y === null || y < -1)) fail(`moving up in the list left the focused row under the header: ${ups.join(' ')} px below it`);
  else if (paged !== seen) fail(`Page Up in the list moved ${paged} rows, not the ${seen} seen below the header`);
  else ok(`${Math.round(deep.scrolled)} px down the list the header stays in place with its button in reach, and 30 rows and a page up stay clear of it`);
  // Space on the header's button: the button's own when it was reached by the keyboard, the canvas's pan after a click
  // (the decision of 15 December 2026).
  const pressedNow = () => page.getAttribute('#glyph-as-list', 'aria-pressed');
  await page.click('#glyph-as-list');
  await frames();
  const p0 = await pressedNow(), afterClick = await spaceOn(), p1 = await pressedNow();
  await page.focus('#glyph-filter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  const byKeys = await page.evaluate(() => document.activeElement?.id), byKey = await spaceOn(), p2 = await pressedNow();
  await frames(4);
  if (p0 !== 'false' || p1 !== p0 || !afterClick.panning || byKeys !== 'glyph-as-list' || p2 !== 'true' || byKey.panning) fail(`Space on the header's button: ${JSON.stringify({ p0, p1, p2, afterClick, byKeys, byKey })}`);
  else ok('Space presses the button between cells and a list when the keyboard reached it, and pans after a click on it');
  // The filtered count in the narrowest pane: one line, cut before the button, the button inside the pane, all of it in
  // the tooltip.
  await page.evaluate(() => window.stemma.layout.setWidth('left', 160));
  await page.fill('#glyph-filter', '1');
  await frames(4);
  const head = await page.evaluate(() => {
    const c = document.querySelector('[data-pane="glyphs"] .pane-count'), h = c.closest('.pane-head'), box = (e) => e.getBoundingClientRect();
    return { text: c.textContent, title: c.title, lines: Math.round(box(c).height / parseFloat(getComputedStyle(c).lineHeight)), room: c.clientWidth, cut: c.scrollWidth > c.clientWidth && getComputedStyle(c).textOverflow === 'ellipsis',
      gap: box(document.querySelector('#glyph-as-list')).left - box(c).right, inside: box(document.querySelector('#glyph-as-list')).right <= box(document.querySelector('#left-pane')).right && h.scrollWidth <= h.clientWidth };
  });
  await page.fill('#glyph-filter', '');
  await page.evaluate(() => window.stemma.layout.setWidth('left', 240));
  await frames(4);
  if (!/^\d{3,4} of \d{4}$/.test(head.text) || head.title !== head.text || head.lines !== 1 || head.room < 20 || !head.cut || head.gap < 0 || !head.inside) fail(`the filtered count at 160 px: ${JSON.stringify(head)}`);
  else ok(`at 160 px "${head.text}" is cut on one line before the button, the button stays in the pane, and the tooltip has the count whole`);
  const savedList = await page.evaluate(() => JSON.parse(localStorage.getItem('stemma.layout.v1')).glyphList);
  await page.click('#glyph-as-list');
  await frames(4);
  const again = await shape(), cellsShow = await inView('#glyph-list', listed);
  if (savedList !== true || again.cols !== asCells.cols || again.code !== null || again.pressed !== 'false' || !cellsShow) fail(`back to cells: ${JSON.stringify({ savedList, again, cellsShow })}`);
  else ok('the button goes back to cells with the glyph in view, and the choice is saved');
  {
    const other = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await other.addInitScript(() => localStorage.setItem('stemma.layout.v1', JSON.stringify({ rail: 'glyphs', glyphList: true })));
    await other.goto(url);
    await other.waitForSelector('#glyph-list.glyph-cells-list [data-glyph]');
    const open1 = await other.evaluate(() => ({ cols: document.querySelector('#glyph-list').getAttribute('aria-colcount'), pressed: document.querySelector('#glyph-as-list').getAttribute('aria-pressed'), pane: Math.round(document.querySelector('#left-pane').getBoundingClientRect().width), over: [...document.querySelectorAll('#glyph-list [data-glyph]')].some((c) => c.scrollWidth > c.clientWidth) }));
    if (open1.cols !== '1' || open1.pressed !== 'true' || open1.pane !== 208 || open1.over) fail(`a page that opens on a saved list, in a slim pane: ${JSON.stringify(open1)}`);
    else ok('a page opens on the saved list, whole in a 208 px pane');
    // Room for the name: under 200 px the code point goes and the name stays, from 200 px both show, in every row at
    // once whatever the length of its code point; and a name too long for its row ends in an ellipsis.
    await other.evaluate(() => { const s = window.stemma.session; s.tools.edit([['adieresis', 0xe4], ['grinning', 0x1f600], ['plane16', 0x10ffff], ['a.very.long.glyph.name.that.no.row.can.hold', 0xe5]].flatMap(([glyph, u]) => [{ op: 'createGlyph', args: { glyph } }, { op: 'setUnicodes', args: { glyph, unicodes: [u.toString(16).padStart(4, '0')] } }]), { why: 'Names' }); });
    const rowAt = async (px) => {
      await other.evaluate((w) => window.stemma.layout.setWidth('left', w), px);
      await other.waitForTimeout(80);
      return other.evaluate(() => Object.fromEntries(['adieresis', 'grinning', 'plane16', 'a.very.long.glyph.name.that.no.row.can.hold'].map((n) => {
        const c = document.querySelector(`#glyph-list [data-glyph="${CSS.escape(n)}"]`), name = c.querySelector('.grid-name'), code = c.querySelector('.grid-code'), box = c.querySelector('.glyph-row-text').getBoundingClientRect();
        return [n.slice(0, 9), { whole: name.scrollWidth <= name.clientWidth, room: Math.round(name.clientWidth), dots: getComputedStyle(name).textOverflow === 'ellipsis', code: code.getBoundingClientRect().top < box.bottom - 1 && code.getBoundingClientRect().right <= box.right + 1 }];
      })));
    };
    const rows = {}, long = 'a.very.lo', all = (w, f) => Object.values(rows[w]).every(f);
    for (const w of [160, 188, 199, 200, 208]) rows[w] = await rowAt(w);
    const uneven = [160, 188, 199].filter((w) => !all(w, (r) => !r.code)).concat([200, 208].filter((w) => !all(w, (r) => r.code)));
    const cut = [160, 188, 199].filter((w) => ['adieresis', 'grinning', 'plane16'].some((n) => !rows[w][n].whole));
    if (uneven.length || cut.length || Object.values(rows).some((r) => r[long].whole || !r[long].dots || r[long].room < 30))
      fail(`names and code points in a narrow list, code points wrong at ${uneven}, names cut at ${cut}: ${JSON.stringify(rows)}`);
    else ok('under 200 px every row drops its code point and keeps its name, from 200 px every row shows both');
    await other.close();
  }

  if (errors.length) fail(`page errors: ${errors.join('; ')}`);
  await browser.close();
  if (failed) { console.error(`${failed} glyph cells check(s) failed`); process.exitCode = 1; }
  else console.log('ok glyph cells smoke');
})();
