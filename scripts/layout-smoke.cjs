#!/usr/bin/env node
// Screen layout smoke test (docs/design/screen-layout.md). Needs Playwright
// with Chromium (not a dependency of this repo). Start the server first: npm start
//   node scripts/layout-smoke.cjs [url] [--shots DIR]
// Checks, in the light and the dark theme: the page loads without errors; every
// visible piece of text has 4.5:1 contrast with what is behind it; the rail
// opens and closes its pane; the panes resize within their ranges by pointer
// and by keyboard; the canvas size at 1440, 1280, 1024 and 720 px wide with the
// rail open and closed (720 is reported, not failed: the narrow-window
// breakpoint is an open problem); and a decision arrives as a full card,
// shrinks to a link with an "1 open" chip when the person sends a message,
// and reads "Decided … Undo" once applied.

const { chromium } = require('playwright');
const path = require('node:path');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;

const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };

/** Run in the page: every visible element with its own text, its colour against the first opaque background behind it. */
function contrastReport() {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const blend = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  function background(el) {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const c of layers.reverse()) bg = c.a >= 1 ? c : blend(c, bg);
    return bg;
  }
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg')) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden' || el.closest('[hidden]') || el.closest('details:not([open]) > :not(summary)')) continue;
    let fg = parse(cs.color);
    const bg = background(el);
    if (fg.a < 1) fg = blend(fg, bg);
    const opacity = [...function* () { for (let e = el; e; e = e.parentElement) yield Number(getComputedStyle(e).opacity); }()].reduce((a, b) => a * b, 1);
    if (opacity < 1) fg = blend({ ...fg, a: opacity }, bg);
    const [l1, l2] = [lum(fg), lum(bg)].sort((a, b) => b - a);
    const ratio = (l1 + 0.05) / (l2 + 0.05);
    out.push({ text: el.textContent.trim().slice(0, 40), sel: el.tagName.toLowerCase() + (el.id ? `#${el.id}` : '') + (el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''), ratio: Math.round(ratio * 100) / 100 });
  }
  return out;
}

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
  await page.click('[data-rail="layers"]');
  const layersShown = await page.isVisible('[data-pane="layers"]');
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
    const line = `${scheme} ${width}×800: canvas ${open.w}×${open.h} with the rail open, ${closed.w}×${closed.h} closed`;
    if (width === 720) console.log(`note ${line} (the narrow-window breakpoint is not chosen yet)`);
    else if (open.w < 320) fail(line); else console.log(`ok ${line}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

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
  for (const tab of ['chat', 'decisions', 'changes']) {
    await page.click(`#tab-${tab}`);
    for (const rail of ['glyphs', 'layers', 'selection', 'find']) {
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
