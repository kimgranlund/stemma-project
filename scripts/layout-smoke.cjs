#!/usr/bin/env node
// Screen layout smoke test (docs/design/screen-layout.md). Needs Playwright's
// Chromium and a running server; npm run smoke:timing starts one and runs this, as CI does.
//   node scripts/layout-smoke.cjs [url] [--shots DIR]
// Checks, in the light and the dark theme: the page loads without errors; every
// visible piece of text has 4.5:1 contrast with what is behind it; the rail
// opens and closes its pane; the panes resize within their ranges by pointer
// and by keyboard; the canvas (at least 400 px) and the header (nothing cut off)
// at 1440, 1280, 1024 and 720 px wide with the rail open and closed; the pane fit,
// full at 1048 px, slim from 1047 to 976 and floating at 975, keeping a width the
// person set, with the tool bar inside the canvas; the slim left pane cuts no field;
// a press that slips a pixel and a step at the limit set no width; the limits follow
// the window; a drag changes no fit until it ends, and it and the keys stop where the
// canvas reaches 400 px; the rail's three groups and their Tab order; on a narrow
// window the right pane folds behind the Agent button; ⌘K goes to a glyph and
// runs a command; and a decision arrives as a full card,
// shrinks to a link with an "1 open" chip when the person sends a message,
// and reads "Decided … Undo" once applied. In light, dark and forced colours: an open
// menu is in front of the floating panes, the problem notice and the canvas's edge, and
// the File menu's last row can be reached in a short window; a View menu that is open while the window narrows stays
// inside the canvas, and is watched only while it is open; and in a narrow split half no group runs past the tool bar.
// At 900 px, in both themes: the left pane starts closed and keeps the saved pane for a docked window; Escape on a control
// a floating pane hides folds that pane and keeps focus; and an open menu, ⌘K, a Pen draft, the
// right pane's own Escape, the Width field, a pane's fields (at 560 px) and deselecting on the canvas keep theirs.
// The one-row tool bar check prints "skipped" where the interface font is too wide for it to prove anything.

const { chromium } = require('playwright');
const path = require('node:path');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;

const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };

const { contrastReport } = require('./smoke-contrast.cjs');
const { barVerdict } = require('./smoke-bar.cjs');

async function run(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: scheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  const canvas = () => page.evaluate(() => { const r = document.getElementById('canvas-wrap').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
  const railOpen = () => page.evaluate(() => !document.getElementById('left-pane').hidden);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${scheme}-${name}.png`) }); };

  // The rail: Glyphs is open by default; clicking it again closes the pane, another item opens its own.
  if (!(await railOpen())) fail(`${scheme}: the left pane should start open`);
  await page.click('[data-rail="glyphs"]');
  if (await railOpen()) fail(`${scheme}: clicking Glyphs again should close the pane`);
  await page.click('[data-rail="structure"]');
  const layersShown = await page.isVisible('[data-subpane="layers"]');
  if (!layersShown) fail(`${scheme}: Layers did not open`); else console.log(`ok ${scheme}: the rail opens and closes its pane`);
  await page.click('[data-rail="glyphs"]');

  // Sizes at four window widths.
  for (const width of [1440, 1280, 1024, 720]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(50);
    const open = await canvas();
    await page.click('[data-rail="glyphs"]');
    await page.waitForTimeout(50);
    const closed = await canvas();
    await page.click('[data-rail="glyphs"]');
    const bar = await page.evaluate(() => { const b = document.querySelector('.bar'); return b.scrollWidth - b.clientWidth; });
    const line = `${scheme} ${width}×800: canvas ${open.w}×${open.h} with the rail open, ${closed.w}×${closed.h} closed, header ${bar ? `${bar} px cut off` : 'fits'}`;
    if (open.w < 400 || bar > 0) fail(line); else console.log(`ok ${line}`);
  }

  // The rail's groups: glyph work and font-wide work, labelled, and find, whose one button names it (a labelled group
  // would say Find twice, #749); a line between two, and Tab goes down the rail.
  const groups = await page.evaluate(() => [...document.querySelectorAll('.rail [data-rail-group]')].map((g) => ({
    label: g.getAttribute('aria-label'), role: g.getAttribute('role'), items: [...g.querySelectorAll('[data-rail]')].map((b) => b.dataset.rail), line: parseFloat(getComputedStyle(g).borderTopWidth),
  })));
  const order = ['glyphs', 'selection', 'structure', 'metrics', 'designspace', 'features', 'find'];
  // Reached by the keyboard, from the header's last button: the rail's buttons were clicked above, and Tab on a
  // control focused by a click steps through points instead (src/canvas/selectTool.js).
  await page.keyboard.press('Shift');
  await page.evaluate(() => [...document.querySelectorAll('header.bar button')].filter((b) => b.offsetParent).at(-1).focus());
  const tabbed = [];
  for (let i = 0; i < order.length; i++) { await page.keyboard.press('Tab'); tabbed.push(await page.evaluate(() => document.activeElement?.dataset.rail ?? null)); }
  const groupsOk = JSON.stringify(groups.map((g) => [g.role, g.label, g.items])) === JSON.stringify([['group', 'Glyph work', order.slice(0, 4)], ['group', 'Font-wide work', order.slice(4, 6)], [null, null, ['find']]])
    && groups[0].line === 0 && groups[1].line > 0 && groups[2].line > 0;
  if (!groupsOk || JSON.stringify(tabbed) !== JSON.stringify(order)) fail(`${scheme}: rail groups ${JSON.stringify(groups)}, Tab order ${tabbed.join(' ')}`);
  else console.log(`ok ${scheme}: the rail groups ${groups.map((g) => `${g.label ?? g.items[0]} (${g.items.length})`).join(', ')}, a line between groups, and Tab goes ${tabbed.join(', ')}`);

  // The pane fit (paneFit in src/ui/layout.js): full over 1047 px, then slim (each pane the person has not dragged at
  // its slim width, both still beside the canvas), then float under 976 px.
  const fitAt = async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(60);
    return page.evaluate(() => {
      const w = (id) => Math.round(document.getElementById(id).getBoundingClientRect().width);
      const L = document.getElementById('layout');
      const c = document.getElementById('canvas-wrap').getBoundingClientRect(), a = document.querySelector('#canvas-wrap > .axis-bar')?.getBoundingClientRect();
      const bar = document.querySelector('.bar');
      return { fit: L.dataset.paneFit, narrow: L.classList.contains('narrow'), left: w('left-pane'), right: w('right-pane'), canvas: w('canvas-wrap'), barInside: !!a && (a.left >= c.left && a.right <= c.right), head: bar.scrollWidth - bar.clientWidth };
    });
  };
  const fits = { 1048: await fitAt(1048), 1047: await fitAt(1047), 1000: await fitAt(1000), 976: await fitAt(976), 975: await fitAt(975) };
  const want = { 1048: ['full', 240, 360], 1047: ['slim', 208, 320], 1000: ['slim', 208, 320], 976: ['slim', 208, 320], 975: ['float', 240] };
  const fitBad = Object.entries(want).filter(([w, [fit, left, right]]) => {
    const f = fits[w];
    return f.fit !== fit || f.narrow !== (fit === 'float') || f.left !== left || (right !== undefined && f.right !== right) || (fit !== 'float' && (f.canvas < 400 || !f.barInside)) || f.head > 0;
  });
  if (fitBad.length) fail(`${scheme}: pane fit ${JSON.stringify(fits)}`);
  else console.log(`ok ${scheme}: the panes stand full at 1048 px, slim at 1047 to 976 (canvas ${fits[1000].canvas} px at 1000, ${fits[976].canvas} at 976), and float at 975; the tool bar stays inside the canvas and the header fits`);
  await fitAt(1000);
  // The slim left pane cuts no field: the Recipes tab's example recipes wrap, and the Spacing and Alternates fields
  // show their values whole (what ran past the pane or was cut when it was measured; screen-layout.md, 21 December 2026).
  await page.evaluate(() => stemma.layout.openPane('recipes'));
  await page.waitForTimeout(80);
  const recipesOver = await page.evaluate(() => { const l = document.querySelector('.recipe-list'); return l.scrollWidth - l.clientWidth; });
  const cut = {};
  for (const id of ['spacing', 'alternates']) {
    await page.evaluate((pane) => stemma.layout.openPane(pane), id);
    await page.waitForTimeout(80);
    cut[id] = await page.evaluate((pane) => { const f = [...document.querySelectorAll(`#left-pane [data-subpane="${pane}"] input:not([type="checkbox"])`)].filter((e) => e.value && e.getClientRects().length); return f.length ? Math.max(...f.map((e) => e.scrollWidth - e.clientWidth)) : null; }, id);
  }
  const fieldsOver = Object.values(cut).some((px) => px === null || px > 1);
  await page.evaluate(() => stemma.layout.openPane('glyphs'));
  if (recipesOver > 1 || fieldsOver) fail(`${scheme}: the slim left pane cuts Recipes by ${recipesOver} px and fields by ${JSON.stringify(cut)} px (null: no field shown)`);
  else console.log(`ok ${scheme}: the slim left pane cuts neither the example recipes nor the Spacing and Alternates fields`);
  // A press on the edge that slips a pixel is not a drag: the width is not counted as set.
  const grip = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.move(grip.x + 3, grip.y + 200);
  await page.mouse.down();
  await page.mouse.move(grip.x + 4, grip.y + 206, { steps: 3 });
  await page.mouse.up();
  const slipped = await page.evaluate(() => ({ ...stemma.layout.state.sized, left: stemma.layout.state.sized.left, px: stemma.layout.state.left, now: document.querySelector('[data-resize="left"]').getAttribute('aria-valuenow') }));
  if (slipped.left || slipped.px !== 240 || slipped.now !== '208') fail(`${scheme}: a press that slipped 1 px set the width: ${JSON.stringify(slipped)}`);
  else console.log(`ok ${scheme}: a press on the left edge that slips a pixel sets no width, and the edge says 208, the width drawn`);
  // A step at the limit gives the width already shown, so it sets nothing: at 976 px the slim left pane's 208 px is the
  // widest it can be. The limits follow the window also while the fit stays slim.
  const limits = {};
  for (const width of [976, 1000, 1010]) limits[width] = { fit: (await fitAt(width)).fit, left: await page.getAttribute('[data-resize="left"]', 'aria-valuemax'), right: await page.getAttribute('[data-resize="right"]', 'aria-valuemax') };
  await fitAt(976);
  await page.focus('[data-resize="left"]');
  await page.keyboard.press('ArrowRight');
  const still = await page.evaluate(() => ({ set: stemma.layout.state.sized.left, px: stemma.layout.state.left, now: document.querySelector('[data-resize="left"]').getAttribute('aria-valuenow') }));
  if (JSON.stringify(limits) !== JSON.stringify({ 976: { fit: 'slim', left: '208', right: '320' }, 1000: { fit: 'slim', left: '232', right: '344' }, 1010: { fit: 'slim', left: '242', right: '354' } })) fail(`${scheme}: the limits should follow the window in a slim fit: ${JSON.stringify(limits)}`);
  else if (still.set || still.px !== 240 || still.now !== '208') fail(`${scheme}: a step to the width already shown set it: ${JSON.stringify(still)}`);
  else console.log(`ok ${scheme}: the limits follow the window while the fit stays slim, and a step to the width already shown sets nothing`);
  await fitAt(1000);
  // A width the person set is kept: one keyboard step on the slim left pane, and it stays 216 px at any fit.
  await page.focus('[data-resize="left"]');
  await page.keyboard.press('ArrowRight');
  const kept = { 1000: await fitAt(1000), 1010: await fitAt(1010), 1040: await fitAt(1040) };
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('stemma.layout.v1')));
  if (kept[1000].left !== 216 || kept[1010].left !== 216 || kept[1010].right !== 320 || kept[1040].fit !== 'full' || kept[1040].left !== 216 || kept[1040].right !== 360 || !stored.sized.left || stored.sized.right || stored.right !== 360) {
    fail(`${scheme}: a set width ${JSON.stringify(kept)}, saved ${JSON.stringify(stored)}`);
  } else console.log(`ok ${scheme}: a width the person set stays 216 px through slim and full, the slim right pane takes its saved 360 again once 216 + 360 fit (1040 px)`);
  // No fit changes during a drag: at 1040 px the right pane keeps its 360 px while the left goes from 216 to its limit of
  // 272, so the canvas is 360 px until the release slims the right pane and gives it 400 again.
  const parts = () => page.evaluate(() => { const w = (id) => Math.round(document.getElementById(id).getBoundingClientRect().width); return { fit: document.getElementById('layout').dataset.paneFit, left: w('left-pane'), right: w('right-pane'), canvas: w('canvas-wrap') }; });
  const from = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.move(from.x + 3, from.y + 200);
  await page.mouse.down();
  await page.mouse.move(from.x + 103, from.y + 200, { steps: 4 });
  const during = await parts();
  await page.mouse.up();
  const after = await parts();
  if (JSON.stringify([during, after]) !== JSON.stringify([{ fit: 'full', left: 272, right: 360, canvas: 360 }, { fit: 'slim', left: 272, right: 320, canvas: 400 }])) fail(`${scheme}: a drag at 1040 px should fit the panes when it ends, not before: ${JSON.stringify({ during, after })}`);
  else console.log(`ok ${scheme}: a drag at 1040 px changes no fit until it ends, when the right pane slims and the canvas has 400 px again`);
  await page.evaluate(() => stemma.layout.setWidth('left', 216));
  // A resize stops where the canvas reaches 400 px: neither End nor a long drag floats the panes, so the pane being
  // resized never vanishes. At 1000 px the left pane can reach 232 px beside a slim right one, and the right 336 beside it.
  await fitAt(1000);
  const edgeAt = (side) => page.evaluate((s) => { const e = document.querySelector(`[data-resize="${s}"]`); return { fit: document.getElementById('layout').dataset.paneFit, now: e.getAttribute('aria-valuenow'), max: e.getAttribute('aria-valuemax'), focus: document.activeElement === e, canvas: Math.round(document.getElementById('canvas-wrap').getBoundingClientRect().width) }; }, side);
  await page.focus('[data-resize="left"]');
  await page.keyboard.press('End');
  const byKey = await edgeAt('left');
  await page.evaluate(() => stemma.layout.setWidth('left', 216));
  const edge = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.move(edge.x + 3, edge.y + 200);
  await page.mouse.down();
  await page.mouse.move(edge.x + 200, edge.y + 200, { steps: 4 });
  await page.mouse.up();
  const byDrag = await edgeAt('left');
  await page.evaluate(() => stemma.layout.setWidth('left', 216));
  await page.focus('[data-resize="right"]');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
  const right6 = await edgeAt('right');
  if (byKey.fit === 'float' || byKey.now !== '232' || byKey.max !== '232' || !byKey.focus || byKey.canvas !== 400) fail(`${scheme}: End on the left edge at 1000 px: ${JSON.stringify(byKey)}`);
  else if (byDrag.fit === 'float' || byDrag.now !== '232') fail(`${scheme}: a long drag at 1000 px: ${JSON.stringify(byDrag)}`);
  else if (right6.fit === 'float' || right6.now !== '336' || !right6.focus || right6.canvas !== 400) fail(`${scheme}: six steps wider on the right edge at 1000 px: ${JSON.stringify(right6)}`);
  else console.log(`ok ${scheme}: at 1000 px End and a long drag stop at 232 px and the right pane at 336, each beside a 400 px canvas, and the edge keeps focus`);
  // The tool bar is one row between the panes at their start widths in a 1280 px window, while its parts fit there on one
  // (a machine whose interface font is as wide as Verdana needs two). A page with no saved layout has those widths;
  // nothing in the app puts a width that was set back.
  await page.evaluate(() => localStorage.removeItem('stemma.layout.v1'));
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  await fitAt(1280);
  const bar = await page.evaluate(() => {
    const el = document.querySelector('#canvas-wrap > .axis-bar'), css = getComputedStyle(el);
    // The View menu's element is display: contents, so its button is the part.
    const parts = [...el.children].flatMap((e) => (getComputedStyle(e).display === 'contents' ? [...e.children] : [e])).filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect());
    const px = (name) => parseFloat(css.getPropertyValue(name)) || 0;
    return {
      rows: new Set(parts.map((r) => Math.round((r.top + r.bottom) / 20))).size,
      needs: Math.ceil(parts.reduce((sum, r) => sum + r.width, 0) + (parts.length - 1) * px('column-gap') + 2 * (px('padding-left') + px('border-left-width'))),
      room: Math.floor(el.parentElement.clientWidth - 2 * px('--inset')),
    };
  });
  const { verdict, says } = barVerdict(bar);
  if (verdict === 'fail') fail(`${scheme} 1280 px: ${says}`);
  else console.log(`${verdict === 'skip' ? 'skipped' : 'ok'} ${scheme} 1280 px: ${says}`);

  // Narrow windows: the panes float, and the right pane opens from the Agent button and closes with Escape.
  await page.setViewportSize({ width: 720, height: 800 });
  await page.waitForTimeout(80);
  const shown = () => page.evaluate(() => getComputedStyle(document.getElementById('right-pane')).display !== 'none');
  const folded = !(await shown()) && await page.isVisible('#agent-toggle');
  await page.click('#agent-toggle');
  await page.waitForTimeout(80);
  const opened = await shown();
  const paneW = await page.evaluate(() => Math.round(document.getElementById('right-pane').getBoundingClientRect().width));
  await page.focus('#tab-chat');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(80);
  const closedAgain = !(await shown());
  await page.evaluate(() => stemma.layout.selectTab('problems'));
  const byTab = await shown();
  await page.click('#agent-toggle');
  await page.evaluate(() => stemma.layout.selectTab('chat'));
  if (!folded || !opened || paneW < 280 || !closedAgain || !byTab) fail(`${scheme} 720: right pane folded ${folded}, opened ${opened} (${paneW} px), closed by Escape ${closedAgain}, shown by a tab request ${byTab}`);
  else console.log(`ok ${scheme} 720: the right pane folds away, opens ${paneW} px wide from Agent, closes with Escape, and a tab request shows it`);
  await page.click('#agent-toggle');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(80);

  // ⌘K: a glyph, a command, then Escape.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('o');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  const went = await page.evaluate(() => ({ glyph: stemma.session.state.glyph, open: document.getElementById('cmdk').open }));
  await page.keyboard.press('Control+k');
  await page.keyboard.type('scene');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  const ran = await page.evaluate(() => ({ out: document.getElementById('cmdk-out').textContent, open: document.getElementById('cmdk').open }));
  for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) console.error('FAIL', `${scheme} ⌘K: ${r.sel} "${r.text}" ${r.ratio}:1`);
  await page.keyboard.press('Escape');
  const shut = await page.evaluate(() => !document.getElementById('cmdk').open);
  await page.evaluate(() => stemma.session.canvas.setGlyph('n'));
  if (went.glyph !== 'o' || went.open || !/"scene": "letter"/.test(ran.out) || !ran.open || !shut) fail(`${scheme} ⌘K: went ${JSON.stringify(went)}, ran ${JSON.stringify(ran).slice(0, 120)}, closed ${shut}`);
  else console.log(`ok ${scheme} ⌘K: Enter on o goes to the glyph, a command shows its result, Escape closes`);

  // Resizing: a pointer drag on the left edge, then the keyboard on the right one, both clamped.
  const sep = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.move(sep.x + 3, sep.y + 200);
  await page.mouse.down();
  await page.mouse.move(sep.x + 400, sep.y + 200, { steps: 5 });
  await page.mouse.up();
  const leftW = await page.evaluate(() => Math.round(document.getElementById('left-pane').getBoundingClientRect().width));
  await page.focus('[data-resize="right"]');
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowRight');
  const rightW = await page.evaluate(() => Math.round(document.getElementById('right-pane').getBoundingClientRect().width));
  if (leftW !== 360 || rightW !== 280) fail(`${scheme}: resize clamps, left ${leftW} (want 360), right ${rightW} (want 280)`);
  else console.log(`ok ${scheme}: panes resize and stop at their limits (left ${leftW}, right ${rightW})`);
  await page.keyboard.press('End');
  await page.evaluate(() => { stemma.layout.setWidth('left', 240); stemma.layout.setWidth('right', 360); });

  // A decision: full card, then a link and a chip once the person sends anything, then Decided with Undo.
  await page.evaluate(() => stemma.run('propose nudge ids=n3 dx=4 dy=0 -- Widen the stem'));
  await page.waitForSelector('#chat .decision.full');
  await shot('decision-full');
  await page.fill('#chat textarea', '/status');
  await page.press('#chat textarea', 'Enter');
  await page.waitForSelector('#chat .decision.link.open');
  const chip = await page.textContent('[data-open-chips]');
  const badge = await page.textContent('[data-badge="decisions"]');
  if (!/1 open/.test(chip) || badge.trim() !== '1') fail(`${scheme}: chip "${chip}", Decisions badge "${badge}"`);
  else console.log(`ok ${scheme}: the card shrank to a link; chip "${chip.trim()}", Decisions shows ${badge}`);
  await shot('decision-link');
  await page.click('[data-open-chips] .chip');
  await page.click('#chat .decision.full [data-act="accept"]');
  await page.waitForSelector('#chat .decision.decided [data-act="undo"]');
  const decided = await page.textContent('#chat .decision.decided');
  if (!/^Decided: Widen the stem/.test(decided.trim())) fail(`${scheme}: decided line "${decided}"`);
  else console.log(`ok ${scheme}: "${decided.trim()}"`);
  await page.click('#chat .decision.decided [data-act="undo"]');
  await page.waitForSelector('#chat .decision.undone');
  console.log(`ok ${scheme}: Undo from the link undid the step ("${(await page.textContent('#chat .decision.undone')).trim()}")`);

  // Contrast in each tab and pane.
  const low = [];
  for (const tab of ['chat', 'decisions', 'changes', 'problems']) {
    await page.click(`#tab-${tab}`);
    for (const rail of ['glyphs', 'selection', 'structure', 'metrics', 'designspace', 'features', 'find']) {
      await page.click(`[data-rail="${rail}"]`);
      if (!(await railOpen())) await page.click(`[data-rail="${rail}"]`);
      await page.evaluate(() => stemma.session.canvas.setSelection(['n2']));
      for (const r of await page.evaluate(contrastReport)) if (r.ratio < 4.5) low.push(`${r.sel} "${r.text}" ${r.ratio}:1`);
    }
  }
  await page.click('#tab-chat');
  await page.click('[data-rail="glyphs"]');
  const lowUnique = [...new Set(low)];
  if (lowUnique.length) fail(`${scheme}: text under 4.5:1:\n  ${lowUnique.join('\n  ')}`);
  else console.log(`ok ${scheme}: all visible text at 4.5:1 or more`);
  await shot('layout');

  if (errors.length) fail(`${scheme}: page errors: ${errors.join(' | ')}`); else console.log(`ok ${scheme}: no page errors`);
  await context.close();
}

/**
 * What stands in front (docs/design/screen-layout.md): in a grid of points over an open menu, what is hit there that is
 * not the menu. Empty when the whole menu shows and takes the pointer.
 */
const coveredBy = (page, menu) => page.evaluate((menu) => {
  const list = document.querySelector(`[data-menu="${menu}"] .menu-items`), r = list.getBoundingClientRect();
  if (!r.width || !r.height) return ['the menu does not show'];
  const by = new Set();
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
    const hit = document.elementFromPoint(r.left + 3 + (r.width - 6) * i / 10, r.top + 3 + (r.height - 6) * j / 10);
    if (!hit) by.add('the edge of the window');
    else if (!list.contains(hit)) by.add(hit.closest('[id]')?.id || hit.className || hit.localName);
  }
  return [...by];
}, menu);

async function menus(browser, name, options) {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, ...options });
  const page = await context.newPage();
  // How many observers watch each element's size, to see that a menu's goes when it closes.
  await page.addInitScript(() => {
    const seen = window.watching = new Map(), Native = window.ResizeObserver;
    window.ResizeObserver = class extends Native {
      #on = new Set();
      observe(el, o) { if (!this.#on.has(el)) { this.#on.add(el); seen.set(el, (seen.get(el) ?? 0) + 1); } super.observe(el, o); }
      unobserve(el) { if (this.#on.delete(el)) seen.set(el, seen.get(el) - 1); super.unobserve(el); }
      disconnect() { for (const el of this.#on) seen.set(el, seen.get(el) - 1); this.#on.clear(); super.disconnect(); }
    };
  });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  // Two frames, so the toggle event that places a menu has run, and so has the pane fit after a resize.
  const settle = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))); }));
  const size = async (width, height, fit) => {
    await page.setViewportSize({ width, height });
    await page.waitForFunction((fit) => document.getElementById('layout').dataset.paneFit === fit, fit);
    await settle();
  };
  const only = async (menu) => {
    await page.evaluate((menu) => { for (const d of document.querySelectorAll('details.menu')) d.open = d.dataset.menu === menu; }, menu);
    await settle();
  };
  const bad = [];
  const look = async (menu, where) => { await only(menu); const by = await coveredBy(page, menu); if (by.length) bad.push(`${where}, the ${menu} menu is behind or cut by ${by.join(', ')}`); };
  const notice = (shown) => page.evaluate((shown) => { const n = document.getElementById('problem-notice'); n.querySelector('[data-text]').textContent = 'A problem to read about here'; n.hidden = !shown; }, shown);
  // The left pane floats at 900 px, where it starts closed, then the right one over the View menu too (it is opened there
  // by the keyboard).
  await page.evaluate(() => stemma.layout.openPane('glyphs'));
  await look('app', '900 px');
  if (shots) await page.screenshot({ path: path.join(shots, `${name}-file-menu.png`) });
  await notice(true);
  await look('view', '900 px with a notice');
  await notice(false);
  await only('');
  await page.click('#agent-toggle');
  await look('view', '900 px with the agent open');
  await only('');
  await page.click('#agent-toggle');
  // A short window: the File menu ends inside it, and its last row comes into view when the keyboard reaches it.
  await size(900, 420, 'float');
  await look('app', '900 × 420');
  await page.focus('[data-menu="app"] > summary');
  await page.keyboard.press('ArrowUp');
  const last = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return { inMenu: !!document.activeElement.closest('[data-menu="app"] .menu-items'), bottom: Math.round(r.bottom), window: innerHeight }; });
  if (!last.inMenu || last.bottom > last.window) bad.push(`900 × 420, the File menu's last row is out of reach of the keyboard: ${JSON.stringify(last)}`);
  // And of the wheel, which scrolls the menu and not the page. The menu grows when the project list arrives, up to half a
  // second after it opens, so a wheel that came too soon is given again.
  await only('');
  await page.evaluate(() => { document.querySelector('[data-menu="app"] .menu-items').scrollTop = 0; scrollTo(0, 0); });
  await only('app');
  const box = await page.locator('[data-menu="app"] .menu-items').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 40);
  const wheeled = () => page.evaluate(() => { const rows = [...document.querySelectorAll('[data-menu="app"] .menu-items :is(button, label, a)')].filter((r) => r.getClientRects().length); return { page: Math.round(scrollY), bottom: Math.round(rows.at(-1).getBoundingClientRect().bottom), window: innerHeight }; });
  let end = { page: 0, bottom: Infinity, window: 0 };
  for (let i = 0; i < 20 && end.bottom > end.window && end.page === 0; i++) { await page.mouse.wheel(0, 2000); await page.waitForTimeout(100); end = await wheeled(); }
  if (end.page !== 0 || end.bottom > end.window) bad.push(`900 × 420, the wheel over the File menu does not bring its last row into the window, or moves the page: ${JSON.stringify(end)}`);
  // Open while the window narrows, and never opened again: the View menu follows, and nothing watches once it closes.
  await only('');
  await size(1600, 800, 'full');
  const watched = () => page.evaluate(() => window.watching.get(document.getElementById('canvas-wrap')) ?? 0);
  const before = await watched();
  await only('view');
  const during = await watched();
  for (const width of [1280, 1140]) {
    await size(width, 800, 'full');
    const by = await coveredBy(page, 'view');
    if (by.length) bad.push(`narrowed from 1600 to ${width} px with the View menu open, it is behind or cut by ${by.join(', ')}`);
  }
  await only('');
  const after = await watched();
  if (during !== before + 1 || after !== before) bad.push(`the canvas's size should be watched once more only while the View menu is open: ${before} before, ${during} open, ${after} closed`);
  // Beside the canvas: the View menu's far end stays inside it, in either half.
  await only('');
  await size(1280, 800, 'full');
  await look('view', '1280 px');
  await only('');
  await page.evaluate(() => { stemma.run('scene proof'); stemma.run('scene split letter'); });
  await settle();
  await look('view', '1280 px in the split half');
  // The bar moves to the other half with its menu open (no toggle fires): the menu is placed again there.
  await only('');
  await page.evaluate(() => { stemma.run('scene split off'); stemma.run('scene letter'); });
  await size(1600, 800, 'full');
  await only('view');
  await page.evaluate(() => { stemma.run('scene proof'); stemma.run('scene split letter'); });
  await size(1280, 800, 'full');
  const moved = await page.evaluate(() => ({ open: document.querySelector('[data-menu="view"]').open, half: document.querySelector('.axis-bar').parentElement.id }));
  const cutBy = await coveredBy(page, 'view');
  if (!moved.open || moved.half !== 'split-half' || cutBy.length) bad.push(`the View menu, open as the tool bar moved to the split half, is behind or cut by ${cutBy.join(', ')} (${JSON.stringify(moved)})`);
  // No group of the bar runs past its sides where the half is narrower than the tools.
  await only('');
  for (const width of [1280, 1048]) {
    await size(width, 800, 'full');
    const past = await page.evaluate(() => {
      const bar = document.querySelector('.axis-bar'), b = bar.getBoundingClientRect();
      const parts = [...bar.querySelectorAll('button, summary, .segmented, label')].filter((e) => e.getClientRects().length && !e.closest('.menu-items'));
      return { half: bar.parentElement.id, count: parts.length, px: Math.round(Math.max(...parts.map((e) => { const r = e.getBoundingClientRect(); return Math.max(b.left - r.left, r.right - b.right); }))) };
    });
    if (past.half !== 'split-half' || !past.count || past.px > 0) bad.push(`${width} px, a part of the tool bar runs ${past.px} px past its side in ${past.half}`);
  }
  if (bad.length) fail(`${name}: ${bad.join('; ')}`);
  else console.log(`ok ${name}: the File and View menus stand in front of the floating panes, the notice and the canvas's edge, the File menu scrolls to its last row at 420 px high, an open View menu follows its canvas, and no part runs past the tool bar in a narrow half`);
  await context.close();
}

/**
 * A control hidden under a floating pane (WCAG 2.2, 2.4.11; docs/design/screen-layout.md, 22 December 2026), and how the
 * left pane starts where it floats.
 */
async function coveredControls(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, colorScheme: scheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bad = [];
  const check = (ok, what, got) => { if (!ok) bad.push(`${what}: ${JSON.stringify(got)}`); };
  const ready = () => page.waitForFunction(() => window.stemma?.chat);
  const size = async (width, fit) => {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction(([width, fit]) => innerWidth === width && document.getElementById('layout').dataset.paneFit === fit, [width, fit]);
  };
  const panes = () => page.evaluate(() => ({
    left: !document.getElementById('left-pane').hidden,
    rail: document.querySelector('[data-rail][aria-expanded="true"]')?.dataset.rail ?? null,
    right: getComputedStyle(document.getElementById('right-pane')).display !== 'none',
    agent: document.getElementById('agent-toggle').getAttribute('aria-expanded') === 'true',
    saved: JSON.parse(localStorage.getItem('stemma.layout.v1')).rail,
  }));
  /** The parts in front of the focused control, over a grid of points: only itself when it shows whole. */
  const focused = () => page.evaluate(() => {
    const e = document.activeElement, r = e.getBoundingClientRect(), by = new Set();
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 4; j++) {
      const hit = document.elementFromPoint(r.left + 2 + (r.width - 4) * i / 8, r.top + 2 + (r.height - 4) * j / 4);
      by.add(e.contains(hit) ? 'itself' : hit?.closest('#left-pane, #right-pane')?.id ?? 'other');
    }
    return { same: e === window.watchedControl, by: [...by].sort() };
  });
  /** Reach a control with Tab, from the start of the canvas's chrome, and remember it. */
  const tabTo = async (selector) => {
    await page.keyboard.press('Shift'); // the focus is the keyboard's, so Tab moves it (src/ui/controls.js)
    await page.focus('[data-rail="find"]');
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      if (await page.evaluate((s) => { window.watchedControl = document.activeElement; return document.activeElement.matches(s); }, selector)) return;
    }
    bad.push(`Tab never reached ${selector}`);
  };
  const select = () => page.evaluate(() => stemma.session.canvas.setSelection(['n2']));
  const selected = () => page.evaluate(() => stemma.session.state.selection.size);
  const agent = async (on) => { if ((await panes()).agent !== on) await page.click('#agent-toggle'); };
  const rail = (name) => page.evaluate((name) => stemma.layout.openPane(name), name);
  const hiddenBy = (id) => (f) => f.by.length === 1 && f.by[0] === id;
  const shows = (f) => f.same && f.by.includes('itself') && !f.by.some((id) => /pane/.test(id));

  // The left pane starts closed where it floats, and open where it is docked, whatever was saved.
  await page.goto(url);
  await ready();
  let p = await panes();
  check(!p.left && p.rail === null && p.saved === 'glyphs', 'first load at 900 px, the left pane should start closed and Glyphs stay the saved pane', p);
  await size(1280, 'full');
  p = await panes();
  check(p.left && p.rail === 'glyphs', 'widened to 1280 px untouched, the saved pane should open', p);
  await size(900, 'float');
  p = await panes();
  check(p.left && p.rail === 'glyphs', 'narrowed to 900 px, an open pane should stay open', p);
  await page.reload();
  await ready();
  p = await panes();
  check(!p.left && p.saved === 'glyphs', 'loaded again at 900 px', p);
  await size(1280, 'full');
  await page.reload();
  await ready();
  p = await panes();
  check(p.left && p.rail === 'glyphs', 'loaded at 1280 px after 900', p);
  await size(900, 'float');
  await page.reload();
  await ready();
  await page.click('[data-rail="selection"]');
  await page.click('[data-rail="selection"]');
  await size(1280, 'full');
  p = await panes();
  check(!p.left && p.saved === null, 'closed by the person at 900 px, the pane should stay closed at 1280', p);
  await size(900, 'float');

  // Escape on a control the right pane hides: that pane folds, the left one stays, focus and the selection stay.
  await rail('glyphs');
  await agent(true);
  await select();
  const view = '[data-menu="view"] > summary';
  await tabTo(view);
  let f = await focused();
  check(hiddenBy('right-pane')(f), 'View should start hidden under the right pane', f);
  await page.keyboard.press('Escape');
  f = await focused(); p = await panes();
  check(shows(f) && !p.right && !p.agent && p.left && await selected() === 1, 'Escape on View under the right pane', { f, p, selected: await selected() });
  await page.keyboard.press('Escape');
  check(await selected() === 0 && (await panes()).left, 'the next Escape on View should deselect, and fold nothing', { selected: await selected(), p: await panes() });
  // The left pane, over the pressed tool.
  const tool = '.axis-bar [aria-label="Tool"] button';
  await select();
  await tabTo(tool);
  f = await focused();
  check(hiddenBy('left-pane')(f), 'the pressed tool should start hidden under the left pane', f);
  await page.keyboard.press('Escape');
  f = await focused(); p = await panes();
  check(shows(f) && !p.left && p.rail === null && p.saved === null && await selected() === 1, 'Escape on the tool under the left pane', { f, p, selected: await selected() });
  // The canvas's Width field, under the right pane: Escape puts the width back and leaves the field, and the pane stays. It
  // says the pane listens after the field, not before it.
  await page.evaluate(() => stemma.session.canvas.setSelection(['n1', 'n2', 'n3']));
  await agent(true);
  const widthField = '#bounds-control [data-axis="width"]';
  await page.waitForSelector(widthField, { state: 'visible' });
  const width = await page.inputValue(widthField);
  await page.focus(widthField);
  await page.keyboard.type('7');
  f = await focused();
  check(hiddenBy('right-pane')(f), 'the Width field should start hidden under the right pane', f);
  await page.keyboard.press('Escape');
  p = await panes();
  check(p.right && await page.inputValue(widthField) === width && await selected() === 3, 'Escape in the Width field should put the width back alone', { p, width, now: await page.inputValue(widthField), selected: await selected() });
  await select();
  // The problem notice's Report button.
  await page.evaluate(() => { const n = document.getElementById('problem-notice'); n.querySelector('[data-text]').textContent = 'A problem to read about here, long enough to fill the notice'; n.hidden = false; });
  await agent(true);
  await tabTo('#problem-notice button');
  f = await focused();
  check(hiddenBy('right-pane')(f), "the notice's button should start hidden under the right pane", f);
  await page.keyboard.press('Escape');
  f = await focused();
  check(shows(f) && !(await panes()).right, "Escape on the notice's button", f);
  await page.evaluate(() => { document.getElementById('problem-notice').hidden = true; });

  // Escape's other meanings, each with a floating pane open. An open menu closes first, over a hidden View button.
  await agent(true);
  await tabTo(view);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.closest('[data-menu="view"] .menu-items'));
  await page.keyboard.press('Escape');
  const menu = await page.evaluate(() => document.querySelector('[data-menu="view"]').open);
  check(!menu && (await panes()).right && (await focused()).same, 'Escape in the View menu should close it alone', { menu, p: await panes() });
  // ⌘K, opened from the hidden button.
  await page.keyboard.press('Control+k');
  await page.waitForFunction(() => document.getElementById('cmdk').open);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('cmdk').open);
  check((await panes()).right, 'Escape in ⌘K should fold no pane', await panes());
  // A Pen draft, with a hidden control focused.
  await page.evaluate(() => stemma.run('view --tool pen'));
  await page.waitForFunction(() => /Pen/.test(document.querySelector('#tool-palette [aria-pressed="true"]')?.title ?? ''));
  const spot = await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return { x: r.left + 300, y: r.top + 60 }; });
  await page.mouse.click(spot.x, spot.y);
  await tabTo(view);
  await page.keyboard.press('Escape');
  check((await panes()).right, 'Escape with a Pen draft should cancel the draft and fold no pane', await panes());
  await page.keyboard.press('Escape');
  check(!(await panes()).right, 'the Escape after the draft should fold the pane', await panes());
  await page.evaluate(() => stemma.run('view --tool select'));
  // On a control that shows, and on the page, Escape deselects.
  await agent(true);
  await select();
  await page.focus('[data-rail="find"]');
  await page.keyboard.press('Escape');
  check(await selected() === 0 && (await panes()).right, 'Escape on a rail button that shows should deselect and fold nothing', { selected: await selected(), p: await panes() });
  // In the right pane it closes the pane and goes to Agent.
  await page.focus('#tab-chat');
  await page.keyboard.press('Escape');
  p = await panes();
  check(!p.right && await page.evaluate(() => document.activeElement.id) === 'agent-toggle', 'Escape in the right pane should close it and go to Agent', p);
  // A field of the left pane, under the right one in a window 560 px wide: the first Escape puts its value back or clears
  // it, and the next folds the right pane. (With no pane over it a field cannot fail this: it is in its own pane.)
  await size(560, 'float');
  await page.evaluate(() => { stemma.layout.setWidth('right', 480); stemma.session.tools.edit([{ op: 'addComponent', args: { base: 'o' } }, { op: 'setKerningPair', args: { first: 'n', second: 'o', value: -20 } }]); });
  for (const [pane, field] of [['glyphs', '#glyph-filter'], ['spacing', '[data-spacing="width"] input'], ['components', '[data-offset="x"]'], ['kerning', '.kern-find input']]) {
    await rail(pane);
    await agent(true);
    await page.waitForSelector(field, { state: 'visible' });
    const value = await page.inputValue(field);
    await page.evaluate((s) => { window.watchedControl = document.querySelector(s); window.watchedControl.focus(); }, field);
    const pairs = () => page.locator('.kern-list tr[data-kern-key]').count(), listed = await pairs();
    await page.keyboard.type('7');
    f = await focused();
    const typed = await page.inputValue(field);
    check(hiddenBy('right-pane')(f) && typed !== value, `${pane}: ${field} should start hidden under the right pane, with a typed value`, { f, value, typed });
    await page.keyboard.press('Escape');
    p = await panes();
    check(p.right && p.left && await page.inputValue(field) === value && (await focused()).same, `${pane}: the first Escape in ${field} should put its value back alone`, { p, value, now: await page.inputValue(field) });
    if (pane === 'kerning') check(listed > 0 && await pairs() === listed, 'kerning: clearing Find should list the pairs again', { listed, now: await pairs() });
    await page.keyboard.press('Escape');
    f = await focused(); p = await panes();
    check(f.same && f.by.includes('itself') && !f.by.includes('right-pane') && !p.right && p.left, `${pane}: the next Escape in ${field} should fold the right pane`, { f, p });
  }
  await page.evaluate(async () => { stemma.layout.setWidth('right', 360); await stemma.run('undo'); });
  await rail('glyphs');

  // A control under both panes: one press folds both, or it would still be hidden.
  await size(720, 'float');
  // But not where part of it shows, as the Line scene's field does between the panes at their start widths.
  await page.evaluate(() => stemma.run('scene line'));
  await page.waitForSelector('#line-text', { state: 'visible' });
  await agent(true);
  await page.evaluate(() => { window.watchedControl = document.getElementById('line-text'); window.watchedControl.focus(); });
  f = await focused();
  check(f.same && ['itself', 'left-pane', 'right-pane'].every((id) => f.by.includes(id)), "the Line scene's field should show only between the panes at 720 px", f);
  await page.keyboard.press('Escape');
  p = await panes();
  check(p.left && p.right, 'Escape on a field that shows between the panes should fold nothing', p);
  await page.evaluate(() => stemma.run('scene letter'));
  await page.waitForSelector('#line-text', { state: 'hidden' });
  await page.evaluate(() => { stemma.layout.setWidth('left', 360); stemma.layout.setWidth('right', 480); });
  await agent(true);
  await page.keyboard.press('Shift'); // the focus below is the keyboard's (src/ui/controls.js)
  const both = await page.evaluate(() => {
    const l = document.getElementById('left-pane').getBoundingClientRect(), r = document.getElementById('right-pane').getBoundingClientRect();
    const under = [...document.querySelectorAll('.axis-bar :is(button, summary, input)')].find((e) => { const b = e.getBoundingClientRect(); return b.width && !e.closest('.menu-items') && b.left >= r.left && b.right <= l.right; });
    window.watchedControl = under;
    under?.focus();
    return !!under;
  });
  check(both, 'a tool bar control should lie under both panes at 720 px', both);
  await page.keyboard.press('Escape');
  f = await focused(); p = await panes();
  check(shows(f) && !p.left && !p.right, 'one Escape on a control under both panes', { f, p });
  await page.evaluate(() => { stemma.layout.setWidth('left', 240); stemma.layout.setWidth('right', 360); });

  // Docked, Escape on the same control deselects and folds nothing.
  await size(1280, 'full');
  await rail('glyphs');
  await select();
  await tabTo(view);
  await page.keyboard.press('Escape');
  p = await panes();
  check(p.left && p.right && await selected() === 0, 'Escape on View at 1280 px should deselect and fold nothing', { p, selected: await selected() });

  if (errors.length) bad.push(`page errors: ${errors.join(' | ')}`);
  if (bad.length) fail(`${scheme}, controls under a floating pane:\n  ${bad.join('\n  ')}`);
  else console.log(`ok ${scheme}: at 900 px the left pane starts closed and keeps its saved choice for a docked window; Escape on a control hidden under a floating pane folds that pane and keeps focus; menus, ⌘K, fields, a Pen draft and deselecting keep their Escape`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const scheme of ['light', 'dark']) { await run(browser, scheme); await coveredControls(browser, scheme); }
    for (const [name, options] of [['light', { colorScheme: 'light' }], ['dark', { colorScheme: 'dark' }], ['forced colours', { forcedColors: 'active' }]]) await menus(browser, name, options);
  } finally { await browser.close(); }
})();
