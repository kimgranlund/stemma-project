// A stored G2 constraint and the measured continuity can disagree after rounding.
// Compare the guide with the editor's actual inspector and both committed layers.
import assert from 'node:assert/strict';
import { openPane } from '../scripts/smoke-panes.cjs';

async function read(root, weight, initial = null) {
  return root.evaluate(async (el, { weight, initial }) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const panel = el.querySelector('[data-inspector=one]');
    const inspector = {
      master: panel.querySelector('.section-count').textContent,
      address: panel.querySelector('.inspector-address').textContent.replace(/^Point ID/, ''),
      selected: panel.querySelector('[data-node-type][aria-pressed=true]').textContent,
      position: [...panel.querySelectorAll('[data-axis]')].map(n => n.value),
      rows: [...panel.querySelectorAll('.pane-row')].map(row => row.textContent),
    };
    if (initial === null) {
      const card = selector => {
        const box = el.querySelector(selector);
        const text = key => box.querySelector(key).textContent.trim();
        return {
          ink: box.querySelector('path[data-cj-ink]').getAttribute('d'),
          type: text('[data-cj-type]'), grade: text('[data-cj-grade]'),
          x: Number(text('[data-cj-x]')), mismatch: parseFloat(text('[data-cj-mismatch]')),
        };
      };
      return {
        inspector, edits: Number(el.querySelector('[data-cj-edits]').textContent),
        before: card('[data-cj-before]'), current: card('[data-cj-current]'),
      };
    }

    const { segmentsAtNode, segmentCubic } = await import('./src/core/model.js');
    const { cubicCurvature } = await import('./src/core/geometry.js');
    const { measureLayer } = await import('./src/measure/index.js');
    const { pathToD } = await import('./src/core/svgpath.js');
    const s = stemma.session;
    const layer = s.font.glyphs.o.layers['m-' + weight];
    const node = measureLayer(layer).nodes.get('n8');
    const path = layer.paths.find(p => p.id === node.path);
    const { incoming, outgoing } = segmentsAtNode(path, path.points.findIndex(p => p.id === node.id));
    const k1 = cubicCurvature(segmentCubic(path, incoming), 1);
    const k2 = cubicCurvature(segmentCubic(path, outgoing), 0);
    const relative = 100 * Math.abs(k1 - k2) / Math.max(Math.abs(k1), Math.abs(k2), 1e-9);
    return {
      inspector, edits: s.state.undoStack.length - initial, ink: layer.paths.map(pathToD).join(''),
      type: { smooth: 'Smooth', g2: 'G2', corner: 'Corner' }[node.type], grade: node.continuity,
      x: node.x, mismatch: Number(relative.toFixed(2)),
    };
  }, { weight, initial });
}

async function compareContinuity(guide, editor) {
  await editor.waitForFunction(() => window.stemma?.session);
  const initial = await editor.evaluate(() => {
    const s = stemma.session;
    s.canvas.setGlyph('o');
    s.canvas.setMaster('m-bold');
    s.canvas.setAllMasters(false);
    s.canvas.setSelection(['n8']);
    return s.state.undoStack.length;
  });
  const root = guide.locator('#continuity');
  const panel = editor.locator(await openPane(editor, 'selection'));
  const pick = id => editor.evaluate(id => stemma.session.canvas.setSelection([id]), id);
  const tune = async percent => {
    await pick('h7');
    const range = editor.locator('#tension-control input');
    await range.focus();
    await range.fill(String(percent / 100));
    await pick('n8');
    await root.locator('[data-cj-tune="' + percent + '"]').click();
  };
  const choose = type => Promise.all([root, panel].map(host => host.locator('[data-node-type=' + type + ']').click()));
  const undo = async () => {
    await Promise.all([root.locator('[data-cj-undo]').click(), editor.locator('#undo').click()]);
    await pick('n8');
  };

  // Keep each editor proof as seen at that depth, independent of the guide's history.
  const proofs = { light: [], bold: [] };
  async function compare(stage, edits, type, x, grade, mismatch) {
    // The inspector stays on Bold while the guide proof switches masters.
    for (const weight of ['light', 'bold']) {
      await root.locator('[data-cj-weight=' + weight + ']').press('Enter');
      const [actual, expected] = await Promise.all([read(root, weight), read(panel, weight, initial)]);
      const at = stage + ' ' + weight;
      assert.deepEqual([expected.edits, expected.type], [edits, type], at);
      assert.equal(expected.inspector.master, 'Bold', at);
      assert.deepEqual([expected.inspector.address, expected.inspector.selected], ['o/Bold/p1/n8', type], at);
      assert.deepEqual(expected.inspector.position, [String(x), '512'], at);
      assert.ok(expected.inspector.rows.includes('Continuity' + grade), at);
      const { inspector, edits: depth, ...current } = expected;
      proofs[weight][depth] = current;
      const before = proofs[weight][Math.max(0, depth - 1)];
      if (weight === 'light') {
        assert.equal(expected.ink, proofs.light[0].ink, at);
        assert.deepEqual([expected.x, expected.grade, expected.mismatch], [280, 'G2', 0], at);
      } else {
        assert.deepEqual([expected.x, expected.grade, expected.mismatch], [x, grade, mismatch], at);
      }
      assert.deepEqual(actual, { inspector, edits, before, current }, at);
    }
  }

  await compare('initial', 0, 'Smooth', 300, 'G2', 0);
  await tune(80);
  await compare('tuned', 1, 'Smooth', 300, 'G1', 72.53);
  await choose('g2');
  await compare('constrained', 2, 'G2', 359, 'G2', 0.30);
  await choose('smooth');
  await compare('released', 3, 'Smooth', 359, 'G2', 0.30);
  await undo();
  await compare('undo Smooth', 2, 'G2', 359, 'G2', 0.30);
  await undo();
  await compare('undo G2', 1, 'Smooth', 300, 'G1', 72.53);
  await undo();
  await compare('undo tension', 0, 'Smooth', 300, 'G2', 0);
  await tune(75);
  await compare('alternate', 1, 'Smooth', 300, 'G1', 60.93);
  await choose('g2');
  await compare('rounded', 2, 'G2', 341, 'G1', 1.13);
  await undo();
  await undo();
  await compare('restored', 0, 'Smooth', 300, 'G2', 0);
}

export async function checkContinuityHosts(browser, base) {
  const page = () => browser.newPage({ viewport: { width: 1440, height: 1200 }, reducedMotion: 'reduce' });
  const guide = await page(), editor = await page();
  const errors = [];
  try {
    for (const p of [guide, editor]) {
      p.setDefaultTimeout(6500);
      p.on('pageerror', e => errors.push(e.message));
    }
    await Promise.all([guide.goto(base + '/design-system/?continuity=start.bold#continuity'), editor.goto(base)]);
    await compareContinuity(guide, editor);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([guide.close(), editor.close()]);
  }
}
