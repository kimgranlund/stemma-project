#!/usr/bin/env node
// The chrome's controls in the browser (docs/design/ui-components.md). Needs Playwright's Chromium and a running
// server: npm start, then
//   node scripts/controls-smoke.cjs [url]
// Checks the keyboard of <ui-segmented>, <ui-menu-button> and the agent's tabs (WAI-ARIA APG), how the canvas shares
// the arrows, Space and Tab with them, and that every state
// of a button shows: hover, held and disabled faces differ from rest in light and dark, the focus ring on a solid face
// has its inner gap, in forced colours a pressed segment is Highlight, and a font that fails to open stays in the
// Problems list (a notice, the bell's count and a row, issue #486), and so do a save (#491) and an export (#1090) that fail.
// Then the dialog that asks for the name of a copy, that every id a control points to is on the page, and that a menu
// holds rows alone (#1015).
// Then that the browser asks before a reload that would lose an edit, and not after a save (#956).

const { chromium } = require('playwright');

const url = process.argv[2] ?? 'http://localhost:5173/';
const fail = (msg) => { console.error('FAIL', msg); process.exitCode = 1; };
const check = (ok, msg) => (ok ? console.log('ok', msg) : fail(msg));

async function keyboard(page) {
  const focused = () => page.evaluate(() => document.activeElement?.dataset.tool ?? document.activeElement?.textContent?.trim() ?? '');
  const undoDepth = () => page.evaluate(() => window.stemma.session.tools.history().undo.length);
  // A fresh page: Tab reaches the controls (the canvas takes Tab for its points only once it was pressed).
  await page.keyboard.press('Tab');
  check(await page.evaluate(() => document.activeElement && document.activeElement !== document.body), 'on a fresh page, Tab reaches a control');
  await page.evaluate(() => document.activeElement.blur());
  // One tab stop per group: only the pressed tool is tabbable.
  const stops = await page.evaluate(() => [...document.querySelectorAll('#tool-palette button')].filter((b) => b.tabIndex === 0).map((b) => b.dataset.tool));
  check(stops.length === 1 && stops[0] === 'select', `the tool group has one tab stop, the pressed tool (${stops})`);
  // Select every node (Cmd-A on the canvas) so an arrow the group failed to keep would nudge them and leave an undo entry.
  const st = await page.locator('#stage').boundingBox();
  await page.mouse.click(st.x + 20, st.y + st.height - 20);
  await page.keyboard.press('ControlOrMeta+a');
  const depth0 = await undoDepth();
  await page.focus('#tool-palette [data-tool="select"]');
  await page.keyboard.press('ArrowRight');
  check(await focused() === 'lasso', 'Right moves to the next tool');
  check(await undoDepth() === depth0, 'an arrow the group took does not also edit on the canvas');
  // A disabled tool is skipped.
  await page.evaluate(() => { document.querySelector('#tool-palette [data-tool="pen"]').disabled = true; });
  await page.keyboard.press('ArrowRight');
  check(await focused() !== 'pen', `a disabled tool is skipped (${await focused()})`);
  await page.evaluate(() => { document.querySelector('#tool-palette [data-tool="pen"]').disabled = false; });
  await page.focus('#tool-palette [data-tool="lasso"]');
  await page.keyboard.press('End');
  const last = await page.evaluate(() => [...document.querySelectorAll('#tool-palette button')].at(-1).dataset.tool);
  check(await focused() === last, 'End goes to the last tool');
  await page.keyboard.press('ArrowRight');
  check(await focused() === 'select', 'Right from the last wraps to the first');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  check(await page.evaluate((t) => document.querySelector(`#tool-palette [data-tool="${t}"]`).getAttribute('aria-pressed'), last) === 'true', 'Space presses the focused tool');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');

  // A tool chosen by a click keeps the arrows for the canvas: focus stays, but Right does not move it.
  await page.click('#tool-palette [data-tool="select"]');
  await page.keyboard.press('ArrowRight');
  check(await focused() === 'select', 'after a click, Right is the canvas’s (nudge), not the group’s');

  // Issue #396. A dialog that hands focus back keeps the click's mark: click Select, ⌘K, Escape, and Right still nudges.
  await page.keyboard.press('ControlOrMeta+z');
  await page.mouse.click(st.x + 20, st.y + st.height - 20);
  await page.keyboard.press('ControlOrMeta+a');
  await page.click('#tool-palette [data-tool="select"]');
  await page.keyboard.press('ControlOrMeta+k');
  await page.waitForFunction(() => document.querySelector('dialog[open]'), null, { timeout: 2000 }).catch(() => {});
  await page.keyboard.press('Escape');
  const beforeDialog = await undoDepth();
  await page.keyboard.press('ArrowRight');
  check(await focused() === 'select' && await undoDepth() === beforeDialog + 1, `after ⌘K and Escape, a clicked tool still leaves Right to the canvas (${await focused()}, ${(await undoDepth()) - beforeDialog} edits)`);
  await page.keyboard.press('ControlOrMeta+z');
  // A tool reached by the keyboard keeps Enter, Backspace and Up: none of them edits the selection from there.
  await page.focus('#tool-palette [data-tool="lasso"]');
  await page.keyboard.press('ArrowLeft');
  check(await page.evaluate(() => document.activeElement?.dataset.focusBy) === 'keyboard', 'the arrow put focus on Select by the keyboard');
  const beforeKeys = await undoDepth();
  for (const key of ['Enter', 'Backspace', 'ArrowUp']) await page.keyboard.press(key);
  check(await undoDepth() === beforeKeys, `on a tool reached by the keyboard, Enter, Backspace and Up do not edit the selection (${(await undoDepth()) - beforeKeys} edits)`);
  // And Enter presses it: Right to the Lasso, Enter, then back to Select.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  check(await page.evaluate(() => document.querySelector('#tool-palette [data-tool="lasso"]').getAttribute('aria-pressed')) === 'true' && await undoDepth() === beforeKeys, 'Enter on a tool reached by the keyboard presses it');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  // A modified arrow is no move in the group: Ctrl-Right (Cmd-Right on a Mac) nudges by 100 and focus stays.
  await page.focus('#tool-palette [data-tool="select"]');
  await page.keyboard.press('ControlOrMeta+ArrowRight');
  check(await focused() === 'select' && await undoDepth() === beforeKeys + 1, `a modified arrow passes the group to the canvas (${await focused()}, ${(await undoDepth()) - beforeKeys} edits)`);
  await page.keyboard.press('ControlOrMeta+z');
  // Enter on a tool focused by a click is the canvas's alone: it toggles smooth once and does not press the tool too.
  await page.click('#tool-palette [data-tool="lasso"]');
  await page.click('#tool-palette [data-tool="select"]');
  const beforeEnter = await undoDepth();
  await page.keyboard.press('Enter');
  check(await undoDepth() === beforeEnter + 1, `Enter on a clicked tool toggles smooth on the canvas (${(await undoDepth()) - beforeEnter} edits)`);
  await page.keyboard.press('ControlOrMeta+z');

  // Pressing a master by the keyboard keeps focus in the group, though the app redraws its buttons.
  if (await page.evaluate(() => document.querySelectorAll('#master-axis button').length > 1)) {
    await page.focus('#master-axis [aria-pressed="true"]');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    check(await page.evaluate(() => document.querySelector('#master-axis').contains(document.activeElement)), 'pressing a master keeps focus in the group');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Space');
    // A master chosen by a click keeps the arrows for the canvas, though each nudge redraws the master buttons and
    // the group puts focus back on the pressed one: every arrow nudges.
    await page.mouse.click(st.x + 20, st.y + st.height - 20);
    await page.click('#master-axis button[aria-pressed="false"]');
    await page.keyboard.press('ControlOrMeta+a');
    const before = await undoDepth();
    for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(50); }
    check(await undoDepth() === before + 3, `after a click on a master, every arrow nudges (${(await undoDepth()) - before} of 3)`);
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+z');
  }

  // A hovered segment shows it.
  const seg = page.locator('#tool-palette [aria-pressed="false"]').first();
  const segRest = await seg.evaluate((el) => getComputedStyle(el).backgroundColor);
  await seg.hover();
  check(await seg.evaluate((el) => getComputedStyle(el).backgroundColor) !== segRest, 'a segment under the pointer takes the row hover');
  await page.mouse.move(0, 0);

  // The app menu's trigger says it opens a menu.
  check(await page.evaluate(() => document.querySelector('[data-menu="app"] > summary').getAttribute('aria-haspopup')) === 'menu', 'the menu trigger has aria-haspopup="menu"');
  // Enter opens it on its first item.
  await page.focus('[data-menu="app"] > summary');
  await page.keyboard.press('Enter');
  // The details element announces its toggle a task later.
  await page.waitForFunction(() => document.activeElement?.matches('[data-menu="app"] [role="menuitem"]'), null, { timeout: 2000 }).catch(() => {});
  // Every row starts in one line, a radio row with its box, and in one colour; a row that says there is nothing is a row, disabled.
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-menu="app"] :is(.menu-items button, .menu-label, .menu-check)')].filter((b) => b.offsetParent).map((b) => {
    const words = document.createRange(), box = b.querySelector('input');
    words.selectNodeContents(b);
    return { text: b.textContent.trim().slice(0, 24), left: Math.round((box ?? words).getBoundingClientRect().left * 2) / 2, color: b.matches('.menu-label, :disabled') ? null : getComputedStyle(b).color };
  }));
  const astray = rows.filter((r) => r.left !== rows[0].left || (r.color && r.color !== rows[0].color));
  check(rows.length > 15 && !astray.length, `the File menu's rows and headings start in one line, and its rows are of one colour (${JSON.stringify(astray)})`);
  const firstItem = await page.evaluate(() => [...document.querySelectorAll('[data-menu="app"] [role="menuitem"]')].find((b) => b.offsetParent)?.textContent);
  check(await page.evaluate(() => document.activeElement?.textContent) === firstItem, 'Enter opens the menu on its first item');
  await page.keyboard.press('End');
  const lastItem = await page.evaluate(() => [...document.querySelectorAll('[data-menu="app"] [role="menuitem"]')].filter((b) => b.offsetParent).at(-1)?.textContent);
  check(await page.evaluate(() => document.activeElement?.textContent) === lastItem, 'End goes to the last item');
  await page.keyboard.press('Home');
  check(await page.evaluate(() => document.activeElement?.textContent) === firstItem, 'Home goes to the first item');
  await page.keyboard.press('Escape');
  await page.focus('[data-menu="app"] > summary');
  await page.keyboard.press('ArrowUp');
  check(await page.evaluate(() => document.activeElement?.textContent) === lastItem, 'Up opens the menu on its last item');
  // Tab past the last item leaves the menu and closes it, and focus stays on the page.
  await page.keyboard.press('Tab');
  check(await page.evaluate(() => !document.querySelector('[data-menu="app"]').open && document.activeElement !== document.body), 'Tab past the last item closes the menu and moves on');
  await copyDialog(page);
  await markup(page);

  // The app menu: Down opens it on its first item, Down and Up move, Escape closes and returns focus.
  await page.focus('[data-menu="app"] > summary');
  await page.keyboard.press('ArrowDown');
  check(await page.evaluate(() => document.querySelector('[data-menu="app"]').open), 'Down opens the menu');
  const first = await page.evaluate(() => document.activeElement?.getAttribute('role'));
  check(first === 'menuitem', `focus is on a menu item (${first})`);
  const a = await page.evaluate(() => document.activeElement?.textContent);
  await page.keyboard.press('ArrowDown');
  const b = await page.evaluate(() => document.activeElement?.textContent);
  check(a !== b && (await page.evaluate(() => document.querySelector('[data-menu="app"] [role="menu"]').contains(document.activeElement))), 'Down moves to the next item');
  await page.keyboard.press('ArrowUp');
  check(await page.evaluate(() => document.activeElement?.textContent) === a, 'Up moves back');
  await page.keyboard.press('Escape');
  check(!(await page.evaluate(() => document.querySelector('[data-menu="app"]').open)), 'Escape closes the menu');
  check(await page.evaluate(() => document.activeElement?.matches('[data-menu="app"] > summary')), 'and returns focus to its trigger');
  await page.keyboard.press('ArrowUp');
  check(await page.evaluate(() => document.activeElement?.matches('[data-menu="app"] [role="menuitem"]:last-of-type, [data-menu="app"] [role="menuitem"]') && document.querySelector('[data-menu="app"]').open), 'Up opens the menu on an item');
  await page.keyboard.press('Escape');

  // The View menu (the canvas bar): it opens upward on its checkbox rows, Home and End reach its ends, Space hides a
  // part without closing it, and the stage hides that part's group; Left and Right do nothing, and Enter toggles and
  // closes.
  const view = '[data-menu="view"]';
  const focusedPart = () => page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.dataset?.viewPart);
  await page.focus(`${view} > summary`);
  await page.keyboard.press('ArrowDown');
  check(await focusedPart() === 'nodes', 'Down opens the View menu on its first row');
  check(await page.evaluate((v) => document.querySelector(`${v} .menu-items`).getBoundingClientRect().bottom <= document.querySelector(`${v} > summary`).getBoundingClientRect().top, view), 'the View menu opens upward');
  await page.keyboard.press('End');
  check(await focusedPart() === 'fill', 'End reaches the last row');
  await page.keyboard.press('Home');
  check(await focusedPart() === 'nodes', 'Home reaches the first row');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => document.querySelector('#stage').dataset.hide === 'nodes', null, { timeout: 2000 }).catch(() => {});
  check(await page.evaluate((v) => document.querySelector(v).open && !document.querySelector('[data-view-part="nodes"]').checked, view), 'Space unchecks the row and the menu stays open');
  check(await page.evaluate(() => getComputedStyle(document.querySelector('#nodes')).display === 'none' && getComputedStyle(document.querySelector('#handles')).display === 'none'), 'the stage hides the nodes and handles');
  await page.keyboard.press('Space');
  await page.waitForFunction(() => !document.querySelector('#stage').dataset.hide, null, { timeout: 2000 }).catch(() => {});
  check(await page.evaluate(() => getComputedStyle(document.querySelector('#nodes')).display !== 'none'), 'Space again shows them');
  // Left and Right do nothing on a checkbox row (APG menu, no menubar); Enter toggles it and closes the menu.
  const checked = () => page.evaluate(() => document.querySelector('[data-view-part="nodes"]').checked);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  check(await focusedPart() === 'nodes' && await checked() === true && await page.evaluate((v) => document.querySelector(v).open, view), 'Left and Right neither move nor toggle a View row');
  await page.keyboard.press('Enter');
  check(await checked() === false && await page.evaluate((v) => !document.querySelector(v).open && document.activeElement?.matches(`${v} > summary`), view), 'Enter toggles the View row and closes the menu, focus on its trigger');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#stage').dataset.hide, null, { timeout: 2000 }).catch(() => {});
  check(await checked() === true, 'Enter again shows the nodes');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  check(await page.evaluate((v) => !document.querySelector(v).open && document.activeElement?.matches(`${v} > summary`), view), 'Escape closes the View menu and returns focus to its trigger');

  // A menu opened by a click and used by arrows comes back marked keyboard, so Enter opens it again (with every node
  // selected, Enter must not toggle smooth instead).
  await page.mouse.click(st.x + 20, st.y + st.height - 20);
  await page.keyboard.press('ControlOrMeta+a');
  await page.click('[data-menu="app"] > summary');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  const beforeMenu = await undoDepth();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  check(await page.evaluate(() => document.querySelector('[data-menu="app"]').open) && await undoDepth() === beforeMenu, 'a clicked menu used by arrows reopens with Enter after Escape');
  await page.keyboard.press('Escape');

  const agentRail = page.getByRole('tablist', { name: 'Agent' });
  const column = await agentRail.boundingBox();
  const pane = await page.locator('#right-pane').boundingBox();
  check(await agentRail.getAttribute('aria-orientation') === 'vertical' && Math.abs(column.x + column.width - pane.x - pane.width) < 2, 'Agent tabs form a rail at the right edge');
  let bottom = column.y;
  for (const label of ['Chat', 'Decisions', 'Changes', 'Problems']) {
    const button = agentRail.getByRole('tab', { name: new RegExp('^' + label) });
    const box = await button.boundingBox();
    check(await button.getAttribute('title') === label && await button.locator('.icon').isVisible() && box.width === box.height && box.y >= bottom, label + ' has a named square icon button');
    bottom = box.y + box.height;
  }

  // A tab chosen by a click leaves the arrows to the canvas, as a clicked tool does.
  await page.click('#tab-chat');
  await page.keyboard.press('ArrowDown');
  check(await page.evaluate(() => document.activeElement?.id === 'tab-chat' && document.activeElement.getAttribute('aria-selected') === 'true'), 'after a click on a tab, Down does not switch tabs');
  // Tabs: Down selects the next tab and focuses it; Up wraps; Home goes back.
  // Then reached by the keyboard (a focus that follows a key, after the clicked tab let go of it), it takes them.
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('Tab');
  await page.focus('#tab-chat');
  await page.keyboard.press('ArrowDown');
  check(await page.evaluate(() => document.activeElement?.id === 'tab-decisions' && document.activeElement.getAttribute('aria-selected') === 'true'), 'Down selects the next tab');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  check(await page.evaluate(() => document.activeElement?.id === 'tab-problems'), 'Up from the first tab wraps to the last');
  await page.keyboard.press('Home');
  check(await page.evaluate(() => document.activeElement?.id === 'tab-chat'), 'Home goes to the first tab');

  // After a press on the canvas, Tab is the canvas's (next point), and focus stays put.
  const stage = await page.locator('#stage').boundingBox();
  await page.mouse.click(stage.x + 20, stage.y + stage.height - 20);
  await page.keyboard.press('Tab');
  check(await page.evaluate(() => document.activeElement === document.body), 'after a press on the canvas, Tab steps points, not focus');
  await page.keyboard.press('Escape');
}

/** The name of a copy is asked for in a dialog, not in the menu (#1015). */
async function copyDialog(page) {
  const at = () => page.evaluate(() => ({ open: document.querySelector('[data-act="copy-dialog"]').open, menu: document.querySelector('[data-menu="app"]').open, on: document.activeElement?.name || document.activeElement?.tagName }));
  const open = async () => { await page.focus('[data-menu="app"] > summary'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); };
  const family = () => page.evaluate(() => window.stemma.session.font.familyName), was = await family(), glyph = () => page.evaluate(() => window.stemma.session.state.glyph);
  const saved = () => page.evaluate(() => document.querySelector('[data-act="save-state"]').dataset.state), before = await saved();
  await open();
  let now = await at();
  check(now.open && !now.menu && now.on === 'family', `Save as a copy closes the menu and asks for the name in a dialog (${JSON.stringify(now)})`);
  await page.keyboard.press('Enter');
  check((await at()).open && await family() === was, 'with no name nothing is saved and the dialog stays');
  await page.keyboard.type('  ');
  await page.keyboard.press('Enter');
  check((await at()).open && await family() === was, 'nor with a name of spaces');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await page.waitForTimeout(300);
  check(before !== 'saved' && await saved() === before, `⌘S saves nothing behind the dialog (${before})`);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  check(!await page.evaluate(() => document.getElementById('cmdk').open), 'the shortcuts of the page wait while the dialog is open');
  await page.keyboard.press('Escape');
  now = await at();
  check(!now.open && now.on === 'SUMMARY', `Escape closes it and focus is on the menu's button (${JSON.stringify(now)})`);
  // A small window, or a large one at 400% zoom: the name can be typed at once, and nothing is cut at the side.
  const size = page.viewportSize();
  for (const small of [{ width: 320, height: 640 }, { width: 1280, height: 240 }]) {
    await page.setViewportSize(small);
    await open();
    const fits = await page.evaluate(() => { const d = document.querySelector('[data-act="copy-dialog"]'), f = d.querySelector('input').getBoundingClientRect(), r = d.getBoundingClientRect(), all = d.querySelector('.report-fields'); return all.scrollWidth <= all.clientWidth && f.left >= r.left && f.right <= r.right && r.right <= innerWidth; });
    now = await at();
    check(now.on === 'family' && fits, `at ${small.width} by ${small.height} the field has focus and is in the dialog (${JSON.stringify({ ...now, fits })})`);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize(size);
  await open();
  const view = await glyph();
  await page.keyboard.type('Copy of it');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.stemma.session.font.familyName === 'Copy of it', null, { timeout: 5000 }).catch(() => {});
  now = await at();
  check(await family() === 'Copy of it' && !now.open && await glyph() === view, `Enter saves the copy under the name and closes the dialog (${await family()}, ${JSON.stringify(now)})`);
}

/** What the page's markup says of itself: ids that exist, menus of rows alone, and a list that has the choice it names. */
async function markup(page) {
  await page.click('.cmdk-open');
  const said = () => page.evaluate(() => { const i = document.getElementById('cmdk-input'), id = i.getAttribute('aria-activedescendant'); return { expanded: i.getAttribute('aria-expanded'), rows: document.querySelectorAll('#cmdk-list [role="option"]').length, id, there: !!(id && document.getElementById(id)) }; });
  // It always has a choice, since any words can be asked of the agent, so its list says it is open.
  for (const words of ['', 'zzqx', 'n']) {
    await page.fill('#cmdk-input', words);
    const s = await said();
    check(s.expanded === 'true' && s.rows > 0 && s.there, `⌘K with ${JSON.stringify(words)}: the list is open and its choice is on the page (${JSON.stringify(s)})`);
  }
  await page.keyboard.press('Escape');
  const wrong = await page.evaluate(() => {
    const names = ['aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-activedescendant', 'aria-owns', 'for'], out = [];
    for (const n of names) for (const el of document.querySelectorAll(`[${n}]`)) for (const id of el.getAttribute(n).split(/\s+/)) if (!id || !document.getElementById(id)) out.push(`${el.tagName.toLowerCase()} ${n}="${id}"`);
    for (const el of document.querySelectorAll('[role="menu"] :is(input, textarea, select)')) if (!/^menuitem/.test(el.getAttribute('role') ?? '')) out.push(`a ${el.tagName.toLowerCase()} in a menu`);
    return out;
  });
  check(!wrong.length, `every id a control points to is on the page, and no menu holds a field (${wrong.join(', ')})`);
}

async function splitPan(page) {
  // Space-drag pans the second half of a split too: both halves track Space, and a key one half handled stays visible
  // to the other.
  await page.click('#split-toggle');
  const half = await page.locator('#split-half').boundingBox();
  await page.mouse.click(half.x + 30, half.y + 60);
  await page.click('#scenes [data-scene="letter"]');
  await page.waitForTimeout(300);
  const box = await page.locator('#stage-split').boundingBox();
  const transform = () => page.evaluate(() => document.querySelector('#stage-split g')?.getAttribute('transform'));
  const before = await transform();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(x, y);
  await page.keyboard.down(' ');
  await page.mouse.down();
  await page.mouse.move(x + 80, y + 40, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up(' ');
  check(before && (await transform()) !== before, 'Space-drag pans the second half of a split');
  await page.click('#split-toggle');
}

async function states(page, scheme) {
  // A neutral button: rest, hover and held faces differ. The ⌘K button is a plain button in the bar.
  const btn = page.locator('.cmdk-open');
  const face = () => btn.evaluate((el) => getComputedStyle(el).backgroundColor);
  const rest = await face();
  await btn.hover();
  await page.waitForTimeout(150);
  const hover = await face();
  const box = await btn.boundingBox();
  await page.mouse.down();
  const held = await face();
  await page.mouse.up();
  await page.keyboard.press('Escape');
  check(rest !== hover && hover !== held && rest !== held, `${scheme}: a button's rest, hover and held faces differ (${rest} / ${hover} / ${held})`);
  check(box && (await btn.boundingBox()).width === box.width, `${scheme}: no state moves the box`);
  // Disabled: the label takes the subtle ink.
  const dis = await page.evaluate(() => {
    const b = document.createElement('button'); b.className = 'primary'; b.textContent = 'x'; b.disabled = true; document.body.append(b);
    const on = document.createElement('button'); on.className = 'primary'; on.textContent = 'x'; document.body.append(on);
    const r = [getComputedStyle(b).backgroundColor, getComputedStyle(on).backgroundColor, getComputedStyle(b).cursor];
    b.remove(); on.remove(); return r;
  });
  check(dis[0] !== dis[1] && dis[2] === 'default', `${scheme}: a disabled primary drops its solid face (${dis[0]} vs ${dis[1]})`);
  // Focus on a solid face: the ring outside, the gap inside.
  await page.focus('#tool-palette [aria-pressed="true"]');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  const ring = await page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return { outline: cs.outlineStyle, shadow: cs.boxShadow }; });
  check(ring.outline === 'solid' && ring.shadow.includes('inset'), `${scheme}: a focused solid segment has a ring and an inner gap (${ring.shadow})`);
}

// A font that fails to open stays where the person can find it (docs/design/problems-and-diagnostics.md, decision of
// 16 December 2026): a notice, the bell's count and a row in the Problems tab, naming the file and the reason, still
// there after the status line is rewritten; and a cancelled picker is no failure.
async function failedOpen(page) {
  const count = () => page.evaluate(() => window.stemma.diagnostics.view().length);
  const before = await count();
  const family = await page.evaluate(() => window.stemma.session.font.familyName ?? window.stemma.session.font.project?.manifest?.id);
  const unseen = () => page.getAttribute('#problems-bell', 'aria-label');
  check(await unseen() === 'Problems', `no problem yet (${await unseen()})`);
  // A cancelled folder picker is not a failed open.
  await page.evaluate(() => { window.pickerCalls = 0; window.showDirectoryPicker = () => { window.pickerCalls++; return Promise.reject(new DOMException('The user aborted a request.', 'AbortError')); }; });
  // Earlier steps leave unsaved changes, so opening asks first; accept it, or the picker is never reached.
  page.once('dialog', (d) => d.accept());
  await page.click('[data-menu="app"] summary');
  await page.click('[data-act="open-folder"]');
  await page.waitForTimeout(300);
  check(await page.evaluate(() => window.pickerCalls) === 1, 'the folder picker was reached');
  check(await count() === before, 'a cancelled picker records nothing');
  await page.setInputFiles('[data-act="font-input"]', { name: 'Broken.otf', mimeType: 'font/otf', buffer: Buffer.alloc(300, 0x78) });
  const recorded = await page.waitForFunction((n) => window.stemma.diagnostics.view().length > n, before, { timeout: 15000 }).then(() => true, () => false);
  if (!recorded) { fail('a font that failed to open left no entry in the Problems list'); return; }
  const entry = await page.evaluate(() => window.stemma.diagnostics.view().at(-1));
  check(/^Broken\.otf could not be opened: ./.test(entry.message) && entry.level === 'error', `the entry names the file and the reason (${entry.message})`);
  check(entry.source === 'worker' || entry.source === 'page', `and the side that refused (${entry.source})`);
  check(await unseen() === 'Problems, 1 new', `the bell counts it (${await unseen()})`);
  const notice = page.locator('#problem-notice');
  await notice.waitFor({ state: 'visible', timeout: 2000 });
  check(/Broken\.otf/.test(await notice.innerText()), 'the notice names the file');
  check(await notice.getAttribute('role') === 'status', 'the notice is a polite status');
  // The status line is rewritten by the next message; the entry stays.
  await page.evaluate(() => window.stemma.files && document.querySelector('#status')?.replaceChildren('later'));
  await page.click('#tab-problems');
  const row = page.locator('#problems-list .problem .message', { hasText: 'Broken.otf could not be opened' });
  check(await row.count() === 1, 'the Problems tab holds one row for it');
  await row.click();
  check(/open; refused by/.test(await page.locator('#problems-list .trace').first().innerText()), 'its trace says what was opened and who refused');
  check(await page.evaluate(() => window.stemma.session.font.familyName ?? window.stemma.session.font.project?.manifest?.id) === family, 'the font in view is unchanged');
  await page.click('#tab-chat');
}

// A save that fails stays in the Problems list too (#491), naming the font that was not saved, and the font stays
// unsaved.
async function failedSave(page) {
  const count = () => page.evaluate(() => window.stemma.diagnostics.view().length);
  const before = await count();
  const family = await page.evaluate(() => window.stemma.session.font.familyName);
  const state = () => page.evaluate(() => { const n = document.querySelector('[data-act="save-state"]'); return `${n.dataset.state} | ${n.textContent}`; });
  const stateBefore = await state();
  check(await page.evaluate(() => window.stemma.files.files.dirty()), 'the font has unsaved changes before the save');
  await page.evaluate(() => { const store = window.stemma.files.store; window.realSave = store.save; store.save = () => Promise.reject(new Error('The browser storage is full')); });
  await page.click('[data-menu="app"] summary');
  await page.click('[data-act="save"]');
  const recorded = await page.waitForFunction((n) => window.stemma.diagnostics.view().length > n, before, { timeout: 15000 }).then(() => true, () => false);
  await page.evaluate(() => { window.stemma.files.store.save = window.realSave; });
  if (!recorded) { fail('a save that failed left no entry in the Problems list'); return; }
  const entry = await page.evaluate(() => window.stemma.diagnostics.view().at(-1));
  check(entry.message === `${family} was not saved: The browser storage is full` && entry.level === 'error', `the entry names the font and the reason (${entry.message})`);
  check(/^save; refused by/.test(entry.detail ?? ''), `its trace says it was a save (${entry.detail})`);
  check(await page.evaluate(() => window.stemma.files.files.dirty()), 'the font still has unsaved changes');
  check(await state() === stateBefore, `the save state is unchanged (${stateBefore} -> ${await state()})`);
  // A link whose sync fails: the browser copy is written, no folder stays linked, and the save state says so.
  const n = await count();
  await page.evaluate(() => {
    window.realPicker = window.showDirectoryPicker;
    window.showDirectoryPicker = () => Promise.resolve({ name: 'Fonts', kind: 'directory' });
    const store = window.stemma.files.store; window.realSync = store.syncLinked;
    store.syncLinked = () => Promise.reject(new Error('The folder was moved'));
  });
  await page.click('[data-menu="app"] summary');
  const linkable = await page.locator('[data-act="link"]').count();
  if (linkable) {
    await page.click('[data-act="link"]');
    const got = await page.waitForFunction((k) => window.stemma.diagnostics.view().length > k, n, { timeout: 15000 }).then(() => true, () => false);
    if (!got) fail('a link whose sync failed left no entry in the Problems list');
    else {
      const e = await page.evaluate(() => window.stemma.diagnostics.view().at(-1));
      check(e.message === 'Fonts was not linked for saving (the font was saved in this browser): The folder was moved', `the entry says the browser copy was saved (${e.message})`);
      check(await page.evaluate(() => window.stemma.files.linked) === null, 'no folder stays linked');
      check(await state() === 'saved | Saved', `the save state shows the browser copy, not the folder (${await state()})`);
    }
  } else fail('Link a folder for saving is not in the menu');
  await page.evaluate(() => { window.showDirectoryPicker = window.realPicker; window.stemma.files.store.syncLinked = window.realSync; });
}

// An export that fails stays in the Problems list (#1090), from the File menu and from the agent's proposal alike.
async function failedExport(page) {
  const latest = () => page.evaluate(() => window.stemma.diagnostics.view().at(-1));
  const count = () => page.evaluate(() => window.stemma.diagnostics.view().length);
  await page.evaluate(() => { const store = window.stemma.files.store; window.realExport = store.exportFile; store.exportFile = () => Promise.reject(new Error(`o places itself ${window.exportsTried = (window.exportsTried ?? 0) + 1}`)); });
  const grown = async (/** @type {number} */ n) => page.waitForFunction((k) => window.stemma.diagnostics.view().length > k, n, { timeout: 15000 }).then(() => true, () => false);
  let n = await count();
  await page.click('[data-menu="app"] summary');
  await page.click('[data-format="variable"]');
  check(await grown(n) && (await latest()).message === 'Variable font (.ttf) was not exported: o places itself 1', `a failed export from the File menu is in Problems (${(await latest()).message})`);
  n = await count();
  const held = await page.evaluate(() => window.stemma.session.tools.project({ action: 'export', format: 'variable', why: 'to try it' }));
  await page.click('#tab-decisions');
  await page.click(`[data-accept-export="${held.proposal}"]`);
  check(await grown(n) && (await latest()).message === 'Variable font (.ttf) was not exported: o places itself 2', `and so is one whose proposal was accepted (${(await latest()).message})`);
  await page.evaluate(() => { window.stemma.files.store.exportFile = window.realExport; });
  await page.click('#tab-chat');
}

// The browser's own question before the page goes with unsaved work (src/ui/askBeforeLeaving.js, #956). A page that
// stayed keeps the mark put on its window; one that was loaded again has lost it.
async function leaving(page) {
  await page.click('#tab-chat'); // browsers ask only a person who has used the page
  const widen = () => page.evaluate(() => {
    const s = window.stemma.session;
    window.here = true;
    s.tools.edit([{ op: 'setWidth', args: { width: s.layer.width + 7 } }], { why: 'wider' });
    return s.layer.width;
  });
  const now = () => page.evaluate(() => ({ here: window.here === true, width: window.stemma.session.layer.width }));
  let asked = 0;
  const stay = (d) => { if (d.type() === 'beforeunload') asked++; d.dismiss(); };
  page.on('dialog', stay);
  const width = await widen();
  // Chromium says nothing when the person stays, so the reload runs out of time.
  await page.reload({ timeout: 2000 }).catch(() => {});
  await page.waitForFunction(() => window.stemma?.files);
  const stayed = await now();
  check(asked === 1 && stayed.here && stayed.width === width, `with an unsaved edit a reload asks, and staying keeps the edit (asked ${asked}, ${JSON.stringify(stayed)}, width ${width})`);
  asked = 0;
  await widen();
  await page.evaluate(() => window.stemma.run('save'));
  const mark = await page.textContent('[data-act="save-state"]');
  check(mark === 'Saved', `a save typed as a command shows in the save state (${mark})`);
  await page.reload({ timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => window.stemma?.files);
  check(asked === 0 && !(await now()).here, `after a save a reload does not ask (asked ${asked})`);
  page.off('dialog', stay);
}

(async () => {
  const browser = await chromium.launch();
  for (const scheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(url);
    await page.waitForSelector('#tool-palette button');
    if (scheme === 'light') { await keyboard(page); await splitPan(page); await failedOpen(page); await failedSave(page); await failedExport(page); }
    await states(page, scheme);
    if (scheme === 'light') await leaving(page);
    check(errors.length === 0, `${scheme}: no page errors ${errors.join(' | ')}`);
    await page.close();
  }
  const forced = await browser.newPage({ viewport: { width: 1440, height: 900 }, forcedColors: 'active' });
  await forced.goto(url);
  await forced.waitForSelector('#tool-palette button');
  const pressed = await forced.evaluate(() => {
    const probe = document.createElement('span'); probe.style.color = 'Highlight'; document.body.append(probe);
    const highlight = getComputedStyle(probe).color; probe.remove();
    return [getComputedStyle(document.querySelector('#tool-palette [aria-pressed="true"]')).backgroundColor, highlight];
  });
  check(pressed[0] === pressed[1], `forced colours: the pressed segment is Highlight (${pressed[0]})`);
  const tab = await forced.evaluate(() => getComputedStyle(document.querySelector('#tab-chat')).borderBottomColor !== getComputedStyle(document.querySelector('#tab-changes')).borderBottomColor);
  check(tab, 'forced colours: the selected tab is told from the others');
  const forcedTab = await forced.evaluate(() => {
    const probe = document.createElement('span'); probe.style.color = 'Highlight'; document.body.append(probe);
    const highlight = getComputedStyle(probe).color; probe.remove();
    const b = document.createElement('button'); b.className = 'primary'; b.disabled = true; b.textContent = 'x'; document.body.append(b);
    const disabled = getComputedStyle(b).backgroundColor; b.remove();
    return { tab: getComputedStyle(document.querySelector('#tab-chat')).color, highlight, disabled };
  });
  check(forcedTab.tab === forcedTab.highlight, `forced colours: the chosen tab is Highlight (${forcedTab.tab})`);
  check(forcedTab.disabled !== forcedTab.highlight, 'forced colours: a disabled primary is not Highlight');
  await browser.close();
})();
