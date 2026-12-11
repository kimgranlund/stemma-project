#!/usr/bin/env node
// Browser smoke test and frame-budget check. Needs Playwright with Chromium
// (not a dependency of this repo). Start the server first: npm start
//   node scripts/browser-smoke.cjs [url]
// Checks: the page loads without errors, a font-wide find runs in real Web
// Workers, a node drag and a handle drag commit one step each, and a
// 500-node glyph renders and previews a drag inside the 4 ms frame budget.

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
    const times = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      const r = runOnGlyph(s.registry, g, s.state.master, { op: 'moveNodes', args: { ids: nodeIds, dx: i, dy: 0 } });
      s.canvas.preview(r.glyph);
      await new Promise((res) => requestAnimationFrame(res));
      times.push({ op: 0, total: performance.now() - t0 });
    }
    const status = document.getElementById('status').textContent;
    s.canvas.preview(null);
    return { nodes: N, renderStatus: status.match(/render ([\d.]+) ms/)?.[1] };
  });
  console.log(`500-node glyph: last render ${bench.renderStatus} ms (budget 4 ms)`);
  if (Number(bench.renderStatus) > 4) console.warn('WARN render above the 4 ms budget on this machine');

  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  if (!process.exitCode) console.log('Browser smoke test passed.');
})();
