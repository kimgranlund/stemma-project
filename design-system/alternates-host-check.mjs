// The editor owns both the pre-kerning trace and the positioned glyphs in Proof.
// Compare the guide with both after each draft, commit, preview change and Undo.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function prepareEditor(editor) {
  await editor.waitForFunction(() => window.stemma?.session);
  const initial = await editor.evaluate(async () => {
    const { seedAlternates } = await import('./design-system/alternate-sample.js');
    const s = stemma.session;
    s.canvas.setMaster('m-bold');
    seedAlternates(s);
    return s.state.undoStack.length;
  });
  await editor.locator('button[data-scene=proof]').click();
  await editor.locator('#scene-view [data-proof-text]').fill('voov');
  await editor.locator('.proof-gap[data-master=m-bold][data-gap="0"][tabindex]').press('Enter');
  await openPane(editor, 'alternates');
  return initial;
}

async function read(host, initial = null) {
  return host.evaluate(async (root, start) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const editor = start !== null;
    const get = selector => root.querySelector(selector);
    function line(id) {
      const proof = editor ? root : get('[data-alt-master=' + id + ']');
      const paths = [...proof.querySelectorAll(editor ? '.proof-glyph[data-master=' + id + ']' : '[data-alt-glyph]')];
      // Undo the editor's scale on the largest of its three proof sizes. Leave both DOMs intact.
      const glyphs = (editor ? paths.slice(0, 4) : paths).map(path => {
        const t = path.transform.baseVal;
        const m = t.getItem(0).matrix.multiply(t.getItem(1).matrix);
        return {
          name: editor ? path.dataset.glyph : path.dataset.altGlyph,
          changed: path.classList.contains(editor ? 'proof-alt' : 'at-changed'),
          x: editor ? Math.round(m.e / m.a) : m.e,
          d: path.getAttribute('d'),
        };
      });
      const last = glyphs.at(-1);
      const width = editor ? last.x + stemma.session.font.glyphs[last.name].layers[id].width
        : Number(proof.querySelector('[data-alt-width]').textContent);
      return { glyphs, width };
    }
    const trace = [...root.querySelectorAll('.alternates-trace li')].map(row => ({
      output: row.querySelector('.row-name').textContent, title: row.title, rule: row.dataset.rule,
    }));
    return {
      bold: line('m-bold'), light: line('m-light'), trace,
      edits: editor ? stemma.session.state.undoStack.length - start : Number(get('[data-alt-edits]').textContent),
      calt: get('[data-alt-calt]').checked,
      preview: editor ? String(stemma.session.state.proofFeatures.calt !== false) : get('[data-alt-preview]').getAttribute('aria-pressed'),
      kern: get(editor ? '[data-proof-kerning]' : '[data-alt-kern]').getAttribute('aria-pressed'),
      fields: ['defaults', 'alternates', 'mode'].map(name => get('[data-alt-' + name + ']').value),
    };
  }, initial);
}

export async function checkAlternatesHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1480, height: 1200 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(6500);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/?alternates=start.2#alternates'), editor.goto(base)]);
    const initial = await prepareEditor(editor);
    const sample = guide.locator('#alternates'), product = editor.locator('body');
    const both = act => Promise.all([sample, product].map(act));
    const commit = () => both(host => host.locator('[data-alt-set]').press('Enter'));
    const toggle = () => Promise.all([sample.locator('[data-alt-kern]').click(), editor.locator('[data-proof-kerning]').click()]);
    const undo = () => Promise.all([sample.locator('[data-alt-undo]').click(), editor.locator('#undo').click()]);
    const plain = 'v o o v', any = 'v o.ss01 o v.ss01', repeat = 'v o o.ss01 v';
    async function compare(output, edits, { calt = true, kern = true } = {}) {
      const [actual, expected] = await Promise.all([read(sample), read(product, initial)]);
      const adjusted = kern && output !== any;
      assert.deepEqual([expected.bold.width, expected.light.width, expected.edits, expected.calt, expected.kern],
        [adjusted ? 2200 : 2280, adjusted ? 2080 : 2120, edits, calt, String(kern)]);
      assert.equal(expected.trace.map(row => row.output).join(' '), output);
      for (const line of [expected.bold, expected.light]) assert.equal(line.glyphs.map(g => g.name).join(' '), output);
      assert.deepEqual(actual, expected);
    }
    await compare(plain, 0);
    await both(async host => {
      await host.locator('[data-alt-defaults]').fill('v o');
      await host.locator('[data-alt-by-suffix]').click();
    });
    await compare(plain, 0);
    await commit();
    await compare(any, 1);
    await Promise.all([sample.locator('[data-alt-preview]').press('Enter'), editor.locator('[data-proof-calt]').uncheck()]);
    await compare(plain, 1, { calt: false });
    await both(host => host.locator('[data-alt-calt]').check());
    await compare(any, 1);
    await both(host => host.locator('[data-alt-mode]').selectOption('repeat'));
    await compare(any, 1);
    await commit();
    await compare(repeat, 2);
    await toggle();
    await compare(repeat, 2, { kern: false });
    await toggle();
    await compare(repeat, 2);
    await undo();
    await compare(any, 1);
    await undo();
    await compare(plain, 0);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
