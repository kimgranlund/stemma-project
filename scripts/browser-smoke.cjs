#!/usr/bin/env node
// Browser smoke test and frame-budget check. Needs Playwright's Chromium
// (npx playwright install chromium). Start the server first (npm start), or
// run npm run smoke:timing, which starts it
//   node scripts/browser-smoke.cjs [url]
// Checks: the page loads without errors, a font-wide find runs in real Web
// Workers, a node drag and a handle drag commit one step each, the All
// masters toggle moves a node in every master, agent edits apply directly
// while proposals wait for Accept, live ink traps draw and follow a dragged
// corner, and on a 500-node glyph a real mouse drag of 20 nodes (pointermove
// handler plus render) and a pan each fit the 4 ms frame budget, the drag
// committing as one undo step. The Solid panels: Info shows the glyph line and a selected
// node's fields and typing x moves it, Changes lists the step, and Layers
// lists the glyph's paths and switches master.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');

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

  // The Solid panels (src/ui/infoPanel.js, logPanel.js, panels/layers.js) draw what the session holds.
  const node = await page.evaluate(() => { const s = stemma.session; const n = s.layer.paths[0].points.find((q) => q.kind === 'node'); s.canvas.setSelection([n.id]); return { id: n.id, x: n.x }; });
  await page.waitForSelector('#info input[data-axis="x"]');
  // The glyph's own line (glyphInfo in src/ui/infoModel.js) heads the panel whatever is selected.
  const line = await page.evaluate(() => ({ text: [...(document.querySelector('#info [data-info-glyph]')?.children ?? [])].map((e) => e.textContent.trim()).join(' ').replace(/\s+/g, ' '), glyph: stemma.session.state.glyph }));
  if (!line.text.includes(`glyph ${line.glyph}`) || !/left \S+ width \S+ right \S+/.test(line.text)) fail(`Info: the glyph line reads "${line.text}"`);
  await page.fill('#info input[data-axis="x"]', String(node.x + 10));
  await page.press('#info input[data-axis="x"]', 'Tab');
  await page.waitForFunction((n) => stemma.session.layer.paths[0].points.find((q) => q.id === n.id).x === n.x + 10, node, { timeout: 2000 }).catch(() => fail('Info: typing x did not move the node'));
  await page.click('[data-tab="changes"]');
  await page.waitForFunction(() => /Set position/.test(document.querySelector('#undo-list').textContent), null, { timeout: 2000 }).catch(() => fail('Changes: the step is not listed'));
  await page.evaluate(() => stemma.session.tools.history('undo'));
  await page.waitForFunction(() => /\(undone\)/.test(document.querySelector('#undo-list').textContent), null, { timeout: 2000 }).catch(() => fail('Changes: undo is not shown'));
  await openPane(page, 'layers');
  await page.waitForFunction(() => { const r = document.querySelector('[data-subpane="layers"] .shape-row'); return r?.querySelector('.row-name')?.textContent === 'Path 1' && /^\d+ nodes/.test(r.querySelector('.row-value')?.textContent ?? '') && /^p\d+$/.test(r.querySelector('code.row-value')?.textContent ?? ''); }, null, { timeout: 2000 }).catch(() => fail('Layers: the paths are not listed'));
  await page.evaluate(() => stemma.session.canvas.setSelection([]));
  // Pane groups report what the left pane shows to the agent: a stack its own id, a group's tab its subpane id, and
  // the view tool's subpane id opens the group on that tab (src/ui/panels/group.js).
  const paneNow = () => page.evaluate(() => stemma.session.state.ui.pane);
  if (await paneNow() !== 'structure') fail(`panes: the Layers stack reports ${await paneNow()}, not structure`);
  await openPane(page, 'masters');
  await page.click('[data-subtab="zones"]');
  if (await paneNow() !== 'zones') fail(`panes: a click on the Zones tab reports ${await paneNow()}`);
  await page.click('[data-rail="glyphs"]');
  await page.evaluate(() => stemma.tools.view({ pane: 'italic' }));
  if (await paneNow() !== 'italic' || !(await page.isVisible('[data-subpane="italic"]'))) fail(`panes: view pane italic shows ${await paneNow()}`);
  await page.evaluate(() => stemma.tools.view({ pane: 'designspace' }));
  if (await paneNow() !== 'italic') fail(`panes: view pane designspace with the group open reports ${await paneNow()}, not the tab it shows`);
  else console.log('ok panes: a stack, a tab click, a subpane opened by the view tool and a group opened again each report what shows');
  // With Masters open on Italic, asking for Zones switches the open group's tab; a pane of its own then reports itself.
  await page.evaluate(() => stemma.tools.view({ pane: 'zones' }));
  if (await paneNow() !== 'zones' || !(await page.isVisible('[data-subpane="zones"]'))) fail(`panes: view pane zones with Masters open on Italic reports ${await paneNow()}`);
  await page.click('[data-rail="find"]');
  if (await paneNow() !== 'find') fail(`panes: Find after a group's tab reports ${await paneNow()}`);
  // A stack reports its own id, even opened by a subpane's id, and after that subpane is folded.
  await page.evaluate(() => stemma.tools.view({ pane: 'kerning' }));
  if (await paneNow() !== 'metrics' || !(await page.isVisible('[data-subpane="kerning"] .panel-body'))) fail(`panes: view pane kerning reports ${await paneNow()}`);
  await page.click('#metrics-fold-kerning');
  if (await paneNow() !== 'metrics') fail(`panes: folding Kerning reports ${await paneNow()}`);
  await page.click('#metrics-fold-kerning');
  await page.click('[data-rail="glyphs"]');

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
  await page.click('#tab-decisions'); // proposals wait in the right pane's Decisions tab
  const shown = await page.locator('#proposals [data-accept]').count();
  if (!direct.applied || !prop.proposal || shown !== 1) fail(`edit modes: ${JSON.stringify({ direct, prop, shown })}`);
  else { await page.click('#proposals [data-accept]'); console.log('ok direct edit applied; proposal accepted from the Decisions tab'); }
  await page.click('#tab-chat');

  // Live ink traps: apply draws the treated outline under the source line, and
  // the trap follows the corner when it is dragged.
  const traps = await page.evaluate(async () => {
    stemma.session.canvas.setGlyph('v');
    const r = await stemma.run("apply inkTrap 'all / all >> corner[concave][sharp]' --depth 0.5stem");
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    return { traps: r.traps, glyphs: r.glyphs, live: document.querySelectorAll('#outline path.outline.live').length, source: document.querySelectorAll('#outline path.outline.source').length };
  });
  // The drags above are in screen pixels, so how far they bend the n's corners depends on the canvas size;
  // the v's two sharp inside corners are untouched, so the v must get its traps whatever the n's corners became.
  if (traps.traps < 1 || !traps.glyphs.includes('v') || traps.live !== 1 || traps.source !== 1) fail(`ink traps: ${JSON.stringify(traps)}`);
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

  // Frame budget on a 500-node glyph. A real mouse drag of 20 selected nodes:
  // each frame's main-thread work is the pointermove handler (build the step,
  // run moveNodes through the registry, hand the preview over) plus the render
  // in the next animation frame. Both together must fit the 4 ms budget.
  const benchSetup = await page.evaluate(async () => {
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
    const nodes = layers[s.state.master].paths[0].points.filter((p) => p.kind === 'node').slice(0, 20);
    s.canvas.setSelection(nodes.map((p) => p.id));
    // Time each pointermove handler: a capture listener on window runs before the
    // tool's listener, and one added to the input now runs after it.
    const input = document.getElementById('input');
    window.__moves = [];
    let t0 = 0;
    window.addEventListener('pointermove', () => { t0 = performance.now(); }, { capture: true });
    input.addEventListener('pointermove', () => window.__moves.push(performance.now() - t0));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { node: { x: nodes[0].x, y: nodes[0].y }, ids: nodes.map((p) => p.id), undoDepth: stemma.tools.history().undo.length };
  });
  const median = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
  // One drag of the 20 nodes; with two editing halves the render is both stages.
  async function dragBench(dx) {
    const before = await page.evaluate(() => stemma.tools.history().undo.length);
    const node = await page.evaluate((ids) => { const p = stemma.session.layer.paths[0].points.find((q) => q.id === ids[0]); return { x: p.x, y: p.y }; }, benchSetup.ids);
    const start = await at(node.x, node.y);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const frameOf = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(() => { stemma.frames.length = 0; window.__moves.length = 0; });
    const work = [];
    for (let i = 1; i <= 40; i++) {
      await page.mouse.move(start.x + i * dx, start.y - i);
      await frameOf();
      const f = await page.evaluate(() => ({ move: window.__moves.at(-1), render: stemma.frames.at(-1)?.ms, halves: stemma.frames.at(-1)?.halves }));
      if (f.move != null && f.render != null) work.push(f);
    }
    await page.mouse.up();
    const ended = await page.evaluate(() => ({ log: stemma.session.state.log.at(-1), undoDepth: stemma.tools.history().undo.length }));
    const steady = work.slice(5);
    return {
      steady, ended, before, both: steady.filter((f) => f.halves === 2).length,
      move: median(steady.map((f) => f.move)),
      render: median(steady.map((f) => f.render)),
      frame: median(steady.map((f) => f.move + f.render)),
      worst: Math.max(...steady.map((f) => f.move + f.render)),
    };
  }
  const bench = await dragBench(3);
  const { steady, ended } = bench;
  // Pan: no model change.
  const pan = await page.evaluate(async () => {
    const s = stemma.session;
    const nextFrame = () => new Promise((res) => requestAnimationFrame(res));
    stemma.frames.length = 0;
    for (let i = 0; i < 30; i++) { stemma.view.pan(1, 0); stemma.requestRender(); await nextFrame(); }
    const median = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
    const f = stemma.frames.slice(5);
    return { render: median(f.map((x) => x.ms)), writes: median(f.map((x) => x.writes)) };
  });
  const gestureOk = ended.log?.tool === 'gesture' && ended.log.steps.length === 1 && ended.log.steps[0].op === 'moveNodes'
    && ended.log.steps[0].args.ids.length === 20 && ended.undoDepth === bench.before + 1;
  if (!gestureOk || steady.length < 20) fail(`500-node drag: ${JSON.stringify({ log: ended.log, undo: [benchSetup.undoDepth, ended.undoDepth], frames: steady.length })}`);
  console.log(`500-node glyph, drag of 20 nodes over ${steady.length} frames: pointermove (op + preview) median ${bench.move.toFixed(2)} ms, render median ${bench.render.toFixed(2)} ms, frame work median ${bench.frame.toFixed(2)} ms, worst ${bench.worst.toFixed(2)} ms (budget 4 ms); committed as one undo step`);
  console.log(`500-node glyph, pan: render median ${pan.render.toFixed(2)} ms, ${pan.writes} DOM writes`);
  if (bench.frame > 4) fail(`drag frame work ${bench.frame.toFixed(2)} ms (pointermove ${bench.move.toFixed(2)} + render ${bench.render.toFixed(2)}) is over the 4 ms budget`);
  if (pan.render > 4) fail(`pan render ${pan.render.toFixed(2)} ms is over the 4 ms budget`);

  // The same drag with the split half as a second editing canvas (Letter beside Letter): one frame draws both stages.
  await page.evaluate(() => { stemma.session.canvas.setSplit('letter'); stemma.session.canvas.setFocus('main'); });
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  const two = await dragBench(-3);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // After the release both stages draw the committed outline: the half that waited has caught up.
  const same = await page.evaluate(() => { const p = stemma.session.layer.paths[0].id; const d = (id) => document.querySelector(`#${id} [data-path="${p}"]`)?.getAttribute('d'); return Boolean(d('outline')) && d('outline') === d('split-outline'); });
  const twoOk = same && two.steady.length >= 20 && two.ended.undoDepth === two.before + 1;
  console.log(`500-node glyph in two editing halves, drag of 20 nodes over ${two.steady.length} frames (${two.both} sampled frames drew both stages): pointermove median ${two.move.toFixed(2)} ms, render median ${two.render.toFixed(2)} ms, frame work median ${two.frame.toFixed(2)} ms, worst ${two.worst.toFixed(2)} ms (budget 4 ms); both stages match after the release`);
  if (!twoOk) fail(`two-half drag: ${JSON.stringify({ same, frames: two.steady.length, undo: [two.before, two.ended.undoDepth] })}`);
  if (two.frame > 4) fail(`two-half drag frame work ${two.frame.toFixed(2)} ms (pointermove ${two.move.toFixed(2)} + render ${two.render.toFixed(2)}) is over the 4 ms budget`);
  await page.evaluate(() => stemma.session.canvas.setSplit(null));

  // The same drag with the Layers group open: its three subpanes are mounted at once, and none may add to a frame.
  await openPane(page, 'layers');
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  const stacked = await dragBench(3);
  console.log(`500-node glyph with the Layers group open, drag of 20 nodes over ${stacked.steady.length} frames: frame work median ${stacked.frame.toFixed(2)} ms, worst ${stacked.worst.toFixed(2)} ms (budget 4 ms)`);
  if (stacked.frame > 4) fail(`drag with Layers open: frame work ${stacked.frame.toFixed(2)} ms is over the 4 ms budget`);
  // Opening Metrics on a font with 5,000 kerning pairs mounts Spacing and Kerning together. Kerning alone is slow at this
  // size already (about 0.8 s on main on 18 December 2026, issue #556), so the group is held to Kerning mounted
  // on its own plus a quarter: stacking Spacing beside it must not make the pane noticeably slower to open.
  await page.click('[data-rail="glyphs"]');
  const metricsOpen = await page.evaluate(async () => {
    // A bench fixture, set as the 500-node glyph above is: 5,000 pairs between 100 made-up names in every master.
    const s = stemma.session, kerning = {};
    for (let i = 0; i < 5000; i++) (kerning[`k${i % 100}`] ??= {})[`k${Math.floor(i / 100)}`] = -((i % 40) + 1);
    s.state.font = { ...s.font, masters: s.font.masters.map((m) => ({ ...m, kerning })) };
    s.canvas.setGlyph(s.state.glyph);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const { default: kerningPane } = await import('./src/ui/panels/kerning.js');
    const alone = document.createElement('div');
    document.querySelector('#left-pane .pane-body').append(alone);
    let t0 = performance.now();
    const stop = kerningPane.mount(alone, { session: s, ui: stemma.ui, openPane() {}, selectTab() {} });
    await frames();
    const kerningMs = performance.now() - t0;
    stop?.(); alone.remove();
    await frames();
    t0 = performance.now();
    document.querySelector('[data-rail="metrics"]').click();
    await frames();
    return { ms: performance.now() - t0, kerningMs, shown: Boolean(document.querySelector('[data-subpane="kerning"]')) };
  });
  const metricsLimit = metricsOpen.kerningMs * 1.25 + 50;
  console.log(`Opening Metrics with 5,000 kerning pairs: ${metricsOpen.ms.toFixed(0)} ms; Kerning mounted alone ${metricsOpen.kerningMs.toFixed(0)} ms (limit ${metricsLimit.toFixed(0)} ms)`);
  if (!metricsOpen.shown) fail('opening Metrics did not show Kerning');
  if (metricsOpen.ms > metricsLimit) fail(`opening Metrics took ${metricsOpen.ms.toFixed(0)} ms, over ${metricsLimit.toFixed(0)} ms`);
  // Folded away, Kerning is not mounted, so Metrics opens at Spacing's own speed: under 200 ms, the longest a click may
  // take to answer and still feel immediate.
  await page.click('#metrics-fold-kerning');
  const folded = await page.evaluate(async () => {
    const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    document.querySelector('[data-rail="glyphs"]').click();
    await frames();
    const t0 = performance.now();
    document.querySelector('[data-rail="metrics"]').click();
    await frames();
    return { ms: performance.now() - t0, empty: document.querySelector('[data-subpane="kerning"] .panel-body')?.textContent === '' };
  });
  console.log(`Opening Metrics with Kerning folded: ${folded.ms.toFixed(0)} ms (limit 200 ms)`);
  if (!folded.empty || folded.ms > 200) fail(`Metrics with Kerning folded: ${JSON.stringify(folded)}`);
  await page.click('#metrics-fold-kerning');

  if (errors.length) fail(`page errors: ${errors.join(' | ')}`);
  await browser.close();
  if (!process.exitCode) console.log('Browser smoke test passed.');
})();
