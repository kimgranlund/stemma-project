// Focus, selection and an agent mark can coincide. Let the editor draw each one.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createStage, renderFrame } from '../src/canvas/render.js';
import { createView } from '../src/canvas/view.js';
import { mountGlyphCells } from '../src/ui/glyphCells.js';
import { turnMarks } from '../src/ui/presence.js';
import { raiseShoulder } from './review.js';

const master = 'm-bold';
const sample = () => createSession({ font: createSampleFont(), glyph: 'n', master });
const points = {
  smooth: ['n16'], corner: ['n19'], handle: ['h17'], tangent: ['n13'], crowded: ['n19', 'h18', 'n20'],
};

function marks(root, state, changed) {
  const session = sample();
  const { xHeight, baseline } = session.font.masters.find(m => m.id === master).metrics;
  root.innerHTML = `
    <div class="kit-marks">
      <div class="kit-mark-tools">
        <label><input type="checkbox" data-fit> Whole glyph</label>
        <label><input type="checkbox" data-guides checked> Metrics</label>
        <label><input type="checkbox" data-agent> Agent selection</label>
      </div>
      <svg role="img"></svg>
      <output></output>
      <div class="kit-mark-tools"><button>Raise shoulder</button><span></span></div>
    </div>`;
  const get = key => root.querySelector(key);
  const svg = get('svg');
  const stage = createStage(svg, { idPrefix: 'kit-mark-' });
  const ids = points[state];
  get('[data-fit]').checked = state === 'crowded';
  const selected = () => session.layer.paths.flatMap(path => path.points).filter(p => ids.includes(p.id));
  // Keep the view anchored to the original selection while the shoulder moves.
  const original = selected();
  const mean = axis => original.reduce((sum, p) => sum + p[axis], 0) / original.length;
  let raised = false;

  function draw() {
    const width = svg.clientWidth, height = svg.clientHeight;
    const view = createView({ zoom: 1, tx: width / 2 - mean('x'), ty: height / 2 + Math.max(mean('y'), xHeight - 60) });
    const layer = session.layer;
    if (get('[data-fit]').checked) {
      view.fit({ xMin: 0, xMax: layer.width, yMin: baseline, yMax: xHeight + 100 }, width, height, 14);
    }
    session.canvas.setSelection(ids, { byAgent: get('[data-agent]').checked });
    const { selection, agentSelection } = session.state;
    renderFrame(stage, { layer, view, selection, agentSelection, metrics: { baseline, xHeight } });
    stage.groups.metrics.style.display = get('[data-guides]').checked ? '' : 'none';
    const owner = agentSelection ? 'Agent' : 'You';
    const coords = selected().map(p => p.id + ' (' + p.x + ', ' + p.y + ')').join(' · ');
    get('output').textContent = owner + ' · ' + coords;
    const top = layer.paths.flatMap(path => path.points).find(p => p.id === 'n16');
    const distance = 'Top of n · ' + (top.y - xHeight) + ' units above x-height';
    get('span').textContent = distance;
    svg.setAttribute('aria-label', 'Bold n. ' + owner + ' selected ' + coords + '. ' + distance);
  }

  get('button').onclick = () => {
    if (raised) session.tools.history('undo');
    else raiseShoulder(session, { propose: false });
    raised = !raised;
    get('button').textContent = raised ? 'Undo raise' : 'Raise shoulder';
    draw();
    changed();
  };
  get('.kit-marks').onchange = () => { draw(); changed(); };
  const observer = new ResizeObserver(draw);
  observer.observe(svg);
  draw();
  return () => observer.disconnect();
}

function cells(root, state, changed) {
  const session = sample();
  const grid = state === 'grid';
  const ac = new AbortController();
  root.innerHTML = `
    <div class="kit-glyphs">
      <div class="kit-glyph-window glyph-cells-${grid ? 'grid' : 'pane'}"><div></div></div>
      <output></output>
      <div class="kit-mark-tools"><button></button><span></span></div>
    </div>`;
  const scroller = root.querySelector('.kit-glyph-window');
  const button = root.querySelector('button');
  const marked = () => turnMarks(session.state).of(session.font.glyphs.n.id);
  const glyphs = mountGlyphCells({
    session, scroller, host: scroller.firstElementChild, signal: ac.signal,
    kind: grid ? 'grid' : 'pane', asList: () => state === 'list',
    label: () => 'Sample glyphs in Bold',
    select(name) { choose(name, false); },
    open(name) { choose(name, grid); },
  });
  function choose(name, opened) {
    session.canvas.setGlyph(name);
    draw(opened);
    changed();
  }
  function draw(opened = false) {
    glyphs.draw();
    const phase = marked() ?? 'idle';
    const width = opened ? ' · Advance ' + session.layer.width + ' units' : '';
    root.querySelector('output').textContent = 'Selected · ' + session.state.glyph + width;
    button.textContent = { idle: 'Simulate edit', running: 'End reply', ended: 'Undo edit' }[phase];
    root.querySelector('.kit-mark-tools span').textContent = {
      idle: 'No agent edits', running: 'Agent editing n', ended: 'Agent changed n',
    }[phase];
  }
  function edit() {
    raiseShoulder(session, { caller: 'agent', turn: session.beginTurn() });
  }
  edit();
  session.endTurn();
  button.onclick = () => {
    if (marked() === 'ended') session.tools.history('undo');
    else if (marked() === 'running') session.endTurn();
    else edit();
    draw();
    changed();
  };
  draw();
  return () => ac.abort();
}

export const drawing = {
  drawing: {
    name: 'Drawing marks', host: 'Letter canvas', role: '--selection', source: 'canvas/render.js',
    terms: 'outline bézier bezier smooth corner tangent handle node point crowded metric guide x-height overshoot measurement',
    purpose: 'Compare the points on a Bold n. Raise its shoulder by 60 units and see which handles follow.',
    parts: 'The editor draws the points, handles and metric lines. The guide adds coordinates in font units and measures the top against x-height.',
    keys: 'Tab to a checkbox and press Space. Toggle Whole glyph to compare the detail with the full outline. Press Enter on Raise shoulder to move it, then again to restore it.',
    rule: 'Agent selection simulates the owner with a fresh render. The owner changes the ink while the point keeps its shape.',
    states: [
      ['smooth', 'Smooth', 'The circle sits at the top of the arch. Its handles share a horizontal line.'],
      ['corner', 'Corner', 'The square marks the join between the stem and the curve.'],
      ['handle', 'Handle', 'The smaller circle controls the curve leaving the high point toward the left stem.'],
      ['tangent', 'Tangent', 'A straight stem meets the curve here. Look for the half circle on the outside of the right stem.'],
      ['crowded', 'Crowded', 'Two corners and a handle sit close together. Turn off Whole glyph to separate them.'],
    ],
    mount: marks,
  },
  glyphs: {
    name: 'Glyph cells', host: 'Glyphs and Grid', role: '--agent', source: 'ui/glyphCells.js',
    terms: 'tile thumbnail list code point grid cell glyphs presence focus agent reply ring',
    purpose: 'Find the changed glyph after a simulated reply. Select o and see where the mark stays.',
    parts: 'The cell holds a live outline and name. Grid adds the code point. The list hides the code point when space runs out.',
    keys: 'Tab into the cells. Arrows move focus and Space selects. In Grid, Enter or double-click shows the advance here. In the editor it opens the glyph.',
    rule: 'Selection follows you. The outer ring follows the edit. Reverse it, simulate another reply and end the reply to see the solid ring become dashed.',
    states: [
      ['tiles', 'Tiles', 'The selected n also carries the agent’s mark.'],
      ['list', 'List', 'Each glyph takes one row. Try moving focus down before selecting.'],
      ['grid', 'Grid', 'Compare the larger outlines, names and code points.'],
    ],
    mount: cells,
  },
};
