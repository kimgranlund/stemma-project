// Compare two independent fonts. Drive the editor through Proof and the Kerning pane,
// then read the paths actually drawn in each host, including both copies of the pair.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function prepareEditor(editor) {
  await editor.waitForFunction(() => window.stemma?.session);
  const initial = await editor.evaluate(() => {
    const s = stemma.session;
    s.canvas.setMaster('m-bold');
    const set = (op, args) => s.tools.edit({ op, args }, { why: 'Prepare the kerning sample', propose: false });
    set('setKerningGroup', { side: 'right', group: 'V', glyphs: ['v'] });
    set('setKerningGroup', { side: 'left', group: 'round', glyphs: ['o'] });
    for (const [master, value] of [['Light', -40], ['Bold', -80]]) {
      set('setKerningPair', { first: '@V', second: '@round', value, masters: [master] });
    }
    set('setKerningPair', { first: 'v', second: 'o', value: -30, masters: ['Bold'] });
    return s.state.undoStack.length;
  });
  await editor.locator('button[data-scene=proof]').click();
  await editor.locator('#scene-view [data-proof-text]').fill('vovo');
  await editor.locator('.proof-gap[data-master=m-bold][data-gap="0"][tabindex]').press('Enter');
  await openPane(editor, 'kerning');
  return initial;
}

async function read(host, initial = null) {
  return host.evaluate(async (root, start) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const editor = start !== null;
    const get = selector => root.querySelector(selector);
    function line(id) {
      const winner = get('[data-kerning-master=' + id + '] [aria-current=true]');
      const proof = editor ? root : get('[data-kr-master=' + id + ']');
      const paths = [...proof.querySelectorAll(editor ? '.proof-glyph[data-master=' + id + ']' : '[data-kr-glyph]')];
      // The editor repeats each master at three sizes. Recover font units from the largest line.
      const glyphs = (editor ? paths.slice(0, 4) : paths).map(path => {
        const transforms = path.transform.baseVal;
        const m = transforms.getItem(0).matrix.multiply(transforms.getItem(1).matrix);
        return { x: editor ? Math.round(m.e / m.a) : m.e, d: path.getAttribute('d') };
      });
      const width = editor ? glyphs[3].x + stemma.session.font.glyphs.o.layers[id].width
        : Number(proof.querySelector('[data-kr-width]').textContent);
      return { glyphs, width, pair: winner.querySelector('code').textContent, value: winner.querySelector('span.row-value').textContent };
    }
    return {
      bold: line('m-bold'), light: line('m-light'),
      edits: editor ? stemma.session.state.undoStack.length - start : Number(get('[data-kr-edits]').textContent),
      toggle: get(editor ? '[data-proof-kerning]' : '[data-kr-toggle]').getAttribute('aria-pressed'),
      exact: get('tr[data-kern-pair="v o"] input')?.value ?? null,
    };
  }, initial);
}

export async function checkKerningHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(6500);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/#kerning'), editor.goto(base)]);
    const initial = await prepareEditor(editor);
    const sample = guide.locator('#kerning'), product = editor.locator('body');
    const both = act => Promise.all([sample, product].map(host => act(host.locator('tr[data-kern-pair="v o"]'))));
    async function compare(boldWidth, exact, edits, shown = true) {
      const [actual, expected] = await Promise.all([read(sample), read(product, initial)]);
      assert.deepEqual([expected.bold.width, expected.light.width, expected.exact, expected.edits, expected.toggle],
        [boldWidth, shown ? 2040 : 2120, exact, edits, String(shown)]);
      assert.deepEqual([expected.bold.pair, expected.bold.value], exact === null ? ['@V @round', '−80'] : ['v o', exact.replace('-', '−')]);
      assert.deepEqual([expected.light.pair, expected.light.value], ['@V @round', '−40']);
      assert.deepEqual(actual, expected);
    }
    const toggle = () => Promise.all([sample.locator('[data-kr-toggle]').click(), editor.locator('[data-proof-kerning]').click()]);
    const undo = () => Promise.all([sample.locator('[data-kr-undo]').click(), editor.locator('#undo').click()]);
    await compare(2220, '-30', 0);
    await both(async row => {
      const field = row.locator('input');
      await field.fill('0');
      await field.press('Enter');
    });
    await compare(2280, '0', 1);
    await both(row => row.locator('[data-act=delete]').press('Enter'));
    await compare(2120, null, 2);
    await toggle();
    await compare(2280, null, 2, false);
    await toggle();
    await compare(2120, null, 2);
    await undo();
    await compare(2280, '0', 1);
    await undo();
    await compare(2220, '-30', 0);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
