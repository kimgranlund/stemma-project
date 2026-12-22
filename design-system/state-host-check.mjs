// Drive the live example and the running editor with the same keys.
// Frozen examples cannot tell us where focus landed after the DOM changed.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

function readControls(root, selector) {
  return root.locator(selector).evaluateAll(nodes => nodes.map(node => {
    const css = getComputedStyle(node);
    const { width, height } = node.getBoundingClientRect();
    const agent = node.dataset.agentMark;
    const ring = getComputedStyle(node, '::after');
    return {
      name: node.dataset.glyph ?? node.textContent,
      focus: node === document.activeElement, visible: node.matches(':focus-visible'), tab: node.tabIndex,
      selected: node.matches('[aria-selected=true], [aria-pressed=true]'),
      width, height, background: css.backgroundColor, border: css.border, shadow: css.boxShadow,
      outline: css.outline, offset: css.outlineOffset, radius: css.borderRadius, agent,
      mark: agent && [ring.border, ring.inset, getComputedStyle(node, '::before').opacity],
    };
  }));
}

async function compare(roots, selector, focus, selected) {
  const [sample, product] = await Promise.all(roots.map(root => readControls(root, selector)));
  assert.deepEqual(sample, product, selector + ' differs between guide and editor');
  assert.deepEqual(sample.filter(c => c.focus && c.visible && c.tab === 0).map(c => c.name), [focus]);
  assert.deepEqual(sample.filter(c => c.selected).map(c => c.name), [selected]);
  return sample;
}

async function matchTiles(editor, sample) {
  await openPane(editor, 'glyphs');
  await editor.evaluate(() => {
    const session = stemma.session;
    session.canvas.setGlyph('n');
    session.canvas.setMaster('m-bold');
    session.tools.edit([
      { op: 'moveNodes', glyph: 'n', args: { ids: ['n7', 'n16'], dx: 0, dy: 60, keepHandles: true } },
    ], { why: 'Raise the shoulder by 60 units.', caller: 'agent', turn: session.beginTurn() });
    session.endTurn();
  });
  // Match the usable row width. The pane also includes a divider and both insets.
  const grid = editor.locator('#glyph-list');
  await grid.locator('[data-glyph=n][data-agent-mark=ended]').waitFor();
  const width = await sample.locator('[role=row]').first().evaluate(row => row.offsetWidth);
  await editor.evaluate(target => {
    const inset = document.querySelector('#left-pane').offsetWidth - document.querySelector('#glyph-list').offsetWidth;
    stemma.layout.setWidth('left', target + inset);
  }, width);
  await editor.waitForFunction(target => document.querySelector('#glyph-list [role=row]')?.offsetWidth === target, width);
  return grid;
}

export async function checkStateHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const pages = [guide, editor];
  const errors = [];
  const press = key => Promise.all(pages.map(p => p.keyboard.press(key)));
  try {
    for (const p of pages) {
      p.setDefaultTimeout(5000);
      p.on('pageerror', error => errors.push(error.message));
    }
    await Promise.all([guide.goto(base + '/design-system/?states=glyphs.3#states'), editor.goto(base)]);
    await editor.waitForFunction(() => window.stemma?.session);
    const live = guide.locator('#state-live .kit-live');
    const grid = await matchTiles(editor, live);
    const tiles = [live, grid];
    const historySize = () => editor.evaluate(() => stemma.session.state.undoStack.length);
    const before = await historySize();
    const modes = [
      { colorScheme: 'light' }, { colorScheme: 'dark' },
      { colorScheme: 'light', contrast: 'more' }, { colorScheme: 'dark', contrast: 'more' },
    ];
    if (browser.browserType().name() === 'chromium') modes.push({ colorScheme: 'light', forcedColors: 'active' });
    for (const mode of modes) {
      await Promise.all(pages.map(p => p.emulateMedia({ contrast: 'no-preference', ...mode })));
      await Promise.all(tiles.map(host => host.locator('[data-glyph=n]').press('Shift+Tab')));
      for (const [key, focus, selected] of [
        ['Tab', 'n', 'n'], ['ArrowRight', 'o', 'n'], ['Space', 'o', 'o'], ['ArrowLeft', 'n', 'o'], ['Space', 'n', 'n'],
      ]) {
        await press(key);
        const cells = await compare(tiles, '[data-glyph]', focus, selected);
        assert.deepEqual(cells.filter(c => c.agent).map(c => c.name), ['n']);
        assert.equal(cells[0].agent, 'ended');
        assert.match(cells[0].mark[0], /dashed/);
        assert.equal(await editor.evaluate(() => stemma.session.state.glyph), selected);
      }
    }

    await Promise.all(pages.map(p => p.emulateMedia({ colorScheme: 'light', forcedColors: 'none', contrast: 'no-preference' })));
    // Alter only the inside ring, leaving all DOM state untouched.
    const drift = await guide.addStyleTag({ content: '#state-live [data-glyph]:focus-visible { outline-offset: 0 }' });
    await assert.rejects(compare(tiles, '[data-glyph]', 'n', 'n'), /differs between guide and editor/);
    await drift.evaluate(el => el.remove());

    await guide.locator('[data-route=segments]').press('Enter');
    const groups = [live.locator('ui-segmented'), editor.locator('#master-axis')];
    await Promise.all(groups.map(g => g.locator('[aria-pressed=true]').press('Shift+Tab')));
    for (const [key, focus, selected] of [
      ['Tab', 'Bold', 'Bold'], ['ArrowLeft', 'Light', 'Bold'], ['Space', 'Light', 'Light'],
    ]) {
      await press(key);
      await compare(groups, 'button', focus, selected);
    }

    await guide.locator('[data-route=commands]').press('Enter');
    const menus = [live.locator('details.menu'), editor.locator('.view-menu')];
    await Promise.all(menus.map(menu => menu.locator('summary').press('ArrowDown')));
    for (const menu of menus) assert.ok(await menu.locator('[role=menuitemcheckbox]').first().evaluate(el => el.matches(':focus-visible')));
    await press('Escape');
    for (const menu of menus) {
      assert.ok(await menu.evaluate(el => !el.open && el.querySelector('summary').matches(':focus-visible')));
    }
    // In the editor the palette button lives in the top bar, away from View.
    const triggers = [live.locator('.cmdk-open'), editor.locator('#cmdk-open')];
    await Promise.all(triggers.map(button => button.press('Enter')));
    const palettes = [live.locator('dialog'), editor.locator('#cmdk')];
    await editor.locator('#cmdk-input').fill('Proof');
    for (const dialog of palettes) {
      assert.ok(await dialog.locator('input').evaluate(el => el === document.activeElement));
      assert.match(await dialog.locator('[aria-selected=true]').innerText(), /Show Proof/);
    }
    await press('Escape');
    for (const button of triggers) await button.and(button.page().locator(':focus-visible')).waitFor();
    assert.equal(await historySize(), before, 'navigation changed editor history');
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all(pages.map(p => p.close()));
  }
}
