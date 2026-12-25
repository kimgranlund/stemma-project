#!/usr/bin/env node
// Rail panels smoke test for the panes drawn as Solid components from a pure model:
// Kerning, Recipes, Italic and Samples (docs/design/code-rubric.md, section P), and the Layers pane's shape list.
// Needs Playwright with Chromium (not a dependency of this repo). Start the
// server first, replaying so no key is needed: npm start -- --replay gateway/replay
//   node scripts/panels-smoke.cjs [url]
// In the light and the dark theme it checks: Kerning asks for a gap, then explains a
// picked one in every master, and its pair list keeps keyboard focus through an edit (Enter,
// Tab, a row the value sort moves) and a Delete, leaves focus in the chat composer when an
// edit ends by clicking there, writes the master in view only, and
// restores an emptied field; Recipes classifies typed lines, keeps the text across a
// close and reopen, and its Build button is off with nothing ready; Italic adds a recipe
// from its form, keeps typed values when a change is refused, previews a slanted glyph as
// two drawings, and clears the recipe; Samples saves the proof text, marks a recalled
// sample and deletes it, keeping focus inside, moves to the other half's button in one click and stays
// inside a narrow window; Escape with the shortcuts sheet open over a Pen draft closes the sheet and
// keeps the draft; Layers' shape list disables a move at each end, keeps the focus on the
// same row after a click, a Shift-click and a move by the keyboard, and a Shift-click takes a
// selected path out with its handles; Cuts' Bake and Remove keep focus in the section; a closed pane leaves nothing behind; there are no page errors;
// a coordinate typed in Selection and not entered is written to what it was typed for, and nowhere once that is gone;
// and so are Info's fields, the width of the selected points, a pair's kerning and a cut's parameter,
// where a value put back, reset or typed over leaves nothing behind for the next, and a blank in Selection or Info writes nothing; a slider held while its component leaves the view writes nothing;
// Spacing's fields take every key they name and dim a field that is off; Kerning says which record wins in words, and in
// forced colours underlines the sorted header; hidden words below the fold never make the page itself scroll;
// and all visible text in each pane keeps 4.5:1 contrast.

const { chromium } = require('playwright');
const { openPane } = require('./smoke-panes.cjs');
const { contrastReport } = require('./smoke-contrast.cjs');

const url = process.argv[2] ?? 'http://localhost:5173/';
let failed = 0;
const fail = (msg) => { failed++; console.error(`FAIL ${msg}`); };
const ok = (msg) => console.log(`ok ${msg}`);
const check = (cond, msg, detail = '') => (cond ? ok(msg) : fail(`${msg}${detail ? ` (${detail})` : ''}`));

/**
 * A value typed in Selection and not entered goes to what it was typed for, whatever takes its place (#926): a click
 * on another node, for a node and for a component, another glyph or master in view, and the node deleted meanwhile.
 * Each case leaves by removing the field, so the change is fired from inside the redraw, and undoes what it wrote.
 */
async function typedAndLeft(page, scheme, nodeId) {
  const X = '#inspector input[data-axis="x"]';
  const places = () => page.evaluate(() => {
    const s = window.stemma.session, at = {};
    for (const [g, glyph] of Object.entries(s.font.glyphs)) for (const [m, layer] of Object.entries(glyph.layers)) {
      for (const q of layer.paths.flatMap((path) => path.points)) at[`${g}/${m}/${q.id}`] = q.x;
      for (const c of layer.components ?? []) at[`${g}/${m}/${c.id}`] = c.transform[4];
    }
    return { at, undo: s.state.undoStack.length, selection: [...s.state.selection].join(), glyph: s.state.glyph, master: s.state.master };
  });
  const typed = async (id, leave) => {
    await page.evaluate((i) => window.stemma.session.canvas.setSelection([i]), id);
    await page.waitForFunction((i) => document.querySelector('#inspector h3')?.textContent.endsWith(` ${i}`), id);
    const before = await places();
    const x = before.at[`${before.glyph}/${before.master}/${id}`] + 37;
    await page.fill(X, String(x));
    await leave();
    await page.waitForTimeout(100);
    const after = await places();
    // Nodes and components only: a node's handles follow it, as in a drag.
    const moved = Object.keys(after.at).filter((k) => !/\/h[^/]*$/.test(k) && after.at[k] !== before.at[k]);
    return { moved, want: `${before.glyph}/${before.master}/${id}`, right: after.at[`${before.glyph}/${before.master}/${id}`] === x, steps: after.undo - before.undo, selection: after.selection, glyph: after.glyph, master: after.master };
  };
  const undoLast = (n = 1) => page.evaluate((k) => { for (let i = 0; i < k; i++) window.stemma.session.tools.history('undo'); }, n);
  const isRight = (r) => r.right && r.moved.join() === r.want && r.steps === 1;
  // Two of them, since a second click on one node so soon is a double click, which changes its type.
  const [otherId, thirdId] = await page.evaluate((id) => { const n = window.stemma.session.layer.paths[0].points.filter((q) => q.kind === 'node'), i = n.findIndex((q) => q.id === id); return [3, 5].map((k) => n[(i + k) % n.length].id); }, nodeId);
  const clickOn = (target) => async () => {
    const [px, py] = await page.evaluate((id) => { const w = window.stemma, q = w.session.layer.paths[0].points.find((r) => r.id === id), c = w.view.toScreen(q.x, q.y), r = document.getElementById('stage').getBoundingClientRect(); return [r.x + c.x, r.y + c.y]; }, target);
    await page.mouse.click(px, py);
  };
  const clicked = await typed(nodeId, clickOn(otherId));
  check(isRight(clicked) && clicked.selection === otherId, `${scheme}: an x typed for one node goes to it when another is clicked, as one undo step, and the clicked node stays selected`, JSON.stringify(clicked));
  if (clicked.steps) await undoLast(clicked.steps);
  await page.evaluate(() => window.stemma.session.canvas.commitSteps([{ op: 'addComponent', args: { base: 'o', transform: [1, 0, 0, 1, 900, 0] } }], 'Place o'));
  const placed = await page.evaluate(() => window.stemma.session.layer.components.at(-1).id);
  const fromComponent = await typed(placed, clickOn(thirdId));
  check(isRight(fromComponent) && fromComponent.selection === thirdId, `${scheme}: an x typed for a component goes to it when a node is clicked`, JSON.stringify(fromComponent));
  // A second placement: the same field, left for a thing of its own kind.
  await page.evaluate(() => window.stemma.session.canvas.commitSteps([{ op: 'addComponent', args: { base: 'o', transform: [1, 0, 0, 1, 1500, 0] } }], 'Place o'));
  const second = await page.evaluate(() => window.stemma.session.layer.components.at(-1).id);
  const toComponent = await typed(placed, () => page.evaluate((id) => window.stemma.session.canvas.setSelection([id]), second));
  check(isRight(toComponent) && toComponent.selection === second, `${scheme}: and when another component is selected`, JSON.stringify(toComponent));
  await undoLast(2 + fromComponent.steps + toComponent.steps);
  // Another glyph with the same id selected at once, and another master: the write names the glyph and master it left.
  const home = await page.evaluate(() => window.stemma.session.state.master);
  const shared = await page.evaluate(() => { const s = window.stemma.session, ids = new Set(s.font.glyphs.o.layers[s.state.master].paths.flatMap((p) => p.points).map((q) => q.id)); return s.layer.paths[0].points.find((q) => q.kind === 'node' && ids.has(q.id)).id; });
  const toGlyph = await typed(shared, () => page.evaluate((id) => { const c = window.stemma.session.canvas; c.setGlyph('o'); c.setSelection([id]); }, shared));
  check(isRight(toGlyph) && toGlyph.glyph === 'o' && toGlyph.selection === shared, `${scheme}: an x typed in n is written in n when o comes into view with the same id selected`, JSON.stringify(toGlyph));
  if (toGlyph.steps) await undoLast(toGlyph.steps);
  await page.evaluate(() => window.stemma.session.canvas.setGlyph('n'));
  const toMaster = await typed(nodeId, () => page.evaluate(() => { const s = window.stemma.session; s.canvas.setMaster(s.font.masters.find((m) => m.id !== s.state.master).id); }));
  check(isRight(toMaster) && toMaster.master !== home, `${scheme}: an x typed in one master is written there when another comes into view`, JSON.stringify(toMaster));
  if (toMaster.steps) await undoLast(toMaster.steps);
  await page.evaluate((m) => window.stemma.session.canvas.setMaster(m), home);
  // The node deleted while its value waits: nothing is written, and no error is thrown (errors, below).
  const deleted = await typed(otherId, () => page.evaluate((id) => { window.stemma.session.tools.edit([{ op: 'deleteNodes', args: { ids: [id] } }], { why: 'Delete a node' }); }, otherId));
  check(!deleted.moved.length && deleted.steps === 1, // the delete itself
    `${scheme}: an x typed for a node deleted meanwhile is written nowhere`, JSON.stringify(deleted));
  await undoLast();
  // A rename keeps the field. A value typed before a font is opened is not written into it; one typed after is, also
  // where the same node is selected again at once.
  await page.evaluate((id) => window.stemma.session.canvas.setSelection([id]), nodeId);
  await page.focus(X);
  await page.evaluate(([glyph, name]) => window.stemma.session.tools.edit([{ op: 'renameGlyph', args: { glyph, to: name } }], { why: 'Rename' }), ['n', 'n.kept']);
  await page.waitForTimeout(50);
  check(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), X), `${scheme}: a rename of the glyph leaves the focus in the field`);
  await undoLast();
  const reopen = (ids) => page.evaluate((i) => { const s = window.stemma.session; s.loadFont({ ...s.font }, { glyph: 'n' }); s.canvas.setSelection(i); }, ids);
  const opened = await typed(nodeId, () => reopen([]));
  if (opened.moved.length) await undoLast();
  await page.evaluate((id) => window.stemma.session.canvas.setSelection([id]), nodeId);
  await page.waitForSelector(X);
  await reopen([nodeId]);
  const next = await typed(nodeId, () => page.press(X, 'Enter'));
  check(!opened.moved.length && isRight(next), `${scheme}: an x typed before a font is opened is not written into it, and one typed after is`, JSON.stringify({ opened, next }));
  if (next.steps) await undoLast(next.steps);
  await page.evaluate((id) => window.stemma.session.canvas.setSelection([id]), nodeId);
  await page.waitForFunction((i) => document.querySelector('#inspector h3')?.textContent.endsWith(` ${i}`), nodeId);
}

/**
 * The same for the other fields a value waits in (#951): Info's x, the width of the selected points, a pair's kerning and
 * a cut's parameter. Each types a value, changes what is current without leaving the field, and names what may change.
 */
async function typedElsewhere(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  /** Node positions, kerning and open proposals, by name. */
  const now = () => page.evaluate(() => {
    const s = window.stemma.session, at = {};
    for (const [g, glyph] of Object.entries(s.font.glyphs)) for (const [m, layer] of Object.entries(glyph.layers)) for (const q of layer.paths.flatMap((p) => p.points)) if (q.kind === 'node') at[`${g}/${m}/${q.id}`] = Math.round(q.x);
    for (const m of s.font.masters) for (const [a, seconds] of Object.entries(m.kerning ?? {})) for (const [b, v] of Object.entries(seconds)) at[`${m.id} ${a} ${b}`] = v;
    for (const p of s.state.proposals.values()) at[p.id] = p.why;
    return { at, undo: s.state.undoStack.length };
  });
  const X = '#info [data-info-selection] input[data-axis="x"]', W = '#bounds-control [data-axis="width"]', K = 'tr[data-kern-pair="n o"] input';
  const A = '[data-subpane="treatments"] input[aria-label="angle"]';
  const point = (s) => s.canvas.setSelection(['n2']), two = (s) => s.canvas.setSelection(['n2', 'n7']);
  const pair = (s) => s.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -10, masters: ['m-light'] } }], { why: 'Kern' });
  const fills = async (s) => {
    s.tools.edit([{ op: 'addPath', args: { points: [[900, 0], [1200, 0], [1200, 500], [900, 500]] } }], { why: 'A second shape' });
    const ids = s.layer.paths.map((p) => p.id);
    await s.tools.apply('fillLines', [ids[0]], { pattern: 'hatch', angle: 0, step: 60 });
    await s.tools.apply('fillLines', [ids.at(-1)], { pattern: 'flow' });
    const t = s.layer.treatments[0];
    s.canvas.pickCut({ hit: { target: t.target, x: 0, y: 0, distance: 0, treatment: t.id, type: t.type } });
  };
  const other = (s) => s.canvas.setSelection(['n3', 'n4']), bold = (s) => { const ids = [...s.state.selection]; s.canvas.setMaster('m-bold'); s.canvas.setSelection(ids); };
  const glyph = (s) => { const ids = [...s.state.selection]; s.canvas.setGlyph('o'); s.canvas.setSelection(ids); };
  const font = (s) => { const ids = [...s.state.selection]; s.loadFont({ ...s.font }, { glyph: 'n' }); s.canvas.setSelection(ids); };
  const gone = (s) => s.tools.edit([{ op: 'deleteNodes', args: { ids: ['n2'] } }], { why: 'Delete' }), unkern = (s) => s.tools.edit([{ op: 'deleteKerningPair', args: { first: 'n', second: 'o', masters: ['m-light'] } }], { why: 'Delete' });
  const nextCut = (s) => { const t = s.layer.treatments[1]; s.canvas.pickCut({ hit: { target: t.target, x: 0, y: 0, distance: 0, treatment: t.id, type: t.type } }); };
  const move = (s) => s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], { why: 'Move' });
  const undo = (s) => s.tools.history('undo');
  const x = { 'n/m-light/n2': 777 }, wide = { 'n/m-light/n2': 14, 'n/m-light/n7': 347 }, none = {};
  /** @type {[string, string | null, Function, string, string, Function, Record<string, unknown>, Function?][]} */
  const cases = [
    ['Info, another node', null, point, X, '777', other, x], ['Info, another glyph', null, point, X, '777', glyph, x], ['Info, another master', null, point, X, '777', bold, x],
    ['Info, another font', null, point, X, '777', font, none], ['Info, an undo', null, point, X, '777', undo, { 'n/m-light/n2': 80 }, move], ['Info, the node deleted', null, point, X, '777', gone, none],
    ['width, other points', null, two, W, '333', other, wide], ['width, another glyph', null, two, W, '333', glyph, wide], ['width, another master', null, two, W, '333', bold, wide],
    ['width, another font', null, two, W, '333', font, none], ['width, an undo', null, two, W, '333', undo, wide, move], ['width, a point deleted', null, two, W, '333', gone, none],
    ['kerning, another master', 'kerning', pair, K, '-77', bold, { 'm-light n o': -77 }], ['kerning, another font', 'kerning', pair, K, '-77', font, none], ['kerning, the pair deleted', 'kerning', pair, K, '-77', unkern, none],
    ['cut, another cut', 'treatments', fills, A, '33', nextCut, none],
  ];
  for (const [what, pane, prepare, field, value, leave, want, first] of cases) {
    await page.goto(url);
    await page.waitForFunction(() => window.stemma?.session);
    if (pane) await openPane(page, pane);
    const act = (fn) => page.evaluate(`(async () => { await (${fn})(window.stemma.session); })()`);
    if (first) await act(first);
    await act(prepare);
    await page.locator(field).click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(value);
    const before = await now();
    await act(leave);
    await page.waitForTimeout(60);
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(60);
    const after = await now();
    const changed = Object.fromEntries(Object.entries(after.at).filter(([k, v]) => before.at[k] !== v));
    const own = { [String(undo)]: -1, [String(gone)]: 1, [String(unkern)]: 1 }[String(leave)] ?? 0; // the undo steps leaving took itself
    const wrote = leave === font ? after.undo : after.undo - before.undo - own;
    const wanted = Object.keys(want).length && !what.startsWith('Info, an undo') ? 1 : 0;
    check(JSON.stringify(changed) === JSON.stringify(want) && wrote === wanted && !errors.length, `a value typed and left: ${what}`, JSON.stringify({ changed, want, wrote, errors }));
    errors.length = 0;
  }
  // A value put back, reset or typed over is over: what is typed next is for what is in view then. A step is a text to
  // type, a key in brackets, or what changes meanwhile; the sliders are held while it does.
  const P = '[data-subpane="kerning"] tr[data-kern-pair="n v"] input', S = '#info input[data-smart-axis="Tall"]';
  const kern = (s) => s.tools.edit([['o', -10, 'm-light'], ['o', -20, 'm-bold'], ['v', -40, 'm-bold']].map(([second, value, m]) => ({ op: 'setKerningPair', args: { first: 'n', second, value, masters: [m] } })), { why: 'Kern' });
  const lone = (s) => s.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -10, masters: ['m-light'] } }, { op: 'setKerningPair', args: { first: 'n', second: 'v', value: -40, masters: ['m-bold'] } }], { why: 'Kern' });
  const wider = (s) => { s.tools.edit([{ op: 'moveNodes', args: { ids: ['n7'], dx: 50, dy: 0 } }], { why: 'Wider' }); s.canvas.setSelection(['n2', 'n7']); };
  const away = (s) => s.tools.edit([{ op: 'moveNodes', args: { ids: ['n4'], dx: 5, dy: 0 } }], { why: 'The agent moves another node' });
  const smart = (s) => {
    s.tools.edit([{ op: 'addGlyphAxis', args: { glyph: 'o', name: 'Tall', min: 0, max: 100 } }], { why: 'Axis' });
    s.tools.edit([{ op: 'addSmartLayer', args: { glyph: 'o', location: { Tall: 0 } } }], { why: 'Smart layer' });
    for (const glyph of ['n', 'v']) s.tools.edit([{ op: 'addComponent', args: { base: 'o', transform: [1, 0, 0, 1, 900, 0] } }], { glyph, allMasters: true, why: 'Place o' });
    s.canvas.setSelection([]);
  };
  const toV = (s) => s.canvas.setGlyph('v'), unplace = (s) => s.tools.edit([{ op: 'deleteComponent', args: { id: s.layer.components[0].id } }], { why: 'Delete', allMasters: true });
  const angle = (s) => s.tools.edit([{ op: 'setTreatmentParams', args: { id: s.layer.treatments[0].id, set: { angle: 10 } } }], { why: 'The agent turns the hatch' });
  const all = (s) => s.canvas.setAllMasters(true);
  const placed = (s) => { s.tools.edit([{ op: 'addComponent', args: { base: 'o', transform: [1, 0, 0, 1, 900, 0] } }], { why: 'Place o' }); s.canvas.setSelection([s.layer.components.at(-1).id]); };
  /** Sets kerning in Light: o for the pair n o, v for o v and n for v n. */
  const kernAs = (to) => `(s) => s.tools.edit(${JSON.stringify(Object.entries(to).map(([k, value]) => ({ op: 'setKerningPair', args: { first: { o: 'n', v: 'o', n: 'v' }[k], second: k, value, masters: ['m-light'] } })))}, { why: 'The agent kerns' })`;
  const trio = (s) => s.tools.edit([['n', 'o', -10], ['o', 'v', -40], ['v', 'n', 20]].map(([first, second, value]) => ({ op: 'setKerningPair', args: { first, second, value, masters: ['m-light'] } })), { why: 'Kern' });
  const byValue = async (s) => { trio(s); await new Promise((r) => setTimeout(r, 60)); document.querySelector('[data-sort="value"]').click(); };
  const even = (s) => s.tools.edit([{ op: 'setKerningPair', args: { first: 'n', second: 'o', value: -10, masters: ['m-light', 'm-bold'] } }], { why: 'Kern' });
  const inV = (s) => s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 5, dy: 0 } }], { glyph: 'v', why: 'The agent moves a node of v' });
  const otherCut = (s) => s.tools.edit([{ op: 'setTreatmentParams', args: { id: s.layer.treatments[1].id, set: { weight: 9 } } }], { why: 'The agent changes the other cut' });
  const stay = () => {}, next = (s) => s.canvas.setSelection(['n4']);
  /** @type {[string, string | null, Function, string, (string | Function)[], Record<string, unknown>, string?][]} */
  const again = [
    ['kerning put back, then another master', 'kerning', kern, K, ['-77', '-10', '[blur]', bold, '-50', '[Enter]'], { 'm-bold n o': -50 }],
    ['kerning reset by another master', 'kerning', kern, K, ['-77', bold, '-50', '[Enter]'], { 'm-bold n o': -50 }],
    ['kerning reset by another master, then left', 'kerning', kern, K, ['-77', bold, '[Tab]'], {}],
    ['kerning put back, then another font', 'kerning', kern, K, ['-77', '-10', '[blur]', font, '-50', '[Enter]'], { 'm-light n o': -50 }],
    ['kerning of a row that went, then another pair', 'kerning', lone, K, ['-77', bold, '-33', '[Enter]'], { 'm-light n o': -77, 'm-bold n v': -33 }, P],
    ['Info put back, then another node', null, point, X, ['777', '80', '[blur]', next, '555', '[Enter]'], { 'n/m-light/n4': 555 }],
    ['width put back, then another master', null, two, W, ['333', '200', '[blur]', bold, '300', '[Enter]'], { 'n/m-bold/n2': 'moved', 'n/m-bold/n7': 'moved' }],
    ['width typed over in another master', null, two, W, ['333', bold, '300', '[Enter]'], { 'n/m-bold/n2': 'moved', 'n/m-bold/n7': 'moved' }],
    ['width as it was before an undo', null, wider, W, ['300', undo, '250', '[Enter]'], { 'n/m-light/n2': 'moved', 'n/m-light/n7': 'moved' }],
    // Selection and Info agree (#954, #955): an edit elsewhere keeps the value waiting, a blank or a lone minus is no value.
    ...[['Info', null, X], ['Selection', 'selection', X.replace('#info [data-info-selection]', '#inspector')]].flatMap(([w, pane, field]) => [
      [`${w}, another node moved meanwhile`, pane, point, field, ['777', away, '[blur]'], { 'n/m-light/n2': 777, 'n/m-light/n4': 'moved' }],
      [`${w}, the same coordinate moved meanwhile`, pane, point, field, ['777', move, '[Tab]'], { 'n/m-light/n2': 85 }],
      [`${w}, All masters turned on meanwhile`, pane, point, field, ['777', all, '[Tab]'], { 'n/m-light/n2': 777, 'n/m-bold/n2': 'moved' }],
      ...['', '-'].flatMap((text) => [[`${w}, "${text}" writes nothing`, pane, point, field, [text, '[Tab]'], {}], [`${w}, "${text}" brings the value back`, pane, point, field, [text, '[Tab]'], { shows: '80' }]]),
      [`${w}, a component's x left blank`, pane, placed, field, ['', '[Tab]'], { shows: '900' }],
    ]),
    // Kerning and the cuts keep a waiting value too (#961), its row, text and focus with their pair wherever the sort puts it.
    ...[['a node', away, { 'n/m-light/n4': 'moved' }], ['another glyph', inV, { 'v/m-light/n2': 'moved' }], ['another pair', kernAs({ v: -5 }), { 'm-light o v': -5 }]].flatMap(([w, edit, also]) => [
      [`kerning, ${w} edited meanwhile`, 'kerning', trio, K, ['33', edit, '[Tab]'], { 'm-light n o': 33, ...also }],
      [`cut, ${w} edited meanwhile`, 'treatments', async (s) => { await fills(s); trio(s); }, A, ['33', edit, '[Tab]'], { proposal: 1 }],
    ]),
    ['cut, the other cut edited meanwhile', 'treatments', fills, A, ['33', otherCut, '[Tab]'], { proposal: 1 }],
    ...[['down', { v: 50 }], ['up', { n: -50 }], ['both ways', { v: 50, n: -50 }]].map(([w, to]) => [`kerning by value, other pairs moved ${w}`, 'kerning', byValue, K, ['33', kernAs(to), '[4]', '[Enter]'], { 'm-light n o': 334, ...(to.v && { 'm-light o v': to.v }), ...(to.n && { 'm-light v n': to.n }) }]),
    ['kerning, the same pair edited meanwhile', 'kerning', trio, K, ['33', kernAs({ o: -15 }), '[Tab]'], { 'm-light n o': -15 }],
    ['kerning, a master with the same value', 'kerning', even, K, ['33', bold, '[Tab]'], {}],
    ['kerning, a master with the same value shows it', 'kerning', even, K, ['33', bold], { shows: '-10' }],
    ['kerning, another font shows its value', 'kerning', trio, K, ['33', font], { shows: '-10' }],
    ['cut, its parameter edited meanwhile', 'treatments', fills, A, ['33', angle, '[Tab]'], { proposal: 0 }],
    ...[['Info', null, point, X, '80.4', '80'], ['Info', null, point, X, '79.6', '80'], ['kerning', 'kerning', kern, K, '-10.0', '-10'], ['width', null, two, W, '200.4', '200'], ['cut', 'treatments', fills, A, '999', '0']]
      .map(([w, pane, first, field, text, shows]) => [`${w}, ${text} entered shows what holds`, pane, first, field, [text, '[Enter]'], { shows }]),
    ['cut put back, then another cut', 'treatments', fills, A, ['33', '0', '[blur]', nextCut, '8', '[Enter]'], { proposal: 1 }, A.replace('angle', 'weight')],
    ...[['let go', stay, 1], ['another glyph', toV, 0], ['another master', bold, 0], ['another font', font, 0], ['the component deleted', unplace, 0]].map(([w, leave, n]) => [`slider, ${w}`, null, smart, S, ['[down]', leave, '[up]'], { sliders: n }]),
  ];
  for (const [what, pane, prepare, field, steps, want, then] of again) {
    await page.goto(url);
    await page.waitForFunction(() => window.stemma?.session);
    if (pane) await openPane(page, pane);
    const helpers = `const trio = ${trio}, fills = ${fills};`, act = (fn) => page.evaluate(`(async () => { ${helpers} await (${fn})(window.stemma.session); })()`);
    await act(prepare);
    await page.waitForTimeout(60);
    const before = await now(), sets = () => page.evaluate(() => window.stemma.session.state.undoStack.filter((e) => e.label.startsWith('Set Tall')).length);
    let into = field;
    for (const step of steps) {
      if (typeof step === 'function' || step.startsWith('(s)')) { await act(step); if (then) into = then; }
      else if (step === '[blur]') await page.evaluate(() => document.activeElement?.blur());
      else if (/^\[(Enter|Tab|\d)\]$/.test(step)) await page.keyboard.press(step.slice(1, -1));
      else if (step === '[up]') await page.mouse.up();
      else if (step === '[down]') { const b = await page.locator(field).boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width / 4, b.y + b.height / 2, { steps: 3 }); }
      else { await page.locator(into).click(); await page.keyboard.press('ControlOrMeta+a'); await (step ? page.keyboard.type(step) : page.keyboard.press('Backspace')); }
      await page.waitForTimeout(60);
    }
    const after = await now();
    const keys = Object.keys(after.at).filter((k) => before.at[k] !== after.at[k]);
    const got = 'shows' in want ? { shows: await page.locator(field).inputValue() } : 'sliders' in want ? { sliders: await sets() } : 'proposal' in want ? { proposal: keys.filter((k) => typeof after.at[k] === 'string').length } : Object.fromEntries(keys.map((k) => [k, want[k] === 'moved' ? 'moved' : after.at[k]]));
    const same = (o) => JSON.stringify(Object.entries(o).sort());
    check(same(got) === same(want) && !errors.length, `a value typed again: ${what}`, JSON.stringify({ got, want, errors }));
    errors.length = 0;
  }
  await page.close();
}

async function run(browser, scheme) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session);
  const cli = (line) => page.evaluate((l) => window.stemma.run(l), line);
  const open = (id) => openPane(page, id);
  const text = (sel) => page.locator(sel).first().textContent();
  const contrast = async (pane) => {
    // The whole page with the pane open: the report names elements by tag and class, not by pane.
    const low = (await page.evaluate(contrastReport)).filter((r) => r.ratio < 4.5);
    check(!low.length, `${scheme}: contrast with ${pane} open`, low.map((r) => `${r.sel} "${r.text}" ${r.ratio}:1`).join('; '));
  };
  const masters = await page.evaluate(() => window.stemma.session.font.masters.length);

  // Which of these elements are drawn in Highlight, read while forced colours are on.
  const highlighted = (sels) => page.evaluate((qs) => {
    const probe = document.createElement('div'); probe.style.backgroundColor = 'Highlight'; document.body.append(probe);
    const hl = getComputedStyle(probe).backgroundColor; probe.remove();
    return Object.fromEntries(Object.entries(qs).map(([k, q]) => { const el = document.querySelector(q); const cs = el && getComputedStyle(el); return [k, !!cs && cs.backgroundColor === hl && cs.boxShadow === 'none']; }));
  }, sels);
  // Spacing (panel redesign step 6): left, width and right as label-inside fields in one row, the neighbouring pairs
  // as rows; ArrowUp nudges one unit as one undo step and keeps the field's focus; no nudge buttons are left.
  await open('spacing');
  const SP = '[data-subpane="spacing"]';
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setGlyph('n'); });
  await page.waitForSelector(`${SP} .field-grid.three [data-spacing="left"] input`);
  const sp = await page.evaluate((sel) => ({
    order: [...document.querySelectorAll(`${sel} .field-grid.three .field-in`)].map((f) => `${f.dataset.spacing}:${f.querySelector('.field-label').textContent}`).join(),
    nudges: document.querySelectorAll(`${sel} [data-nudge]`).length,
    pairs: [...document.querySelectorAll(`${sel} [data-spacing-pair]`)].map((r) => r.classList.contains('pane-row')),
    head: document.querySelector(`${sel} > .subpane-head .section-count`)?.textContent,
    lsb: document.querySelector(`${sel} [data-spacing="left"] input`).value,
  }), SP);
  check(sp.order === 'left:L,width:W,right:R' && sp.nudges === 0 && sp.pairs.join() === 'true,true' && /^n, /.test(sp.head ?? ''), `${scheme}: Spacing shows L, W and R in one row, its neighbours as rows and the glyph in its header, with no nudge buttons`, JSON.stringify(sp));
  const spUndo = await page.evaluate(() => window.stemma.session.state.undoStack.length);
  await page.focus(`${SP} [data-spacing="left"] input`);
  await page.keyboard.press('ArrowUp');
  const nudged = await page.evaluate(([sel, at]) => ({ lsb: document.querySelector(`${sel} [data-spacing="left"] input`).value, steps: window.stemma.session.state.undoStack.length - at, focus: document.activeElement?.closest('[data-spacing]')?.dataset.spacing }), [SP, spUndo]);
  check(Number(nudged.lsb) === Number(sp.lsb) + 1 && nudged.steps === 1 && nudged.focus === 'left', `${scheme}: ArrowUp in Spacing's L nudges one unit as one undo step and keeps focus`, JSON.stringify(nudged));
  await page.evaluate(() => window.stemma.session.tools.history('undo'));
  {
    // The field's other keys: Shift-arrow is 10, Enter sets, Escape and leaving the field put the stored value back.
    const L = `${SP} [data-spacing="left"] input`, lsb = () => page.inputValue(L), steps = () => page.evaluate(() => window.stemma.session.state.undoStack.length);
    const from = Number(await lsb()), at0 = await steps(), keys = {};
    await page.focus(L);
    await page.keyboard.press('Shift+ArrowUp'); keys.shift = Number(await lsb()) - from;
    await page.fill(L, String(from + 3)); await page.keyboard.press('Enter'); keys.enter = Number(await lsb()) - from;
    await page.fill(L, '999'); await page.keyboard.press('Escape'); keys.escape = Number(await lsb()) - from;
    await page.fill(L, '999'); await page.evaluate(() => document.activeElement.blur()); keys.blur = Number(await lsb()) - from;
    keys.steps = await steps() - at0;
    check(JSON.stringify(keys) === '{"shift":10,"enter":3,"escape":3,"blur":3,"steps":2}', `${scheme}: in Spacing's L, Shift-arrow nudges 10, Enter sets, Escape and leaving put the value back`, JSON.stringify(keys));
    for (let i = 0; i < keys.steps; i++) await page.evaluate(() => window.stemma.session.tools.history('undo'));
    // Previous and next step through the glyph's places in the line.
    const line = await page.evaluate(() => { const s = window.stemma.session; const was = s.state.line; s.canvas.setLine(['n', 'o', 'n']); s.canvas.setOccurrence(0); return was; });
    const where = () => page.evaluate((sel) => `${window.stemma.session.occurrence().index} ${document.querySelector(`${sel} [data-occurrence-prev]`).disabled ? '-' : 'prev'} ${document.querySelector(`${sel} [data-occurrence-next]`).disabled ? '-' : 'next'}`, SP);
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-occurrence-next]`).disabled, SP);
    const walk = [await where()];
    await page.click(`${SP} [data-occurrence-next]`); walk.push(await where());
    await page.click(`${SP} [data-occurrence-prev]`); walk.push(await where());
    check(walk.join() === '0 - next,2 prev -,0 - next', `${scheme}: Spacing's previous and next step through the glyph's places in the line`, walk.join());
    await page.evaluate((was) => { const s = window.stemma.session; s.canvas.setLine(was); }, line);
    // A field that is off dims its label with its value.
    const dim = await page.evaluate((q) => { const i = document.querySelector(q), l = i.closest('.field-in').querySelector('.field-label'), c = (e) => getComputedStyle(e).color; const on = c(l) === c(i); i.disabled = true; const off = c(l) === c(i); i.disabled = false; return { on, off }; }, L);
    check(!dim.on && dim.off, `${scheme}: a Spacing field that is off dims its label with its value`, JSON.stringify(dim));
  }
  await contrast('spacing');

  // Kerning: nothing picked, then a gap in Proof explained in every master.
  await open('kerning');
  const K = '[data-subpane="kerning"]';
  check(/Pick the gap/.test(await text(K)), `${scheme}: Kerning asks for a gap when none is picked`);
  await cli('scene proof vo');
  await cli('gap 0');
  await page.waitForSelector(`${K} [data-kerning-master]`); // drawn only once a gap is picked
  const kern = await page.evaluate((sel) => ({
    pair: document.querySelector(`${sel} [data-kerning-pair]`)?.textContent,
    sections: document.querySelectorAll(`${sel} [data-kerning-master]`).length,
    rows: document.querySelectorAll(`${sel} [data-kerning-master] [data-candidate]`).length,
    winners: [...document.querySelectorAll(`${sel} [data-kerning-master]`)].map((m) => m.querySelectorAll('[data-candidate][aria-current="true"]').length),
  }), K);
  check(/v \| o/.test(kern.pair ?? '') && kern.sections === masters && kern.rows === 4 * masters && kern.winners.every((n) => n <= 1), `${scheme}: Kerning explains the picked gap in every master, four candidate rows each, at most one marked as winning`, JSON.stringify(kern));
  await contrast('kerning');

  // Kerning list: a field edit (Enter, Tab) and Delete keep keyboard focus in the list, and write the master in view only.
  await cli('edit setKerningPair first=n second=o value=-20 -- Kern');
  await cli('edit setKerningPair first=o second=v value=-35 -- Kern');
  await cli('edit setKerningPair first=v second=o value=-40 -- Kern');
  const row = (pair) => `${K} tr[data-kern-pair="${pair}"]`;
  await page.waitForSelector(row('o v'));
  await page.mouse.move(0, 0);
  const won = await page.evaluate((sel) => {
    const rows = [...document.querySelectorAll(`${sel} [data-candidate][aria-current="true"]`)];
    const probe = document.createElement('div'); probe.style.backgroundColor = 'var(--row-selected)'; document.querySelector(sel).append(probe);
    const tint = getComputedStyle(probe).backgroundColor; probe.remove();
    return { n: rows.length, name: rows[0]?.querySelector('.row-name')?.textContent, tinted: rows.every((r) => getComputedStyle(r).backgroundColor === tint) };
  }, K);
  check(won.n === 1 && won.name === 'Exception' && won.tinted, `${scheme}: once v o is kerned, its exception is the one winning candidate row, tinted`, JSON.stringify(won));
  {
    // The winning record is a Highlight row in forced colours, and says so in words.
    const [win, lose] = ['[data-candidate][aria-current="true"]', '[data-candidate]:not([aria-current])'].map((q) => `${K} ${q}`);
    if (await page.locator(win).count()) {
      await page.emulateMedia({ forcedColors: 'active' });
      const won = await highlighted({ win, lose });
      await page.emulateMedia({ forcedColors: 'none' });
      const said = await page.evaluate(([a, b]) => [a, b].map((q) => / wins$/.test(document.querySelector(q).textContent)).join(), [win, lose]);
      check(won.win && !won.lose && said === 'true,false', `${scheme}: Kerning's winning record is Highlight in forced colours and says it wins`, JSON.stringify({ won, said }));
    } else fail(`${scheme}: no winning kerning record to check`);
  }
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    return `${a?.closest('tr')?.getAttribute('data-kern-pair') ?? a?.tagName} ${a?.getAttribute('data-act') ?? a?.getAttribute('type') ?? ''}`.trim();
  });
  const stored = (l, r) => page.evaluate(([a, b]) => window.stemma.session.font.masters.map((m) => m.kerning?.[a]?.[b] ?? null), [l, r]);
  const before = await stored('n', 'o');
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-25.5');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(50);
  const afterEnter = await stored('n', 'o');
  check(await focused() === 'n o value' && afterEnter.filter((v, i) => v !== before[i]).length === 1 && afterEnter.includes(-25.5), `${scheme}: Kerning list keeps focus in the field after Enter and writes one master`, `${await focused()} ${JSON.stringify(afterEnter)}`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-30');
  await page.keyboard.press('Tab');
  await page.waitForTimeout(50);
  check(await focused() === 'n o delete', `${scheme}: Kerning list moves focus to the row's Delete after Tab`, await focused());
  await page.click(`${K} [data-kerning-list] th [data-sort="value"]`);
  check(await page.evaluate((sel) => [...document.querySelectorAll(`${sel} .kern-list th[aria-sort]`)].map((th) => th.querySelector('[data-sort]')?.dataset.sort).join(), K) === 'value', `${scheme}: Kerning's Value header sorts the pairs and is marked as the sort`);
  await page.emulateMedia({ forcedColors: 'active' });
  const lined = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} .kern-list th [data-sort]`)].map((b) => `${b.dataset.sort}:${getComputedStyle(b).textDecorationLine}`).join(), K);
  await page.emulateMedia({ forcedColors: 'none' });
  check(lined === 'left:none,right:none,value:underline', `${scheme}: in forced colours the sorted header alone is underlined`, lined);
  // In a short window the pair list's hidden Delete header is below the fold; then any scroller, with hidden words at its end.
  await page.setViewportSize({ width: 1440, height: 500 });
  const tall = await page.evaluate((sel) => {
    const over = () => document.documentElement.scrollHeight - innerHeight, out = { kerning: over(), rows: document.querySelectorAll(`${sel} .kern-list tbody tr`).length };
    for (const q of ['.pane-body', '.tab-panel:not([hidden])', '.chat-log']) {
      const end = document.createElement('div'); end.style.cssText = 'flex: none; padding-top: 3000px'; end.innerHTML = '<span class="visually-hidden">hidden</span>';
      document.querySelector(q).append(end); out[q] = over(); end.remove();
    }
    return out;
  }, K);
  await page.setViewportSize({ width: 1440, height: 900 });
  check(tall.rows > 0 && Object.entries(tall).every(([k, v]) => k === 'rows' || v <= 0), `${scheme}: hidden words below the fold leave the page as tall as the window`, JSON.stringify(tall));
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-50');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(50);
  const order = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} tr[data-kern-pair]`)].map((tr) => tr.getAttribute('data-kern-pair')), K);
  check(order[0] === 'n o' && await focused() === 'n o value', `${scheme}: Kerning list keeps focus on a row that the value sort moves`, `${order.join(', ')}; ${await focused()}`);
  // An edit left by clicking elsewhere (the change fires on blur) leaves focus where the person put it.
  await page.evaluate(() => document.querySelector('#tab-chat')?.click());
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-45');
  await page.click('#chat textarea');
  await page.waitForTimeout(50);
  const away = await page.evaluate(() => document.activeElement?.matches('#chat textarea') ?? false);
  check(away && (await stored('n', 'o')).includes(-45), `${scheme}: Kerning list leaves focus in the chat composer after an edit there`, await focused());
  // The stage takes no focus, so a click there drops focus to the page; the list must not take it back.
  await cli('scene letter');
  await page.waitForSelector('svg#stage', { state: 'visible' });
  await page.focus(`${row('n o')} [data-act="value"]`);
  await page.fill(`${row('n o')} [data-act="value"]`, '-44');
  await page.click('svg#stage');
  await page.waitForTimeout(50);
  const outside = await page.evaluate((sel) => !document.activeElement?.closest(`${sel} [data-kerning-list]`), K);
  check(outside && (await stored('n', 'o')).includes(-44), `${scheme}: Kerning list leaves focus outside the list after an edit ended on the stage`, await focused());
  await page.focus(`${row('n o')} [data-act="delete"]`);
  await page.keyboard.press('Enter');
  await page.waitForSelector(row('n o'), { state: 'detached' });
  await page.waitForTimeout(50);
  check(await focused() === `${order[1]} delete` && (await stored('n', 'o')).every((v, i) => (i === afterEnter.indexOf(-25.5) ? v === null : v === before[i])), `${scheme}: Kerning list moves focus to the next row's Delete after Delete`, await focused());
  check(/Delete kerning n o/.test(await text(`${K} [data-kern-note]`)), `${scheme}: Kerning list says what the last edit did`);
  await page.fill(`${row('o v')} [data-act="value"]`, '');
  await page.keyboard.press('Enter');
  check(await page.inputValue(`${row('o v')} [data-act="value"]`) === '-35' && (await stored('o', 'v')).includes(-35), `${scheme}: Kerning list restores an emptied field and writes nothing`);
  // A long list draws a page of pairs and grows as its end nears the view; the font's own kerning comes back after.
  await page.evaluate(() => {
    const s = window.stemma.session, kerning = { n: { o: -2000 } }; // one pair the font can edit, the tightest
    for (let i = 0; i < 999; i++) (kerning[`k${i % 20}`] ??= {})[`k${Math.floor(i / 20)}`] = i - 1000;
    window.__font = s.state.font;
    s.state.font = { ...s.font, masters: s.font.masters.map((m) => ({ ...m, kerning })) };
    s.canvas.setGlyph(s.state.glyph);
  });
  const drawnPairs = () => page.evaluate((sel) => document.querySelectorAll(`${sel} tr[data-kern-pair]`).length, K);
  const pairsOver = (n) => page.waitForFunction(([sel, min]) => document.querySelectorAll(`${sel} tr[data-kern-pair]`).length > min, [K, n], { timeout: 5000 }).then(() => true, () => false);
  await pairsOver(50);
  const opened = await drawnPairs(), counted = await page.getAttribute(`${K} .kern-list`, 'aria-rowcount');
  check(opened >= 100 && opened < 1000 && counted === '1001', `${scheme}: Kerning draws part of 1,000 pairs and says how many rows there are`, `${opened} drawn, aria-rowcount ${counted}`);
  await page.locator(`${K} tr[data-kern-pair]`).last().scrollIntoViewIfNeeded();
  check(await pairsOver(opened), `${scheme}: Kerning draws more pairs as the end of the list nears the view`, `${await drawnPairs()} drawn`);
  const grown = await drawnPairs();
  await page.locator(`${K} tr[data-kern-pair]`).last().scrollIntoViewIfNeeded();
  check(await pairsOver(grown), `${scheme}: Kerning goes on drawing pairs each time the end nears`, `${grown}, then ${await drawnPairs()}`);
  // In value order the tightest pair is first. Loosened the most, it moves to the end, past the rows drawn; focus goes along.
  const first = 'n o';
  await page.fill(`${row(first)} [data-act="value"]`, '500');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(50);
  const at = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} tr[data-kern-pair]`)].findIndex((tr) => tr.getAttribute('data-kern-pair') === 'n o'), K);
  check(at === 999 && await focused() === `${first} value`, `${scheme}: Kerning keeps focus on a row an edit moves past the rows drawn`, `row ${at}, ${await focused()}`);
  const focusPair = (n) => page.evaluate(([sel, i]) => { const tr = document.querySelectorAll(`${sel} tr[data-kern-pair]`)[i]; tr.querySelector('[data-act="value"]').focus(); return tr.getAttribute('data-kern-pair'); }, [K, n]);
  const full = await drawnPairs();
  await focusPair(5);
  await page.waitForTimeout(50);
  check(await drawnPairs() === full, `${scheme}: Kerning keeps the rows it has drawn when focus moves to another`, `${full}, then ${await drawnPairs()}`);
  // A change from elsewhere (the agent, an undo) that puts 300 pairs before the row being typed in leaves it there.
  await page.click(`${K} [data-kerning-list] th [data-sort="left"]`);
  await page.waitForTimeout(50);
  const sorted = await drawnPairs();
  check(sorted < full, `${scheme}: Kerning's list starts short again with a new sort`, `${full}, then ${sorted}`);
  const typing = await focusPair(60);
  await page.evaluate(() => {
    const s = window.stemma.session, more = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`b${i}`, -1]));
    s.state.font = { ...s.font, masters: s.font.masters.map((m) => ({ ...m, kerning: { ...m.kerning, a: more } })) };
    s.canvas.setGlyph(s.state.glyph);
  });
  await page.waitForTimeout(50);
  check(await focused() === `${typing} value`, `${scheme}: Kerning keeps the row being typed in when pairs arrive before it`, `${typing}, then ${await focused()}`);
  await page.evaluate(() => { const s = window.stemma.session; s.state.font = { ...s.font, masters: s.font.masters.map((m) => ({ ...m, kerning: Object.fromEntries(Object.entries(m.kerning).filter(([k]) => k !== 'a')) })) }; s.canvas.setGlyph(s.state.glyph); });
  await page.fill(`${K} [data-kerning-list] input[type="search"]`, 'k7');
  check((await drawnPairs()) === 69 && await page.getAttribute(`${K} .kern-list`, 'aria-rowcount') === '70', `${scheme}: Kerning's Find searches the pairs not drawn yet too`, `${await drawnPairs()} drawn`);
  await page.fill(`${K} [data-kerning-list] input[type="search"]`, '');
  await page.evaluate(() => { const s = window.stemma.session; s.state.font = window.__font; delete window.__font; s.canvas.setGlyph(s.state.glyph); });

  // Recipes: typed lines are classified; the text survives closing the pane.
  await open('recipes');
  const R = '[data-subpane="recipes"]';
  check(/One recipe per line/.test(await text(R)), `${scheme}: Recipes shows how to write a recipe when nothing is typed`);
  await page.fill(`${R} textarea`, 'U+nosuchmark=Unope\nnot a recipe');
  await page.waitForSelector(`${R} li.recipe`);
  const rec = await page.evaluate((sel) => ({
    items: [...document.querySelectorAll(`${sel} li.recipe`)].map((li) => li.querySelector('.recipe-status')?.textContent),
    count: document.querySelector(`${sel} .section-count`)?.textContent,
    off: document.querySelector(`${sel} [data-build]`)?.disabled,
  }), R);
  check(rec.items.length === 2 && rec.items.every((s) => s && s !== 'Ready') && /0 of 2 ready/.test(rec.count ?? '') && rec.off === true, `${scheme}: Recipes classifies each line and keeps Build off with nothing ready`, JSON.stringify(rec));
  await contrast('recipes');
  await open('kerning');
  await open('recipes');
  check((await page.inputValue(`${R} textarea`)).startsWith('U+nosuchmark'), `${scheme}: Recipes keeps the typed text across a close and reopen`);
  // A ready recipe is a row that picks the one preview under the list; a blocked one is marked and says why.
  await page.evaluate(() => {
    stemma.run('edit createGlyph name=dotcomb width=0 -- A mark');
    stemma.run('edit addRectangle x=-40 y=0 width=80 height=80 --glyph dotcomb -- Draw it');
    stemma.run('edit addAnchor name=_top x=0 y=0 --glyph dotcomb -- Where it attaches');
    stemma.run('edit addAnchor name=top x=280 y=560 --glyph o -- Where a mark sits');
  });
  await page.fill(`${R} textarea`, 'o+dotcomb=odot\nU+nosuchmark=Unope');
  await page.waitForSelector(`${R} [data-recipe]`);
  const ready = await page.evaluate((sel) => ({
    picks: document.querySelectorAll(`${sel} li.recipe.ready .row-pick[aria-pressed="true"]`).length,
    marked: !!document.querySelector(`${sel} li.recipe.blocked .pane-row > .icon-warning`),
    why: document.querySelector(`${sel} li.recipe.blocked .recipe-problems li`)?.textContent ?? '',
    drawn: (document.querySelector(`${sel} .recipe-preview path`)?.getAttribute('d') ?? '').length > 0,
    previews: document.querySelectorAll(`${sel} .recipe-preview`).length,
    heads: [...document.querySelectorAll(`${sel} .section-head`)].map((h) => h.textContent).join('|'),
    build: document.querySelector(`${sel} .pane-actions [data-build]`)?.textContent,
  }), R);
  check(ready.picks === 1 && ready.marked && ready.why && ready.drawn && ready.previews === 1 && ready.heads === 'Recipes1 of 2 ready|Previewodot' && ready.build === 'Build 1 ready', `${scheme}: Recipes draws the ready row under the list and marks the blocked one with why`, JSON.stringify(ready));
  await contrast('recipes with a ready row');
  // Two ready recipes: the first is drawn until the other's row is picked.
  await page.evaluate(() => stemma.run('edit addAnchor name=top x=280 y=560 --glyph n -- Where a mark sits'));
  await page.fill(`${R} textarea`, 'o+dotcomb=odot\nn+dotcomb=ndot');
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-recipe]`).length === 2, R);
  const preview = () => page.evaluate((sel) => ({ title: [...document.querySelectorAll(`${sel} .section-count`)].pop()?.textContent, d: document.querySelector(`${sel} .recipe-preview path`)?.getAttribute('d') ?? '', on: [...document.querySelectorAll(`${sel} [data-recipe][aria-pressed="true"]`)].map((b) => b.dataset.recipe).join(' ') }), R);
  const one = await preview();
  await page.click(`${R} [data-recipe="n+dotcomb=ndot"]`);
  const two = await preview();
  check(one.title === 'odot' && one.on === 'o+dotcomb=odot' && two.title === 'ndot' && two.on === 'n+dotcomb=ndot' && two.d && two.d !== one.d, `${scheme}: Recipes draws the recipe whose row is picked`, JSON.stringify({ one: { ...one, d: one.d.length }, two: { ...two, d: two.d.length } }));
  await page.evaluate(() => stemma.run('undo'));
  await page.fill(`${R} textarea`, 'o+dotcomb=odot\nU+nosuchmark=Unope');
  await page.waitForFunction((sel) => document.querySelectorAll(`${sel} [data-recipe]`).length === 1, R);
  await page.click(`${R} [data-build]`);
  await page.waitForTimeout(100);
  check(await page.evaluate(() => !!stemma.session.state.font.glyphs.odot), `${scheme}: Recipes builds the ready one`);
  await page.evaluate(() => { for (let i = 0; i < 5; i++) stemma.run('undo'); });
  await page.fill(`${R} textarea`, '');

  // Italic: add a recipe, a refused change keeps what was typed, preview, clear.
  await open('italic');
  const I = '[data-subpane="italic"]';
  const files = await page.evaluate(() => !!window.stemma.session.files);
  if (!files) check(/No project store/.test(await text(I)), `${scheme}: Italic says when no project store is attached`);
  else {
    const row = page.locator(`${I} li[data-target]`).first();
    for (const width of [160, 240]) {
      await page.evaluate((w) => stemma.layout.setWidth('left', w), width);
      const fits = await row.evaluate((li) => {
        const fields = [...li.querySelectorAll('label')].map((label) => label.getBoundingClientRect());
        const box = li.getBoundingClientRect();
        return fields.length === 4 && fields.every((r, i) => r.left >= box.left && r.right <= box.right && (!i || r.top > fields[i - 1].bottom));
      });
      check(fits, `${scheme}: Italic keeps its labels and fields on separate rows at ${width}`);
    }
    await row.locator('input[name="angle"]').fill('9');
    await row.locator('button[type="submit"]').click();
    await page.waitForFunction((sel) => /Builds/.test(document.querySelector(`${sel} li[data-target]`)?.textContent ?? ''), I);
    ok(`${scheme}: Italic adds a recipe from its form`);
    const again = page.locator(`${I} li[data-target]`).first();
    await again.locator('input[name="swaps"]').fill('nosuchglyph=alsonot');
    await again.locator('button[type="submit"]').click();
    await page.waitForSelector(`${I} [role="alert"]`);
    check(await again.locator('input[name="swaps"]').inputValue() === 'nosuchglyph=alsonot', `${scheme}: Italic shows a refused change and keeps the typed swaps`);
    await again.locator('input[name="swaps"]').fill('');
    await again.locator('[data-act="preview"]').click();
    await page.waitForSelector(`${I} [data-preview] svg`);
    check(await page.locator(`${I} [data-preview] svg`).count() === 2, `${scheme}: Italic previews the upright and its slanted copy`);
    await contrast('italic');
    await page.locator(`${I} li[data-target]`).first().locator('[data-act="clear"]').click();
    await page.waitForFunction((sel) => /No italic/.test(document.querySelector(`${sel} li[data-target]`)?.textContent ?? ''), I);
    ok(`${scheme}: Italic clears the recipe`);
  }

  // Samples, opened from the Proof bar: save the proof text, recall it, delete it; closed, it unmounts.
  await cli('scene proof HOH');
  await page.locator('[data-proof-samples]:visible').first().click();
  const S = '#samples-popover';
  await page.waitForSelector(`${S}:popover-open`);
  const place = await page.evaluate(() => { const p = document.querySelector('#samples-popover').getBoundingClientRect(), b = document.querySelector('[data-proof-samples]').getBoundingClientRect(); return { below: p.top >= b.bottom, inside: p.right <= document.documentElement.clientWidth }; });
  check(place.below && place.inside, `${scheme}: Samples opens under its button, inside the window`, JSON.stringify(place));
  if (!files) check(/No project store/.test(await text(S)), `${scheme}: Samples says when no project store is attached`);
  else {
    await page.waitForFunction((sel) => !document.querySelector(`${sel} input[name="name"]`)?.disabled, S);
    await page.fill(`${S} input[name="name"]`, 'smoke');
    await page.click(`${S} form[data-form="save"] button[type="submit"]`);
    await page.waitForSelector(`${S} [data-sample="smoke"]`);
    ok(`${scheme}: Samples saves the proof text`);
    await page.click(`${S} [data-sample="smoke"] [data-act="recall"]`);
    await page.waitForFunction((sel) => document.querySelector(`${sel} [data-sample="smoke"] [data-act="recall"]`)?.getAttribute('aria-pressed') === 'true', S);
    ok(`${scheme}: Samples marks the recalled sample`);
    const focused = (act) => page.waitForFunction(([sel, a]) => { const el = document.activeElement; return el?.getAttribute('data-act') === a && el.closest(sel)?.querySelector('[data-sample="smoke"]')?.contains(el); }, [S, act], { timeout: 2000 }).then(() => true, () => false);
    check(await focused('recall'), `${scheme}: Samples keeps focus on the recalled row's button`);
    await page.focus(`${S} [data-act="cancel"]`);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${S} [data-act="cancel"]`, { state: 'detached' });
    check(await focused('recall'), `${scheme}: Samples' way back from a recall returns focus to its row`);
    await page.click(`${S} [data-sample="smoke"] [data-act="recall"]`);
    await page.waitForSelector(`${S} [data-act="cancel"]`);
    await contrast('samples');
    // Escape after a Recall: it closes only the popover (the selection stays), and focus returns to the Samples
    // button, which the Recall's redraw of the Proof bar replaced.
    const ids = await page.evaluate(() => { const s = window.stemma.session; const two = s.layer.paths[0].points.slice(0, 2).map((q) => q.id); s.canvas.setSelection(two); return two.length; });
    await page.keyboard.press('Escape');
    // The toggle event that returns focus is queued after the popover closes.
    await page.waitForFunction(() => !document.querySelector('#samples-popover:popover-open') && document.activeElement?.hasAttribute('data-proof-samples'), null, { timeout: 2000 }).catch(() => {});
    const after = await page.evaluate(() => ({ kept: window.stemma.session.state.selection.size, focus: document.activeElement?.hasAttribute('data-proof-samples') ?? false }));
    check(after.kept === ids && after.focus, `${scheme}: Samples' Escape keeps the selection and returns focus to its button`, JSON.stringify(after));
    for (const by of ['1', '-1']) await page.locator(`[data-proof-step="${by}"]:visible`).first().click();
    check(await page.evaluate(() => document.activeElement?.getAttribute('data-proof-step')) === '-1', `${scheme}: the Proof bar's Previous keeps focus`);
    await page.locator('[data-proof-samples]:visible').first().click();
    await page.waitForSelector(`${S}:popover-open [data-sample="smoke"]`);
    await page.click(`${S} [data-sample="smoke"] [data-act="delete"]`);
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-sample="smoke"]`), S);
    ok(`${scheme}: Samples deletes the sample`);
    const left = await page.waitForFunction((sel) => document.activeElement !== document.body && document.querySelector(sel).contains(document.activeElement), S, { timeout: 2000 }).then(() => true, () => false);
    check(left, `${scheme}: Samples keeps focus inside after a delete`);
    const lines = await page.evaluate(() => window.stemma.session.state.script.map((e) => e.line).filter((l) => /^sample /.test(l)));
    check(['sample save smoke ', 'sample recall smoke', 'sample cancel', 'sample next', 'sample prev', 'sample delete smoke'].every((l) => lines.some((x) => x.startsWith(l))), `${scheme}: Samples writes its saves, recalls, steps and deletes to the session script`, JSON.stringify(lines));
    // A held Enter deletes one sample, not the list; and the last Delete keeps focus inside when the Name field is disabled.
    for (const name of ['one', 'two', 'it\'s "3"']) {
      await page.fill(`${S} input[name="name"]`, name);
      await page.click(`${S} form[data-form="save"] button[type="submit"]`);
      await page.waitForSelector(`${S} [data-sample=${JSON.stringify(name)}]`);
    }
    // No selection: after a pointer press, Enter belongs to the canvas while points are selected.
    await page.evaluate(() => { const { canvas } = window.stemma.session; canvas.setSelection([]); canvas.setProofText(null); });
    await page.waitForFunction((sel) => document.querySelector(`${sel} input[name="name"]`)?.disabled, S);
    const count = () => page.locator(`${S} [data-sample]`).count();
    await page.focus(`${S} [data-act="delete"]`);
    for (let i = 0; i < 4; i++) { await page.keyboard.down('Enter'); await page.waitForTimeout(60); }
    await page.keyboard.up('Enter');
    check(await count() === 2, `${scheme}: a held Enter deletes one sample`, String(await count()));
    // The button now focused names its sample, and the delete is said.
    const heard = await page.evaluate((sel) => ({ focus: document.activeElement?.getAttribute('aria-label'), said: document.querySelector(`${sel} [data-samples-said][role="status"]`)?.textContent }), S);
    check(heard.focus === 'Delete two' && heard.said === 'Deleted one', `${scheme}: Samples names the sample on its buttons and says what was deleted`, JSON.stringify(heard));
    for (let n = await count(); n > 0; n--) {
      await page.keyboard.press('Enter');
      await page.waitForFunction(([sel, was]) => document.querySelectorAll(`${sel} [data-sample]`).length < was, [S, n], { timeout: 2000 }).catch(() => {});
    }
    const last = await page.evaluate((sel) => document.querySelectorAll(`${sel} [data-sample]`).length === 0 && document.querySelector(sel).contains(document.activeElement), S);
    const odd = await page.evaluate(() => window.stemma.session.state.script.map((e) => e.line).filter((l) => l.startsWith('sample delete')).pop());
    check(odd === 'sample delete "it\\u0027s \\u00223\\u0022"', `${scheme}: a deleted sample's line keeps the quotes in its name`, odd);
    check(last, `${scheme}: Samples keeps focus inside when the last sample goes and the Name field is off`);
  }
  // Leaving the Proof scene without a click (the CLI, the agent) closes it too.
  await cli('scene letter');
  const gone = await page.waitForFunction(() => !document.querySelector('#samples-popover:popover-open'), null, { timeout: 2000 }).then(() => true, () => false);
  check(gone, `${scheme}: Samples closes when the Proof scene goes`);
  // The split's Proof, while the main half keeps its hidden Proof bar (a half that leaves Proof keeps its markup):
  // the popover opens under the split's button, follows it on a resize, and Escape returns focus to it.
  await page.click('#split-toggle');
  const SB = '#split-view [data-proof-samples]';
  await page.waitForSelector(`${SB}:visible`);
  await page.click(SB);
  await page.waitForSelector(`${S}:popover-open`);
  const vp = page.viewportSize();
  await page.setViewportSize({ width: vp.width - 40, height: vp.height });
  await page.waitForTimeout(100);
  // Where popoverPlace puts it under the split's button, kept inside the window.
  const under = await page.evaluate((sb) => {
    const pop = document.querySelector('#samples-popover'), p = pop.getBoundingClientRect(), b = document.querySelector(sb).getBoundingClientRect();
    const margin = parseFloat(getComputedStyle(pop).getPropertyValue('--inset')) || 0;
    const want = Math.max(margin, Math.min(b.left, document.documentElement.clientWidth - p.width - margin));
    return { below: p.top >= b.bottom, left: Math.round(p.left), want: Math.round(want) };
  }, SB);
  await page.setViewportSize(vp);
  check(under.below && Math.abs(under.left - under.want) <= 1, `${scheme}: Samples opens under the split's button and stays there on a resize`, JSON.stringify(under));
  check(await page.evaluate(() => document.querySelector('#samples-popover').contains(document.activeElement)), `${scheme}: Samples takes focus when it opens`);
  await page.keyboard.press('Escape');
  const back = await page.waitForFunction((sb) => !document.querySelector('#samples-popover:popover-open') && document.activeElement === document.querySelector(sb), SB, { timeout: 2000 }).then(() => true, () => false);
  check(back, `${scheme}: Samples' Escape returns focus to the split's button, not the hidden one`);
  // Both halves on Proof: one click on the other half's button moves the open popover there.
  await page.evaluate(() => { const { canvas } = window.stemma.session; canvas.setFocus('main'); canvas.setScene('proof'); });
  const MB = '#scene-view [data-proof-samples]';
  await page.waitForSelector(`${MB}:visible`);
  await page.click(MB);
  await page.waitForSelector(`${S}:popover-open`);
  await page.click(SB);
  const across = await page.evaluate((sb) => { const pop = document.querySelector('#samples-popover'); return { open: pop.matches(':popover-open'), half: pop.dataset.half, focus: pop.contains(document.activeElement), below: pop.getBoundingClientRect().top >= document.querySelector(sb).getBoundingClientRect().bottom }; }, SB);
  check(across.open && across.half === 'split-view' && across.focus && across.below, `${scheme}: one click on the other half's button moves Samples there`, JSON.stringify(across));
  await page.click(SB);
  check(await page.evaluate(() => !document.querySelector('#samples-popover').matches(':popover-open')), `${scheme}: a second click on the same button closes Samples`);
  await page.evaluate(() => { const { canvas } = window.stemma.session; canvas.setFocus('main'); canvas.setScene('letter'); });
  await page.waitForSelector(MB, { state: 'hidden' });
  // A Pen draft in the main half: Escape closes the popover and keeps the draft; the next Escape drops the draft.
  await page.evaluate(() => { window.stemma.session.canvas.setGlyph('H'); window.stemma.session.canvas.setSelection([]); });
  await page.keyboard.press('p');
  const stage = await page.locator('#stage').boundingBox();
  await page.mouse.click(stage.x + stage.width * 0.4, stage.y + stage.height * 0.4);
  await page.mouse.click(stage.x + stage.width * 0.5, stage.y + stage.height * 0.4);
  await page.click(SB);
  await page.waitForSelector(`${S}:popover-open`);
  // Focus on the popover itself, not its Name field: the Pen leaves keys typed into a field alone, so only a
  // non-field target tests that the Pen yields an open popover's Escape.
  await page.evaluate(() => document.querySelector('#samples-popover').focus());
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#samples-popover:popover-open'), null, { timeout: 2000 }).catch(() => {});
  const kept = await page.evaluate(() => ({ open: Boolean(document.querySelector('#samples-popover:popover-open')), status: document.querySelector('#status')?.textContent ?? '' }));
  check(!kept.open && !/draft cancelled/.test(kept.status), `${scheme}: Samples' Escape closes it and keeps a Pen draft`, JSON.stringify(kept));
  await page.locator('#stage').hover();
  await page.keyboard.press('Escape');
  check(/draft cancelled/.test(await page.textContent('#status')), `${scheme}: the next Escape drops the Pen draft`);
  await page.keyboard.press('v');
  await page.click('#split-toggle');
  await page.waitForSelector(`${SB}`, { state: 'hidden' });
  await cli('scene proof HOH');
  await page.locator('[data-proof-samples]:visible').first().click();
  await page.waitForSelector(`${S}:popover-open h3`);
  await page.setViewportSize({ width: 640, height: vp.height });
  const narrow = await page.waitForFunction(() => { const p = document.querySelector('#samples-popover').getBoundingClientRect(); return innerWidth === 640 && p.width > 0 && p.left >= 0 && p.right <= document.documentElement.clientWidth; }, null, { timeout: 2000 }).then(() => true, () => false);
  check(narrow, `${scheme}: Samples stays inside a window 640 px wide`);
  await page.setViewportSize(vp);
  check(await page.evaluate(() => getComputedStyle(document.querySelector('#samples-popover h3')).fontSize === getComputedStyle(document.querySelector('#samples-popover h2')).fontSize), `${scheme}: Samples' section names take the panes' type`);
  await page.keyboard.press('Escape');
  // The toggle event that unmounts it is queued after the popover closes.
  const shut = await page.waitForFunction(() => !document.querySelector('#samples-popover:popover-open') && document.querySelector('#samples-popover .panel-body').textContent === '', null, { timeout: 2000 }).then(() => true, () => false);
  check(shut, `${scheme}: Samples closes with Escape and unmounts`);
  await cli('scene letter');

  // Pane anatomy (docs/design/ui-components.md): each part drawn in a pane, measured against its tokens.
  await open('glyphs');
  const anatomy = await page.evaluate(() => {
    const pane = document.querySelector('[data-pane="glyphs"]');
    const spec = document.createElement('div');
    spec.innerHTML = `<div class="pane-scope"><span class="scope-chip">n</span></div>
      <div class="section-head"><h3><span class="section-title">Section</span></h3><span class="section-count">2</span><span class="section-actions"><button type="button" aria-label="Add"><span class="icon icon-plus" aria-hidden="true"></span></button><button type="button" aria-label="Off" disabled><span class="icon icon-plus" aria-hidden="true"></span></button></span></div>
      <div class="pane-row" aria-selected="true"><span class="row-name">Selected</span><span class="row-value">1</span></div>
      <div class="pane-row"><span class="row-name">Row</span><span class="row-value">2</span></div>
      <div class="field-grid three"><label class="field-in"><span class="field-label">L</span><input value="80" /></label><label class="field-in"><span class="field-label">W</span><input value="560" /></label><label class="field-in"><span class="field-label">R</span><input value="80" /></label></div>
      <div class="empty-state"><p>Nothing here yet</p><button type="button">One action</button></div>`;
    pane.append(spec);
    const css = (el, k) => getComputedStyle(el)[k];
    const probe = document.createElement('div'); pane.append(probe);
    const token = (name, prop = 'color') => { probe.style[prop] = `var(${name})`; const v = css(probe, prop); probe.style[prop] = ''; return v; };
    const h = (sel) => Math.round(spec.querySelector(sel).getBoundingClientRect().height);
    const control = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-h'));
    const fields = [...spec.querySelectorAll('.field-in')].map((f) => Math.round(f.getBoundingClientRect().width));
    const input = spec.querySelector('.field-in input'); input.focus();
    const ring = css(spec.querySelector('.field-in'), 'outlineStyle');
    const head = pane.querySelector('.pane-head');
    const bare = Math.round(head.getBoundingClientRect().height);
    const act = document.createElement('button'); act.type = 'button'; act.setAttribute('aria-label', 'Help'); act.innerHTML = '<span class="icon icon-question" aria-hidden="true"></span>';
    head.querySelector('.pane-head-actions')?.append(act) ?? head.append(act);
    const withAction = Math.round(head.getBoundingClientRect().height); act.remove();
    const out = {
      control, scope: h('.pane-scope') >= control, section: h('.section-head'), row: h('.pane-row'), field: h('.field-in'),
      threeEqual: Math.max(...fields) - Math.min(...fields) <= 1,
      label: css(spec.querySelector('.field-label'), 'color') === token('--muted'),
      selected: css(spec.querySelector('.pane-row[aria-selected]'), 'backgroundColor') === token('--row-selected', 'backgroundColor'),
      quietAction: [...spec.querySelectorAll('.section-actions button')].every((b) => css(b, 'backgroundColor') === 'rgba(0, 0, 0, 0)' && css(b, 'borderTopColor') === 'rgba(0, 0, 0, 0)'),
      ring, headSteady: bare === withAction, headTitle: head?.querySelector('h2')?.textContent ?? '', headLine: css(head, 'borderBottomStyle'),
      empty: css(spec.querySelector('.empty-state p'), 'color') === token('--muted'),
    };
    spec.remove(); probe.remove();
    return out;
  });
  check(anatomy.section === anatomy.control && anatomy.row === anatomy.control && anatomy.field === anatomy.control && anatomy.scope, `${scheme}: the section header, row and label-inside field are one control high`, JSON.stringify(anatomy));
  check(anatomy.threeEqual && anatomy.label && anatomy.ring === 'solid', `${scheme}: label-inside fields share their grid, their labels are muted, and focus rings the field`, JSON.stringify(anatomy));
  check(anatomy.selected && anatomy.quietAction && anatomy.empty, `${scheme}: a selected row takes the selection tint, a header action is quiet, an empty state is muted`, JSON.stringify(anatomy));
  check(anatomy.headTitle === 'Glyphs' && anatomy.headLine === 'solid' && anatomy.headSteady, `${scheme}: the pane's title sits in its header, over a line, which an action does not make taller`, JSON.stringify(anatomy));

  // Selection is the inspector: the selection's values as fields that run the same ops a drag does, and the pinned
  // footer hidden while it shows. Cmd-/ (Ctrl-/ here) and the header's button open the shortcuts sheet.
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setGlyph('n'); s.canvas.setSelection([]); });
  await open('selection');
  await page.waitForSelector('#inspector [data-inspector="empty"]');
  check(await page.isVisible('.pane-foot [data-info-glyph]') && await page.isHidden('.pane-foot [data-info-selection]'), `${scheme}: while the inspector shows, the footer keeps the glyph's line and drops what the inspector repeats`);
  // A node on a curve, with a handle after it, so smooth has handles to line up.
  const nodeId = await page.evaluate(() => { const s = window.stemma.session; const pts = s.layer.paths[0].points; const n = pts.find((q, i) => q.kind === 'node' && q.nodeType === 'corner' && pts[(i + 1) % pts.length].kind === 'handle' && pts[(i - 1 + pts.length) % pts.length].kind === 'handle') ?? pts.find((q, i) => q.kind === 'node' && pts[(i + 1) % pts.length].kind === 'handle'); s.canvas.setSelection([n.id]); return n.id; });
  await page.waitForSelector('#inspector [data-inspector="one"] input[data-axis="x"]');
  const was = await page.evaluate((id) => { const s = window.stemma.session; const n = s.layer.paths[0].points.find((q) => q.id === id); return { x: n.x, undo: s.tools.history().undo.length }; }, nodeId);
  check(Number(await page.inputValue('#inspector input[data-axis="x"]')) === Math.round(was.x * 100) / 100, `${scheme}: the inspector shows the node's x`);
  await page.fill('#inspector input[data-axis="x"]', String(was.x + 7));
  await page.press('#inspector input[data-axis="x"]', 'Enter');
  await page.waitForFunction(([id, x]) => window.stemma.session.layer.paths[0].points.find((q) => q.id === id).x === x, [nodeId, was.x + 7], { timeout: 2000 }).catch(() => {});
  const moved = await page.evaluate((id) => { const s = window.stemma.session; return { x: s.layer.paths[0].points.find((q) => q.id === id).x, undo: s.tools.history().undo.length }; }, nodeId);
  check(moved.x === was.x + 7 && moved.undo === was.undo + 1, `${scheme}: typing x moves the node as one undo step`, JSON.stringify({ was, moved }));
  // A blank value commits nothing and the field shows the point again; Tab from X lands in Y after the redraw.
  await page.fill('#inspector input[data-axis="x"]', '');
  await page.press('#inspector input[data-axis="x"]', 'Enter');
  await page.waitForTimeout(100);
  const blank = await page.evaluate((id) => { const s = window.stemma.session; return { x: s.layer.paths[0].points.find((q) => q.id === id).x, undo: s.tools.history().undo.length, field: document.querySelector('#inspector input[data-axis="x"]').value }; }, nodeId);
  check(blank.x === was.x + 7 && blank.undo === was.undo + 1 && Number(blank.field) === Math.round((was.x + 7) * 100) / 100, `${scheme}: a blank x moves nothing and the field shows the node's x again`, JSON.stringify(blank));
  await page.fill('#inspector input[data-axis="x"]', String(was.x));
  await page.press('#inspector input[data-axis="x"]', 'Tab');
  const tabbed = await page.waitForFunction(() => document.activeElement?.matches?.('#inspector input[data-axis="y"]'), null, { timeout: 2000 }).then(() => true, () => false);
  check(tabbed, `${scheme}: Tab from x after a commit lands in y, not on the canvas`);
  await page.evaluate(() => document.activeElement?.blur());
  await typedAndLeft(page, scheme, nodeId);
  await page.click('#inspector [data-node-type="smooth"]');
  // Smooth between a line and a curve is stored as tangent, and shows as Smooth.
  await page.waitForFunction((id) => /smooth|tangent/.test(window.stemma.session.layer.paths[0].points.find((q) => q.id === id).nodeType), nodeId, { timeout: 2000 }).catch(() => {});
  check(/smooth|tangent/.test(await page.evaluate((id) => window.stemma.session.layer.paths[0].points.find((q) => q.id === id).nodeType, nodeId)) && await page.getAttribute('#inspector [data-node-type="smooth"]', 'aria-pressed') === 'true', `${scheme}: the node type control sets and shows the type`);
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setSelection(s.layer.paths[0].points.filter((q) => q.kind === 'node').slice(0, 3).map((q) => q.id)); });
  // Align moves each node with its handles: the offset from a node to its handle is kept.
  const offsetsBefore = await page.evaluate(() => { const s = window.stemma.session; const pts = s.layer.paths[0].points; const ids = new Set(s.state.selection); return pts.map((q, i) => (ids.has(q.id) && pts[(i + 1) % pts.length].kind === 'handle' ? Math.round((pts[(i + 1) % pts.length].x - q.x) * 100) : null)).filter((v) => v !== null); });
  await page.click('#inspector [data-align="x"]');
  await page.waitForTimeout(100);
  const offsetsAfter = await page.evaluate(() => { const s = window.stemma.session; const pts = s.layer.paths[0].points; const ids = new Set(s.state.selection); return pts.map((q, i) => (ids.has(q.id) && pts[(i + 1) % pts.length].kind === 'handle' ? Math.round((pts[(i + 1) % pts.length].x - q.x) * 100) : null)).filter((v) => v !== null); });
  check(JSON.stringify(offsetsBefore) === JSON.stringify(offsetsAfter), `${scheme}: Align carries each node's handles with it`, JSON.stringify({ offsetsBefore, offsetsAfter }));
  const xs = await page.evaluate(() => { const s = window.stemma.session; const ids = [...s.state.selection]; return [...new Set(s.layer.paths[0].points.filter((q) => ids.includes(q.id)).map((q) => Math.round(q.x * 100)))]; });
  check(xs.length === 1, `${scheme}: Align x puts the selected points on one x`, JSON.stringify(xs));
  await page.keyboard.press('Control+/');
  check(await page.evaluate(() => document.querySelector('#shortcuts-sheet').open), `${scheme}: Ctrl-/ opens the shortcuts sheet`);
  await contrast('shortcuts');
  const selBefore = await page.evaluate(() => window.stemma.session.state.selection.size);
  await page.keyboard.press('v');
  await page.keyboard.press('Escape');
  const sheetShut = await page.evaluate(() => ({ open: document.querySelector('#shortcuts-sheet').open, sel: window.stemma.session.state.selection.size }));
  check(!sheetShut.open && sheetShut.sel === selBefore && selBefore > 0, `${scheme}: Escape closes the sheet, and keys pressed in it never reach the canvas`, JSON.stringify({ selBefore, sheetShut }));
  await page.focus('#chat textarea');
  await page.keyboard.press('Control+/');
  check(await page.evaluate(() => !document.querySelector('#shortcuts-sheet').open), `${scheme}: Ctrl-/ typed in a field leaves the sheet shut`);
  await page.evaluate(() => document.activeElement?.blur());
  await page.click('[data-pane="selection"] [data-open-shortcuts]');
  check(await page.evaluate(() => document.querySelector('#shortcuts-sheet').open), `${scheme}: the Selection header's button opens the sheet`);
  await page.click('#shortcuts-sheet [aria-label="Close"]');
  const focusBack = await page.waitForFunction(() => !document.querySelector('#shortcuts-sheet').open && document.activeElement?.hasAttribute('data-open-shortcuts'), null, { timeout: 2000 }).then(() => true, () => false);
  check(focusBack, `${scheme}: closing the sheet returns focus to its button`);
  // A Pen draft: Escape with the sheet open closes the sheet and keeps the draft, also with focus on the page behind it,
  // where the sheet's own key listener does not see the key; the next Escape drops the draft.
  await page.evaluate(() => { document.activeElement?.blur(); window.stemma.session.canvas.setSelection([]); });
  await page.keyboard.press('p');
  const board = await page.locator('#stage').boundingBox();
  await page.mouse.click(board.x + board.width * 0.4, board.y + board.height * 0.4);
  await page.mouse.click(board.x + board.width * 0.5, board.y + board.height * 0.4);
  await page.keyboard.press('Control+/');
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Escape');
  const pen = await page.evaluate(() => ({ open: document.querySelector('#shortcuts-sheet').open, status: document.querySelector('#status')?.textContent ?? '' }));
  check(!pen.open && !/draft cancelled/.test(pen.status), `${scheme}: Escape closes the sheet and keeps a Pen draft`, JSON.stringify(pen));
  await page.keyboard.press('Escape');
  check(/draft cancelled/.test(await page.textContent('#status')), `${scheme}: the next Escape after the sheet drops the Pen draft`);
  await page.keyboard.press('v');
  await page.evaluate(() => window.stemma.session.canvas.setSelection([]));

  // Layers: the shape list of o (two contours). Every action draws the rows again; the focus stays on the same row.
  await open('layers');
  const L = '[data-subpane="layers"]';
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setGlyph('o'); s.canvas.setSelection([]); });
  await page.waitForSelector(`${L} .shape-row [data-act="up"]`);
  const [p1, p2] = await page.evaluate(() => window.stemma.session.font.glyphs.o.layers[window.stemma.session.state.master].paths.map((p) => p.id));
  const shapeRow = (id) => `${L} .shape-row[data-shape-row="${id}"]`;
  const focusRow = () => page.evaluate(() => { const a = document.activeElement; return `${a?.closest('[data-shape-row]')?.getAttribute('data-shape-row')}:${a?.getAttribute('data-act')}`; });
  const off = await page.evaluate(([a, b]) => [`[data-shape-row="${a}"] [data-act="up"]`, `[data-shape-row="${a}"] [data-act="down"]`, `[data-shape-row="${b}"] [data-act="up"]`, `[data-shape-row="${b}"] [data-act="down"]`].map((q) => document.querySelector(q)?.disabled), [p1, p2]);
  check(JSON.stringify(off) === '[true,false,false,true]', `${scheme}: Layers disables Move up on the first path and Move down on the last`, JSON.stringify(off));
  await page.click(`${shapeRow(p1)} [data-act="select"]`);
  check(await focusRow() === `${p1}:select` && await page.getAttribute(`${shapeRow(p1)} [data-act="select"]`, 'aria-pressed') === 'true', `${scheme}: Layers selects a path from its row and keeps the focus on that row`, await focusRow());
  await page.click(`${shapeRow(p2)} [data-act="select"]`, { modifiers: ['Shift'] });
  const both = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} .shape-row [data-act="select"]`)].map((b) => b.getAttribute('aria-pressed')), L);
  check(JSON.stringify(both) === '["true","true"]' && await focusRow() === `${p2}:select`, `${scheme}: Layers adds a path with Shift and keeps the focus on its row`, `${both} ${await focusRow()}`);
  // A path selected with its handles: Shift takes all of it out, handles too.
  await page.evaluate((id) => { const s = window.stemma.session; const path = s.font.glyphs.o.layers[s.state.master].paths.find((p) => p.id === id); s.canvas.setSelection(path.points.map((q) => q.id)); }, p2);
  await page.waitForFunction((q) => document.querySelector(q)?.getAttribute('aria-pressed') === 'true', `${shapeRow(p2)} [data-act="select"]`);
  await page.click(`${shapeRow(p2)} [data-act="select"]`, { modifiers: ['Shift'] });
  const left = await page.evaluate(() => window.stemma.session.state.selection.size ?? window.stemma.session.state.selection.length);
  check(left === 0, `${scheme}: Layers' Shift-click takes a selected path out with its handles`, `${left} left selected`);
  // Move by the keyboard: the moved path's Move down goes to an end, so the focus takes its Move up.
  await page.focus(`${shapeRow(p1)} [data-act="down"]`);
  await page.keyboard.press('Enter');
  const pathOrder = await page.evaluate(() => window.stemma.session.font.masters.map((m) => window.stemma.session.font.glyphs.o.layers[m.id].paths.map((p) => p.id).join(',')));
  check(pathOrder.every((o) => o === `${p2},${p1}`) && await focusRow() === `${p1}:up`, `${scheme}: Layers moves a path down in every master and keeps the focus on its row`, `${pathOrder} ${await focusRow()}`);
  await page.keyboard.press('Enter');
  check(await focusRow() === `${p1}:down` && await page.evaluate(() => window.stemma.session.font.glyphs.o.layers[window.stemma.session.state.master].paths[0].id) === p1, `${scheme}: Layers moves it back up, the focus still on its row (on Move down, as Move up is off at the top)`, await focusRow());
  await page.click(`${shapeRow(p1)} [data-act="select"]`);
  await contrast('layers');

  // Layers content (panel redesign step 5): the masters and shapes are rows of the pane anatomy. The layer in view takes
  // the selection tint, a path is named by its place in the order with its id muted, and the section header carries the
  // glyph and the layer in view.
  await page.mouse.move(0, 0);
  const layersView = await page.evaluate(() => {
    const sec = document.querySelector('[data-subpane="layers"]');
    const row = (q) => sec.querySelector(q)?.closest('.pane-row');
    const bg = (el) => el && getComputedStyle(el).backgroundColor;
    const s = window.stemma.session, m = s.font.masters.find((x) => x.id === s.state.master);
    return {
      current: row('.pane-row[aria-current="true"] [data-master]')?.querySelector('[data-master]').dataset.master === s.state.master,
      tinted: bg(row('[aria-current="true"] [data-master]')) !== bg(row('.pane-row:not([aria-current]) [data-master]')),
      count: sec.querySelector(':scope > .subpane-head .section-count')?.textContent, want: `o, ${m.name}`,
      name: sec.querySelector('.shape-row .row-name')?.textContent, id: sec.querySelector('.shape-row code.row-value')?.textContent,
      live: /Live treatments/.test(sec.textContent),
    };
  });
  check(layersView.current && layersView.tinted && layersView.count === layersView.want, `${scheme}: Layers marks the layer in view as a tinted row and names the glyph and layer in its header`, JSON.stringify(layersView));
  check(layersView.name === 'Path 1' && /^p\d+$/.test(layersView.id ?? '') && !layersView.live, `${scheme}: Layers names a path "Path 1" with its id muted, and leaves live treatments to Cuts`, JSON.stringify(layersView));

  // Components: a placement is a row with label-inside offsets; Enter on X moves it as one undo step and the field keeps
  // its focus; its row goes to the base, and the header's Back returns.
  const C = '[data-subpane="components"]';
  const comp = await page.evaluate(() => {
    const s = window.stemma.session, l = s.font.glyphs.o.layers[s.state.master];
    s.act('edit', { steps: [{ op: 'convertPathsToComponent', args: { glyph: 'o', paths: [l.paths[1].id], name: 'o.smoke' } }], why: 'Components smoke' });
    s.canvas.setGlyph('o');
    return s.font.glyphs.o.layers[s.state.master].components.at(-1).id;
  });
  await page.waitForSelector(`${C} [data-placement-row="${comp}"] .field-in [data-offset="x"]`);
  check(await page.evaluate((q) => document.querySelector(q).hidden, `${C} [data-components-back]`), `${scheme}: Components shows no Back until the designer goes somewhere`);
  const undoAt = await page.evaluate(() => window.stemma.session.state.undoStack.length);
  await page.fill(`${C} [data-placement-row="${comp}"] [data-offset="x"]`, '12');
  await page.press(`${C} [data-placement-row="${comp}"] [data-offset="x"]`, 'Enter');
  const placed = await page.evaluate(([id, at]) => { const s = window.stemma.session; const c = s.font.glyphs.o.layers[s.state.master].components.find((x) => x.id === id); return { x: c.transform[4], steps: s.state.undoStack.length - at, focus: document.activeElement?.getAttribute('data-offset') }; }, [comp, undoAt]);
  check(placed.x === 12 && placed.steps === 1 && placed.focus === 'x', `${scheme}: Components' X field moves the placement as one undo step and keeps its focus`, JSON.stringify(placed));
  await page.click(`${C} [data-placement-row="${comp}"] [data-source="o.smoke"]`);
  await page.waitForFunction(() => window.stemma.session.state.glyph === 'o.smoke');
  await page.waitForSelector(`${C} [data-components-back]:not([hidden])`);
  check(await page.getAttribute(`${C} [data-components-back]`, 'aria-label') === 'Back to o', `${scheme}: going to the base shows the header's Back, named for the glyph left`);
  await page.click(`${C} [data-components-back]`);
  await page.waitForFunction(() => window.stemma.session.state.glyph === 'o');
  check(await page.evaluate((q) => document.querySelector(q).hidden, `${C} [data-components-back]`), `${scheme}: Back returns to o and hides itself`);
  await contrast('components');

  // Cuts: Pick on canvas is the header's J button, pressed while cut mode is on; a picked cut is a tinted row whose
  // values and Bake and Remove follow it.
  const T = '[data-subpane="treatments"]';
  await page.evaluate(() => window.stemma.session.canvas.setGlyph('n'));
  await page.waitForSelector(`${T} [data-add-trap]`);
  await page.click(`${T} > .subpane-head [data-cut-mode]`);
  const modeOn = await page.evaluate((q) => ({ pressed: document.querySelector(q).getAttribute('aria-pressed'), mode: window.stemma.session.state.cutMode, face: getComputedStyle(document.querySelector(q)).backgroundColor }), `${T} > .subpane-head [data-cut-mode]`);
  check(modeOn.pressed === 'true' && modeOn.mode === true && modeOn.face !== 'rgba(0, 0, 0, 0)', `${scheme}: Cuts' J button turns cut mode on and shows pressed`, JSON.stringify(modeOn));
  await page.click(`${T} > .subpane-head [data-cut-mode]`);
  await page.click(`${T} [data-add-trap]`);
  await page.waitForSelector(`${T} [data-cut]`);
  const cutCount = await page.textContent(`${T} > .subpane-head .section-count`);
  await page.click(`${T} [data-cut]`);
  await page.waitForSelector(`${T} .pane-actions`);
  await page.mouse.move(0, 0); // off the row, so its tint is the selection's and not the hover's
  const cut = await page.evaluate((t) => {
    const row = document.querySelector(`${t} [data-cut]`).closest('.pane-row');
    const probe = document.createElement('div'); probe.style.backgroundColor = 'var(--row-selected)'; row.append(probe);
    const want = getComputedStyle(probe).backgroundColor; probe.remove();
    return { pressed: row.querySelector('[data-cut]').getAttribute('aria-pressed'), tint: getComputedStyle(row).backgroundColor === want, name: row.querySelector('.row-name').textContent, actions: [...document.querySelectorAll(`${t} .pane-actions button`)].map((b) => b.textContent) };
  }, T);
  check(cutCount === '1' && cut.pressed === 'true' && cut.tint && cut.name === 'Ink trap' && cut.actions.join() === 'Bake,Remove', `${scheme}: Cuts counts its cut in the header, picks it as a tinted "Ink trap" row and follows it with Bake and Remove`, JSON.stringify({ cutCount, ...cut }));
  // In forced colours the tints are repainted away, so the layer in view, a selected shape, the picked cut and the
  // pressed J button are Highlight (review of PR 566, rounds 1 and 2).
  await page.click(`${T} > .subpane-head [data-cut-mode]`);
  await page.mouse.move(0, 0);
  await page.emulateMedia({ forcedColors: 'active' });
  const forcedN = await highlighted({ layer: '[data-subpane="layers"] .pane-row[aria-current="true"]', other: '[data-subpane="layers"] .pane-row:not([aria-current]):has([data-master])', cut: `${T} .pane-row:has([data-cut])`, mode: `${T} > .subpane-head [data-cut-mode]` });
  await page.emulateMedia({ forcedColors: 'none' });
  await page.click(`${T} > .subpane-head [data-cut-mode]`);
  await page.evaluate(() => window.stemma.session.canvas.setGlyph('o'));
  await page.click(`${shapeRow(p1)} [data-act="select"]`);
  await page.mouse.move(0, 0);
  await page.emulateMedia({ forcedColors: 'active' });
  const forced = { ...forcedN, ...(await highlighted({ shape: shapeRow(p1) })) };
  await page.emulateMedia({ forcedColors: 'none' });
  check(forced.layer && !forced.other && forced.cut && forced.mode && forced.shape, `${scheme}: in forced colours the layer in view, a selected shape, the picked cut and the pressed J button are Highlight, other rows are not`, JSON.stringify(forced));
  await contrast('treatments');
  // A baked hatch has a row of its own, on a glyph with no other cut too, and its button lets the lines blend (#540).
  await page.evaluate(() => { const s = window.stemma.session; s.canvas.setGlyph('o'); return s.tools.apply('fillLines', 'o', { pattern: 'hatch', angle: 0, step: 60, weight: 20 }, { mode: 'bake' }); });
  const H = `${T} [data-hatch-blend]`;
  await page.waitForSelector(H);
  await contrast('treatments with a baked hatch');
  await page.locator(H).scrollIntoViewIfNeeded();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/hatch-${scheme}.png` });
  const hatchRow = await page.evaluate((h) => { const b = document.querySelector(h), n = b.closest('.pane-row').querySelector('.row-name'); return { name: n.textContent, cut: n.scrollWidth > n.clientWidth, says: b.closest('.pane-row').previousElementSibling.textContent }; }, H);
  const marked = () => page.evaluate(() => Object.values(window.stemma.session.font.glyphs.o.layers).flatMap((l) => l.paths).filter((p) => p.perMaster).length);
  const linesMarked = await marked();
  await page.click(H);
  await page.waitForSelector(H, { state: 'detached' });
  const said = await page.textContent(`${T} [role="status"]`), leftMarked = await marked();
  const focusKept = await page.evaluate(() => document.activeElement?.hasAttribute('data-cut-mode') ?? false);
  await page.evaluate(() => window.stemma.session.tools.history('undo'));
  await page.waitForSelector(H);
  check(linesMarked > 0 && leftMarked === 0 && (await marked()) === linesMarked && !hatchRow.cut && /^Baked hatch/.test(hatchRow.name) && /Light and Bold/.test(hatchRow.says) && /blend/.test(said) && focusKept, `${scheme}: Cuts names a baked hatch, and its button clears the mark in every master as one step that undo takes back, keeping focus in the section`, JSON.stringify({ focusKept, linesMarked, leftMarked, said, ...hatchRow }));

  // Bake and Remove take their own buttons away, so focus moves to the section header's button (#658).
  for (const name of ['Bake', 'Remove']) {
    const acts = `${T} .pane-actions`;
    await page.evaluate(() => window.stemma.session.canvas.setGlyph('n'));
    await page.waitForSelector(`${T} [data-cut]`);
    if (!await page.$(acts)) await page.click(`${T} [data-cut]`);
    await page.focus(`${acts} button:text-is("${name}")`);
    await page.keyboard.press('Enter');
    await page.waitForSelector(acts, { state: 'detached' });
    const now = await page.evaluate((t) => ({ header: document.activeElement?.hasAttribute('data-cut-mode') ?? false, at: document.activeElement?.tagName, said: document.querySelector(`${t} [role="status"]`)?.textContent.trim() }), T);
    await page.evaluate(() => window.stemma.session.tools.history('undo'));
    check(now.header && now.said.startsWith(name === 'Bake' ? 'Baked' : 'Removed'), `${scheme}: Cuts' ${name} says what it did and keeps focus in the section`, JSON.stringify(now));
  }

  // Closing the pane stops it: the body is emptied, and an edit afterwards raises nothing.
  await page.click('[data-rail="glyphs"]');
  await cli('edit addAnchor name=smoke x=10 y=10');
  check(errors.length === 0, `${scheme}: no page errors`, errors.join(' | '));
  await page.close();
}

/** The keys the page names, on a Mac and on Windows: every label follows the platform, and nothing names the other one's key. */
async function keyLabels(browser, platform, cmd) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript((p) => Object.defineProperty(Navigator.prototype, 'platform', { get: () => p }), platform);
  await page.goto(url);
  await page.waitForFunction(() => window.stemma?.session && document.querySelector('#shortcuts-sheet'));
  const said = await page.evaluate(() => ({
    cmdk: document.querySelector('#cmdk-open kbd').textContent, undo: document.querySelector('#undo').title, redo: document.querySelector('#redo').title,
    sheet: document.querySelector('[data-open-shortcuts] kbd').textContent, save: document.querySelector('[data-act="save"] kbd').textContent,
    rows: document.querySelector('#shortcuts-sheet').textContent,
  }));
  const want = cmd ? ['⌘K', 'Undo (Cmd-Z)', 'Redo (Cmd-Shift-Z)', '⌘/', '⌘S'] : ['Ctrl-K', 'Undo (Ctrl-Z)', 'Redo (Ctrl-Shift-Z)', 'Ctrl-/', 'Ctrl-S'];
  const got = [said.cmdk, said.undo, said.redo, said.sheet, said.save];
  check(got.join() === want.join() && /Cmd|⌘/.test(said.rows) === cmd, `${platform}: the page names ${cmd ? 'Cmd' : 'Ctrl'} keys`, got.join());
  // What is said later, not at the start: the File menu's tooltip, a tool's hint and a canvas message.
  const status = () => page.evaluate(() => document.querySelector('#status')?.textContent ?? '');
  await page.evaluate(() => { document.activeElement?.blur?.(); window.stemma.session.canvas.setSelection([]); });
  await page.keyboard.press('z'); const zoomHint = await status();
  await page.keyboard.press('v'); await page.keyboard.press('Alt+KeyJ'); const split = await status();
  const brand = await page.evaluate(() => document.querySelector('summary.brand').title), alt = cmd ? 'Option' : 'Alt';
  check(brand.includes(cmd ? 'Cmd-S' : 'Ctrl-S') && zoomHint.includes(`${alt}-click to zoom out`) && split.includes(`${alt}-J:`) && /\bOption\b/.test(said.rows) === cmd, `${platform}: the File menu, the Zoom hint, the split message and the sheet name ${alt} and ${cmd ? 'Cmd' : 'Ctrl'}`, [brand, zoomHint, split].join(' | '));
  const wide = await page.evaluate(() => [...document.querySelectorAll('[data-keys], [data-act="save"]')].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.id || b.dataset.act || 'shortcuts'));
  check(wide.length === 0, `${platform}: no button cuts its key off`, wide.join());
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try { for (const scheme of ['light', 'dark']) await run(browser, scheme); await typedElsewhere(browser); await keyLabels(browser, 'MacIntel', true); await keyLabels(browser, 'Win32', false); } finally { await browser.close(); }
  if (failed) { console.error(`${failed} failure(s)`); process.exit(1); }
  console.log('panels smoke passed');
})();
