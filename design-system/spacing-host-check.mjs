// Run the same keystrokes in the editor and the two independent Spacing panes.
// Read both master layers from the editor even though its input stays on Bold.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function stored(editor) {
  return editor.evaluate(async () => {
    const { spacingModel } = await import('./src/ui/panels/spacingModel.js');
    const { layerToD } = await import('./src/core/svgpath.js');
    const s = stemma.session;
    function layer(id) {
      const { lsb, width, rsb } = spacingModel(s.font, s.occurrence(), id).metrics;
      const glyph = s.font.glyphs.n.layers[id];
      const point = glyph.paths.flatMap(path => path.points).find(p => p.id === 'n16');
      return { values: [lsb, width, rsb], x: point.x, path: layerToD(glyph) };
    }
    return { light: layer('m-light'), bold: layer('m-bold'), edits: s.state.undoStack.length };
  });
}

export async function checkSpacingHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(5000);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/?spacing=all.light.start#spacing'), editor.goto(base)]);
    await editor.waitForFunction(() => window.stemma?.session);
    await editor.evaluate(() => {
      stemma.session.canvas.setGlyph('n');
      stemma.session.canvas.setMaster('m-bold');
    });
    const product = editor.locator(await openPane(editor, 'spacing'));
    const root = guide.locator('#spacing');
    const initial = await stored(editor);
    assert.deepEqual(initial.bold.values, [50, 600, 90]);
    assert.deepEqual(initial.light.values, [80, 560, 80]);
    assert.equal(initial.edits, 0);
    assert.ok(await root.locator('[data-all]').isChecked());

    async function compare(sample, expected, draft) {
      const actual = await sample.evaluate(async host => {
        await new Promise(requestAnimationFrame);
        const values = weight => ['lsb', 'width', 'rsb', 'x'].map(key =>
          Number(host.querySelector('[data-weight=' + weight + '] [data-' + key + ']').textContent));
        return { bold: values('bold'), light: values('light'), edits: Number(host.querySelector('[data-edits]').textContent) };
      });
      const row = layer => [...layer.values, layer.x];
      assert.deepEqual(actual, { bold: row(expected.bold), light: row(expected.light), edits: expected.edits });
      for (const host of [product, sample]) {
        const fields = await host.locator('[data-spacing] input').evaluateAll(nodes => nodes.map(n => n.value));
        const [left, width, right] = expected.bold.values;
        assert.deepEqual(fields, [draft ?? String(left), String(width), String(right)]);
      }
      // Leave drafts focused. Choosing a different preview would discard them on blur.
      if (draft !== undefined) return;
      for (const weight of ['bold', 'light']) {
        await root.locator('[data-preview=' + weight + ']').press('Enter');
        assert.equal(await sample.locator('path[data-ink]').getAttribute('d'), expected[weight].path, weight + ' outline');
        assert.equal(await sample.locator('.sp-line span').textContent(), (expected[weight].values[1] * 3) + ' u');
      }
    }

    for (const all of [true, false]) {
      await Promise.all([root.locator('[data-all]').setChecked(all), editor.locator('#all-masters').setChecked(all)]);
      for (const [name, side, key, bold, light] of [
        ['nudge', 'left', 'Shift+ArrowUp', [60, 610, 90], [90, 570, 80]],
        ['type', 'left', 'Enter', [60, 610, 90], [60, 540, 80]],
        ['nudge', 'width', 'ArrowUp', [50, 601, 91], [80, 561, 81]],
        ['type', 'right', 'ArrowDown', [50, 599, 89], [80, 559, 79]],
      ]) {
        const sample = root.locator('[data-run=' + name + ']');
        const fields = [sample, product].map(host => host.locator('[data-spacing=' + side + '] input'));
        const both = act => Promise.all(fields.map(act));
        if (key === 'Enter') {
          await both(field => field.fill('60'));
          assert.deepEqual(await stored(editor), initial);
          await compare(sample, initial, '60');
          await both(field => field.press('Escape'));
          await both(async field => assert.ok(await field.evaluate(el => el === document.activeElement)));
          await compare(sample, initial);
          await both(field => field.fill('60'));
        }
        await both(field => field.press(key));
        const after = await stored(editor);
        assert.equal(after.edits, 1);
        assert.deepEqual(after.bold.values, bold);
        assert.deepEqual(after.light.values, all ? light : initial.light.values);
        await compare(sample, after);
        await Promise.all([sample.locator('[data-undo]').press('Enter'), editor.locator('#undo').click()]);
        assert.deepEqual(await stored(editor), initial);
        await compare(sample, initial);
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
