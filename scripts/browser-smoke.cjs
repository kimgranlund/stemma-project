#!/usr/bin/env node
// Browser smoke test and frame-budget check. Needs Playwright with Chromium
// (not a dependency of this repo). Start the server first: npm start
//   node scripts/browser-smoke.cjs [url]
// Checks: the page loads without errors, a font-wide find runs in real Web
// Workers, a node drag and a handle drag commit one step each, the All
// masters toggle moves a node in every master, agent edits apply directly
// while proposals wait for Accept, live ink traps draw and follow a dragged
// corner, and a
// 500-node glyph previews a drag and pans inside the 4 ms frame budget.

const { chromium } = require('playwright');

(async () => {
  const url = process.argv[2] ?? 'http://localhost:5173/';
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma);
  const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };

  const found = await page.evaluate(() => stemma.tools.find('all / all >> corner[concave][turnAngle>=80]'));
  if (found.ranIn !== 'workers' || found.count !== 4) fail(`find: ${JSON.stringify(found)}`);
  else console.log(`ok find in ${found.ranIn}: ${found.count} corners, "${found.reading}"`);

  const at = (x, y) => page.evaluate(([x, y]) => {
    const r = document.getElementById('stage').getBoundingClientRect();
    const s = stemma.view.toScreen(x, y);
    return { x: s.x + r.left, y: s.y + r.top };
  }, [x, y]);
  const drag = async (from, dx, dy) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
    await page.mouse.up();
  };
  await drag(await at(120, 440), 30, -20);
  let log = await page.evaluate(() => stemma.session.state.log.at(-1));
  if (log.tool !== 'gesture' || log.steps[0].op !== 'moveNodes') fail(`node drag: ${JSON.stringify(log)}`);
  else console.log('ok node drag ->', JSON.stringify(log.steps[0]));
  await page.keyboard.press('Escape');
  const h = await page.evaluate(() => stemma.session.layer.paths[0].points.find((p) => p.id === 'h6'));
  await drag(await at(h.x, h.y), 25, 10);
  log = await page.evaluate(() => stemma.session.state.log.at(-1));
  if (log.steps?.[0].op !== 'moveHandle') fail(`handle drag: ${JSON.stringify(log)}`);
  else console.log('ok handle drag ->', JSON.stringify(log.steps[0]));

  // The All masters toggle: a node drag then moves the node in both masters.
  await page.check('#all-masters');
  const before = await page.evaluate(() => Object.fromEntries(Object.entries(stemma.session.font.glyphs.n.layers).map(([m, l]) => [m, l.paths[0].points.find((p) => p.id === 'n21').x])));
  await drag(await at(80, 500), 20, 0);
  const after = await page.evaluate(() => Object.fromEntries(Object.entries(stemma.session.font.glyphs.n.layers).map(([m, l]) => [m, l.paths[0].points.find((p) => p.id === 'n21').x])));
  const label = await page.evaluate(() => stemma.tools.history().undo.at(-1));
  if (!Object.keys(before).every((m) => after[m] > before[m]) || !/all masters/.test(label)) fail(`all masters drag: ${JSON.stringify({ before, after, label })}`);
  else console.log('ok all-masters drag moved n21 in', Object.keys(after).length, 'masters:', label);
  await page.uncheck('#all-masters');

  // An agent edit applies directly; a propose waits in the panel for Accept.
  const direct = await page.evaluate(() => stemma.run('edit nudge ids=n2 dx=4 dy=0 -- Nudge from the agent'));
  const prop = await page.evaluate(() => stemma.run('propose nudge ids=n3 dx=4 dy=0 -- Widen the stem'));
  const shown = await page.locator('#proposals [data-accept]').count();
  if (!direct.applied || !prop.proposal || shown !== 1) fail(`edit modes: ${JSON.stringify({ direct, prop, shown })}`);
  else { await page.click('#proposals [data-accept]'); console.log('ok direct edit applied; proposal accepted from the panel'); }

  // Live ink traps: apply draws the treated outline under the source line, and
  // the trap follows the corner when it is dragged.
  const traps = await page.evaluate(async () => {
    stemma.session.canvas.setGlyph('v');
    const r = await stemma.run("apply inkTrap 'all / all >> corner[concave][sharp]' --depth 0.5stem");
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    return { traps: r.traps, live: document.querySelectorAll('#outline path.outline.live').length, source: document.querySelectorAll('#outline path.outline.source').length };
  });
  if (traps.traps !== 2 || traps.live !== 1 || traps.source !== 1) fail(`ink traps: ${JSON.stringify(traps)}`);
  else console.log(`ok ${traps.traps} live ink traps drawn under the source outline`);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const tipBefore = await page.evaluate(() => stemma.session.live().layer.paths[0].points.find((p) => p.id === 'n6').y);
  const c = await at(250, 50);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x, c.y - 30, { steps: 4 });
  await page.mouse.up();
  const tipAfter = await page.evaluate(() => stemma.session.live().layer.paths[0].points.find((p) => p.id === 'n6').y);
  if (!(tipAfter > tipBefore + 5)) fail(`trap did not follow the corner: ${tipBefore} -> ${tipAfter}`);
  else console.log('ok the trap follows its corner during a drag');
  await page.evaluate(() => stemma.session.canvas.setGlyph('n'));

  // Frame budget on a 500-node glyph.
  const bench = await page.evaluate(async () => {
    const { runOnGlyph } = await import('./src/core/compose.js');
    const { makeLayer } = await import('./src/core/model.js');
    const s = stemma.session;
    const pts = [];
    const N = 500;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2, r = 300 + 40 * Math.sin(i * 0.7);
      const x = 400 + r * Math.cos(a), y = 300 + r * Math.sin(a);
      const tx = -Math.sin(a) * 4, ty = Math.cos(a) * 4;
      pts.push([x - tx, y - ty, 'o'], [x, y, 'smooth'], [x + tx, y + ty, 'o']);
    }
    pts.push(pts.shift());
    const layers = {};
    for (const m of s.font.masters) layers[m.id] = makeLayer('bench', m.id, 800, [{ closed: true, points: pts }]);
    s.state.font = { ...s.font, glyphs: { ...s.font.glyphs, bench: { name: 'bench', unicodes: [], category: 'Other', layers } } };
    s.canvas.setGlyph('bench');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const g = s.font.glyphs.bench;
    const nodeIds = layers[s.state.master].paths[0].points.filter((p) => p.kind === 'node').slice(0, 20).map((p) => p.id);
    const nextFrame = () => new Promise((res) => requestAnimationFrame(res));
    const median = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
    // Drag preview: 20 of 500 nodes move each frame.
    stemma.frames.length = 0;
    const totals = [];
    for (let i = 0; i < 40; i++) {
      const t0 = performance.now();
      const r = runOnGlyph(s.registry, g, s.state.master, { op: 'moveNodes', args: { ids: nodeIds, dx: i, dy: 0 } });
      s.canvas.preview(r.glyph);
      await nextFrame();
      totals.push(performance.now() - t0);
    }
    const drag = stemma.frames.slice(5);
    // Pan: no model change.
    stemma.frames.length = 0;
    for (let i = 0; i < 30; i++) { stemma.view.pan(1, 0); s.canvas.preview(null); await nextFrame(); }
    const pan = stemma.frames.slice(5);
    s.canvas.preview(null);
    return {
      nodes: N,
      dragRender: median(drag.map((f) => f.ms)), dragWrites: median(drag.map((f) => f.writes)), dragTotal: median(totals.slice(5)),
      panRender: median(pan.map((f) => f.ms)), panWrites: median(pan.map((f) => f.writes)),
    };
  });
  console.log(`500-node glyph, drag preview of 20 nodes: render median ${bench.dragRender.toFixed(2)} ms, ${bench.dragWrites} DOM writes, op + render + frame ${bench.dragTotal.toFixed(1)} ms (budget 4 ms for render)`);
  console.log(`500-node glyph, pan: render median ${bench.panRender.toFixed(2)} ms, ${bench.panWrites} DOM writes`);
  if (bench.dragRender > 4) fail(`drag render ${bench.dragRender.toFixed(2)} ms is over the 4 ms budget`);
  if (bench.panRender > 4) fail(`pan render ${bench.panRender.toFixed(2)} ms is over the 4 ms budget`);

  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  if (!process.exitCode) console.log('Browser smoke test passed.');
})();
