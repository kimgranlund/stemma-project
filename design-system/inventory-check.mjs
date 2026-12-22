// Compare identities with their owners, including collisions between scene and pane names.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { COLORS } from '../src/ui/uiColors.js';
import { LENGTHS } from '../src/ui/uiGeometry.js';
import { TOKENS } from '../src/ui/uiMaterial.js';
import { PANELS } from '../src/ui/panels/index.js';
import { uiManifest } from '../src/ui/uiManifest.js';

const icons = readdirSync(new URL('../src/vendor/phosphor/', import.meta.url))
  .filter(name => name.endsWith('.svg')).map(name => name.slice(0, -4));
const foundations = [...COLORS, ...LENGTHS, ...TOKENS].map(([id]) => id).concat(icons);
const { scenes, panes } = uiManifest(PANELS);
const surfaces = [...scenes.map(s => 'scene/' + s.id), ...panes.map(p => 'pane/' + p.id)];
const gaps = ['--accent-subtle', '--collection-inset', '--title-bar', '--tooltip-w'];

function compare(actual, expected) {
  assert.equal(new Set(actual).size, actual.length, 'Duplicate ID');
  assert.deepEqual([...actual].sort(), [...expected].sort(), 'Missing or unknown ID');
}

function checkReferences(rows) {
  compare(rows.map(r => r.id), foundations);
  for (const { id, owner, uses, gap, value } of rows) {
    assert.ok(owner && value, id);
    assert.equal(gap, gaps.includes(id) || id === '--measure', 'Review gap for ' + id);
    if (!gaps.includes(id)) assert.ok(uses.length, 'Missing reference for ' + id);
    if (icons.includes(id)) assert.equal(owner, '../src/vendor/phosphor/' + id + '.svg');
  }
}

export async function checkInventory(browser, base) {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  try {
    await page.goto(base + '/design-system/#inventory');
    const root = page.locator('#inventory-guide');
    await root.locator('[data-foundation]').first().waitFor();
    await page.waitForFunction(() => {
      const top = document.querySelector('#inventory').getBoundingClientRect().top;
      return top >= -1 && top < 64;
    });
    const ids = await root.locator('[data-surface]').evaluateAll(nodes => nodes.map(n => n.dataset.surface));
    compare(ids, surfaces);
    assert.throws(() => compare([ids[1], ...ids.slice(1)], surfaces), /Duplicate ID/);
    assert.throws(() => compare(['scene/other', ...ids.slice(1)], surfaces), /Missing or unknown ID/);
    assert.deepEqual(await root.locator('[data-surface] a').evaluateAll(nodes =>
      nodes.map(a => [a.parentElement.dataset.surface, a.getAttribute('href')])),
    [['scene/letter', '#proposal'], ['pane/glyphs', '?control=ring.ended#controls'], ['pane/selection', '#coordinates']]);
    const rows = await root.locator('[data-foundation]').evaluateAll(nodes => nodes.map(n => ({
      id: n.dataset.foundation, owner: n.querySelector('code a')?.getAttribute('href'),
      uses: Array.from(n.lastChild.querySelectorAll('a[href]'), a => a.href),
      gap: n.hasAttribute('data-gap'), value: Boolean(n.querySelector('[data-token]')?.textContent || n.querySelector('i.icon')),
    })));
    checkReferences(rows);
    assert.throws(() => checkReferences(rows.map(r => r.id === '--solid-face' ? { ...r, uses: [] } : r)), /Missing reference/);
    const search = root.locator('input');
    const visible = root.locator('[data-foundation]:visible');
    await root.locator('select').selectOption('Icon');
    assert.equal(await visible.count(), icons.length);
    for (const [term, id] of [['undo back', 'arrow-u-up-left'], ['find filter', 'magnifying-glass'], ['zones', 'align-top']]) {
      await search.fill(term);
      assert.equal(await visible.getAttribute('data-foundation'), id);
    }
    await search.fill('no-such-use');
    assert.equal(await visible.count(), 0);
    await search.press('Escape');
    await root.locator('select').selectOption('Review gaps');
    compare(await visible.evaluateAll(nodes => nodes.map(n => n.dataset.foundation)), [...gaps, '--measure']);
    await root.locator('select').selectOption('All');
    await search.fill('--solid-face');
    assert.equal(await visible.count(), 1);
    for (const scheme of ['light', 'dark']) {
      await page.selectOption('#theme', scheme);
      assert.equal(await visible.locator('[data-token]').textContent(), await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--solid-face').trim()));
    }
    await search.fill('');
    await page.setViewportSize({ width: 360, height: 740 });
    assert.ok(await root.evaluate(n => [n, n.querySelector('ul')].every(el => el.scrollWidth <= el.clientWidth)));
  } finally {
    await page.close();
  }
}
