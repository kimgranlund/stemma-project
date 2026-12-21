#!/usr/bin/env node
// Screen layout smoke test (docs/design/screen-layout.md). Needs Playwright
// with Chromium (not a dependency of this repo). Start the server first: npm start
//   node scripts/layout-smoke.cjs [url] [--shots DIR]
// Checks, in the light and the dark theme: the page loads without errors; every
// visible piece of text has 4.5:1 contrast with what is behind it; the rail
// opens and closes its pane; the panes resize within their ranges by pointer
// and by keyboard; the canvas (at least 400 px) and the header (nothing cut off)
// at 1440, 1280, 1024 and 720 px wide with the rail open and closed; the pane fit,
// full at 1048 px, slim from 1047 to 976 and floating at 975, keeping a width the
// person set; the rail's three groups and their Tab order; on a narrow
// window the right pane folds behind the Agent button; ⌘K goes to a glyph and
// runs a command; and a decision arrives as a full card,
// shrinks to a link with an "1 open" chip when the person sends a message,
// and reads "Decided … Undo" once applied.

const { chromium } = require('playwright');
const path = require('node:path');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;

const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };

const { contrastReport } = require('./smoke-contrast.cjs');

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

  // The rail's groups: glyph work, font-wide work and find, labelled, a line between two, and Tab goes down the rail.
  const groups = await page.evaluate(() => [...document.querySelectorAll('.rail [role="group"]')].map((g) => ({
    label: g.getAttribute('aria-label'), items: [...g.querySelectorAll('[data-rail]')].map((b) => b.dataset.rail), line: parseFloat(getComputedStyle(g).borderTopWidth),
  })));
  const order = ['glyphs', 'selection', 'structure', 'metrics', 'designspace', 'features', 'find'];
  // Reached by the keyboard, from the header's last button: the rail's buttons were clicked above, and Tab on a
  // control focused by a click steps through points instead (src/canvas/selectTool.js).
  await page.keyboard.press('Shift');
  await page.evaluate(() => [...document.querySelectorAll('header.bar button')].filter((b) => b.offsetParent).at(-1).focus());
  const tabbed = [];
  for (let i = 0; i < order.length; i++) { await page.keyboard.press('Tab'); tabbed.push(await page.evaluate(() => document.activeElement?.dataset.rail ?? null)); }
  const groupsOk = JSON.stringify(groups.map((g) => [g.label, g.items])) === JSON.stringify([['Glyph work', order.slice(0, 4)], ['Font-wide work', order.slice(4, 6)], ['Find', ['find']]])
    && groups[0].line === 0 && groups[1].line > 0 && groups[2].line > 0;
  if (!groupsOk || JSON.stringify(tabbed) !== JSON.stringify(order)) fail(`${scheme}: rail groups ${JSON.stringify(groups)}, Tab order ${tabbed.join(' ')}`);
  else console.log(`ok ${scheme}: the rail groups ${groups.map((g) => `${g.label} (${g.items.length})`).join(', ')}, a line between groups, and Tab goes ${tabbed.join(', ')}`);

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
      return { fit: L.dataset.paneFit, narrow: L.classList.contains('narrow'), left: w('left-pane'), right: w('right-pane'), canvas: w('canvas-wrap'), barInside: !a || (a.left >= c.left && a.right <= c.right), head: bar.scrollWidth - bar.clientWidth };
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
  // A width the person set is kept: one keyboard step on the slim left pane, and it stays 216 px at any fit.
  await fitAt(1000);
  // The slim left pane cuts nothing: the Recipes tab's example recipes wrap, and the Spacing pane's width field shows
  // its value whole (the two that ran past 200 px; screen-layout.md, 21 December 2026).
  await page.evaluate(() => stemma.layout.openPane('recipes'));
  await page.waitForTimeout(80);
  const recipesOver = await page.evaluate(() => { const l = document.querySelector('.recipe-list'); return l.scrollWidth - l.clientWidth; });
  await page.evaluate(() => stemma.layout.openPane('spacing'));
  await page.waitForTimeout(80);
  const fieldsOver = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('#left-pane [data-subpane="spacing"] input')].filter((e) => e.getClientRects().length).map((e) => e.scrollWidth - e.clientWidth)));
  await page.evaluate(() => stemma.layout.openPane('glyphs'));
  if (recipesOver > 1 || fieldsOver > 1) fail(`${scheme}: the slim left pane cuts Recipes by ${recipesOver} px and a Spacing field by ${fieldsOver} px`);
  else console.log(`ok ${scheme}: the slim left pane cuts neither the example recipes nor the Spacing fields`);
  await page.focus('[data-resize="left"]');
  await page.keyboard.press('ArrowRight');
  const kept = { 1000: await fitAt(1000), 1010: await fitAt(1010), 1040: await fitAt(1040) };
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('stemma.layout.v1')));
  if (kept[1000].left !== 216 || kept[1010].left !== 216 || kept[1010].right !== 320 || kept[1040].fit !== 'full' || kept[1040].left !== 216 || kept[1040].right !== 360 || !stored.sized.left || stored.sized.right || stored.right !== 360) {
    fail(`${scheme}: a set width ${JSON.stringify(kept)}, saved ${JSON.stringify(stored)}`);
  } else console.log(`ok ${scheme}: a width the person set stays 216 px through slim and full, the slim right pane takes its saved 360 again once 216 + 360 fit (1040 px)`);
  // A key step that leaves no room refits at once: End on the left edge at 1000 px floats the panes.
  await fitAt(1000);
  await page.focus('[data-resize="left"]');
  await page.keyboard.press('End');
  const byKey = await page.evaluate(() => document.getElementById('layout').dataset.paneFit);
  if (byKey !== 'float') fail(`${scheme}: End on the left edge at 1000 px left the fit ${byKey}, want float`);
  else console.log(`ok ${scheme}: a 360 px left pane at 1000 px floats the panes as soon as End sets it`);
  // And a drag refits when it ends, not before: dragged out to 360 px, the panes float once the pointer is up.
  await page.evaluate(() => stemma.layout.setWidth('left', 200));
  const edge = await page.locator('[data-resize="left"]').boundingBox();
  await page.mouse.move(edge.x + 3, edge.y + 200);
  await page.mouse.down();
  await page.mouse.move(edge.x + 200, edge.y + 200, { steps: 4 });
  const midDrag = await page.evaluate(() => document.getElementById('layout').dataset.paneFit);
  await page.mouse.up();
  const byDrag = await page.evaluate(() => document.getElementById('layout').dataset.paneFit);
  if (midDrag !== 'slim' || byDrag !== 'float') fail(`${scheme}: a drag at 1000 px: ${midDrag} while dragging, ${byDrag} after, want slim then float`);
  else console.log(`ok ${scheme}: a drag at 1000 px stays slim under the pointer and floats the panes when it ends`);
  await page.evaluate(() => stemma.layout.setWidth('left', 240));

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

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); } finally { await browser.close(); }
})();
