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
// - Under reduced motion the fade takes no time; in forced colours the ring is CanvasText, on a selected cell too.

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
    check(c?.selected === 'true' && c.before.color === canvasText && c.after.color === canvasText && c.before.width !== '0px', `in forced colours the ring on the selected cell is CanvasText (${c?.before.color}, ${canvasText})`);
    await context.close();
  }

  await browser.close();
})().catch((e) => { fail(e.stack ?? e.message); process.exit(1); });
