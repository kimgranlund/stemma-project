// Follow the same offset edits and source navigation through the editor and the guide.
// Compare placed outlines and anchor coordinates with the editor's composite in each master.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function prepareEditor(editor, binding) {
  await editor.waitForFunction(() => window.stemma?.session);
  const initial = await editor.evaluate(async mode => {
    const { seedAccent } = await import('./design-system/accent-sample.js');
    const s = stemma.session;
    s.canvas.setMaster('m-bold');
    seedAccent(s, mode);
    s.canvas.setGlyph('oacute');
    s.canvas.setMaster('m-bold');
    s.canvas.setAllMasters(false);
    return s.state.undoStack.length;
  }, binding);
  const pane = editor.locator(await openPane(editor, 'components'));
  return { pane, initial };
}

async function read(host, weight, initial = null) {
  return host.evaluate(async (root, [weight, start]) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const editor = start !== null;
    const get = selector => root.querySelector(selector);
    const panel = {
      edits: editor ? stemma.session.state.undoStack.length - start : Number(get('[data-ac-edits]').textContent),
      all: document.querySelector(editor ? '#all-masters' : '#accents [data-ac-all]').checked,
      fields: [...root.querySelectorAll('[data-offset]')].map(input => input.value),
      back: get('[data-components-back]:not([hidden])')?.getAttribute('aria-label') ?? null,
      status: get('[data-components-status]').textContent,
    };
    if (!editor) {
      function part(name, key) {
        const anchor = get('circle[data-ac-anchor=' + key + ']');
        return { x: anchor.cx.baseVal.value, y: anchor.cy.baseVal.value, d: get('path[data-ac-part=' + name + ']').getAttribute('d') };
      }
      const values = ['base', 'mark', 'gap'].map(key => get('[data-ac-' + key + ']').textContent);
      return { ...panel, base: part('o', 'top'), mark: part('acutecomb', '_top'), values };
    }
    const { componentPaths } = await import('./src/core/model.js');
    const { pathToD } = await import('./src/core/svgpath.js');
    const font = stemma.session.font, id = 'm-' + weight;
    const layer = font.glyphs.oacute.layers[id];
    const paths = componentPaths(layer, font);
    function placed(name, key) {
      const c = layer.components.find(item => item.base === name);
      const anchor = font.glyphs[name].layers[id].anchors.find(item => item.name === key);
      const d = paths.filter(p => p.id.startsWith(c.id + ':')).map(pathToD).join('');
      return { x: c.transform[4] + anchor.x, y: c.transform[5] + anchor.y, d };
    }
    const base = placed('o', 'top'), mark = placed('acutecomb', '_top');
    const values = [base.x, mark.x, Math.hypot(base.x - mark.x, base.y - mark.y)].map(String);
    return { ...panel, base, mark, values };
  }, [weight, initial]);
}

async function comparePlacement(guide, editor, binding) {
  const { pane, initial } = await prepareEditor(editor, binding);
  const live = binding === 'live';
  const root = guide.locator('#accents'), sample = root.locator('[data-ac-sample=' + binding + ']');
  const both = act => Promise.all([sample, pane].map(act));
  const field = (host, name) => host.locator('[data-placement-row]:has([data-source=' + name + ']) [data-offset=x]');
  const undo = () => Promise.all([sample.locator('[data-ac-undo]').click(), editor.locator('#undo').click()]);
  const scope = on => Promise.all([root.locator('[data-ac-all]').setChecked(on), editor.locator('#all-masters').setChecked(on)]);
  const preview = weight => root.locator('[data-ac-weight=' + weight + ']').press('Enter');

  async function compare(stage, edits, { moved = false, all = false, mark = false } = {}) {
    // Switching previews blurs an offset and discards its draft.
    for (const weight of stage === 'draft' ? ['bold'] : ['light', 'bold']) {
      if (stage !== 'draft') await preview(weight);
      const [actual, expected] = await Promise.all([read(sample, weight), read(pane, weight, initial)]);
      const origin = weight === 'bold' ? 300 : 280;
      const dx = moved && (all || weight === 'bold') ? 120 : 0;
      const markX = live ? origin + dx : mark && weight === 'bold' ? 420 : origin;
      const at = [binding, stage, weight].join(' ');
      assert.deepEqual([expected.base.x, expected.mark.x, expected.edits, expected.all], [origin + dx, markX, edits, all], at);
      assert.ok(expected.base.d && expected.mark.d, at);
      assert.equal(expected.back, stage === 'source' ? 'Back to oacute' : null, at);
      if (stage === 'draft') assert.equal(expected.fields[0], '120', at);
      if (mark && live) assert.match(expected.status, /follows the top anchor/);
      assert.deepEqual(actual, expected, at);
    }
  }
  const move = () => both(async host => {
    const input = field(host, 'o');
    await input.fill('120');
    await input.press('Enter');
  });
  await compare('initial', 0);
  await both(host => field(host, 'o').fill('120'));
  await compare('draft', 0);
  await both(host => field(host, 'o').press('Escape'));
  await compare('escape', 0);
  await move();
  await compare('moved', 1, { moved: true });
  await both(host => host.locator('[data-source=acutecomb]').click());
  await compare('source', 1, { moved: true });
  await both(host => host.locator('[data-components-back]').click());
  await compare('back', 1, { moved: true });
  await undo();
  await compare('undo', 0);
  await scope(true);
  await compare('scope', 0, { all: true });
  await move();
  await compare('both', 1, { all: true, moved: true });
  await undo();
  await compare('restored', 0, { all: true });
  await scope(false);
  await both(async host => {
    const input = field(host, 'acutecomb');
    await input.fill('420');
    await input.press('Enter');
  });
  await compare('mark', live ? 0 : 1, { mark: true });
}

export async function checkAccentsHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 1200 }, reducedMotion: 'reduce' });
  for (const binding of ['live', 'manual']) {
    const guide = await page(), editor = await page();
    const errors = [];
    try {
      for (const p of [guide, editor]) {
        p.setDefaultTimeout(6500);
        p.on('pageerror', e => errors.push(e.message));
      }
      await Promise.all([guide.goto(base + '/design-system/?accents=start.bold#accents'), editor.goto(base)]);
      await comparePlacement(guide, editor, binding);
      assert.deepEqual(errors, []);
    } finally {
      await Promise.all([guide.close(), editor.close()]);
    }
  }
}
