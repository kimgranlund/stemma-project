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
// inside the canvas, and is watched only while it is open; and in a narrow split half no group runs past the tool bar, which keeps 4 px inside the half.
// At 900 px, in both themes: the left pane starts closed and keeps the saved pane for a docked window; Escape on a control
// a floating pane hides folds that pane and keeps focus; and an open menu, ⌘K, a Pen draft, the
// right pane's own Escape, the Width field, a pane's fields (at 560 px) and deselecting on the canvas keep theirs, and one pressed while composing text changes no field.
// Between 1440 and 900 px, in both themes: a view that is still the fitted one follows a window resize, a rail toggle and
// a pane's width, and one that was zoomed or panned stays; a double click or Delete on a pane's edge gives it its automatic
// width again; and a very long family name is cut, with Undo and Redo in the window. At the browser's own zoom of 90% and
// 110%, where a window is a fraction of a px wide, the pane fit keeps its edges (skipped without Chromium's full build,
// the only one that takes a zoom; with CI set, a skip fails). A gesture on the canvas holds the view until it ends, and
// after a click on an edge the arrow keys still move the selected points. A pane the agent opens or closes during a gesture
// waits for its end, with every tool in both halves; a Zoom box let go through a resize shows what was drawn; a release over
// a pane is heard, and one never reported ends at the next move with no button down or with the next press; with both halves
// pressed the pane waits for the last; text selected across the canvas ends no drag in
// either half, Select all, Copy and Paste work on the outline with any tool, Copy takes what was selected last, Select all is the browser's after a
// press on the text of a pane or the chat and all three stay with the outline after one in a scene view beside it; and Components' Back brings a zoomed view back as it was left, in its own half and
// scene, and fits where that is gone.
// The tool and master groups scroll independently. Check the whole focus ring in both hosts.

const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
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
  // would say Find twice, #749); one rule between scopes, and Tab goes down the rail.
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
    && groups[0].line === 0 && groups[1].line > 0 && groups[2].line === 0;
  const railShape = await page.locator('.rail').evaluate((rail) => {
    const buttons = [...rail.querySelectorAll('[data-rail]')];
    const track = rail.getBoundingClientRect();
    const bar = document.querySelector('.bar').getBoundingClientRect();
    const brand = document.querySelector('.bar .brand').getBoundingClientRect();
    const square = buttons.every((button) => {
      const box = button.getBoundingClientRect();
      const icon = button.querySelector('.icon').getBoundingClientRect();
      return box.left + box.right === track.left + track.right && icon.left + icon.right === box.left + box.right
        && icon.top + icon.bottom === box.top + box.bottom && box.width === box.height && box.width >= 26 && parseFloat(getComputedStyle(button).borderRadius) === parseFloat(getComputedStyle(button).getPropertyValue('--radius'));
    });
    const last = buttons.at(-1).getBoundingClientRect();
    return square && brand.top + brand.bottom === bar.top + bar.bottom && track.bottom - last.bottom <= 8;
  });
  if (!railShape) fail(`${scheme}: centered brand, square pane targets, icons and Find at the foot of the rail`);
  if (!groupsOk || JSON.stringify(tabbed) !== JSON.stringify(order)) fail(`${scheme}: rail groups ${JSON.stringify(groups)}, Tab order ${tabbed.join(' ')}`);
  else console.log(`ok ${scheme}: the rail groups ${groups.map((g) => `${g.label ?? g.items[0]} (${g.items.length})`).join(', ')}, one line between editing scopes, and Tab goes ${tabbed.join(', ')}`);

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
  // Measure the unscrolled content at the default pane widths.
  await page.evaluate(() => localStorage.removeItem('stemma.layout.v1'));
  await page.reload();
  await page.waitForFunction(() => window.stemma?.chat);
  await fitAt(1280);
  const bar = await page.evaluate(() => {
    const el = document.querySelector('#canvas-wrap > .axis-bar'), css = getComputedStyle(el);
    // The View menu's element is display: contents, so its button is the part.
    const parts = [...el.children].flatMap((e) => (getComputedStyle(e).display === 'contents' ? [...e.children] : [e])).filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect());
    const extra = [...el.querySelectorAll('.segmented')].reduce((n, g) => n + g.scrollWidth - g.clientWidth, 0);
    const px = (name) => parseFloat(css.getPropertyValue(name)) || 0;
    return {
      rows: new Set(parts.map((r) => Math.round((r.top + r.bottom) / 20))).size,
      needs: Math.ceil(extra + parts.reduce((sum, r) => sum + r.width, 0) + (parts.length - 1) * px('column-gap') + 2 * (px('padding-left') + px('border-left-width'))),
      room: Math.floor(el.parentElement.clientWidth - 2 * px('--inset')),
    };
  });
  const { verdict, says } = barVerdict(bar);
  if (verdict === 'fail') fail(`${scheme} 1280 px: ${says}`);
  else console.log(`ok ${scheme} 1280 px: ${says}`);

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
  await only('');
  for (const split of [true, false]) {
    if (!split) await page.evaluate(() => { stemma.run('scene split off'); stemma.run('scene letter'); });
    for (const width of [1280, 1048, 480, 320]) {
      await size(width, 800, width >= 1048 ? 'full' : 'float');
      // The menu overlap check above left Glyphs open. Test the canvas with floating panes dismissed.
      const glyphs = page.locator('[data-rail="glyphs"]');
      if ((await glyphs.getAttribute('aria-expanded') === 'true') !== (width >= 1048)) {
        await glyphs.click();
        await settle();
      }
      const where = width + ' px ' + (split ? 'split' : 'main');
      await page.keyboard.press('Shift'); // focus the group as a keyboard user after clicking the rail
      const errors = await page.evaluate(() => {
        const bar = document.querySelector('.axis-bar'), box = bar.getBoundingClientRect();
        const host = bar.parentElement.getBoundingClientRect(), issues = [];
        if (!box.width || Math.min(box.left - host.left, host.right - box.right) < 3.5) issues.push('bar outside host');
        for (const el of bar.querySelectorAll('.segmented, .toggle, summary, #fit')) {
          const r = el.getBoundingClientRect();
          if (!r.width || r.left < box.left || r.right > box.right || Math.abs(r.top + r.bottom - box.top - box.bottom) > 2) issues.push(el.id + ' outside row');
          if (!el.matches('.segmented')) continue;
          const css = getComputedStyle(el);
          if (css.overflowX !== 'auto' || css.flexWrap !== 'nowrap') issues.push(el.id + ' cannot scroll in one row');
          for (const button of el.querySelectorAll('button')) {
            button.focus();
            const rect = button.getBoundingClientRect();
            if (rect.left < r.left + 2 || rect.right > r.right - 2 || rect.top < r.top + 2 || rect.bottom > r.bottom - 2 || button.scrollWidth > button.clientWidth + 1) issues.push(button.textContent + ' or its focus ring clipped');
          }
        }
        return issues;
      });
      for (const error of errors) bad.push(where + ' ' + error);
      await page.focus('#tool-palette [aria-pressed="true"]');
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      const clear = await page.evaluate(() => {
        const el = document.activeElement, r = el.getBoundingClientRect(), g = el.parentElement.getBoundingClientRect();
        return el.dataset.tool === 'hand' && r.left >= g.left + 2 && r.right <= g.right - 2;
      });
      if (!clear) bad.push(where + ' keyboard focus on Hand is clipped or lost');
      await page.focus('#master-axis [aria-pressed="true"]');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      await page.focus('#all-masters');
      await page.keyboard.press('Space');
      await page.focus('#fit');
      for (const key of ['z', 'v']) {
        await page.keyboard.press(key);
        await settle();
        const visible = await page.evaluate((key) => {
          const tool = document.querySelector('#tool-palette [aria-pressed="true"]');
          if (tool?.dataset.tool !== (key === 'z' ? 'zoom' : 'select')) return false;
          const scope = document.querySelector('#all-masters'), box = scope.getBoundingClientRect();
          return scope.checked && box.width && box.right <= innerWidth && [...document.querySelectorAll('.axis-bar [aria-pressed="true"]')].every(el => {
            const r = el.getBoundingClientRect(), parent = el.parentElement.getBoundingClientRect();
            return r.left >= parent.left && r.right <= parent.right;
          });
        }, key);
        if (!visible) bad.push(where + ' active controls hidden after ' + key);
      }
      await page.uncheck('#all-masters');
    }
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
  await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })));
  p = await panes();
  check(p.right, 'Escape while composing in the right pane should change nothing', p);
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
    // An Escape that belongs to a text composition is the input method's: the typed text and the panes stay (#754).
    {
      const composing = await page.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }); window.watchedControl.dispatchEvent(e); return { taken: e.defaultPrevented, value: window.watchedControl.value }; });
      p = await panes();
      check(!composing.taken && composing.value === typed && p.right && p.left, `${pane}: Escape while composing in ${field} should change nothing`, { composing, typed, p });
    }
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

/** The view through a change of the canvas's size, the automatic width of a pane, and a long family name (#749). */
async function viewAndWidths(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 800 }, colorScheme: scheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bad = [];
  const check = (ok, what, got) => { if (!ok) bad.push(`${what}: ${JSON.stringify(got)}`); };
  const settle = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))); }));
  const size = async (width) => { await page.setViewportSize({ width, height: 800 }); await page.waitForFunction((w) => innerWidth === w, width); await settle(); };
  const views = () => page.evaluate(() => ['main', 'split'].map((h) => { const v = stemma.halves[h].view; return [v.zoom, v.tx, v.ty].map((n) => Math.round(n * 1e6) / 1e6).join(' '); }));
  const view = async () => (await views())[0];
  /** What Fit gives now. It fits the view, so ask only where that is what is wanted. */
  const fit = async () => { await page.click('#fit'); await settle(); return view(); };
  const rail = async (name) => { await page.click(`[data-rail="${name}"]`); await settle(); };
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${scheme}-${name}.png`) }); };
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  await settle();

  // Still fitted: a narrower window, a rail toggle and a key step on a pane's edge each fit the scene again.
  let before = await view(), now;
  const follows = async (what) => { now = await view(); check(now !== before && now === await fit(), `${what} should fit a fitted view again`, { before, now, fit: await view() }); before = now; };
  for (const width of [1040, 976]) {
    await size(width);
    await follows(`a window ${width} px wide`);
    const out = await page.evaluate(() => { const v = stemma.view; return Math.max(-v.toScreen(0, 0).x, v.toScreen(stemma.session.layer.width, 0).x - document.getElementById('canvas-wrap').clientWidth); });
    check(out <= 0, `the letter should stand inside the canvas at ${width} px`, out);
    await shot(`fitted-${width}`);
  }
  await rail('glyphs');
  await follows('closing the rail at 976 px');
  await rail('glyphs');
  await follows('opening the rail at 976 px');
  await size(1440);
  await follows('a window 1440 px wide');
  await page.focus('[data-resize="left"]');
  await page.keyboard.press('Shift+ArrowRight');
  await settle();
  await follows('a wider left pane');
  // A floating pane takes nothing from the canvas, so closing and opening one moves nothing.
  await size(900);
  await follows('a window 900 px wide');
  await rail('glyphs');
  const alone = await view();
  await rail('glyphs');
  check(alone === before && await view() === before, 'a floating pane should move no view', { before, alone, now: await view() });
  await size(1440);

  // Zoomed or panned, by the wheel, the keys or the Hand: the view is the person's until Fit.
  const stage = await page.locator('#stage').boundingBox();
  const over = () => page.mouse.move(stage.x + 300, stage.y + 300);
  const moves = {
    'a wheel zoom': async () => { await over(); await page.keyboard.down('Control'); await page.mouse.wheel(0, -20); await page.keyboard.up('Control'); },
    'a wheel pan': async () => { await over(); await page.mouse.wheel(0, 30); },
    'a zoom key': async () => { await page.keyboard.press(process.platform === 'darwin' ? 'Meta+=' : 'Control+='); },
    'a Hand drag': async () => { await page.keyboard.press('h'); await over(); await page.mouse.down(); await page.mouse.move(stage.x + 340, stage.y + 310, { steps: 3 }); await page.mouse.up(); await page.keyboard.press('v'); },
  };
  for (const [what, move] of Object.entries(moves)) {
    const fitted = await fit();
    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());
    await move();
    await settle();
    const moved = await view();
    await size(1000);
    const narrow = await view();
    await rail('glyphs');
    const toggled = await view();
    await rail('glyphs');
    await size(1440);
    const back = await view();
    check(moved !== fitted && [narrow, toggled, back].every((v) => v === moved), `after ${what} the view should stay`, { fitted, moved, narrow, toggled, back });
  }
  // A gesture on the canvas holds the view still while the window or a pane changes, and the scene is fitted when it ends.
  const point = (id) => page.evaluate((id) => { const r = document.getElementById('stage').getBoundingClientRect(); for (const p of stemma.session.layer.paths) for (const q of p.points) if (q.id === id) { const at = stemma.view.toScreen(q.x, q.y); return { x: r.left + at.x, y: r.top + at.y, unit: q.x }; } return null; }, id);
  const press = async (from) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + 20, from.y + 10, { steps: 2 }); };
  const empty = { x: stage.x + 20, y: stage.y + 40 };
  const ends = {
    'let go': () => page.mouse.up(),
    // The canvas's own Escape drops the drag; the view waits for the pointer.
    'dropped with Escape': async () => { await page.keyboard.press('Escape'); await page.mouse.up(); },
    'cancelled by the browser': async () => { await page.evaluate(() => document.getElementById('input').dispatchEvent(new PointerEvent('pointercancel', { pointerId: window.pressedId, bubbles: true }))); },
  };
  await page.evaluate(() => { document.getElementById('input').addEventListener('pointerdown', (e) => { window.pressedId = e.pointerId; }); });
  const gestures = [['v', 'a point drag', 'let go'], ['v', 'a point drag', 'dropped with Escape'], ['v', 'a point drag', 'cancelled by the browser'], ['v', 'a marquee', 'let go'], ['p', 'a Pen press', 'let go'], ['p', 'a Pen press', 'cancelled by the browser'], ['l', 'a Measure press', 'let go'], ['z', 'a Zoom press', 'cancelled by the browser']];
  for (const [key, what, end] of gestures) {
    await page.evaluate(() => { /** @type {HTMLElement} */ (document.activeElement)?.blur(); stemma.session.canvas.setSelection([]); });
    await page.keyboard.press(key);
    const fitted = await fit();
    const start = what === 'a point drag' ? await point('n2') : empty;
    await press(start);
    await size(1100);
    const narrow = await view();
    await page.evaluate(() => stemma.layout.openPane(null));
    await settle();
    const closed = await view();
    await page.evaluate(() => stemma.layout.openPane('glyphs'));
    await settle();
    await page.mouse.move(start.x + 40, start.y + 10, { steps: 2 });
    await ends[end]();
    await settle();
    const after = await view();
    if (end === 'cancelled by the browser') await page.mouse.up();
    check(narrow === fitted && closed === fitted, `${what} should hold the view still`, { fitted, narrow, closed });
    check(after !== fitted && after === await fit(), `${what}, ${end}, should let the scene be fitted`, { fitted, after, fit: await view() });
    if (what === 'a point drag' && end === 'let go') {
      const landed = await point('n2'), want = start.unit + Math.round(40 / Number(fitted.split(' ')[0]));
      check(Math.abs(landed.unit - want) <= 1, 'a point dragged through a resize should land under the pointer', { from: start.unit, landed: landed.unit, want });
    }
    if (end !== 'dropped with Escape' && what === 'a point drag') await page.evaluate(() => stemma.run('undo'));
    if (key === 'p') await page.keyboard.press('Escape');
    if (key === 'l') await page.mouse.click(empty.x, empty.y);
    await page.keyboard.press('v');
    await size(1440);
  }
  await fit();

  // A scene left fitted is fitted when it comes back to another size; one left zoomed is as it was.
  before = await fit();
  await page.evaluate(() => stemma.run('scene proof'));
  await size(1000);
  await page.evaluate(() => stemma.run('scene letter'));
  await settle();
  await follows('Letter, left fitted and shown again in a narrower window,');
  await page.evaluate(() => { stemma.view.zoomAt(1.5, 200, 200); stemma.requestRender(); });
  const zoomed = await view();
  await page.evaluate(() => stemma.run('scene proof'));
  await size(1440);
  await page.evaluate(() => stemma.run('scene letter'));
  await settle();
  check(await view() === zoomed, 'Letter, left zoomed, should come back as it was', { zoomed, now: await view() });
  // Letter left fitted, another scene fitted in between, and back at the same size: Letter still follows the window.
  await fit();
  await page.evaluate(async () => { await stemma.run('scene line nov'); });
  await settle();
  await page.evaluate(() => stemma.run('scene letter'));
  await settle();
  before = await view();
  await size(1000);
  await follows('Letter, left fitted and shown again after Line,');
  await size(1440);
  // In a line, a click on another glyph holds the view still, and it is still the fitted one.
  await page.evaluate(async () => { await stemma.run('scene line nov'); });
  await settle();
  await fit();
  const other = await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(), g = document.querySelector('#stage .context').getBoundingClientRect(); return { x: g.left + g.width / 2, y: r.top + 40, glyph: stemma.session.state.glyph }; });
  const row = await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); return r.top + stemma.view.toScreen(0, 250).y; });
  await page.mouse.click(other.x, row);
  await settle();
  before = await view();
  const picked = await page.evaluate(() => stemma.session.state.glyph);
  await size(1000);
  now = await view();
  check(picked !== other.glyph && now !== before && now === await fit(), 'after a click on another glyph of the line the view should still follow the window', { from: other.glyph, picked, before, now, fit: await view() });
  // Two editing halves: each follows by itself.
  await size(1440);
  await page.evaluate(async () => { await stemma.run('scene letter'); await stemma.run('scene split masters'); });
  await settle(); await settle();
  await page.evaluate(() => { stemma.halves.main.view.pan(10, 0); stemma.requestRender(); });
  const pair = await views();
  await size(1100);
  const pairNow = await views();
  check(pairNow[0] === pair[0] && pairNow[1] !== pair[1], 'with two halves, the panned one should stay and the fitted one follow', { pair, pairNow });
  await page.evaluate(() => stemma.run('scene split off'));

  // The automatic width: a double click on the edge, or Delete (Backspace on a Mac) with the edge in focus.
  const edge = (side) => page.evaluate((side) => {
    const s = stemma.layout.state, e = document.querySelector(`[data-resize="${side}"]`), shows = (id) => document.getElementById(id).getClientRects().length > 0;
    return { fit: s.fit, px: s[side], set: s.sized[side], drawn: Math.round(document.getElementById(`${side}-pane`).getBoundingClientRect().width), saved: JSON.parse(localStorage.getItem('stemma.layout.v1')).sized[side], focus: document.activeElement === e, left: shows('left-pane'), right: shows('right-pane') };
  }, side);
  const isAuto = (e, fit, drawn, start) => e.fit === fit && e.px === start && !e.set && !e.saved && e.drawn === drawn;
  await size(1440);
  const grip = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.move(grip.x + 3, grip.y + 200);
  await page.mouse.down();
  await page.mouse.move(grip.x + 43, grip.y + 200, { steps: 3 });
  await page.mouse.up();
  const dragged = await edge('left');
  const end = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.dblclick(end.x + 3, end.y + 300);
  let e = await edge('left');
  check(dragged.set && dragged.px !== 240 && isAuto(e, 'full', 240, 240), 'a double click on the left edge at 1440 px', { dragged, e });
  await page.evaluate(() => stemma.session.canvas.setSelection(['n2']));
  const drawing = () => page.evaluate(() => ({ rev: stemma.session.font.rev, selected: stemma.session.state.selection.size }));
  const drawn = await drawing();
  for (const [key, width, fit, px] of [['Delete', 1440, 'full', 360], ['Backspace', 1000, 'slim', 320]]) {
    await size(width);
    await page.focus('[data-resize="right"]');
    await page.keyboard.press('ArrowRight');
    const stepped = await edge('right');
    await page.keyboard.press(key);
    e = await edge('right');
    check(stepped.set && isAuto(e, fit, px, 360) && e.focus, `${key} on the right edge at ${width} px`, { stepped, e });
  }
  check(JSON.stringify(await drawing()) === JSON.stringify(drawn), 'Delete on an edge should leave the drawing and the selection alone', { drawn, now: await drawing() });
  // No room for the automatic width beside the other pane: both float, and neither goes away.
  for (const [side, left, right] of [['right', 272, 280], ['left', 160, 392]]) {
    await page.evaluate(([l, r]) => { stemma.layout.setWidth('left', l); stemma.layout.setWidth('right', r); }, [left, right]);
    const beside = await edge(side);
    await page.focus(`[data-resize="${side}"]`);
    await page.keyboard.press('Delete');
    await settle();
    e = await edge(side);
    check(beside.fit === 'full' && isAuto(e, 'float', PANE_START[side], PANE_START[side]) && e.focus && e.left && e.right, `Delete on the ${side} edge at 1000 px where the panes then float`, { beside, e });
    await size(1440);
    for (const s of ['left', 'right']) { await page.focus(`[data-resize="${s}"]`); await page.keyboard.press('Delete'); }
    await size(1000);
  }
  // The tooltip is for the mouse, which gives the edge no focus, so it must not name a key: Delete there deletes points.
  const named = await page.evaluate(() => ['left', 'right'].map((s) => { const e = document.querySelector(`[data-resize="${s}"]`); return [e.title, e.getAttribute('aria-description')]; }));
  check(named.every(([title, keys]) => /double-click/.test(title) && !/Delete/.test(title) && /Delete/.test(keys)), 'each edge should tell the mouse of the double click and the keyboard of Delete', named);
  // After a drag and a click on an edge the keys are still the canvas's: an arrow moves the selected point, not the pane.
  await size(1440);
  await page.evaluate(() => { /** @type {HTMLElement} */ (document.activeElement)?.blur(); stemma.session.canvas.setSelection(['n2']); });
  const g2 = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.move(g2.x + 3, g2.y + 200);
  await page.mouse.down();
  await page.mouse.move(g2.x + 43, g2.y + 200, { steps: 3 });
  await page.mouse.up();
  await page.mouse.click(g2.x + 43, g2.y + 300);
  const wide = await edge('left'), from2 = await point('n2');
  await page.keyboard.press('ArrowRight');
  const nudged = await point('n2'), kept2 = await edge('left');
  check(wide.set && !wide.focus && nudged?.unit === from2.unit + 1 && kept2.px === wide.px, 'an arrow after a click on the edge should move the point and not the pane', { wide, kept2, from: from2.unit, to: nudged?.unit });
  // Reached by the keyboard, Delete sets the width and deletes no point.
  await page.keyboard.press('Shift');
  await page.focus('[data-resize="left"]');
  await page.keyboard.press('Delete');
  e = await edge('left');
  check(isAuto(e, 'full', 240, 240) && (await point('n2'))?.unit === nudged?.unit, 'Delete on the edge in focus should set its width and delete no point', { e, point: await point('n2') });
  await page.evaluate(() => stemma.run('undo'));

  // A very long family name gives way before anything else in the header, and its tooltip has it whole.
  const header = () => page.evaluate(() => { const n = document.getElementById('project-name'), b = document.querySelector('header.bar'), redo = document.getElementById('redo').getBoundingClientRect(); return { title: n.title, text: n.textContent, cut: n.scrollWidth - n.clientWidth, scenes: b.querySelector('#scenes').scrollWidth - b.querySelector('#scenes').clientWidth, over: b.scrollWidth - b.clientWidth, redo: Math.round(redo.right), window: innerWidth }; });
  await size(976);
  const short = await header();
  const long = 'A Family Name Far Longer Than Any Header Has Room For, With Its Optical Size and Its Foundry';
  await page.evaluate((familyName) => stemma.session.loadFont({ ...structuredClone(stemma.session.font), familyName }, { glyph: 'n' }), long);
  await settle();
  const cut = await header();
  await shot('long-name-976');
  check(short.cut <= 0 && short.title === short.text && short.over <= 0, 'a short family name should show whole', short);
  check(cut.title === long && cut.text === long && cut.cut > 0 && cut.scenes <= 0 && cut.over <= 0 && cut.redo <= cut.window, 'a long family name at 976 px should leave every scene and Redo visible', cut);

  if (errors.length) bad.push(`page errors: ${errors.join(' | ')}`);
  if (bad.length) fail(`${scheme}, the view and the widths:\n  ${bad.join('\n  ')}`);
  else console.log(`ok ${scheme}: a fitted view follows the window, the rail and a pane's width, and a zoomed or panned one stays; a double click, Delete or Backspace on an edge gives the pane its automatic width; a long family name is cut and Redo stays in the window`);
  await context.close();
}

/** The panes' start widths (PANES in src/ui/layout.js). */
const PANE_START = { left: 240, right: 360 };

/**
 * The pane fit at the browser's own zoom, where the window is a fraction of a CSS px wide (innerWidth is a whole number).
 * Only Chromium's full build takes a zoom, from the profile's preferences: the headless shell ignored them, and builds
 * 1259 (shell) and 1260 (full) were tried on macOS, 22 December 2026. Playwright's own viewport would undo the zoom.
 */
async function browserZoom() {
  // Where CI is set a skip fails: there the full build is installed, and a check that quietly stops running proves nothing.
  const skip = (why) => (process.env.CI ? fail : console.log)(`skipped the pane fit at the browser's zoom: ${why}`);
  for (const zoom of [0.9, 1.1]) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stemma-zoom-'));
    let context = null;
    try {
      fs.mkdirSync(path.join(profile, 'Default'));
      // A zoom level is a power of 1.2: measured in build 1260, 22 December 2026, this gives a devicePixelRatio of 0.9 and 1.1.
      fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({ partition: { default_zoom_level: { x: Math.log(zoom) / Math.log(1.2) } } }));
      try { context = await chromium.launchPersistentContext(profile, { channel: 'chromium', viewport: null, args: ['--window-size=1100,800'] }); }
      catch (err) {
        if (!/Executable doesn't exist/.test(err.message)) throw err;
        skip("Chromium's full build is not installed");
        return;
      }
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto(url);
      await page.waitForFunction(() => window.stemma?.chat);
      const ratio = await page.evaluate(() => devicePixelRatio);
      if (Math.abs(ratio - zoom) > 0.01) { skip(`this Chromium did not take a zoom of ${zoom} (its pixel ratio is ${ratio})`); continue; }
      const cdp = await context.newCDPSession(page);
      const { windowId } = await cdp.send('Browser.getWindowForTarget');
      const bad = [];
      let fractions = 0;
      for (const [css, fit] of [[974.5, 'float'], [976.4, 'slim'], [1046.4, 'slim'], [1048.4, 'full']]) {
        const width = Math.round(css * zoom);
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width, height: 800 } });
        await page.waitForFunction((w) => outerWidth === w && Math.abs(innerWidth - w / devicePixelRatio) < 1.5, width);
        // innerWidth changes before the resize event that fits the panes, so wait for the fit; a wrong one is read below.
        await page.waitForFunction((want) => document.getElementById('layout').dataset.paneFit === want, fit, { timeout: 3000 }).catch(() => {});
        await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))); }));
        const got = await page.evaluate(() => {
          const c = document.getElementById('canvas-wrap').getBoundingClientRect(), b = document.querySelector('#canvas-wrap > .axis-bar').getBoundingClientRect(), h = document.querySelector('header.bar');
          return { fit: document.getElementById('layout').dataset.paneFit, inner: innerWidth, real: document.documentElement.getBoundingClientRect().width, canvas: c.width, margin: Math.min(b.left - c.left, c.right - b.right), head: h.scrollWidth - h.clientWidth };
        });
        if (Math.abs(got.real - Math.round(got.real)) > 0.05) fractions++;
        if (got.fit !== fit || got.canvas < 399 || got.margin < 3.5 || got.head > 0) bad.push(`${(width / zoom).toFixed(2)} px, want ${fit}: ${JSON.stringify(got)}`);
      }
      if (!fractions) bad.push('no window was a fraction of a px wide, so this proves nothing');
      if (bad.length) fail(`browser zoom ${zoom}:\n  ${bad.join('\n  ')}`);
      else console.log(`ok browser zoom ${zoom}: in windows a fraction of a px wide the panes fit as at whole widths, the canvas keeps its 400 px and the tool bar its margin`);
    } finally {
      await context?.close();
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
}

/**
 * A pane the agent opens or closes while a pointer is held on the canvas (issue #754): a docked one would move the canvas's
 * left edge under the gesture, so it waits for the release. Every tool, in both halves; then a Zoom box and a release over a
 * pane while the window changes, a release that is never reported, and Components' Back.
 */
async function panesInGestures(browser) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bad = [];
  const check = (ok, what, got) => { if (!ok) bad.push(`${what}: ${JSON.stringify(got)}`); };
  const settle = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))); }));
  const size = async (width) => { await page.setViewportSize({ width, height: 800 }); await page.waitForFunction((w) => innerWidth === w, width); await settle(); };
  const agent = async (line) => { const r = await page.evaluate((l) => stemma.run(l), line); await settle(); return r; };
  const state = (half) => page.evaluate((h) => {
    const { svg, view } = stemma.halves[h], r = svg.getBoundingClientRect();
    const q = stemma.session.layer.paths.flatMap((p) => p.points).find((p) => p.id === 'n2'), at = q && view.toScreen(q.x, q.y);
    return { pane: document.getElementById('left-pane').hidden ? null : stemma.layout.state.rail, left: r.left, width: r.width, height: r.height, zoom: view.zoom, view: [view.zoom, view.tx, view.ty].map((n) => Math.round(n * 1e6) / 1e6).join(' '), x: at && r.left + at.x, y: at && r.top + at.y, unit: q?.x };
  }, half);
  /** What a fit of that half gives now, asked for as the agent does: a press on Fit would move the focus to the half its bar is in. */
  const fitted = async (half) => { await page.evaluate((h) => { stemma.session.canvas.setFocus(h); return stemma.run('view --zoom fit'); }, half); await settle(); return (await state(half)).view; };
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  await page.evaluate(() => { document.getElementById('input').addEventListener('pointerdown', (e) => { window.pressedId = e.pointerId; }); });
  await agent('view --pane closed');

  for (const half of ['main', 'split']) {
    if (half === 'split') { await agent('view --split letter'); await agent('view --pane closed'); }
    for (const [key, tool, what] of [['v', 'select', 'a point drag'], ['v', 'select', 'a marquee'], ['Shift+V', 'lasso', 'a Lasso'], ['p', 'pen', 'a Pen press'], ['l', 'measure', 'a Measure press'], ['h', 'hand', 'a Hand drag'], ['z', 'zoom', 'a Zoom box']]) {
      // Opening and closing in turn: closing is a request too, and it moves the canvas as far.
      const shown = (await state(half)).pane, want = shown ? null : 'glyphs', name = `${half}, ${what}, the agent ${want ? 'opens' : 'closes'} the pane`;
      await page.evaluate(() => { /** @type {HTMLElement} */ (document.activeElement)?.blur(); stemma.session.canvas.setSelection([]); });
      await fitted(half);
      await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());
      await page.keyboard.press(key);
      const before = await state(half), from = what === 'a point drag' ? before : { x: before.left + 24, y: 150 };
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 20, from.y + 10, { steps: 2 });
      const inHand = await page.evaluate(() => ({ tool: stemma.session.state.ui.tool, focus: stemma.session.state.focus, drawing: stemma.halves.split.pen.drawing || stemma.halves.main.pen.drawing, at: document.activeElement?.id }));
      check(inHand.tool === tool, `${name}: the tool in hand should be ${tool}`, inHand);
      const mid = await state(half);
      const answer = await agent(`view --pane ${want ?? 'closed'}`);
      const held = await state(half);
      check(held.left === before.left && held.width === before.width && held.pane === shown && held.view === mid.view, `${name}: nothing should move under the pointer`, { before, held });
      check((answer.view?.pane ?? null) === want, `${name}: the agent's answer should name the pane it asked for`, answer.view);
      await page.mouse.move(from.x + 40, from.y + 10, { steps: 2 });
      await page.mouse.up();
      await settle();
      const after = await state(half);
      check(after.pane === want && after.left !== before.left, `${name}: it should ${want ? 'open' : 'close'} once the pointer is let go`, { before, after });
      if (what === 'a point drag') {
        const land = before.unit + Math.round(40 / before.zoom);
        check(Math.abs(after.unit - land) <= 1, `${name}: the point should land under the pointer`, { from: before.unit, landed: after.unit, want: land });
        await page.evaluate(() => stemma.run('undo'));
      }
      if (what !== 'a Hand drag' && what !== 'a Zoom box') check(after.view === await fitted(half), `${name}: the scene should be fitted beside it`, { after: after.view, fit: (await state(half)).view });
      if (key === 'p') await page.keyboard.press('Escape');
      if (key === 'l') { await page.mouse.move(before.left + before.width / 2, 200); await page.mouse.down(); await page.mouse.up(); }
      await page.keyboard.press('v');
    }
  }
  await agent('view --split off');

  // A pane opened while the agent's waits is the last one asked for.
  await agent('view --pane closed');
  let at = await state('main');
  await page.mouse.move(at.left + 24, 150);
  await page.mouse.down();
  await agent('view --pane glyphs');
  await page.evaluate(() => stemma.layout.openPane('find'));
  await page.mouse.up();
  await settle();
  check((await state('main')).pane === 'find', 'a pane opened meanwhile should stay', await state('main'));

  // The fit comes after the tool's own release: a Zoom box let go through a resize shows what was drawn, and is not fitted away.
  await fitted('main');
  await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());
  await page.keyboard.press('z');
  at = await state('main');
  const model = (x, y) => page.evaluate(([x, y]) => { const v = stemma.view, r = document.getElementById('stage').getBoundingClientRect(), o = v.toScreen(0, 0); return { x: (x - r.left - o.x) / v.zoom, y: (o.y - (y - r.top)) / v.zoom }; }, [x, y]);
  const corner = { x: at.left + 60, y: 150 }, end = { x: at.left + 220, y: 330 };
  await page.mouse.move(corner.x, corner.y);
  const a = await model(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 3 });
  await size(1060);
  const b = await model(end.x, end.y);
  await page.mouse.up();
  await settle();
  let now = await state('main');
  const zoom = Math.min(now.width / (b.x - a.x), now.height / (a.y - b.y));
  check(now.width !== at.width && Math.abs(now.zoom - zoom) < 1e-6 * zoom, 'a Zoom box let go through a resize should fill the canvas', { zoom: now.zoom, want: zoom });
  await page.keyboard.press('v');

  // A release over a pane is heard on the canvas, and so is one the browser never reported, once the mouse moves with no button down.
  const press = async (key) => { await page.keyboard.press(key); await fitted('main'); await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur()); at = await state('main'); await page.mouse.move(at.left + 24, 150); await page.mouse.down(); await page.mouse.move(at.left + 30, 160); };
  for (const [key, tool, width] of [['l', 'Measure', 1100], ['p', 'the Pen', 1060]]) {
    await press(key);
    await size(width);
    // The Select tool captures the pointer for every tool; without the capture the release lands on the pane itself.
    await page.evaluate(() => { const input = document.getElementById('input'); input.releasePointerCapture(window.pressedId); window.addEventListener('pointerup', (e) => { window.releasedOver = !!(/** @type {Element} */ (e.target)).closest('#left-pane'); }, { capture: true, once: true }); });
    await page.mouse.move(at.left - 100, 300, { steps: 2 });
    await page.mouse.up();
    check(await page.evaluate(() => window.releasedOver), `${tool}: the release should land on the pane`, false);
    await settle();
    now = await state('main');
    check(now.view !== at.view && now.view === await fitted('main'), `${tool} let go over a pane should let the scene be fitted`, { at: at.view, now: now.view });
    if (key === 'p') await page.keyboard.press('Escape');
    if (key === 'l') await page.mouse.click(at.left + 24, 150);
  }
  // The release is kept from the page, as a system menu keeps it. No real menu can be opened in this browser.
  await page.evaluate(() => { window.keepRelease = (e) => { e.stopImmediatePropagation(); window.kept = true; }; });
  const keepNext = () => page.evaluate(() => { window.kept = false; window.addEventListener('pointerup', window.keepRelease, { capture: true, once: true }); });
  /** Let go with the release kept from the page. It says so where the press was over before that, or the release was not kept, and leaves no listener for a later one. */
  const letGoUnheard = async (what) => {
    const held = await page.evaluate(() => stemma.halves.main.held);
    await page.mouse.up();
    const kept = await page.evaluate(() => { window.removeEventListener('pointerup', window.keepRelease, { capture: true }); const k = window.kept; window.kept = false; return k; });
    check(held && kept, `${what}: the press should be held until its release is kept, or the next check proves nothing`, { held, kept });
  };
  await press('l');
  await keepNext();
  await size(1100);
  await letGoUnheard('a window resized in a Measure press');
  await settle();
  const stuck = await state('main');
  await page.mouse.move(at.left + 50, 170);
  await settle();
  now = await state('main');
  check(stuck.view === at.view && now.view !== at.view && now.view === await fitted('main'), 'a release never reported should end the hold at the next move with no button down', { at: at.view, stuck: stuck.view, now: now.view });
  // The same with no move: the waiting pane does not open under the next press, which lands on the point it was aimed at.
  await page.mouse.click(at.left + 50, 170); // lets Measure's slice go, and any press the check above found still held
  await page.keyboard.press('v');
  await agent('view --pane closed');
  await fitted('main');
  at = await state('main');
  await page.mouse.move(at.x, at.y);
  await keepNext();
  await page.mouse.down();
  await agent('view --pane glyphs');
  await letGoUnheard('a pane asked for in a press on a point');
  await page.waitForTimeout(400); // past the double click
  await page.mouse.down();
  await settle();
  const again = await state('main');
  await page.mouse.move(at.x + 40, at.y, { steps: 2 });
  await page.mouse.up();
  await settle();
  now = await state('main');
  check(again.pane === null && again.left === at.left && now.pane === 'glyphs' && Math.abs(now.unit - at.unit - Math.round(40 / at.zoom)) <= 1, 'a press after a release never reported should land where it was aimed, and the pane open when it ends', { at, again, now });
  await page.evaluate(() => stemma.run('undo'));

  // A finger on each half: the pane waits for the last of them.
  await agent('view --split letter');
  await agent('view --pane closed');
  const both = await Promise.all(['main', 'split'].map(state)), touch = await context.newCDPSession(page);
  const fingers = both.map((h, i) => ({ x: Math.round(h.left + 24), y: 150, id: i }));
  const touches = async (type, touchPoints) => { await touch.send('Input.dispatchTouchEvent', { type, touchPoints }); await settle(); };
  const holds = () => page.evaluate(() => [stemma.halves.main.held, stemma.halves.split.held, !document.getElementById('left-pane').hidden].join(' '));
  await touches('touchStart', [fingers[0]]);
  await touches('touchStart', fingers);
  await agent('view --pane glyphs');
  const two = await holds();
  await touches('touchEnd', [fingers[0]]);
  const one = await holds();
  await touches('touchEnd', []);
  check(two === 'true true false' && one === 'false true false' && await holds() === 'false false true', 'with both halves pressed the pane should wait for the last release', { two, one, none: await holds() });
  await agent('view --split off');

  // Components' Back: a zoomed view comes back as it was left, and a fitted one fitted, to the window as it is now.
  const go = async () => { await page.click('[data-subpane="components"] [data-source="n"]'); await page.waitForFunction(() => stemma.session.state.glyph === 'n'); await settle(); };
  const back = async () => { await page.click('[data-components-back]'); await page.waitForFunction(() => stemma.session.state.glyph === 'o'); await settle(); return (await state('main')).view; };
  await page.evaluate(() => { const s = stemma.session; s.canvas.setGlyph('o'); s.tools.edit([{ op: 'addComponent', args: { base: 'n' } }]); });
  await agent('view --pane components');
  await page.waitForSelector('[data-subpane="components"] [data-source="n"]');
  await fitted('main');
  await page.evaluate(() => { stemma.view.zoomAt(1.5, 200, 200); stemma.requestRender(); });
  const zoomed = (await state('main')).view;
  await go();
  const there = (await state('main')).view;
  const returned = await back();
  check(there !== zoomed && returned === zoomed, 'Back should bring a zoomed view back as it was left', { zoomed, there, returned });
  await fitted('main');
  await go();
  await size(1060);
  now = await back();
  check(now === await fitted('main'), 'Back to a view left fitted should fit it to the window as it is', { now, fit: (await state('main')).view });
  // It comes back where it was left: in its own half and scene, whatever has the focus now, and nowhere else.
  await size(1440);
  const zoomBy = (half) => page.evaluate((h) => { stemma.halves[h].view.zoomAt(1.5, 200, 200); stemma.requestRender(); }, half);
  const pair = async () => [(await state('main')).view, (await state('split')).view];
  const focusOn = async (half) => { const h = await state(half); await page.mouse.click(h.left + 12, 120); await settle(); check(await page.evaluate(() => stemma.session.state.focus) === half, `a click in the ${half} half should give it the focus`, half); };
  await agent('view --split masters');
  await fitted('split');
  const plain = await (async () => { await fitted('main'); return pair(); })();
  await zoomBy('main');
  const left = await pair();
  await go();
  await focusOn('split');
  await back();
  now = await pair();
  check(left[0] !== plain[0] && now[0] === left[0] && now[1] === plain[1], 'Back with the other half in focus should bring the view back in its own half', { plain, left, now });
  // Two stops deep, each half's own.
  await page.evaluate(() => { const s = stemma.session; s.canvas.setGlyph('n'); s.tools.edit([{ op: 'addComponent', args: { base: 'v' } }]); s.canvas.setGlyph('o'); s.canvas.setFocus('main'); });
  await settle();
  await fitted('main');
  await zoomBy('main');
  const first = await pair();
  await go();
  await focusOn('split');
  await zoomBy('split');
  const second = await pair();
  await page.click('[data-subpane="components"] [data-source="v"]');
  await page.waitForFunction(() => stemma.session.state.glyph === 'v');
  await settle();
  await focusOn('main');
  await page.click('[data-components-back]');
  await page.waitForFunction(() => stemma.session.state.glyph === 'n');
  await settle();
  const backOnce = await pair();
  await back();
  now = await pair();
  check(backOnce[1] === second[1] && now[0] === first[0], 'Back twice should bring each view back in its own half', { first, second, backOnce, now });
  // Another scene in that half, or Split closed or opened since: the view is fitted.
  await page.evaluate(() => stemma.session.canvas.setFocus('main'));
  for (const [what, open, change, undo] of [
    ['another scene', 'off', 'scene line nov', 'scene letter'],
    ['Split opened', 'off', 'view --split masters', 'view --split off'],
    ['Split closed', 'masters', 'view --split off', 'view --split off'],
  ]) {
    await agent(`view --split ${open}`);
    await fitted('main');
    await zoomBy('main');
    await go();
    await agent(change);
    now = await back();
    check(now === await fitted('main'), `Back after ${what} should fit the view`, { now, fit: (await state('main')).view });
    await agent(undo);
  }
  // The view of a half that is gone.
  await agent('view --split masters');
  await fitted('split');
  await zoomBy('split');
  await go();
  await agent('view --split off');
  now = await back();
  check(now === await fitted('main'), 'Back to the view of a closed half should fit the one that is left', { now, fit: (await state('main')).view });
  // Back to the glyph already in view changes no glyph, so nothing may be left waiting for the next one.
  await page.evaluate(() => { stemma.view.zoomAt(1.5, 200, 200); });
  await go();
  await page.evaluate(() => { stemma.session.canvas.setGlyph('o'); });
  await settle();
  await back();
  await page.evaluate(() => { stemma.view.zoomAt(1.5, 200, 200); stemma.session.canvas.setGlyph('n'); });
  await settle();
  now = (await state('main')).view;
  check(now === await fitted('main'), 'a glyph picked after such a Back should be fitted', { now, fit: (await state('main')).view });

  check(!errors.length, 'page errors', errors);
  if (bad.length) fail(`panes in gestures:\n  ${bad.join('\n  ')}`);
  else console.log("ok panes in gestures: a pane the agent opens or closes waits for the release with every tool in both halves; a Zoom box, a release over a pane and one never reported end as they should; and Components' Back brings a view back as it was left");
  await context.close();
}

/**
 * Text and the canvas (issue #754): text selected across the canvas ends no drag, in either half; Select all takes the points
 * with any tool in hand, and Copy the outline; and text a person selects in the chat is still text to both.
 */
async function textAndCanvas(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const bad = [];
  const check = (ok, what, got) => { if (!ok) bad.push(`${what}: ${JSON.stringify(got)}`); };
  const settle = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))); }));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.chat);
  await page.evaluate(() => stemma.run('view --split letter'));
  await settle();
  const state = (half) => page.evaluate((h) => {
    const { svg, view } = stemma.halves[h], r = svg.getBoundingClientRect(), s = stemma.session, points = s.layer.paths.flatMap((p) => p.points);
    const q = points.find((p) => p.id === 'n2') ?? points[0], at = view.toScreen(q.x, q.y), sel = getSelection();
    return { left: r.left, x: r.left + at.x, y: r.top + at.y, unit: q.x, zoom: view.zoom, points: points.length, picked: points.filter((p) => s.state.selection.has(p.id)).length, text: String(sel).length, across: sel.rangeCount > 0 && sel.containsNode(document.getElementById(h === 'main' ? 'input' : 'split-input'), true), cancels: window.cancels };
  }, half);
  await page.evaluate(() => { window.cancels = 0; window.copies = 0; window.addEventListener('pointercancel', () => { window.cancels++; }, true); window.addEventListener('copy', () => { window.copies++; }, true); });
  const chat = await page.locator('[data-chat-log]').boundingBox(), blank = { x: chat.x + 60, y: chat.y + 60 };
  let said = blank; // a word of a message, once there is one
  /** Text selected from the left pane's heading across the canvas to the chat, as a person's drag does it. */
  const selectAcross = async () => {
    const h = await page.locator('[data-pane="glyphs"] h2').boundingBox();
    await page.mouse.move(h.x + 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(said.x, said.y, { steps: 6 });
    await page.mouse.up();
  };
  const none = async (half) => { await page.evaluate((h) => { /** @type {HTMLElement} */ (document.activeElement)?.blur(); getSelection().removeAllRanges(); stemma.session.canvas.setSelection([]); stemma.session.canvas.setFocus(h); }, half); await settle(); };

  for (const half of ['main', 'split']) {
    await none(half);
    await selectAcross();
    const before = await state(half);
    check(before.across, `${half}: the selection should lie across the canvas, or the next check proves nothing`, before);
    await page.mouse.move(before.x, before.y);
    await page.mouse.down();
    await page.waitForTimeout(300); // a Mac starts a drag from a selection only after a pause
    await page.mouse.move(before.x + 40, before.y, { steps: 4 });
    await page.mouse.up();
    await settle();
    let now = await state(half);
    check(now.cancels === 0 && Math.abs(now.unit - before.unit - Math.round(40 / before.zoom)) <= 1, `${half}: a point dragged with text selected across the canvas should land under the pointer`, { before, now });
    check(now.text === 0, `${half}: a press on the canvas should let go of the page's text`, now.text);
    await page.evaluate(() => stemma.run('undo'));
    check(await page.evaluate((id) => { const e = new Event('dragstart', { bubbles: true, cancelable: true }); document.getElementById(id).dispatchEvent(e); return e.defaultPrevented; }, half === 'main' ? 'input' : 'split-input'), `${half}: the stage should refuse the browser's drag and drop`, false);
    // A pan with Space keeps the text, so there the stage's refusal alone saves the drag.
    await none(half);
    await selectAcross();
    const panned = await state(half);
    await page.mouse.move(panned.x, panned.y);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.move(panned.x + 40, panned.y, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    await settle();
    now = await state(half);
    check(panned.across && now.text > 0 && now.cancels === panned.cancels && Math.abs(now.x - panned.x - 40) <= 1, `${half}: a pan with Space over selected text should move the view its whole way and keep the text`, { panned, now });
    for (const tool of ['select', 'lasso', 'pen', 'measure', 'hand', 'zoom']) {
      await none(half);
      await page.evaluate((t) => stemma.run(`view --tool ${t}`), tool);
      await page.keyboard.press('ControlOrMeta+a');
      now = await state(half);
      check(now.picked === now.points && now.text === 0, `${half}, ${tool}: Select all should take the glyph's points and no text`, now);
    }
    await page.evaluate(() => stemma.run('view --tool select'));
  }
  await page.evaluate(() => stemma.run('view --split off'));

  // Copy: the outline once it was selected after the text, by Select all or by a press; the text where that came last.
  const steps = () => page.evaluate(() => stemma.session.state.undoStack.length);
  for (const [how, pick] of [['Select all', () => page.keyboard.press('ControlOrMeta+a')], ['a double click on a path', async () => {
    const at = await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(), [a, b] = [0, 1].map((i) => stemma.session.layer.paths[0].points[i]), m = stemma.view.toScreen((a.x + b.x) / 2, (a.y + b.y) / 2); return { x: r.left + m.x, y: r.top + m.y }; });
    await page.mouse.dblclick(at.x, at.y);
  }]]) {
    await none('main');
    if (how !== 'Select all') await selectAcross();
    else { // text over the canvas, as a question there or the problem notice has it; Select all after a press in the chat is the chat's, below
      await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.axis-bar .toggle')); getSelection().addRange(r); });
    }
    const text = (await state('main')).text;
    check(text > 0, `text should be selected before ${how}, or the next check proves nothing`, text);
    await pick();
    const before = await state('main'), at = await steps(), copies = await page.evaluate(() => window.copies);
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ControlOrMeta+v');
    await settle();
    const now = await state('main');
    check(before.picked > 0 && now.points === before.points + before.picked && await page.evaluate(() => window.copies) === copies, `Copy after ${how} should take the outline`, { before, now });
    if (await steps() > at) await page.evaluate(() => stemma.run('undo'));
  }
  // Copy and Paste with every tool in hand, in a compact window too: the same step as with Select.
  const label = () => page.evaluate(() => stemma.session.state.undoStack.at(-1)?.label);
  // Each from another glyph than the last, so that a paste of what an earlier tool copied shows in its name.
  for (const [tool, width, glyph] of [['select', 1440, 'n'], ['lasso', 1440, 'v'], ['pen', 1440, 'n'], ['measure', 1440, 'v'], ['hand', 1440, 'n'], ['zoom', 1440, 'v'], ['pen', 900, 'n']]) {
    await page.setViewportSize({ width: /** @type {number} */ (width), height: 800 });
    await page.evaluate((g) => stemma.session.canvas.setGlyph(g), glyph);
    await none('main');
    await page.evaluate((t) => stemma.run(`view --tool ${t}`), tool);
    const before = await state('main'), at = await steps();
    for (const key of ['a', 'c', 'v']) await page.keyboard.press(`ControlOrMeta+${key}`);
    await settle();
    const now = await state('main');
    check(now.points === 2 * before.points && now.picked === before.points && await steps() === at + 1 && await label() === `Paste from ${glyph}`, `${tool} at ${width} px: Copy and Paste should add the outline in one step`, { before, now, label: await label() });
    if (await steps() > at) await page.evaluate(() => stemma.run('undo'));
  }
  await page.setViewportSize({ width: 1440, height: 800 });
  // A contour half drawn with the Pen: it is not copied, a paste leaves it, and it ends as a step of its own. Nothing is
  // pasted while the pointer is down on it.
  await none('main');
  await page.evaluate(() => stemma.run('view --tool pen'));
  const start = await state('main'), startSteps = await steps(), paths = () => page.evaluate(() => stemma.session.layer.paths.length), hadPaths = await paths();
  await page.mouse.click(start.left + 40, 150);
  await page.mouse.click(start.left + 90, 150);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await page.mouse.move(start.left + 90, 200);
  await page.mouse.down();
  await page.keyboard.press('ControlOrMeta+v');
  const pressed = await steps();
  await page.mouse.up();
  await page.keyboard.press('ControlOrMeta+v');
  const pasted = await state('main'), drawing = await page.evaluate(() => stemma.halves.main.pen.drawing);
  await page.keyboard.press('Enter');
  await settle();
  check(pressed === startSteps && pasted.points === 2 * start.points && drawing && await paths() === 2 * hadPaths + 1 && await steps() === startSteps + 2 && await label() === 'Draw path', 'a paste beside a contour half drawn should leave it to be finished', { start, pressed: pressed - startSteps, pasted, drawing, paths: await paths(), steps: await steps() - startSteps, label: await label() });
  await page.evaluate(async () => { await stemma.run('undo'); await stemma.run('undo'); await stemma.run('view --tool pen'); });
  await page.evaluate(() => stemma.run('view --tool select'));

  // Whose a key is, by where the last press landed. Each case starts with n in view and copied, and nothing selected on the page.
  const key = async (k) => { await page.keyboard.press(`ControlOrMeta+${k}`); await settle(); };
  const boxed = () => page.evaluate(() => String(getSelection()).length);
  const middle = async (selector, at = 0) => { const b = await page.locator(selector).nth(at).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const press = async (at) => { await page.mouse.click(at.x, at.y); await settle(); };
  const ready = async (split, pane = 'glyphs') => {
    await page.evaluate(async ([to, left]) => { await stemma.run(`view --split ${to}`); await stemma.run(`view --pane ${left}`); stemma.session.canvas.setGlyph('n'); }, [split, pane]);
    await none('main');
  };
  const copied = async (split = 'off') => {
    await ready(split);
    await press(await middle('.left-pane .glyph-cell[data-glyph="n"]')); // a control of a pane: the keys stay with the canvas
    await none('main');
    await key('a');
    await key('c');
    await none('main');
  };
  const undoTo = async (at) => { while (await steps() > at) await page.evaluate(() => stemma.run('undo')); };

  // Paste is the outline's wherever a double click left text selected, as one that opens a glyph by its cell does, and
  // after a button is clicked while part of a field is selected.
  const inField = (field, button) => async () => { await page.fill(field, 'words'); await page.dblclick(field); await page.click(button); };
  await copied();
  for (const [what, pane, split, gesture] of [
    ["a double click on o's cell", 'glyphs', 'off', () => page.dblclick('.left-pane .glyph-cell[data-glyph="o"]')],
    ['a double click on empty pane', 'glyphs', 'off', async () => { const b = await page.locator('.left-pane').boundingBox(); await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height * 0.7); }],
    ['a double click on the blank chat', 'glyphs', 'off', () => page.mouse.dblclick(blank.x, blank.y)],
    ['a double click on a Proof', 'glyphs', 'proof', async () => { const b = await page.locator('#split-view .proof').first().boundingBox(); await page.mouse.dblclick(b.x + b.width - 4, b.y + b.height - 4); }],
    ['a tool clicked with part of a chat draft selected', 'glyphs', 'off', inField('#chat textarea', '#tool-palette [data-tool="select"]')],
    ['a rail button clicked with part of a chat draft selected', 'glyphs', 'off', inField('#chat textarea', '[data-rail="metrics"]')],
    ["a tool clicked with part of Find's field selected", 'find', 'off', inField('#cli-input', '#tool-palette [data-tool="select"]')],
    ['Fit clicked with part of the glyph filter selected', 'glyphs', 'off', inField('#glyph-filter', '#fit')],
  ]) {
    await ready(split, /** @type {string} */ (pane));
    await /** @type {() => Promise<void>} */ (gesture)();
    await settle();
    const at = await steps(), text = await boxed();
    await key('v');
    check(text > 0 && await steps() === at + 1 && await label() === 'Paste from n', `Paste after ${what} should add the outline`, { text, steps: await steps() - at });
    await undoTo(at);
    await page.evaluate(() => { for (const f of document.querySelectorAll('#chat textarea, #cli-input, #glyph-filter')) { /** @type {HTMLInputElement} */ (f).value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); } return stemma.run('view --tool select'); });
  }
  // A message in the chat, for a real word of it to press and select. The chat runs a command itself, with no model.
  await page.fill('#chat textarea', 'status');
  await page.press('#chat textarea', 'Enter');
  await page.waitForSelector('#chat .msg.user');
  await page.waitForFunction(() => !stemma.chat.busy);
  await settle();
  said = await page.evaluate(() => {
    const walk = document.createTreeWalker(document.querySelector('#chat .msg.user'), NodeFilter.SHOW_TEXT), r = document.createRange();
    while (walk.nextNode()) { const at = walk.currentNode.textContent.indexOf('status'); if (at >= 0) { r.setStart(walk.currentNode, at); r.setEnd(walk.currentNode, at + 6); break; } }
    const b = r.getBoundingClientRect();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  });
  const words = () => page.evaluate(() => String(getSelection()).trim());

  // Beside a Proof or a Table every key stays with the outline, press after press: a paste redraws the scene and focus
  // falls to the page. The caret is put in the chat first, where such a press leaves it.
  for (const [scene, selector] of [['proof', '.proof-gap'], ['proof', '.proof-glyph'], ['proof', '.proof'], ['table', 'tr[data-glyph="n"]']]) {
    await ready(scene);
    await press(said);
    const at = await steps();
    await press(selector === '.proof' ? await page.evaluate(() => { const r = document.querySelector('#split-view .proof').getBoundingClientRect(); return { x: r.right - 4, y: r.bottom - 4 }; }) : await middle(`#split-view ${selector}`, 1 * (scene === 'proof')));
    await key('v');
    await key('v');
    const pasted = await steps() - at;
    await key('a');
    const all = await state('main'), text = await boxed();
    check(pasted === 2 && all.picked === all.points && text === 0, `Letter beside ${scene}, ${selector} pressed: two pastes and Select all should be the outline's`, { pasted, all, text });
    await undoTo(at);
  }
  // What one half copies the other pastes.
  await copied('letter');
  await page.evaluate(() => stemma.session.canvas.setFocus('split'));
  const shared = await steps();
  await key('v');
  check(await steps() === shared + 1, 'an outline copied in one half should paste in the other', await steps() - shared);
  await undoTo(shared);

  // The text of a pane or the chat: Select all is the browser's, again and again, and while its text is selected Copy is
  // too; Paste is still the outline's. A pane that opens or closes in between changes neither.
  for (const [where, selector] of [['the chat', null], ['a pane', '#inspector .row-value']]) {
    await copied();
    await page.evaluate(async () => { await stemma.run('view --pane selection'); stemma.session.canvas.setSelection(stemma.session.layer.paths.flatMap((p) => p.points.map((q) => q.id))); });
    await settle();
    await page.evaluate(() => { document.getElementById('status').textContent = ''; });
    await press(selector ? await middle(selector) : said);
    const at = await steps(), heard = await page.evaluate(() => window.copies);
    await key('c');
    check(await page.evaluate(() => window.copies) === heard && /^Copied/.test(await page.textContent('#status')), `a press on the text of ${where} leaves a caret, and Copy should still take the outline`, await page.textContent('#status'));
    await key('v');
    check(await steps() === at + 1, `and Paste should add it (${where})`, await steps() - at);
    await undoTo(at);
    await page.evaluate(() => stemma.session.canvas.setSelection([]));
    await press(selector ? await middle('[data-pane="selection"] h2') : said); // the paste gave the keys back to the canvas
    await key('a');
    const first = await boxed();
    await page.evaluate(() => stemma.run('view --pane closed'));
    await settle();
    await key('a');
    const second = await boxed(), picked = (await state('main')).picked;
    check(first > 0 && second > 0 && picked === 0, `Select all twice after a press on the text of ${where} should be the browser's both times`, { first, second, picked });
    await key('c');
    await key('v');
    check(await page.evaluate(() => window.copies) === heard + 1 && await steps() === at + 1, `with text selected (${where}) Copy should be the browser's and Paste still add the outline`, { copies: await page.evaluate(() => window.copies) - heard, steps: await steps() - at });
    await undoTo(at);
    await page.evaluate(() => stemma.run('view --pane glyphs'));
  }
  // The press on text counts until the canvas takes a key, and a press on empty space never does.
  await copied();
  await press(said);
  await page.evaluate(() => stemma.session.canvas.setSelection(['n2']));
  await page.keyboard.press('h');
  await page.keyboard.press('v');
  await page.keyboard.press('ArrowRight');
  await key('a');
  const moved = await state('main');
  await press({ x: chat.x + chat.width / 2, y: chat.y + chat.height - 20 });
  await page.evaluate(() => stemma.session.canvas.setSelection([]));
  await key('a');
  const empty = await state('main');
  check([moved, empty].every((s) => s.picked === s.points && s.text === 0), 'Select all should be the canvas\'s after an arrow moved a point, and after a press on empty space of the chat', { moved, empty });
  await page.evaluate(() => stemma.run('undo'));
  // A control reached by the keyboard, in a pane and in a scene view: Select all is the browser's there.
  for (const [where, selector] of [['a pane', '.left-pane .glyph-cell[data-glyph="o"]'], ['a scene view', '#split-view tr[data-glyph]']]) {
    await copied('table');
    await page.keyboard.press('Shift');
    await page.locator(selector).first().focus();
    const by = await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).dataset.focusBy);
    await key('a');
    const picked = (await state('main')).picked, text = await boxed();
    check(by === 'keyboard' && picked === 0 && text > 0, `Select all on a control of ${where} reached by the keyboard should be the browser's`, { by, picked, text });
  }
  await page.evaluate(() => stemma.run('view --split off'));
  // Hand and Zoom only move the view: a word selected in the chat stays, and is what Copy takes. Select lets go of it.
  for (const [tool, keeps] of [['hand', true], ['zoom', true], ['select', false], ['pen', false], ['measure', false]]) {
    await none('main');
    await page.evaluate((t) => stemma.run(`view --tool ${t}`), tool);
    await page.mouse.dblclick(said.x, said.y);
    const word = await words(), left = (await state('main')).left;
    await press({ x: left + 60, y: 160 });
    const after = await words();
    check(word === 'status' && after === (keeps ? word : ''), `a press with ${tool} should ${keeps ? 'keep' : 'let go of'} a word selected in the chat`, { word, after });
    if (tool === 'pen') await page.keyboard.press('Escape');
  }
  await page.evaluate(() => stemma.run('view --tool select'));

  await none('main');
  await page.keyboard.press('ControlOrMeta+a');
  await page.mouse.dblclick(said.x, said.y);
  const copies = await page.evaluate(() => window.copies);
  await page.keyboard.press('ControlOrMeta+c');
  let now = await state('main');
  check(now.picked === now.points && await words() === 'status' && await page.evaluate(() => window.copies) === copies + 1, 'text a person selects in the chat should be what Copy takes', now);
  // The same for text over the canvas, which is in no pane.
  await none('main');
  await page.keyboard.press('ControlOrMeta+a');
  await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.axis-bar .toggle')); getSelection().addRange(r); });
  const over = await page.evaluate(() => window.copies);
  await page.keyboard.press('ControlOrMeta+c');
  check(await page.evaluate(() => window.copies) === over + 1, 'text selected over the canvas after the outline should be what Copy takes', over);
  await none('main');
  await page.mouse.click(said.x, said.y);
  await page.keyboard.press('ControlOrMeta+a');
  now = await state('main');
  check(now.picked === 0 && now.text > 0, "Select all after a press on the chat's text should be the browser's", now);
  // A glyph picked in the Glyphs pane by a click is the canvas's to select whole.
  await page.click('[data-pane="glyphs"] .glyph-cell[data-glyph="o"]');
  await page.keyboard.press('ControlOrMeta+a');
  await settle();
  const picked = await page.evaluate(() => { const s = stemma.session, all = s.layer.paths.flatMap((p) => p.points); return { glyph: s.state.glyph, points: all.length, picked: s.state.selection.size, text: String(getSelection()).length }; });
  check(picked.glyph === 'o' && picked.points > 0 && picked.picked === picked.points && picked.text === 0, 'Select all after a glyph is picked in the pane should take its points', picked);
  await none('main');
  await page.evaluate(() => stemma.run('scene proof'));
  await settle();
  await page.keyboard.press('ControlOrMeta+a');
  check(await page.evaluate(() => stemma.session.state.selection.size === 0 && String(getSelection()).length > 0), "Select all in Proof should be the browser's, and select no point out of sight", null);
  await page.evaluate(() => stemma.run('scene letter'));
  const takes = await page.evaluate(() => Object.fromEntries(['stage', 'stage-split', 'status', 'problem-notice', 'thread-pin', 'scene-view'].map((id) => [id, getComputedStyle(document.getElementById(id)).userSelect !== 'none'])));
  check(JSON.stringify(takes) === JSON.stringify({ stage: false, 'stage-split': false, status: true, 'problem-notice': true, 'thread-pin': true, 'scene-view': true }), 'only the stages should take no text', takes);

  check(!errors.length, 'page errors', errors);
  if (bad.length) fail(`text and the canvas:\n  ${bad.join('\n  ')}`);
  else console.log("ok text and the canvas: text selected across it ends no drag in either half, Select all, Copy and Paste work on the outline with any tool and leave a Pen contour half drawn, Copy takes what was selected last, each key goes where the last press says, and the two halves share what is copied");
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const scheme of ['light', 'dark']) { await run(browser, scheme); await coveredControls(browser, scheme); await viewAndWidths(browser, scheme); }
    for (const [name, options] of [['light', { colorScheme: 'light' }], ['dark', { colorScheme: 'dark' }], ['forced colours', { forcedColors: 'active' }]]) await menus(browser, name, options);
    await panesInGestures(browser);
    await textAndCanvas(browser);
    await browserZoom();
  } finally { await browser.close(); }
})();
