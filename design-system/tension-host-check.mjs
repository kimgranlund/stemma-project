// Exercise the actual range input in both hosts. A drag must only change the
// preview until release, including when Light is in scope.
import assert from 'node:assert/strict';

async function drag(page, input, tension) {
  await input.scrollIntoViewIfNeeded();
  await input.focus();
  const box = await input.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  // The floating editor control recentres as its two-value readout becomes one.
  await page.mouse.move(box.x + box.width - 2, y);
  const track = await input.boundingBox();
  let left = track.x, right = track.x + track.width;
  // Locate the requested tick without assuming either host's thumb width.
  for (let i = 0; i < 12; i++) {
    const middle = (left + right) / 2;
    await page.mouse.move(middle, y);
    const value = Number(await input.inputValue());
    if (value === tension) return;
    if (value < tension) left = middle;
    else right = middle;
  }
  assert.equal(Number(await input.inputValue()), tension);
}

async function read(root, initial = null) {
  return root.evaluate(async (el, start) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const editor = start !== null;
    const slider = el.querySelector(editor ? '#tension-control' : '[data-tn-slider]');
    const range = slider.querySelector('input');
    const control = {
      label: slider.querySelector('[data-label]').textContent,
      output: slider.querySelector('output').value,
      value: range.value, min: range.min, max: range.max, step: range.step,
      all: el.querySelector(editor ? '#all-masters' : '[data-tn-all]').checked,
    };
    if (!editor) {
      const d = selector => el.querySelector(selector).getAttribute('d');
      const units = selector => (el.querySelector(selector).textContent.match(/-?\d+(?:\.\d+)?(?= u\b)/g) ?? []).map(Number);
      return {
        ...control,
        bold: d('[data-tn-glyph=bold] [data-tn-ink]'),
        light: d('[data-tn-glyph=light] [data-tn-ink]'),
        saved: d('[data-tn-saved]'),
        edits: Number(el.querySelector('[data-tn-edits]').textContent),
        boldUnits: ['[data-tn-span]', '[data-tn-v]', '[data-tn-h]'].flatMap(units),
        lightUnits: ['[data-tn-light]', '[data-tn-scope]'].flatMap(units),
      };
    }
    const { pathToD } = await import('./src/core/svgpath.js');
    const { inkRunsAlong } = await import('./src/measure/ink.js');
    const s = stemma.session;
    const ink = layer => layer.paths.map(pathToD).join('');
    function units(layer, through) {
      const [from, to] = inkRunsAlong(layer, { angle: 45, through }).find(([a]) => a > 0);
      const points = layer.paths.flatMap(path => path.points);
      const point = id => points.find(p => p.id === id);
      return [
        Number((to - from).toFixed(1)),
        Number((point('h6').y - point('n5').y).toFixed(2)),
        Number((point('h7').x - point('n8').x).toFixed(2)),
      ];
    }
    return {
      ...control,
      bold: ink(s.layer), light: ink(s.glyph.layers['m-light']),
      saved: ink(s.font.glyphs.o.layers['m-bold']),
      edits: s.state.undoStack.length - start,
      boldUnits: units(s.layer, [300, 250]),
      lightUnits: units(s.glyph.layers['m-light'], [280, 250]),
    };
  }, initial);
}

async function compareTension(guide, editor) {
  await editor.waitForFunction(() => window.stemma?.session);
  const initial = await editor.evaluate(() => {
    const s = stemma.session;
    s.canvas.setGlyph('o');
    s.canvas.setMaster('m-bold');
    s.canvas.setAllMasters(false);
    s.canvas.setSelection(['h7']);
    return s.state.undoStack.length;
  });
  const root = guide.locator('#tension');
  const pages = [guide, editor];
  const inputs = [root.locator('[data-tn-slider] input'), editor.locator('#tension-control input')];
  const both = action => Promise.all(pages.map((page, i) => action(page, inputs[i])));
  await both((_, input) => input.waitFor());
  const release = () => both(page => page.mouse.up());
  const undo = () => Promise.all([root.locator('[data-tn-undo]').click(), editor.locator('#undo').click()]);
  let original;
  async function compare(stage, span, edits, all = false) {
    const [actual, expected] = await Promise.all([read(root), read(editor.locator('body'), initial)]);
    original ??= expected;
    const changed = span !== original.boldUnits[0];
    assert.equal(expected.label, 'Tension s8', stage);
    assert.deepEqual([expected.edits, expected.all], [edits, all], stage);
    assert.equal(expected.bold !== original.bold, changed, stage);
    assert.equal(expected.light !== original.light, all && changed, stage);
    assert.equal(expected.saved, edits ? expected.bold : original.bold, stage);
    assert.equal(expected.boldUnits[0], span, stage);
    assert.deepEqual(actual, expected, stage);
  }
  // The spans are independent 45° intersections with the original, fractional
  // preview and grid-rounded contours of the Bold o.
  await compare('initial', 119.3, 0);
  await both((page, input) => drag(page, input, 0.8));
  await compare('preview', 147.8, 0);
  await both(async (page, input) => {
    await input.focus();
    await page.keyboard.press('Escape');
    await page.mouse.up();
  });
  await compare('cancel', 119.3, 0);
  await both((page, input) => drag(page, input, 0.8));
  await release();
  await compare('commit', 147.9, 1);
  await undo();
  await compare('undo', 119.3, 0);
  await Promise.all([root.locator('[data-tn-all]').check(), editor.locator('#all-masters').check()]);
  for (const [tension, preview, committed] of [[0.4, 92.4, 92.5], [0.8, 147.8, 147.9]]) {
    await both((page, input) => drag(page, input, tension));
    await compare('both preview ' + tension, preview, 0, true);
    await release();
    await compare('both commit ' + tension, committed, 1, true);
    await undo();
    await compare('both undo ' + tension, 119.3, 0, true);
  }
}

export async function checkTensionHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 1200 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(6500);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/?tension=start.bold#tension'), editor.goto(base)]);
    await compareTension(guide, editor);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
