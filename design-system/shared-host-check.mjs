// Decompose one occurrence, then change the source. Compare the drawings in the
// guide to the editor's placed paths, including the outlines left by Decompose.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function prepareEditor(editor) {
  await editor.waitForFunction(() => window.stemma?.session);
  const initial = await editor.evaluate(async () => {
    const { seedShared } = await import('./design-system/accent-sample.js');
    const s = stemma.session;
    s.canvas.setMaster('m-bold');
    seedShared(s);
    s.canvas.setGlyph('acutecomb');
    s.canvas.setMaster('m-bold');
    s.canvas.setAllMasters(false);
    return s.state.undoStack.length;
  });
  const pane = editor.locator(await openPane(editor, 'components'));
  return { pane, initial };
}

async function read(host, weight, initial = null) {
  return host.evaluate(async (root, [weight, start]) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const editor = start !== null;
    const get = selector => root.querySelector(selector);
    const info = editor ? document.querySelector('#info [data-info-selection]') : root;
    const panel = {
      edits: editor ? stemma.session.state.undoStack.length - start : Number(get('[data-sh-edits]').textContent),
      all: editor ? document.querySelector('#all-masters').checked : get('[data-sh-all]').checked,
      x: info.querySelector('[data-axis=x]')?.value ?? null,
      y: info.querySelector('[data-axis=y]')?.value ?? null,
      hosts: [...root.querySelectorAll('[data-host]')].map(button => button.dataset.host),
      placements: [...root.querySelectorAll('[data-placement-row] [data-source]')].map(button => button.dataset.source),
      back: get('[data-components-back]:not([hidden])')?.getAttribute('aria-label') ?? null,
      status: get('[data-components-status]').textContent,
    };
    if (!editor) {
      function card(name) {
        const glyph = get('[data-sh-glyph=' + name + ']');
        return {
          linked: glyph.dataset.linked,
          peak: Number(glyph.querySelector('[data-sh-peak]').textContent),
          base: glyph.querySelector('path[data-sh-base]').getAttribute('d'),
          mark: glyph.querySelector('path[data-sh-mark]').getAttribute('d'),
        };
      }
      const source = get('[data-sh-glyph=acutecomb] path[data-sh-source]').getAttribute('d');
      const tip = Number(get('[data-sh-glyph=acutecomb] [data-sh-peak]').textContent);
      return { ...panel, source, tip, oacute: card('oacute'), nacute: card('nacute') };
    }
    const { componentPaths } = await import('./src/core/model.js');
    const { pathToD } = await import('./src/core/svgpath.js');
    const font = stemma.session.font;
    const layer = name => font.glyphs[name].layers['m-' + weight];
    const outline = paths => paths.map(pathToD).join('');
    function placed(name) {
      const glyph = layer(name);
      const paths = componentPaths(glyph, font);
      const ink = component => paths.filter(p => p.id.startsWith(component.id + ':'));
      const mark = glyph.components.find(c => c.base === 'acutecomb');
      const accent = mark ? ink(mark) : glyph.paths;
      return {
        linked: String(!!mark),
        peak: Math.max(...accent.flatMap(path => path.points.map(point => point.y))),
        base: outline(ink(glyph.components.find(c => c.base !== 'acutecomb'))),
        mark: outline(accent),
      };
    }
    const paths = layer('acutecomb').paths;
    const tip = paths.flatMap(p => p.points).find(p => p.id === 'n4').y;
    return { ...panel, source: outline(paths), tip, oacute: placed('oacute'), nacute: placed('nacute') };
  }, [weight, initial]);
}

async function compareShared(guide, editor) {
  const { pane, initial } = await prepareEditor(editor);
  const root = guide.locator('#shared');
  const both = selector => Promise.all([root, pane].map(host => host.locator(selector).click()));
  const fields = [root.locator('[data-axis=y]'), editor.locator('#info [data-info-selection] [data-axis=y]')];
  const draft = () => Promise.all(fields.map(y => y.fill('300')));
  const enter = () => Promise.all(fields.map(y => y.press('Enter')));
  const undo = () => Promise.all([root.locator('[data-sh-undo]').click(), editor.locator('#undo').click()]);
  const pick = () => Promise.all([
    root.locator('[data-sh-pick]').click().then(() => root.locator('[data-axis=y]:focus').waitFor()), editor.evaluate(() => stemma.session.canvas.setSelection(['n4'])),
  ]);
  const first = {};
  async function compare(stage, edits, { detached = false, all = false, raised = false, y = null } = {}) {
    // Changing the preview would blur the unfinished coordinate.
    for (const weight of stage === 'draft' ? ['bold'] : ['light', 'bold']) {
      if (stage !== 'draft') await root.locator('[data-sh-weight=' + weight + ']').press('Enter');
      const [actual, expected] = await Promise.all([read(root, weight), read(pane, weight, initial)]);
      const at = stage + ' ' + weight;
      const visiting = stage === 'visit' || stage === 'detached';
      assert.deepEqual([expected.edits, expected.all, expected.y], [edits, all, y], at);
      assert.equal(expected.x, y === null ? null : '142', at);
      assert.equal(expected.back, visiting ? 'Back to acutecomb' : null, at);
      assert.deepEqual(expected.hosts, visiting ? [] : detached ? ['nacute'] : ['nacute', 'oacute'], at);
      assert.deepEqual(expected.placements, visiting ? detached ? ['o'] : ['o', 'acutecomb'] : [], at);
      const moved = raised && (all || weight === 'bold');
      if (stage === 'initial') first[weight] = expected;
      assert.equal(expected.source !== first[weight].source, moved, at);
      assert.equal(expected.tip, (weight === 'bold' ? 185 : 170) + (moved ? 115 : 0), at);
      for (const name of ['oacute', 'nacute']) {
        const glyph = expected[name], original = first[weight][name];
        const linked = name === 'nacute' || !detached;
        assert.equal(glyph.linked, String(linked), at);
        assert.equal(glyph.peak, (weight === 'bold' ? 735 : 710) + (linked && moved ? 115 : 0), at);
        assert.ok(glyph.base && glyph.mark, at);
        assert.equal(glyph.base, original.base, at);
        if (!linked || !moved) assert.equal(glyph.mark, original.mark, at);
      }
      assert.deepEqual(actual, expected, at);
    }
  }

  await compare('initial', 0);
  await both('[data-host=oacute]');
  await compare('visit', 0);
  await both('[data-placement-row]:has([data-source=acutecomb]) [data-decompose]');
  await compare('detached', 1, { detached: true });
  await both('[data-components-back]');
  await compare('return', 1, { detached: true });
  await pick();
  await compare('select', 1, { detached: true, y: '185' });
  await draft();
  await compare('draft', 1, { detached: true, y: '300' });
  await enter();
  await compare('raised', 2, { detached: true, raised: true, y: '300' });
  await undo();
  await compare('undo', 1, { detached: true, y: '185' });
  await Promise.all([root.locator('[data-sh-all]').check(), editor.locator('#all-masters').check()]);
  await pick();
  await draft();
  await enter();
  await compare('both', 2, { detached: true, all: true, raised: true, y: '300' });
  await undo();
  await compare('restored', 1, { detached: true, all: true, y: '185' });
  await undo();
  await compare('linked', 0, { all: true, y: '185' });
  await pick();
  await draft();
  await enter();
  await compare('shared', 1, { all: true, raised: true, y: '300' });
  await undo();
  await compare('final', 0, { all: true, y: '185' });
}

export async function checkSharedHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 1200 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(6500);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/?shared=start.bold#shared'), editor.goto(base)]);
    await compareShared(guide, editor);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
