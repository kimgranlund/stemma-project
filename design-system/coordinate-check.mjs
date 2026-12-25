// Compare the same point in the live editor and the two disposable guide sessions.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function measure(host) {
  await host.locator('[data-axis=x]').press('Tab');
  return host.locator('[data-axis=y]').evaluate(input => {
    // Both controls paint focus on the enclosing label.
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
    await sample.locator('[data-field-size]').getByText(`${Math.round(copy.width)} × ${Math.round(copy.height)} px`, { exact: true }).waitFor();
  }
}

async function readout(sample) {
  return sample.evaluate(async host => {
    // The guide publishes draft values on the next animation frame.
    await new Promise(requestAnimationFrame);
    return ['draft', 'bold', 'light', 'steps'].map(key => host.querySelector('[data-' + key + ']').textContent.trim());
  });
}

async function checkEdits(editor, sample, product) {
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
    ['525', 'Enter', 525], ['666', 'Escape', 515], ['', 'Tab', 515], ['-', 'Tab', 515], ['526.5', 'Enter', 527], ['0', 'Tab', 0],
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

async function checkControlEdges(editor) {
  for (const colorScheme of ['light', 'dark']) {
    await editor.emulateMedia({ colorScheme, contrast: 'more' });
    for (const id of ['split-toggle', 'cmdk-open', 'undo', 'fit', 'scenes', 'tool-palette', 'master-axis']) {
      const edge = await editor.locator('#' + id).evaluate(el => {
        const css = getComputedStyle(el);
        return css.borderTopWidth === '1px' && css.borderTopColor === css.getPropertyValue('--line-strong').trim()
          && css.borderTopColor !== css.backgroundColor;
      });
      assert.ok(edge, colorScheme + ' more contrast needs a strong edge on ' + id);
    }
  }
  await editor.emulateMedia({ forcedColors: 'active' });
  for (const selector of ['#scenes [aria-pressed=true]', '#tool-palette [aria-pressed=true]', 'button.primary']) {
    const adjusted = await editor.locator(selector).first().evaluate(el => getComputedStyle(el).forcedColorAdjust);
    assert.equal(adjusted, 'none', selector + ' should keep Highlight in forced colours');
  }
  await editor.emulateMedia({ forcedColors: 'none', contrast: 'no-preference', colorScheme: 'light' });
}

async function checkCoveredField(editor) {
  await editor.setViewportSize({ width: 420, height: 850 });
  await openPane(editor, 'selection');
  const y = editor.locator('#inspector [data-axis=y]'), agent = editor.locator('#agent-toggle');
  const before = await y.inputValue();
  await y.fill('666');
  if (await agent.getAttribute('aria-expanded') !== 'true') await agent.evaluate(button => button.click());
  await y.focus();
  assert.ok(await y.evaluate(el => {
    const r = el.getBoundingClientRect();
    return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('#right-pane');
  }), 'The Agent pane must cover the focused coordinate');
  await editor.keyboard.press('Escape');
  assert.equal(await y.inputValue(), before);
  assert.equal(await agent.getAttribute('aria-expanded'), 'true', 'First Escape cancels the draft');
  await editor.keyboard.press('Escape');
  assert.equal(await agent.getAttribute('aria-expanded'), 'false', 'Next Escape uncovers the field');
  assert.ok(await y.evaluate(el => el === document.activeElement));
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
    await checkControlEdges(editor);
    const lab = guide.locator('#coordinate-demo');
    const selection = lab.locator('[data-coordinate=selection]'), info = lab.locator('[data-coordinate=info]');
    for (const [sample, pane, selector] of [
      [selection, 'selection', '#inspector [data-inspector=one]'],
      [info, 'glyphs', '#info [data-info-selection]'],
    ]) {
      await openPane(editor, pane);
      const product = editor.locator(selector);
      await checkWidths(guide, editor, sample, product);
      await checkEdits(editor, sample, product);
      const x = product.locator('[data-axis=x]');
      const before = await x.inputValue();
      await x.fill(String(Number(before) + 10));
      await x.press('Tab');
      assert.equal(await product.locator('[data-axis=y]').evaluate(field => field === document.activeElement), true, pane + " should keep Tab order after editing X");
      await editor.click('#undo');
      assert.equal(await x.inputValue(), before);
      const address = product.locator('.inspector-address');
      await editor.evaluate(() => {
        stemma.session.tools.edit([{ op: 'renameGlyph', args: { glyph: 'n', to: 'enn' } }], { why: 'Rename' });
      });
      assert.match(await address.textContent(), /enn\/Bold\/p1\/n16$/);
      await editor.click('#undo');
      assert.match(await address.textContent(), /IDn\/Bold\/p1\/n16$/);
    }

    await checkCoveredField(editor);
    await guide.setViewportSize({ width: 320, height: 840 });
    await lab.locator('[data-width="360"]').click();
    // Follow the guide's two edits in sequence. Both must restore the last edit, not the starting value.
    for (const host of [selection, info]) {
      assert.deepEqual(await readout(host), ['515', '515', '505', '0']);
      const field = host.locator('[data-axis=y]');
      await field.fill('525');
      await field.press('Enter');
      assert.deepEqual(await readout(host), ['525', '525', '505', '1']);
      await field.fill('');
      await field.press('Tab');
      assert.deepEqual(await readout(host), ['525', '525', '505', '1']);
    }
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

export async function checkInspectorWidths(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1140, height: 980 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(3500);
  try {
    await page.goto(base + '/design-system/#coordinates');
    const lab = page.locator('#coordinate-demo');
    for (const width of [240, 160, 280, 360]) {
      await lab.locator(`[data-width="${width}"]`).click();
      const options = lab.locator('[data-coordinate=selection] .inspector-type');
      assert.ok(await options.evaluate(group => {
        const rect = group.getBoundingClientRect();
        const style = getComputedStyle(group);
        const row = style.flexDirection === 'row';
        const height = parseFloat(style.getPropertyValue(row ? '--segment-row' : '--control-h'));
        return [...group.children].every(button => {
          const box = button.getBoundingClientRect();
          return box.height === height && box.top >= rect.top && box.bottom <= rect.bottom && button.scrollWidth <= button.clientWidth;
        });
      }), 'Node type options must fit at ' + width);
      const panes = await lab.locator('[data-coordinate]').all();
      assert.equal(panes.length, 2);
      for (const host of panes) {
        const y = host.locator('[data-axis=y]');
        const x = host.locator('[data-axis=x]');
        assert.equal(Math.round((await host.locator('.coordinate-pane').boundingBox()).width), width);
        assert.equal(await host.locator('.pane-body, .pane-foot').evaluate(e => e.scrollWidth <= e.clientWidth), true);
        await x.press('Tab');
        assert.ok(await y.evaluate(e => e === document.activeElement));
        assert.equal(Math.round((await y.locator('..').boundingBox()).height), 26);
        await y.fill('525');
        await y.press('Enter');
        for (const [draft, key] of [['', 'Tab'], ['666', 'Escape'], ['-', 'Tab']]) {
          await y.fill('');
          if (draft) await y.pressSequentially(draft);
          await y.press(key);
          assert.deepEqual(await readout(host), ['525', '525', '505', '1']);
        }
        await y.fill('0');
        await y.press('Tab');
        assert.deepEqual(await readout(host), ['0', '0', '505', '2']);
        await host.locator('[data-undo]').click();
        assert.deepEqual(await readout(host), ['525', '525', '505', '1']);
        await host.locator('[data-undo]').click();
        assert.deepEqual(await readout(host), ['515', '515', '505', '0']);
      }
    }
    await lab.locator('[data-coordinate=info] .pane-foot').waitFor();
    await page.setViewportSize({ width: 320, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
