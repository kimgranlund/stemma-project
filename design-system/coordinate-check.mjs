// Compare the same point in the live editor and the two disposable guide sessions.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function measure(host) {
  await host.locator('[data-axis=x]').press('Tab');
  return host.locator('[data-axis=y]').evaluate(input => {
    // Selection paints focus on the label around the input. Info uses the input itself.
    const box = input.closest('.field-in') ?? input;
    const { width, height } = box.getBoundingClientRect();
    const css = getComputedStyle(box), field = getComputedStyle(input);
    return {
      width, height, padding: css.padding, border: css.border, radius: css.borderRadius,
      ink: field.color, face: css.backgroundColor, font: field.font, inputHeight: field.height,
      focus: input.matches(':focus-visible'), outline: css.outline, offset: css.outlineOffset,
    };
  });
}

async function checkWidths(guide, editor, sample, product) {
  for (const width of [160, 280, 360, 240]) {
    const media = width === 360 ? { colorScheme: 'dark', contrast: 'more' } : { colorScheme: 'light', contrast: 'no-preference' };
    await Promise.all([guide, editor].map(page => page.emulateMedia(media)));
    await guide.locator(`#coordinate-demo [data-width="${width}"]`).press('Enter');
    await editor.evaluate(px => stemma.layout.setWidth('left', px), width);
    for (const pane of [sample.locator('.coordinate-pane'), editor.locator('#left-pane')]) {
      assert.equal((await pane.boundingBox()).width, width);
    }
    const [copy, original] = await Promise.all([sample, product].map(measure));
    assert.deepEqual(copy, original, 'Y field differs from the editor at ' + width);
    assert.ok(copy.focus, 'Tab from X must visibly focus Y');
    // ResizeObserver publishes the measurement after layout.
    await sample.locator('[data-field-size]').getByText(`${copy.width} × ${copy.height} px`, { exact: true }).waitFor();
  }
}

async function readout(sample) {
  return sample.evaluate(async host => {
    // The guide reads the replacement field on the frame after Info commits.
    await new Promise(requestAnimationFrame);
    return ['draft', 'bold', 'light', 'steps'].map(key => host.querySelector('[data-' + key + ']').textContent.trim());
  });
}

async function checkEdits(editor, sample, product, blank) {
  const fields = [sample, product].map(host => host.locator('[data-axis=y]'));
  const outline = () => sample.locator('.coordinate-canvas .outline').first().getAttribute('d');
  const start = await outline();
  async function check(draft, bold, steps) {
    const stored = await editor.evaluate(() => {
      const { font, tools } = stemma.session;
      const y = master => font.glyphs.n.layers[master].paths
        .find(path => path.id === 'p1').points.find(p => p.id === 'n16').y;
      return [y('m-bold'), y('m-light'), tools.history().undo.length];
    });
    assert.deepEqual(stored, [bold, 505, steps]);
    assert.deepEqual(await readout(sample), [draft, ...stored.map(String)]);
    assert.equal((await outline()) === start, bold === 515);
  }
  for (const [text, key, result] of [
    ['525', 'Enter', 525], ['', 'Tab', blank], ['-', 'Tab', blank], ['526.5', 'Enter', 527], ['0', 'Tab', 0],
  ]) {
    await Promise.all(fields.map(async field => {
      if (text !== '-') return field.fill(text);
      await field.selectText();
      await field.press('-');
      assert.ok(await field.evaluate(el => el.validity.badInput));
    }));
    await check(text === '-' ? 'Incomplete' : text || 'Blank', 515, 0);
    await Promise.all(fields.map(field => field.press(key)));
    for (const field of fields) assert.equal(await field.inputValue(), String(result));
    const moved = result !== 515;
    await check(String(result), result, Number(moved));
    if (moved) {
      await Promise.all([sample.locator('[data-undo]').press('Enter'), editor.click('#undo')]);
      await check('515', 515, 0);
    }
  }
}

export async function checkCoordinates(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 940 } });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(4000);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/'), editor.goto(base)]);
    await editor.waitForFunction(() => window.stemma?.session);
    await editor.evaluate(() => {
      const { canvas } = stemma.session;
      canvas.setGlyph('n');
      canvas.setMaster('m-bold');
      canvas.setSelection(['n16']);
    });
    const lab = guide.locator('#coordinate-demo');
    const selection = lab.locator('[data-coordinate=selection]'), info = lab.locator('[data-coordinate=info]');
    for (const [sample, pane, selector, blank] of [
      [selection, 'selection', '#inspector [data-inspector=one]', 515],
      [info, 'glyphs', '#info [data-info-selection]', 0],
    ]) {
      await openPane(editor, pane);
      const product = editor.locator(selector);
      await checkWidths(guide, editor, sample, product);
      await checkEdits(editor, sample, product, blank);
    }

    await guide.setViewportSize({ width: 320, height: 840 });
    await lab.locator('[data-width="360"]').click();
    // Follow the guide's two edits in sequence. Selection must restore the last edit, not the starting value.
    for (const host of [selection, info]) {
      assert.deepEqual(await readout(host), ['515', '515', '505', '0']);
      const field = host.locator('[data-axis=y]');
      await field.fill('525');
      await field.press('Enter');
      assert.deepEqual(await readout(host), ['525', '525', '505', '1']);
      await field.fill('');
      await field.press('Tab');
    }
    assert.deepEqual(await readout(selection), ['525', '525', '505', '1']);
    assert.deepEqual(await readout(info), ['0', '0', '505', '2']);
    await lab.locator('[data-reset-coordinates]').click();
    for (const host of [selection, info]) {
      assert.deepEqual(await readout(host), ['515', '515', '505', '0']);
      assert.equal((await host.locator('.coordinate-pane').boundingBox()).width, 360);
    }
    assert.equal(await guide.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
