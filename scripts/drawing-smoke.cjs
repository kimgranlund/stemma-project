#!/usr/bin/env node
// Drawing tools smoke test (docs/design/bezier-editor-spec.md, Decisions of
// 12 December 2026). Needs Playwright with Chromium (not a dependency of this
// repo). Start the server first: npm start
//   node scripts/drawing-smoke.cjs [url] [--shots DIR]
// Drives real pointer and key events, zoomed and panned: the Pen draws a closed
// path in every master as one undo step, Escape drops a draft with no history,
// the Pen continues an open path from its end; the Measure tool reads the slice
// at the pointer; Cmd-C and Cmd-V paste a whole path into another glyph in every
// master; Cmd-Shift-O proposes a union of the selected paths only (Cmd-Option-Shift-O the same, as in Glyphs; ⌘K's Union in this master only for one master); the tension
// slider previews, commits once and Escape restores; an anchor drags and
// nudges with moveAnchor, and a drag whose release is never reported ends once, where it was; the Glyphs keys (Cmd-1 and Cmd-2 pick a master, Delete
// retracts selected handles, Option and Space during a Pen drag) do what Glyphs
// does. No page errors.

const { chromium } = require('playwright');
const path = require('node:path');

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--shots')) ?? 'http://localhost:5173/';
const shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const ok = (msg) => console.log('ok', msg);
const check = (cond, msg) => (cond ? ok(msg) : fail(msg));

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  await page.waitForTimeout(300);
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const counts = (g) => page.evaluate((g) => { const s = window.stemma.session; return s.font.masters.map((m) => s.font.glyphs[g].layers[m.id].paths.length); }, g);
  const undoDepth = () => page.evaluate(() => window.stemma.session.tools.history().undo.length);
  // Zoom and pan away from the fit, so the tools must convert coordinates.
  await page.evaluate(() => { const v = window.stemma.view; v.zoomAt(1.4, 300, 300); v.pan(-40, 25); window.stemma.requestRender(); });
  const screen = (x, y) => page.evaluate(([x, y]) => {
    const r = document.getElementById('stage').getBoundingClientRect();
    const p = window.stemma.view.toScreen(x, y);
    return { x: p.x + r.left, y: p.y + r.top };
  }, [x, y]);
  const click = async (x, y) => { const p = await screen(x, y); await page.mouse.click(p.x, p.y); };

  // ---- Pen: a closed square above the n, in every master, one undo step
  const before = await counts('n');
  const depth0 = await undoDepth();
  await page.keyboard.press('p');
  check(await page.evaluate(() => document.querySelector('#tool-palette [data-tool="pen"]').getAttribute('aria-pressed') === 'true'), 'P picks the Pen');
  for (const [x, y] of [[100, 600], [300, 600], [300, 700], [100, 700]]) await click(x, y);
  const p = await screen(150, 650);
  await page.mouse.move(p.x, p.y);
  if (shots) await page.screenshot({ path: path.join(shots, 'pen-draft.png') });
  await click(100, 600);
  const after = await counts('n');
  check(after.every((n, i) => n === before[i] + 1), `the Pen added one closed path in every master (${before} -> ${after})`);
  check(await undoDepth() === depth0 + 1, 'one finished path is one undo step');
  const drawn = await page.evaluate(() => { const L = window.stemma.session.layer; const q = L.paths.at(-1); return { closed: q.closed, nodes: q.points.map((r) => [Math.round(r.x), Math.round(r.y)]) }; });
  check(drawn.closed && JSON.stringify(drawn.nodes) === '[[100,600],[300,600],[300,700],[100,700]]', `the path lands on the clicked points under zoom and pan (${JSON.stringify(drawn.nodes)})`);

  // ---- Escape drops a draft with no history
  await click(500, 600); await click(600, 600);
  await page.keyboard.press('Escape');
  check(await undoDepth() === depth0 + 1 && JSON.stringify(await counts('n')) === JSON.stringify(after), 'Escape drops the draft with no history');

  // ---- Pen continues an open path from its end
  await click(500, 600); await click(600, 600);
  await page.keyboard.press('Enter');
  const open = await page.evaluate(() => { const q = window.stemma.session.layer.paths.at(-1); return { closed: q.closed, n: q.points.length, id: q.id }; });
  check(!open.closed && open.n === 2, 'Enter ends a path open');
  await click(600, 600);
  await click(600, 700);
  await page.keyboard.press('Enter');
  const cont = await page.evaluate((id) => { const q = window.stemma.session.layer.paths.find((r) => r.id === id); return q && { closed: q.closed, n: q.points.length }; }, open.id);
  check(cont && cont.n === 3 && !cont.closed, 'clicking an open end continues that path');
  const frames = () => page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
  await frames(); // the outline is drawn in the frame after the key
  const fill = await page.evaluate((id) => {
    const f = document.querySelectorAll('#outline .outline-fill');
    const d = f[0]?.getAttribute('d') ?? '';
    const own = (pid) => document.querySelector(`#outline [data-path="${pid}"]`)?.getAttribute('d') ?? '?';
    const L = window.stemma.session.layer;
    const closed = L.paths.find((q) => q.closed);
    const strokes = [...document.querySelectorAll('#outline [data-path]')];
    return {
      n: f.length,
      closedIn: L.paths.filter((q) => q.closed).every((q) => d.includes(own(q.id))),
      openOut: !d.includes(own(id)),
      strokeFill: getComputedStyle(document.querySelector(`#outline [data-path="${closed.id}"]`)).fill,
      under: strokes.every((el) => f[0].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  }, open.id);
  check(fill.n === 1 && fill.closedIn && fill.openOut && fill.strokeFill === 'none' && fill.under, `one compound fill holds every closed path and no open one, under the strokes (${JSON.stringify(fill)})`);
  if (shots) await page.screenshot({ path: path.join(shots, 'pen-drawn.png') });

  // ---- Space-drag pans with the Pen in hand and places no node
  const panPaths = await counts('n');
  const tx0 = await page.evaluate(() => window.stemma.view.tx);
  const a = await screen(600, 300); // clear of the right pane's resizer at 1280 px wide
  await page.keyboard.down(' ');
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 10); await page.mouse.up();
  await page.keyboard.up(' ');
  await page.keyboard.press('Enter');
  check(await page.evaluate(() => window.stemma.view.tx) !== tx0 && JSON.stringify(await counts('n')) === JSON.stringify(panPaths) && !(await page.evaluate(() => document.querySelector('#selection .pen-draft'))), 'Space-drag pans with the Pen and starts no draft');

  // ---- Measure: a slice at the pointer
  await page.keyboard.press('l');
  const m = await screen(250, 250);
  await page.mouse.move(m.x, m.y);
  await page.waitForTimeout(100);
  const status = await page.textContent('#status');
  check(/Horizontal slice at y 250: ink/.test(status), `Measure reads the slice at the pointer (${status.split('   ')[0]})`);
  check(await page.evaluate(() => document.querySelectorAll('#selection .probe-run').length > 0), 'the slice is drawn');
  if (shots) await page.screenshot({ path: path.join(shots, 'measure.png') });

  // ---- Copy a whole path from n, paste into o in every master
  await page.keyboard.press('v');
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setSelection(s.layer.paths[0].points.map((q) => q.id)); });
  await page.keyboard.press(`${mod}+c`);
  await page.evaluate(() => window.stemma.session.canvas.setGlyph('o'));
  await page.waitForTimeout(100);
  const o0 = await counts('o');
  await page.keyboard.press(`${mod}+v`);
  const o1 = await counts('o');
  check(o1.every((n, i) => n === o0[i] + 1), `Cmd-V pasted the path into o in every master (${o0} -> ${o1})`);

  // ---- Union of the selection: the pasted path and o's outer contour, proposed
  const props0 = await page.evaluate(() => window.stemma.session.state.proposals.size);
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setSelection([...s.layer.paths[0].points, ...s.layer.paths.at(-1).points].map((q) => q.id)); });
  await page.keyboard.press(`${mod}+Shift+o`);
  const props1 = await page.evaluate(() => window.stemma.session.state.proposals.size);
  check(props1 === props0 + 1, 'Cmd-Shift-O proposes a union of the selected paths');
  // Cmd-Option-Shift-O: Glyphs' Remove Overlap in all masters, the same union as Cmd-Shift-O.
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setSelection([...s.layer.paths[0].points, ...s.layer.paths.at(-1).points].map((q) => q.id)); });
  await page.keyboard.press(`${mod}+Alt+Shift+KeyO`);
  const all = await page.evaluate(() => { const s = window.stemma.session; const p = [...s.state.proposals.values()].at(-1); return { n: s.state.proposals.size, scopes: p.steps.map((st) => st.scope ?? null) }; });
  check(all.n === props1 + 1 && all.scopes[0] === null, `Cmd-Option-Shift-O proposes the union in every master (${JSON.stringify(all)})`);
  // ⌘K "Union in this master only": the master in view only, which says the masters will not be compatible.
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setSelection([...s.layer.paths[0].points, ...s.layer.paths.at(-1).points].map((q) => q.id)); });
  await page.keyboard.press(`${mod}+k`);
  await page.fill('#cmdk-input', 'union this');
  await page.keyboard.press('Enter');
  const local = await page.evaluate(() => { const s = window.stemma.session; const p = [...s.state.proposals.values()].at(-1); return { n: s.state.proposals.size, scopes: p.steps.map((st) => st.scope) }; });
  const localStatus = await page.textContent('#status');
  check(local.n === all.n + 1 && local.scopes[0] === 'this' && /will not be compatible/.test(localStatus), `⌘K Union in this master only proposes the union in this master (${localStatus.split('   ')[0]})`);
  const partial = await page.evaluate(() => { const s = window.stemma.session; s.canvas.setSelection([s.layer.paths[0].points[0].id]); return s.state.proposals.size; });
  await page.keyboard.press(`${mod}+Shift+o`);
  check(await page.evaluate(() => window.stemma.session.state.proposals.size) === partial && /partly selected|two or more/.test(await page.textContent('#status')), 'a partial selection is refused, never widened');

  // ---- Tension slider on one handle of o
  const h = await page.evaluate(() => { const s = window.stemma.session; const q = s.layer.paths[0].points.find((r) => r.kind === 'handle'); s.canvas.setSelection([q.id]); return q.id; });
  await page.waitForTimeout(100);
  check(await page.isVisible('#tension-control input'), `one handle (${h}) shows the tension slider`);
  const d1 = await undoDepth();
  const snap = await page.evaluate(() => JSON.stringify(window.stemma.session.layer.paths[0]));
  await page.evaluate(() => { const i = document.querySelector('#tension-control input'); i.value = '0.8'; i.dispatchEvent(new Event('input')); });
  check(await undoDepth() === d1 && await page.evaluate(() => !!window.stemma.session.state.preview), 'moving the slider previews with nothing in history');
  await page.focus('#tension-control input');
  await page.keyboard.press('Escape');
  check(await page.evaluate((snap) => JSON.stringify(window.stemma.session.layer.paths[0]) === snap && !window.stemma.session.state.preview, snap), 'Escape puts the curve back');
  await page.evaluate(() => { const i = document.querySelector('#tension-control input'); i.value = '0.8'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); });
  check(await undoDepth() === d1 + 1, 'releasing the slider commits one undo step');
  if (shots) await page.screenshot({ path: path.join(shots, 'tension.png') });

  // A real drag released on its starting value leaves no preview, and the canvas keys work again.
  const box = await page.locator('#tension-control input').boundingBox();
  const d2 = await undoDepth();
  const cy = box.y + box.height / 2, cx = box.x + box.width / 2;
  await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 30, cy); await page.mouse.move(cx, cy); await page.mouse.up();
  check(await page.evaluate(() => !window.stemma.session.state.preview), 'a drag released on its start value leaves no preview');
  await page.keyboard.press('p');
  check(await page.evaluate(() => document.querySelector('#tool-palette [data-tool="pen"]').getAttribute('aria-pressed') === 'true'), 'canvas keys work after using the slider');
  await page.keyboard.press('v');
  void d2;

  // A drag of the slider that something takes away keeps its value, for its own curve in its own master (issue #968).
  for (const [name, away] of Object.entries({
    'Bold with the same handle selected': (h) => { const { canvas, font } = window.stemma.session; canvas.setMaster(font.masters[1].id); canvas.setSelection([h]); },
    Proof: () => window.stemma.session.canvas.setScene('proof'),
    Split: () => window.stemma.session.canvas.setSplit('letter'),
  })) {
    const was = await page.evaluate((h) => { const s = window.stemma.session; s.canvas.setSelection([h]); return { glyph: s.state.glyph, master: s.state.master, undo: s.state.undoStack.length, others: JSON.stringify(s.font.glyphs[s.state.glyph].layers[s.font.masters[1].id]) }; }, h);
    await page.waitForTimeout(150);
    const slider = await page.locator('#tension-control input').boundingBox(), y = slider.y + slider.height / 2;
    await page.mouse.move(slider.x + slider.width * 0.5, y); await page.mouse.down(); await page.mouse.move(slider.x + slider.width * 0.6, y, { steps: 3 });
    const shown = await page.evaluate(() => { const { state } = window.stemma.session; return JSON.stringify(state.preview.data.layers[state.master].paths.map((p) => p.points.map((q) => [Math.round(q.x), Math.round(q.y)]))); });
    await page.evaluate(([f, h]) => (0, eval)(f)(h), [`(${away})`, h]);
    await page.waitForTimeout(150);
    await page.mouse.move(slider.x + slider.width * 0.9, y, { steps: 3 }); await page.mouse.up();
    await page.waitForTimeout(100);
    const got = await page.evaluate((was) => {
      const s = window.stemma.session, { layers } = s.font.glyphs[was.glyph];
      return { mine: JSON.stringify(layers[was.master].paths.map((p) => p.points.map((q) => [q.x, q.y]))), others: JSON.stringify(layers[s.font.masters[1].id]), undo: s.state.undoStack.length - was.undo };
    }, was);
    check(got.mine === shown && got.others === was.others && got.undo === 1, `a slider's drag with ${name} brought up ends with the value it had, where it began`);
    await page.evaluate((was) => { const s = window.stemma.session; while (s.state.undoStack.length > was.undo) s.tools.history('undo'); s.canvas.setSplit(null); s.canvas.setScene('letter'); s.canvas.setMaster(was.master); }, was);
    await page.waitForTimeout(150);
  }

  // ---- Drag an anchor with the pointer: one moveAnchor step in this master
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setGlyph('n'); s.tools.edit([{ op: 'addAnchor', args: { name: 'top', x: 250, y: 760 } }], { why: 'anchor' }); s.canvas.setSelection([]); });
  await page.waitForTimeout(100);
  const d3 = await undoDepth();
  const from = await screen(250, 760), to = await screen(270, 760);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move((from.x + to.x) / 2, from.y); await page.mouse.move(to.x, to.y); await page.mouse.up();
  const anc = await page.evaluate(() => { const s = window.stemma.session; const a = s.layer.anchors.find((x) => x.name === 'top'); return { x: Math.round(a.x), sel: s.state.selection.has(a.id) }; });
  check(anc.x === 270 && anc.sel && await undoDepth() === d3 + 1, `dragging an anchor moves it as one undo step and keeps it selected (x ${anc.x})`);
  await page.keyboard.press('ArrowRight');
  check(await page.evaluate(() => Math.round(window.stemma.session.layer.anchors.find((x) => x.name === 'top').x)) === 271, 'an arrow nudges the selected anchor');

  // ---- A release the browser never reports (issue #754): the mouse goes on with no button down, and no pointerup came
  await page.waitForTimeout(400); // past a double click's time since the last press
  const cdp = await page.context().newCDPSession(page);
  const mouse = (type, x, y, buttons) => cdp.send('Input.dispatchMouseEvent', { type, x, y, buttons, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  const top = () => page.evaluate(() => { const { layer, state } = window.stemma.session; return `${Math.round(layer.anchors.find((x) => x.name === 'top').x)}, preview ${!!state.preview}`; });
  const d3b = await undoDepth(), a0 = await screen(271, 760), a1 = await screen(291, 760);
  const pane = await page.evaluate(() => { const x = document.getElementById('stage').getBoundingClientRect().left - 60; return { x, off: !document.elementFromPoint(x, 400).closest('.stage') }; });
  await mouse('mouseMoved', a0.x, a0.y, 0); await mouse('mousePressed', a0.x, a0.y, 1); await mouse('mouseMoved', a1.x, a1.y, 1);
  const during = await top();
  await mouse('mouseMoved', a1.x + 50, a1.y, 0);
  const lostAt = `${await top()}, ${await undoDepth() - d3b} step`;
  await mouse('mouseMoved', pane.x, 400, 0); await mouse('mousePressed', pane.x, 400, 1); await mouse('mouseMoved', a1.x + 80, a1.y, 1); await mouse('mouseReleased', a1.x + 80, a1.y, 0);
  const later = `${await top()}, ${await undoDepth() - d3b} step`;
  check(pane.off && during === '291, preview true' && lostAt === '291, preview false, 1 step' && later === lostAt, `a drag whose release is never reported ends once, where it was, and a press on a pane let go over the canvas adds nothing (${during}; ${lostAt}; ${later})`);
  await page.evaluate(() => window.stemma.session.tools.history('undo'));
  await page.waitForTimeout(400);
  // A second button pressed and let go in the middle of a drag: Chromium drops the capture then, with the first still down.
  const d3c = await undoDepth();
  await page.mouse.move(a0.x, a0.y); await page.mouse.down(); await page.mouse.move((a0.x + a1.x) / 2, a0.y);
  await page.mouse.down({ button: 'middle' }); await page.mouse.up({ button: 'middle' }); await page.mouse.move(a1.x, a1.y); await page.mouse.up();
  const both = `${await top()}, ${await undoDepth() - d3c} step`;
  check(both === '291, preview false, 1 step', `a second button that comes and goes leaves a drag going (${both})`);
  // Cmd-Z in a drag, held or lost, takes back the step before it, and that step can be redone.
  for (const buttons of [1, 0]) {
    await page.waitForTimeout(400);
    await mouse('mouseMoved', a1.x, a1.y, 0); await mouse('mousePressed', a1.x, a1.y, 1); await mouse('mouseMoved', a1.x + 30, a1.y, 1);
    await page.keyboard.press(`${mod}+z`);
    await mouse('mouseMoved', a1.x + 60, a1.y, buttons); await mouse('mouseReleased', a1.x + 60, a1.y, 0);
    const undone = await top();
    await page.keyboard.press(`${mod}+Shift+z`);
    const redone = await top();
    check(undone === '271, preview false' && redone === '291, preview false', `Cmd-Z in a drag ${buttons ? 'still held' : 'whose release was lost'} drops it, and redo brings back what it took (${undone}; ${redone})`);
  }
  await page.evaluate(() => window.stemma.session.tools.history('undo'));

  // ---- Bounds and resize: the drawn square from the Pen, 200 wide, to 100 around its left edge
  await page.evaluate(() => { const s = window.stemma.session; const q = s.layer.paths.find((p) => p.closed && p.points.length === 4 && p.points.every((r) => r.y >= 600)); s.canvas.setSelection(q.points.map((r) => r.id)); });
  await page.waitForTimeout(100);
  check(await page.isVisible('#bounds-control') && await page.inputValue('#bounds-control [data-axis="width"]') === '200', 'the bounds control reads the selection (W 200)');
  check(await page.evaluate(() => document.querySelectorAll('#selection .bounds-points').length === 4), 'the points box is drawn');
  const d4 = await undoDepth();
  await page.fill('#bounds-control [data-axis="width"]', '37');
  await page.press('#bounds-control [data-axis="width"]', 'Escape');
  check(await undoDepth() === d4 && await page.inputValue('#bounds-control [data-axis="width"]') === '200', 'Escape in W puts the value back and resizes nothing');
  await page.selectOption('#bounds-control select', 'left');
  await page.fill('#bounds-control [data-axis="width"]', '100');
  await page.press('#bounds-control [data-axis="width"]', 'Enter');
  await page.waitForTimeout(100);
  const sq = await page.evaluate(() => { const s = window.stemma.session; const q = s.layer.paths.find((p) => p.closed && p.points.length === 4 && p.points.every((r) => r.y >= 600)); return q.points.map((r) => Math.round(r.x)); });
  check(JSON.stringify(sq) === '[100,200,200,100]', `typing W 100 resizes around the left edge (${sq})`);

  // ---- Option-J splits an inside corner and rejoins it
  await page.evaluate(() => { const s = window.stemma.session; s.tools.edit([{ op: 'addPath', args: { points: [[1000, 0], [1300, 0], [1300, 100], [1100, 100], [1100, 500], [1000, 500]] } }], { why: 'L' }); const q = s.layer.paths.at(-1).points.find((r) => r.x === 1100 && r.y === 100); s.canvas.setSelection([q.id]); });
  const nodes = () => page.evaluate(() => window.stemma.session.layer.paths.at(-1).points.length);
  await page.keyboard.press('Alt+KeyJ');
  check(await nodes() === 7, 'Option-J splits the selected inside corner');
  await page.keyboard.press('Alt+KeyJ');
  check(await nodes() === 6, 'Option-J again rejoins it');

  // ---- Glyphs keys (docs/design/bezier-editor-spec.md, Keyboard shortcuts)
  const mastersIds = await page.evaluate(() => window.stemma.session.font.masters.map((m) => m.id));
  await page.keyboard.press(`${mod}+Digit2`);
  check(await page.evaluate(() => window.stemma.session.state.master) === mastersIds[1], 'Cmd-2 shows the second master');
  await page.keyboard.press(`${mod}+Digit1`);
  check(await page.evaluate(() => window.stemma.session.state.master) === mastersIds[0], 'Cmd-1 shows the first master');
  const retract = await page.evaluate(() => {
    const s = window.stemma.session;
    const path = s.layer.paths.find((p) => p.points.some((q) => q.kind === 'handle'));
    const i = path.points.findIndex((q) => q.kind === 'handle');
    s.canvas.setSelection([path.points[i].id, path.points[i + 1].id]);
    return { path: path.id, before: path.points.filter((q) => q.kind === 'handle').length };
  });
  await page.keyboard.press('Backspace');
  const handlesAfter = await page.evaluate((id) => window.stemma.session.layer.paths.find((p) => p.id === id).points.filter((q) => q.kind === 'handle').length, retract.path);
  check(handlesAfter === retract.before - 2, `Delete with only handles selected retracts them (${retract.before} to ${handlesAfter} handles)`);
  await page.keyboard.press('p');
  const p0 = await screen(0, -150), p1 = await screen(200, -150);
  await page.mouse.click(p0.x, p0.y);
  await page.mouse.move(p1.x, p1.y); await page.mouse.down(); await page.mouse.move(p1.x + 30, p1.y, { steps: 3 });
  await page.keyboard.down('Alt'); await page.mouse.move(p1.x + 30, p1.y - 40, { steps: 3 }); await page.keyboard.up('Alt');
  await page.keyboard.down(' '); await page.mouse.move(p1.x + 50, p1.y - 40, { steps: 3 }); await page.keyboard.up(' ');
  await page.mouse.up();
  await page.keyboard.press('Enter');
  const penPath = await page.evaluate(() => { const q = window.stemma.session.layer.paths.at(-1).points; return q.map((r) => [r.kind, r.nodeType ?? '', Math.round(r.x), Math.round(r.y)]); });
  const penEnd = penPath.filter((r) => r[0] === 'node').at(-1);
  const penIn = penPath.filter((r) => r[0] === 'handle').at(-1);
  // The incoming handle stays level: Option moved only the outgoing one (dropped at the open end); Space then moved the node and both along.
  check(penIn[3] === -150 && penEnd[2] - penIn[2] > 40 && penEnd[2] > 215, `Option keeps only the outgoing handle and Space moves the node during a Pen drag (${JSON.stringify(penPath)})`);
  await page.keyboard.press('v');

  // ---- The Glyphs keys added after the first pass: Invert Selection, Fit Curve, the Lasso, zoom and the Hand and Zoom tools
  const total = await page.evaluate(() => { const s = window.stemma.session; const L = s.layer; const one = L.paths.at(0).points[0].id; s.canvas.setSelection([one]); return L.paths.reduce((n, p) => n + p.points.length, 0) + (L.anchors ?? []).length; });
  await page.keyboard.press(`${mod}+Alt+Shift+KeyI`);
  check(await page.evaluate(() => window.stemma.session.state.selection.size) === total - 1, `Cmd-Option-Shift-I inverts the selection (${total - 1} of ${total})`);
  const fitTarget = await page.evaluate(() => {
    const s = window.stemma.session;
    const path = s.layer.paths.find((p) => p.points.some((q) => q.kind === 'handle'));
    const h = path.points.find((q) => q.kind === 'handle');
    s.canvas.setSelection([h.id]);
    return { id: h.id, x: h.x, y: h.y };
  });
  const dFit = await undoDepth();
  await page.keyboard.press('Control+Alt+Digit8');
  const fitMoved = await page.evaluate((id) => { const s = window.stemma.session; for (const p of s.layer.paths) for (const q of p.points) if (q.id === id) return { x: q.x, y: q.y }; return null; }, fitTarget.id);
  check(await undoDepth() === dFit + 1 && fitMoved && (fitMoved.x !== fitTarget.x || fitMoved.y !== fitTarget.y), `Option-Ctrl-8 fits the curve at 100% as one undo step (${JSON.stringify(fitTarget)} -> ${JSON.stringify(fitMoved)})`);
  await page.keyboard.press('Shift+KeyV');
  check(await page.evaluate(() => document.querySelector('#tool-palette [data-tool="lasso"]').getAttribute('aria-pressed') === 'true'), 'Shift-V picks the Lasso');
  // Bring the L drawn above into view: it sits right of the n.
  await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); window.stemma.view.fit({ xMin: 900, xMax: 1450, yMin: -100, yMax: 650 }, r.width, r.height); window.stemma.session.canvas.setSelection([]); window.stemma.requestRender(); });
  const lassoPts = [[950, -50], [950, 600], [1400, -50]];
  const l0 = await screen(...lassoPts[0]);
  await page.mouse.move(l0.x, l0.y); await page.mouse.down();
  for (const [x, y] of [...lassoPts.slice(1), lassoPts[0]]) { const q = await screen(x, y); await page.mouse.move(q.x, q.y, { steps: 8 }); }
  await page.mouse.up();
  const lassoed = await page.evaluate(() => { const s = window.stemma.session; const L = s.layer.paths.find((p) => p.points.some((q) => q.x === 1300 && q.y === 0)); return L.points.filter((q) => s.state.selection.has(q.id)).map((q) => [Math.round(q.x), Math.round(q.y)]); });
  check(JSON.stringify(lassoed) === '[[1000,0],[1300,0],[1100,100],[1000,500]]', `the Lasso selects the points inside its outline, not its box (${JSON.stringify(lassoed)})`);
  await page.keyboard.press('Shift+KeyV');
  check(await page.evaluate(() => document.querySelector('#tool-palette [data-tool="select"]').getAttribute('aria-pressed') === 'true'), 'Shift-V again goes back to Select');
  const zoom = () => page.evaluate(() => window.stemma.view.zoom);
  const z0 = await zoom();
  await page.keyboard.press(`${mod}+Equal`);
  check(Math.abs(await zoom() - z0 * 2) < 1e-9, 'Cmd-Plus zooms in');
  await page.keyboard.press(`${mod}+Minus`);
  check(Math.abs(await zoom() - z0) < 1e-9, 'Cmd-Minus zooms out');
  await page.keyboard.press(`${mod}+Alt+Digit0`);
  check(Math.abs(await zoom() - 1) < 1e-9, 'Cmd-Option-0 shows actual size, one unit to one pixel');
  await page.keyboard.press(`${mod}+Digit0`);
  const zFit = await zoom();
  check(Math.abs(zFit - 1) > 1e-6 && await page.evaluate(() => window.stemma.session.state.master) === mastersIds[0], `Cmd-0 fits the layer and picks no master (zoom ${zFit.toFixed(3)})`);
  const shapes = JSON.stringify(await counts('n'));
  await page.keyboard.press('h');
  const tx1 = await page.evaluate(() => window.stemma.view.tx);
  const c = await screen(250, 250);
  await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 60, c.y + 10, { steps: 4 }); await page.mouse.up();
  check(Math.abs(await page.evaluate(() => window.stemma.view.tx) - tx1 - 60) < 1 && JSON.stringify(await counts('n')) === shapes, 'H picks the Hand, and its drag moves the view and nothing else');
  await page.keyboard.press('z');
  const zz = await zoom();
  const cz = await screen(250, 250);
  await page.mouse.click(cz.x, cz.y);
  check(Math.abs(await zoom() - zz * 2) < 1e-9, 'Z picks the Zoom tool, and a click zooms in');
  await page.keyboard.down('Alt'); await page.mouse.click(cz.x, cz.y); await page.keyboard.up('Alt');
  check(Math.abs(await zoom() - zz) < 1e-9, 'Option-click with the Zoom tool zooms out');
  const za = await screen(0, 0), zb = await screen(500, 500);
  await page.mouse.move(za.x, za.y); await page.mouse.down(); await page.mouse.move(zb.x, zb.y, { steps: 5 }); await page.mouse.up();
  const zbox = await page.evaluate(() => { const r = document.getElementById('stage').getBoundingClientRect(); const v = window.stemma.view; return { w: r.width, h: r.height, z: v.zoom }; });
  check(Math.abs(zbox.z - Math.min(zbox.w, zbox.h) / 500) < 1e-6 && JSON.stringify(await counts('n')) === shapes, `a Zoom-tool drag fills the view with its rectangle (zoom ${zbox.z.toFixed(3)})`);
  await page.keyboard.press('v');

  check(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  await browser.close();
})();
