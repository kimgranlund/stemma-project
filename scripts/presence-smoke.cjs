#!/usr/bin/env node
// Presence marks in the browser (src/ui/presence.js; docs/design/ui-components.md, decision of 21 December 2026).
// Needs Playwright's Chromium and a running server: npm start, then
//   node scripts/presence-smoke.cjs [url]
// It drives an answer through the session as the chat does (beginTurn, calls as the agent with the turn, endTurn), so
// no model runs. Checks:
// - A cell carries its glyph's stable id. A cell the answer changed is marked in the Glyphs pane and in the Grid,
//   solid while it runs, and the solid ring fades to the dashed one when it ends; the person's own edit made while the
//   answer runs marks nothing.
// - The Grid, open from the start of an answer to its end, marks the cell as it starts and fades it as it ends.
// - A card's message keeps the marks of the answer before it; a request typed in ⌘K clears them, as one from the
//   composer does. Both go through the page's own chat, whose model answers the smoke writes.
// - The mark is the tooltip's last sentence and the cell's description, which keeps the Grid's hint.
// - The mark comes back with a cell the pane draws again after a scroll away and back.
// - An undo of the step clears it, and so does the next request.
// - The ring sits outside the cell's border, past the selected cell's accent.
// - The rings of two cells one above the other never touch, in the pane's list and in a Grid with as narrow a gutter.
// - A glyph's row in the Table and in the Find pane's matches has the same mark, words and fade as its cell, drawn in
//   place as the answer starts and ends; a marked row that scrolls under the Table's header stays under it.
// - An answer's start and end draw only the views that show marks, and a switch of scene draws its view once.
// - Under reduced motion the fade takes no time; in forced colours the ring is CanvasText, on a selected cell too, and a
//   row's is its name's colour.

const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const check = (ok, msg) => (ok ? console.log('ok', msg) : fail(msg));

/** An answer as the chat makes one: a new request, the edits as the agent in its turn, and an end unless open. */
const answer = (page, edits, { open = false, fromCard = false } = {}) => page.evaluate(({ edits, open, fromCard }) => {
  const s = window.stemma.session;
  const turn = s.beginTurn({ fromCard });
  for (const [glyph, width] of edits) s.asCaller('agent', () => s.tools.edit([{ op: 'setWidth', glyph, args: { width } }], { why: `Widen ${glyph}` }), { turn });
  if (!open) s.endTurn();
}, { edits, open, fromCard });

/** A cell's mark, tooltip, description and its two rings' computed style. */
const cellOf = (page, scope, name) => page.evaluate(({ scope, name }) => {
  const c = document.querySelector(`${scope} [data-glyph="${CSS.escape(name)}"]`);
  if (!c) return null;
  const ring = (/** @type {string} */ p) => { const st = getComputedStyle(c, p); return { content: st.content, opacity: st.opacity, style: st.borderTopStyle, color: st.borderTopColor, width: st.borderTopWidth, duration: st.transitionDuration, top: st.top }; };
  return { mark: c.dataset.agentMark ?? null, title: c.title, description: c.getAttribute('aria-description'), before: ring('::before'), after: ring('::after'), selected: c.getAttribute('aria-selected'), edge: getComputedStyle(c).borderTopColor };
}, { scope, name });

/** A row's mark: the element that carries it, and the ring round its name. */
const rowOf = (page, selector) => page.evaluate((selector) => {
  const el = document.querySelector(selector), name = el?.querySelector('.row-name');
  if (!el || !name) return null;
  const st = getComputedStyle(name);
  return { mark: el.dataset.agentMark ?? null, id: el.dataset.id, title: el.title, description: el.getAttribute('aria-description'), selected: el.getAttribute('aria-selected'), style: st.outlineStyle, color: st.outlineColor, width: st.outlineWidth, shadow: st.boxShadow, duration: st.transitionDuration, text: st.color };
}, selector);

/** Add glyphs to the open font, one for each of these characters it has not, and keep the glyph in view. */
const fill = (page, letters) => page.evaluate((letters) => {
  const s = window.stemma.session, have = new Set(Object.values(s.font.glyphs).flatMap((g) => g.unicodes ?? [])), was = s.state.glyph;
  s.tools.edit([...letters].filter((c) => !have.has(c.codePointAt(0))).map((char) => ({ op: 'createGlyph', args: { char } })), { why: 'Glyphs' });
  s.canvas.setGlyph(was);
}, letters);

/** Count what reaches the two scene views until counted() reads it: draws of a view (each reads its box once) and writes to its DOM. */
const count = (page) => page.evaluate(() => {
  const own = Element.prototype.getBoundingClientRect, seen = { main: 0, split: 0, mainWrites: 0, splitWrites: 0 };
  const views = /** @type {const} */ ([['main', document.querySelector('#scene-view')], ['split', document.querySelector('#split-view')]]);
  const watch = views.map(([half, el]) => {
    el.getBoundingClientRect = function () { seen[half]++; return own.call(this); };
    const o = new MutationObserver((m) => { seen[`${half}Writes`] += m.length; });
    o.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    return o;
  });
  window.smokeCounted = () => { for (const o of watch) o.disconnect(); for (const [, el] of views) delete el.getBoundingClientRect; return seen; };
});
const counted = async (page) => { await page.waitForTimeout(60); return page.evaluate(() => window.smokeCounted()); };

async function open(browser, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForSelector('#tool-palette button');
  if (await page.getAttribute('[data-rail="glyphs"]', 'aria-expanded') !== 'true') await page.click('[data-rail="glyphs"]');
  await page.waitForSelector('#glyph-list [data-glyph]');
  return { context, page, errors };
}

(async () => {
  const browser = await chromium.launch();
  const { context, page, errors } = await open(browser);
  const glyph = await page.evaluate(() => window.stemma.session.state.glyph);
  const list = '#glyph-list';
  // Enough glyphs that a scroll to the end drops the first rows, so the cells there are drawn again on the way back.
  await page.evaluate(() => {
    const s = window.stemma.session, have = new Set(Object.values(s.font.glyphs).flatMap((g) => g.unicodes ?? []));
    const chars = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmopqrstuwxyz0123456789'].filter((c) => !have.has(c.codePointAt(0)));
    const was = s.state.glyph;
    s.tools.edit(chars.map((char) => ({ op: 'createGlyph', args: { char } })), { why: 'Glyphs to scroll' });
    s.canvas.setGlyph(was); // a new glyph comes into view, and the pane scrolls to it
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = 0; });
  await page.waitForTimeout(150);
  // Another glyph, in the second row: the row of the glyph in view is always drawn, so a scroll would keep it.
  const other = await page.evaluate(() => document.querySelector('#glyph-list [role="row"][aria-rowindex="2"] [data-glyph]')?.dataset.glyph);

  // An answer that runs: the glyph in view and another, ringed solid.
  await answer(page, [[glyph, 600], [other, 610]], { open: true });
  const running = await cellOf(page, list, other), runningSel = await cellOf(page, list, glyph);
  check(running?.mark === 'running' && running.before.opacity === '1' && running.before.style === 'solid' && running.after.style === 'dashed', `while the answer runs the cell has a solid ring over the dashed one (${JSON.stringify(running?.before)})`);
  check(runningSel?.mark === 'running' && runningSel.selected === 'true', 'the glyph in view is marked and stays selected');
  const agent = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--agent)'; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; });
  check([running, runningSel].every((c) => c?.before.color === agent && c.after.color === agent), `the ring is --agent, on the selected cell too (${running?.before.color}, ${agent})`);
  check(parseFloat(running?.before.top ?? '0') < 0, `the ring stands outside the cell (${running?.before.top})`);
  check(running?.title.endsWith("Changed in the agent's last answer.") && running.description === running.title, `the tooltip ends with the mark and the description is the tooltip (${running?.title})`);

  // The person's own edit, while the answer runs, marks nothing: a third glyph, in the second row too.
  const third = await page.evaluate(() => document.querySelectorAll('#glyph-list [role="row"][aria-rowindex="2"] [data-glyph]')[1]?.dataset.glyph);
  await page.evaluate((g) => window.stemma.session.tools.edit([{ op: 'setWidth', glyph: g, args: { width: 640 } }], { why: 'Mine' }), third);
  const mine = await cellOf(page, list, third);
  check(!!mine && mine.mark === null && mine.before.content === 'none', `the person's edit during the answer marks nothing (${third})`);
  const ids = await page.evaluate(({ o, g }) => { const s = window.stemma.session; return [o, g].map((n) => document.querySelector(`#glyph-list [data-glyph="${CSS.escape(n)}"]`)?.dataset.id === s.font.glyphs[n].id); }, { o: other, g: glyph });
  check(ids.every(Boolean), 'each cell carries its glyph\'s stable id');

  // It ends: the solid ring fades over the token's time to the dashed one.
  await page.evaluate(() => window.stemma.session.endTurn());
  const ended = await cellOf(page, list, other);
  check(ended?.mark === 'ended' && ended.before.duration === '2.4s', `when it ends the solid ring fades over 2.4 s (${ended?.mark}, ${ended?.before.duration})`);
  await page.waitForTimeout(2600);
  const rest = await cellOf(page, list, other);
  check(rest?.before.opacity === '0' && rest.after.opacity === '1' && rest.after.style === 'dashed', 'after the fade the dashed ring stays');

  // The Grid marks the same glyphs, and keeps its hint in the description.
  await page.click('[data-scene="grid"]');
  await page.waitForSelector('#scene-view [data-glyph]');
  const grid = await cellOf(page, '#scene-view', other);
  check(grid?.mark === 'ended' && grid.after.style === 'dashed', 'the Grid marks the cell too');
  check(/click to select/.test(grid?.description ?? '') && grid?.description.endsWith("Changed in the agent's last answer."), `the Grid's description keeps its hint (${grid?.description})`);
  await page.click('[data-scene="letter"]');

  // A cell drawn again keeps its mark: scroll the pane to its end, which drops the cell, and back.
  await page.evaluate((o) => { document.querySelector(`#glyph-list [data-glyph="${CSS.escape(o)}"]`).__was = true; }, other);
  await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = p.scrollHeight; });
  await page.waitForTimeout(150);
  const dropped = !(await cellOf(page, list, other));
  await page.evaluate(() => { const p = document.querySelector('#glyph-list').closest('.pane-body'); p.scrollTop = 0; });
  await page.waitForTimeout(150);
  const back = await cellOf(page, list, other);
  const fresh = await page.evaluate((o) => !document.querySelector(`#glyph-list [data-glyph="${CSS.escape(o)}"]`).__was, other);
  check(dropped && fresh && back?.mark === 'ended' && back.before.opacity === '0', `a cell drawn again after a scroll keeps its mark, its fade done (dropped ${dropped}, new element ${fresh})`);

  // An undo of the answer's last step clears that glyph's mark; the next request clears the rest.
  await page.evaluate(() => { const h = window.stemma.session.tools.history; h('undo'); h('undo'); }); // the person's step, then the answer's last
  check((await cellOf(page, list, other))?.mark === null && (await cellOf(page, list, glyph))?.mark === 'ended', "an undo of the answer's step clears its mark, and only its");
  await answer(page, [], { open: true, fromCard: true });
  check((await cellOf(page, list, glyph))?.mark === 'ended', "a card's message keeps the marks of the answer before it, ended");
  await page.evaluate(() => window.stemma.session.endTurn());
  await answer(page, [], { open: true });
  check((await cellOf(page, list, glyph))?.mark === null, 'the next request clears the marks as it starts');
  await page.evaluate(() => window.stemma.session.endTurn());

  // The Grid stays open across an answer: only the agentTurn root redraws it as the answer ends and the next one starts.
  await page.click('[data-scene="grid"]');
  await page.waitForSelector('#scene-view [data-glyph]');
  await answer(page, [[glyph, 620]], { open: true });
  const gridRuns = await cellOf(page, '#scene-view', glyph);
  await page.evaluate(() => window.stemma.session.endTurn());
  await page.waitForTimeout(60);
  const gridEnds = await cellOf(page, '#scene-view', glyph);
  await answer(page, []);
  await page.waitForTimeout(60);
  const gridNext = await cellOf(page, '#scene-view', glyph);
  check(gridRuns?.mark === 'running' && gridEnds?.mark === 'ended' && gridNext?.mark === null, `an open Grid follows the answer (${gridRuns?.mark}, ${gridEnds?.mark}, then ${gridNext?.mark})`);
  // The page's own routes to the agent: a card's message is not a typed request, one typed in ⌘K is, also when it
  // waited for a running answer. Each model answer is a line of text the smoke sends when it is ready to.
  const { turnEvents, toSSE } = await import('../test/support/sse.js');
  const held = [];
  await page.route('**/api/messages', (r) => { held.push(r); });
  const reply = async () => {
    for (let i = 0; !held.length && i < 100; i++) await page.waitForTimeout(20);
    await held.shift().fulfill({ contentType: 'text/event-stream', body: toSSE(turnEvents([{ type: 'text', text: 'Done.' }])) });
  };
  const idle = () => page.waitForFunction(() => !window.stemma.chat.busy);
  const inCmdk = async (text) => { await page.click('.cmdk-open'); await page.fill('#cmdk-input', text); await page.keyboard.press('Enter'); };
  const now = async () => ({ mark: (await cellOf(page, list, glyph))?.mark, turns: await page.evaluate(() => window.stemma.session.state.turns) });
  await page.click('[data-scene="letter"]');
  await answer(page, [[glyph, 630]]);
  const start = await now();
  await page.evaluate(() => window.stemma.chat.deliver('Accepted.'));
  await reply(); await idle();
  const byCard = await now();
  check(byCard.mark === 'ended' && byCard.turns === start.turns + 1, `a card's message through the page keeps the marks (${JSON.stringify(byCard)})`);
  await inCmdk('does this letter look right to you');
  await reply(); await idle();
  const byCmdk = await now();
  check(byCmdk.mark === null && byCmdk.turns === byCard.turns + 1, `a request typed in ⌘K clears them (${JSON.stringify(byCmdk)})`);
  await answer(page, [[glyph, 640]]);
  await page.evaluate(() => window.stemma.chat.deliver('Accepted.'));
  await inCmdk('and is this one right too'); // waits: the card's message is being answered
  const queued = await now();
  await reply();
  await page.waitForFunction((t) => window.stemma.session.state.turns > t, queued.turns);
  await reply(); await idle();
  const after = await now();
  check(queued.mark === 'ended' && after.mark === null && after.turns === queued.turns + 1, `a ⌘K request that waited for a running answer clears them as it goes (${JSON.stringify(queued)}, then ${JSON.stringify(after)})`);
  check(!errors.length, `no page errors (${errors.join('; ')})`);
  await context.close();

  // The ring's stand-off is capped by the gutter: marked cells one above the other keep their rings apart, where the
  // gutter is narrow (the pane's list has 4 px at the default size; the Grid gets as little here).
  {
    const { context, page } = await open(browser);
    await fill(page, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    /** The space between the rings of a cell and of the one a row below it. */
    const between = (scope) => page.evaluate((scope) => {
      const cells = [...document.querySelectorAll(`${scope} [data-glyph]`)], a = cells[0];
      const b = cells.find((c) => c.getBoundingClientRect().top > a.getBoundingClientRect().bottom && c.getBoundingClientRect().left === a.getBoundingClientRect().left);
      const past = (c) => { const r = getComputedStyle(c, '::after'); return -parseFloat(r.top) - parseFloat(getComputedStyle(c).borderTopWidth); }; // the offsets count from inside the border
      return { marked: [a, b].every((c) => c.dataset.agentMark === 'ended'), gutter: b.getBoundingClientRect().top - a.getBoundingClientRect().bottom, space: b.getBoundingClientRect().top - a.getBoundingClientRect().bottom - past(a) - past(b), offBorder: past(a) - parseFloat(getComputedStyle(a, '::after').borderTopWidth) };
    }, scope);
    await page.click('#glyph-as-list');
    const names = await page.evaluate(() => Object.keys(window.stemma.session.font.glyphs));
    await answer(page, names.map((n) => [n, 600]));
    await page.waitForTimeout(100);
    const inList = await between(list);
    check(inList.marked && inList.gutter === 4 && inList.space > 0, `in the pane's list the rings of two rows stand apart (${JSON.stringify(inList)})`);
    await page.click('[data-scene="grid"]');
    await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#scene-view .glyph-cells')).style.setProperty('--gutter', '4px'));
    await page.waitForTimeout(100);
    const inGrid = await between('#scene-view');
    check(inGrid.marked && inGrid.gutter === 4 && inGrid.space > 0 && inGrid.offBorder >= 0, `in a Grid with a 4 px gutter they do too, and clear the cell's own border (${JSON.stringify(inGrid)})`);
    await context.close();
  }

  // Rows for a glyph: the Table's and a find's matches carry the mark of the glyph's cell.
  {
    const { context, page, errors } = await open(browser);
    await fill(page, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmopqrstuwxyz');
    const glyph = await page.evaluate(() => window.stemma.session.state.glyph), NOTE = "Changed in the agent's last answer.";
    const table = (name) => `#scene-view tr[data-glyph="${name}"]`, match = (name) => `#find-matches [data-find-glyph="${name}"]`;
    await page.click('[data-scene="table"]');
    await page.click('[data-rail="find"]');
    await page.fill('#cli-input', 'find all / all >> corner[sharp]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#find-matches:not([hidden]) [data-find-glyph="v"]');
    const plain = { row: await rowOf(page, table('v')), match: await rowOf(page, match('v')) };
    check([plain.row, plain.match].every((r) => r && r.mark === null && r.style === 'none' && r.description === null), 'before an answer no row is marked');
    await answer(page, [['v', 600], [glyph, 610]], { open: true });
    await page.waitForTimeout(60);
    const agent = (await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'var(--agent)'; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; }));
    const runs = { row: await rowOf(page, table('v')), match: await rowOf(page, match('v')), selected: await rowOf(page, table(glyph)) };
    check(Object.values(runs).every((r) => r?.mark === 'running' && r.style === 'dashed' && r.color === agent && r.width === '2px' && r.shadow.startsWith(agent)), `while the answer runs a glyph's row has the solid ring over the dashed one, in --agent (${JSON.stringify(runs.row)}, ${JSON.stringify(runs.match)})`);
    check(runs.selected?.selected === 'true', 'the selected row of the Table is marked too');
    check(runs.row?.description === NOTE && runs.row.title === NOTE && !!runs.match?.title.startsWith('Open v and select its ') && runs.match.title.endsWith(`. ${NOTE}`) && runs.match.description === runs.match.title, `its tooltip and description end with the cell's words (${runs.match?.title})`);
    check(await page.evaluate(() => { const id = window.stemma.session.font.glyphs.v.id; return [...document.querySelectorAll('#scene-view tr[data-glyph="v"], #find-matches [data-find-glyph="v"]')].every((e) => e.dataset.id === id); }), "a row carries its glyph's stable id");
    // It ends: the rows are not drawn again, and the find's live region gets no words.
    await page.evaluate((s) => {
      for (const sel of s) document.querySelector(sel).__was = true;
      window.smokeWrites = 0;
      new MutationObserver((m) => { window.smokeWrites += m.length; }).observe(document.querySelector('#find-matches'), { childList: true, subtree: true, characterData: true });
    }, [table('v'), match('v')]);
    await page.evaluate(() => window.stemma.session.endTurn());
    await page.waitForTimeout(60);
    const ends = { row: await rowOf(page, table('v')), match: await rowOf(page, match('v')) };
    const same = await page.evaluate((s) => s.every((sel) => document.querySelector(sel).__was) && window.smokeWrites === 0, [table('v'), match('v')]);
    check(Object.values(ends).every((r) => r?.mark === 'ended' && r.duration === '2.4s') && same, `when it ends the same rows fade over 2.4 s, and the live region gets no words (${JSON.stringify(ends.match)}, ${same})`);
    await page.waitForTimeout(2600);
    const rest = await rowOf(page, table('v'));
    check(rest?.style === 'dashed' && / 0\)/.test(rest.shadow), `after the fade the dashed ring stays (${rest?.shadow})`);

    // Rows for other things carry no mark.
    let strays = 0;
    for (const pane of ['structure', 'designspace', 'metrics']) {
      await page.click(`[data-rail="${pane}"]`);
      await page.waitForSelector(pane === 'metrics' ? '.left-pane [data-subpane]:visible' : '.left-pane .pane-row:visible');
      strays += await page.evaluate(() => [...document.querySelectorAll('[data-agent-mark]')].filter((e) => !e.matches('[data-glyph], [data-find-glyph]')).length);
    }
    check(strays === 0, 'no row for a master, a layer or kerning is marked');

    // A marked row under the Table's header: the header looks the same with the mark and without it.
    await page.evaluate((sel) => {
      const view = document.querySelector('#scene-view'), row = document.querySelector(sel);
      view.scrollTop += row.getBoundingClientRect().top - view.getBoundingClientRect().top;
    }, table('v'));
    await page.mouse.move(0, 0);
    await page.waitForTimeout(100);
    const box = await page.evaluate(() => { const r = document.querySelector('#scene-view thead tr').getBoundingClientRect(), t = document.querySelector('#scene-view thead th').getBoundingClientRect(); return { x: r.x, y: t.y, width: r.width, height: t.height }; });
    const under = await page.evaluate(({ sel, box }) => { const r = document.querySelector(sel).getBoundingClientRect(); return Math.abs(r.top - box.y) < 2; }, { sel: table('v'), box });
    await page.evaluate((sel) => { document.querySelector(sel).dataset.agentMark = 'running'; }, table('v'));
    const withMark = await page.screenshot({ clip: box });
    await page.evaluate((sel) => { delete document.querySelector(sel).dataset.agentMark; }, table('v'));
    await page.waitForTimeout(2600); // its fade
    const without = await page.screenshot({ clip: box });
    check(under && withMark.equals(without), `a marked row stays under the Table's header (under ${under})`);
    await answer(page, []);
    await page.waitForTimeout(60);
    check((await rowOf(page, table('v')))?.mark === null && (await rowOf(page, table('v')))?.description === null, 'the next request clears the rows');
    check(!errors.length, `no page errors with rows (${errors.join('; ')})`);
    await context.close();
  }

  // What an answer's start and end draw, and what a switch of scene draws.
  {
    const { context, page } = await open(browser);
    const glyph = await page.evaluate(() => window.stemma.session.state.glyph);
    const scenes = async (main, split) => { await page.evaluate(([m, sp]) => { const c = window.stemma.session.canvas; c.setFocus('main'); c.setSplit(sp); c.setFocus('main'); c.setScene(m); }, [main, split]); await page.waitForTimeout(150); };
    /** What the start and the end of an answer that edits nothing draw. */
    const drawn = async () => { await count(page); await answer(page, [], { open: true }); await page.waitForTimeout(60); await page.evaluate(() => window.stemma.session.endTurn()); return counted(page); };
    const nothing = (c) => !c.main && !c.split && !c.mainWrites && !c.splitWrites;
    await scenes('grid', null);
    await answer(page, [[glyph, 620]]);
    const grid = await drawn();
    check(!grid.main && grid.mainWrites > 0, `an answer draws the Grid's cells, not its view (${JSON.stringify(grid)})`);
    await scenes('letter', null); // the Grid's cells are still in the hidden view
    const letter = await drawn();
    check(nothing(letter), `in Letter an answer draws no scene view, the hidden Grid's neither (${JSON.stringify(letter)})`);
    await scenes('proof', null);
    const proof = await drawn();
    check(nothing(proof), `nor Proof (${JSON.stringify(proof)})`);
    await scenes('proof', 'grid');
    const both = await drawn();
    check(!both.main && !both.mainWrites && !both.split && both.splitWrites > 0, `with Proof beside the Grid it draws the Grid's half alone (${JSON.stringify(both)})`);
    await scenes('letter', null);
    for (const scene of ['proof', 'table']) {
      await count(page);
      await page.evaluate((id) => window.stemma.session.canvas.setScene(id), scene);
      const once = await counted(page);
      check(once.main === 1, `a switch to ${scene} draws it once (${once.main})`);
      await scenes('letter', null);
    }
    await count(page);
    await page.evaluate(() => window.stemma.session.canvas.setSplit('table'));
    const split = await counted(page);
    check(split.split >= 1 && split.split <= 2, `a split that opens draws its half once, and once more for its new width (${split.split})`);
    await context.close();
  }

  // Reduced motion: the fade takes no time.
  {
    const { context, page } = await open(browser, { reducedMotion: 'reduce' });
    const g = await page.evaluate(() => window.stemma.session.state.glyph);
    await answer(page, [[g, 600]]);
    const c = await cellOf(page, list, g);
    check(c?.mark === 'ended' && c.before.duration === '0s' && c.before.opacity === '0', `under reduced motion the ring steps to the dashed one at once (${c?.before.duration})`);
    await context.close();
  }

  // Forced colours: the ring survives, CanvasText on a selected cell as on any.
  {
    const { context, page } = await open(browser, { forcedColors: 'active' });
    const g = await page.evaluate(() => window.stemma.session.state.glyph);
    await answer(page, [[g, 600]], { open: true });
    const c = await cellOf(page, list, g);
    const canvasText = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'CanvasText'; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; });
    await page.click('[data-scene="table"]');
    await page.waitForSelector('#scene-view tr[data-glyph]');
    await answer(page, [[g, 610], ['v', 610]], { open: true });
    await page.waitForTimeout(60);
    const chosen = await rowOf(page, `#scene-view tr[data-glyph="${g}"]`), row = await rowOf(page, '#scene-view tr[data-glyph="v"]');
    const highlightText = await page.evaluate(() => { const d = document.createElement('i'); d.style.color = 'HighlightText'; document.body.append(d); const v = getComputedStyle(d).color; d.remove(); return v; });
    check(chosen?.color === highlightText && row?.color === canvasText && chosen.style === 'solid' && row.style === 'solid' && chosen.shadow === 'none', `a row's ring is its name's colour, HighlightText on the selected row, and solid while the answer runs (${chosen?.color}, ${row?.color}, ${row?.style})`);
    await page.evaluate(() => window.stemma.session.endTurn());
    await page.waitForTimeout(60);
    check((await rowOf(page, '#scene-view tr[data-glyph="v"]'))?.style === 'dashed', 'and dashed when it ends');
    check(c?.selected === 'true' && c.before.color === canvasText && c.after.color === canvasText && c.before.width !== '0px', `in forced colours the ring on the selected cell is CanvasText (${c?.before.color}, ${canvasText})`);
    await context.close();
  }

  await browser.close();
})().catch((e) => { fail(e.stack ?? e.message); process.exit(1); });
