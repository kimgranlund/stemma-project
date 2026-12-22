// Only the owner label and the outer ring are proposed. The editor draws both selections.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createStage, renderFrame, movedPoints } from '../src/canvas/render.js';
import { createView } from '../src/canvas/view.js';
import { roleIn, KNOWN } from '../src/ui/uiColors.js';
import { raiseShoulder } from './review.js';
import { modes, palette, paint, separation, minimum, link } from './trace.js';

const examples = {
  smooth: ['Smooth point', ['n16']],
  corner: ['Corner', ['n19']],
  handle: ['Handle', ['h17']],
  pair: ['Two points', ['n16', 'n7']],
  dense: ['Close together', ['n19', 'h18', 'n20']],
};
const roles = ['--selection', '--agent', '--outline-stroke', '--outline-fill', '--handle', '--node',
  '--node-stroke', '--metric', '--bg', '--ink'];
const options = rows => Object.entries(rows).map(([id, name]) => `<option value="${id}">${name}</option>`).join('');
const initial = 'smooth.dark-contrast.off.0.0';

function panel(root, byAgent) {
  const master = 'm-bold';
  const session = createSession({ font: createSampleFont(), glyph: 'n', master });
  const { proposal } = raiseShoulder(session, { propose: true });
  const proposed = session.state.proposals.get(proposal).after.n.layers[master];
  const svg = root.querySelector('svg');
  const stage = createStage(svg, { idPrefix: byAgent ? 'agent-proof-' : 'designer-proof-' });
  const rings = document.createElementNS(svg.namespaceURI, 'g');
  rings.setAttribute('class', 'owner-rings');
  svg.append(rings);
  const label = root.querySelector('b');

  return (key, cue, overlay) => {
    const [name, ids] = examples[key];
    session.canvas.setSelection(ids, { byAgent });
    const { selection, agentSelection } = session.state;
    const layer = session.layer;
    const points = layer.paths.flatMap(path => path.points).filter(p => selection.has(p.id));
    const owner = agentSelection ? 'Agent' : 'You';
    label.textContent = cue === 'off' ? '' : owner;
    const coords = points.map(p => p.id + ' · Y ' + p.y).join('   /   ');
    root.querySelector('code').textContent = coords;
    svg.setAttribute('aria-label', name + '. ' + owner + ' selected ' + coords + (overlay ? '. Proposed outline dashed.' : '.'));
    const zoom = key === 'dense' ? .32 : 1;
    const mean = axis => points.reduce((sum, p) => sum + p[axis], 0) / points.length;
    const view = createView({ zoom, tx: 200 - mean('x') * zoom, ty: 125 + mean('y') * zoom });
    renderFrame(stage, {
      layer, view, selection, agentSelection, metrics: { baseline: 0, xHeight: 500 },
      ghost: overlay ? proposed : null, ghostMoved: overlay ? movedPoints(layer, proposed) : null,
    });
    rings.replaceChildren();
    // A screen-space overlay leaves the renderer’s marks and the model hit test alone.
    if (agentSelection && cue === 'ring') for (const p of points) {
      const { x, y } = view.toScreen(p.x, p.y);
      const circle = document.createElementNS(svg.namespaceURI, 'circle');
      circle.setAttribute('cx', x);
      circle.setAttribute('cy', y);
      circle.setAttribute('r', 8);
      rings.append(circle);
    }
  };
}

function explain(env, key, ghost) {
  const marks = key === 'dense' ? ['.node', '.handle'] : [key === 'handle' ? '.handle' : '.node'];
  const rows = marks.flatMap(mark => [[mark + '.selected', '--selection'], [mark + '.selected.agent', '--agent']]);
  rows.push(['.outline', '--outline-stroke']);
  if (ghost) rows.push(['.ghost', '--agent']);
  return rows.map(([selector, id]) => `
    <div><code>${selector}</code>${link(id)}
      <span>${roleIn(id, env.mode)}</span><code>${paint(env, id)}</code></div>`).join('');
}

export async function mountOwnership(root, theme) {
  const { environments } = await palette();
  root.innerHTML = `
    <div class="owner-tools">
      <label>Selection <select id="owner-point">${options(Object.fromEntries(Object.entries(examples).map(([k, v]) => [k, v[0]])))}</select></label>
      <label>Appearance <select id="owner-mode">${options(modes)}</select></label>
      <label><input type="checkbox" id="owner-mono"> Monochrome</label>
      <label><input type="checkbox" id="owner-ghost"> Show proposal</label>
      <button id="owner-copy">Copy proof link</button>
    </div>
    <div class="owner-pair">${['A', 'B'].map(letter => `
      <div class="owner-scene"><div><span>${letter}</span><code></code><b></b></div>
        <svg viewBox="0 0 400 250" role="img"></svg>
      </div>`).join('')}
    </div>
    <div class="owner-tools">
      <div role="group" aria-label="Proposed ownership cues" class="cases">
        <button data-cue="off">Editor marks</button><button data-cue="label">Try labels</button><button data-cue="ring">Labels + ring</button>
      </div>
      <span id="owner-status" role="status"></span>
    </div>
    <div class="owner-numbers"></div>
    <div class="owner-story">
      <div><h3>What survives without colour?</h3>
        <p>A is your selection. B is the agent’s. Both use the same shape. The dashed curve shows a proposed edit.</p>
        <p>Turn on Monochrome and try the proposed cues. In Close together, the rings overlap. The label stays clear. Neither cue changes the editor.</p>
      </div>
      <div><h3>Read the colour distance</h3>
        <p id="owner-finding"></p><p id="owner-limit"></p></div>
    </div>
    <details class="owner-bindings"><summary>Trace the marks to their colour roles</summary>
      <p><b>Fresh selections.</b> The editor’s <a href="../src/ui/viewState.js">selection signal</a> compares point IDs. When only the owner changes, the old colour can remain until the <a href="../src/app.js">canvas redraws</a>. These proofs render each owner separately.</p>
      <p>The preview uses the sRGB source values below. Follow a role to the inventory to find other uses. The P3 distances come from the authored palette.</p>
      <div></div>
    </details>`;

  const get = s => root.querySelector(s);
  const point = get('#owner-point'), mode = get('#owner-mode');
  const ghost = get('#owner-ghost'), mono = get('#owner-mono'), status = get('#owner-status');
  const buttons = [...root.querySelectorAll('[data-cue]')];
  const pair = get('.owner-pair');
  const panels = [...pair.children].map((node, i) => panel(node, i === 1));
  let cue;

  function draw() {
    const env = environments.find(e => e.name === mode.value);
    for (const id of roles) pair.style.setProperty(id, paint(env, id));
    pair.classList.toggle('owner-mono', mono.checked);
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.cue === cue));
    for (const render of panels) render(point.value, cue, ghost.checked);
    const values = separation(environments, mode.value);
    const lower = values.filter(row => row.distance < minimum);
    const accepted = lower.length && lower.every(row => Object.hasOwn(KNOWN, row.name + ' --selection and --agent'));
    get('.owner-numbers').innerHTML = values.map(row => `<div><span>${row.label}</span><strong>${row.distance.toFixed(2)}</strong></div>`).join('') +
      `<div><span>Minimum</span><strong>${minimum}</strong></div><div><span>Selection vs agent</span><strong>${lower.length ? 'Below target' : 'Meets target'}</strong></div>`;
    get('#owner-finding').textContent = 'Stemma compares the two marks in OKLab (ΔE × 100). ' +
      (accepted ? 'Both shortfalls are recorded in the editor’s accepted exceptions.' :
        lower.length ? 'At least one gamut falls below the target.' : 'Both gamuts clear the target. Try Dark · Higher contrast.');
    get('#owner-limit').textContent = 'Distances describe the source colours before monochrome simulation.' +
      (theme.forced() ? ' Forced colours can replace these marks.' : ' Check both marks against the canvas in the colour study.');
    get('.owner-bindings div').innerHTML = explain(env, point.value, ghost.checked);
  }

  function address(copy) {
    const url = new URL(location.href);
    if (copy) url.search = '';
    url.searchParams.set('owner', [point.value, mode.value, cue, +mono.checked, +ghost.checked].join('.'));
    url.hash = 'ownership';
    return url;
  }
  function restore() {
    const value = new URL(location.href).searchParams.get('owner') ?? initial;
    const [key, appearance, choice, grey, dashed, ...rest] = value.split('.');
    const valid = !rest.length && Object.hasOwn(examples, key) && Object.hasOwn(modes, appearance)
      && buttons.some(b => b.dataset.cue === choice) && [grey, dashed].every(bit => ['0', '1'].includes(bit));
    const parts = (valid ? value : initial).split('.');
    [point.value, mode.value, cue] = parts;
    mono.checked = parts[3] === '1';
    ghost.checked = parts[4] === '1';
    status.textContent = valid ? '' : 'Unknown proof. Showing n16.';
    draw();
  }
  function change() {
    status.textContent = '';
    draw();
    history.replaceState(null, '', address(false));
  }
  for (const input of [point, mode, ghost, mono]) input.onchange = change;
  for (const b of buttons) b.onclick = () => { cue = b.dataset.cue; change(); };
  get('#owner-copy').onclick = async () => {
    const url = address(true).href;
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = 'Proof link copied.';
    } catch {
      window.prompt('Copy the proof link', url);
    }
  };
  window.addEventListener('popstate', restore);
  restore();
  return draw;
}
