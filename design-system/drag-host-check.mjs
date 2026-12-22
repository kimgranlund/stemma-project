// Drive Select itself. The guide's three examples should agree with the actual
// modifier keys, including the fractional handles before mouseup.
import assert from 'node:assert/strict';

const points = ['n5', 'h6', 'h7', 'n8', 'h9', 'h10', 'n11'];

async function readGuide(root, mode) {
  return root.evaluate((el, { mode, points }) => {
    const card = el.querySelector('[data-dg-mode=' + mode + ']');
    function proof(weight) {
      const box = card.querySelector('[data-dg-weight=' + weight + ']');
      const text = name => box.querySelector('[data-dg-' + name + ']').textContent.trim();
      const positions = points.map(id => {
        const { e, f } = box.querySelector('[data-point=' + id + ']').transform.baseVal.getItem(0).matrix;
        return [e, f].map(v => Number(v.toFixed(2)));
      });
      return {
        ink: box.querySelector('[data-dg-ink]').getAttribute('d'), positions,
        grade: text('grade'), turn: text('turn'), side: text('side'), width: text('width'),
      };
    }
    return {
      bold: proof('Bold'), light: proof('Light'),
      y: Number(el.querySelector('[data-dg-y]').textContent),
      lightSummary: card.querySelector('summary span').textContent,
      edits: Number(el.querySelector('[data-dg-edits]').textContent),
      all: el.querySelector('[data-dg-all]').checked,
      status: el.querySelector('[data-dg-status]').textContent.trim(),
    };
  }, { mode, points });
}

async function readEditor(editor, initial) {
  return editor.evaluate(async ({ initial, points }) => {
    const { layerToD, pathToD } = await import('./src/core/svgpath.js');
    const { findPoint } = await import('./src/core/model.js');
    const { measureLayer } = await import('./src/measure/index.js');
    const { inkRunsAlong } = await import('./src/measure/ink.js');
    const s = stemma.session;
    function proof(layer, through) {
      const nodes = measureLayer(layer).nodes;
      const angle = id => nodes.get(id).turnAngle.toFixed(2) + '°';
      const positions = points.map(id => {
        const { x, y } = findPoint(layer, id).point;
        return [x, y].map(v => Number(v.toFixed(2)));
      });
      const width = [135, 45].map(angle => {
        const [from, to] = inkRunsAlong(layer, { through, angle }).find(([a]) => a > 0);
        return (to - from).toFixed(1);
      }).join(' / ');
      if (angle('n5') !== angle('n11')) throw new Error('The two turns must match for this vertical drag');
      return {
        ink: layerToD(layer), positions, grade: nodes.get('n8').continuity,
        turn: angle('n8'), side: angle('n5'), width,
      };
    }
    return {
      bold: proof(s.layer, [300, 250]), light: proof(s.glyph.layers['m-light'], [280, 250]),
      all: s.state.allMasters, edits: s.state.undoStack.length - initial,
      counters: [s.layer, s.glyph.layers['m-light']].map(layer => {
        const outer = findPoint(layer, 'n8').path;
        return pathToD(layer.paths.find(p => p !== outer));
      }),
      saved: ['m-bold', 'm-light'].map(id => layerToD(s.font.glyphs.o.layers[id])),
      preview: Boolean(s.state.preview),
    };
  }, { initial, points });
}

async function compareDrags(guide, editor) {
  await editor.waitForFunction(() => window.stemma?.session);
  const initial = await editor.evaluate(() => {
    const c = stemma.session.canvas;
    c.setGlyph('o');
    c.setMaster('m-bold');
    c.setAllMasters(false);
    c.setSelection(['n8']);
    return stemma.session.state.undoStack.length;
  });
  const root = guide.locator('#drag');
  await root.locator('[data-dg-grab]').first().waitFor();
  const stage = id => root.locator('[data-dg-stage=' + id + ']').click();
  const original = await readEditor(editor, initial);
  // Resume at 1 px per font unit after the editor has fitted the new glyph.
  await editor.locator('circle.node.selected').waitFor();
  await editor.evaluate(() => {
    stemma.view.set({ zoom: 1, tx: 100, ty: 760 });
    stemma.requestRender();
  });
  let last = -350;
  for (const [mode, keys, grade, all] of [
    ['carry', [], 'G2', false],
    ['leave', ['Alt'], 'G0', false],
    ['scale', ['Alt', 'Control'], 'G1', false],
    ['scale', ['Alt', 'Control'], 'G1', true],
  ]) {
    async function compare(status) {
      const label = [mode, all ? 'both' : 'bold', status].join(' ');
      const [actual, { saved, counters, preview, ...expected }] = await Promise.all([readGuide(root, mode), readEditor(editor, initial)]);
      const moved = status === 'Preview' || status === 'Released';
      const committed = status === 'Released';
      assert.deepEqual([preview, expected.edits, expected.all], [status === 'Preview', Number(committed), all], label);
      assert.deepEqual(saved, committed ? [expected.bold.ink, expected.light.ink] : original.saved, label);
      assert.equal(expected.bold.grade, moved ? grade : 'G2', label);
      assert.deepEqual(counters, original.counters, label);
      const top = points.indexOf('n8');
      assert.deepEqual(expected.bold.positions[top], [300, moved ? 592 : 512], label);
      assert.deepEqual(expected.light.positions[top], [280, moved && all ? 590 : 510], label);
      assert.equal(expected.light.ink !== original.light.ink, moved && all, label);
      const lightSummary = 'Y ' + expected.light.positions[top][1] + ' · ' + expected.light.grade;
      assert.deepEqual(actual, { ...expected, status, y: expected.bold.positions[top][1], lightSummary }, label);
    }

    await stage('original');
    if (all) await Promise.all([editor.locator('#all-masters').check(), root.locator('[data-dg-all]').check()]);
    await compare('Original');
    // Select treats two presses on the same node within 350 ms as a double click.
    await editor.waitForFunction(last => performance.now() - last >= 350, last);
    const node = editor.locator('circle.node.selected[cx="300"][cy="-512"]');
    await node.waitFor();
    const { x, y, width, height } = await node.boundingBox();
    await editor.mouse.move(x + width / 2, y + height / 2);
    await editor.mouse.down();
    last = await editor.evaluate(() => performance.now());
    for (const key of keys) await editor.keyboard.down(key);
    await editor.mouse.move(x + width / 2, y + height / 2 - 80, { steps: 4 });
    await stage('preview');
    await compare('Preview');
    await editor.mouse.up();
    for (const key of keys.toReversed()) await editor.keyboard.up(key);
    await stage('release');
    await compare('Released');
    await Promise.all([editor.locator('#undo').click(), stage('undo')]);
    await editor.evaluate(() => stemma.session.canvas.setSelection(['n8']));
    await compare('Undone');
  }
}

export async function checkDragHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 1200 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(6500);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/#drag'), editor.goto(base)]);
    await compareDrags(guide, editor);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
