// The guide hosts the product's renderer and both decision surfaces. No project store or gateway.
import '../src/ui/controls.js';
import { cellHtml, cellSvg } from '../src/ui/glyphCells.js';
import { turnMarks } from '../src/ui/presence.js';
import { mountTheme } from '../src/ui/theme.js';
import { COLORS } from '../src/ui/uiColors.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createView } from '../src/canvas/view.js';
import { createStage, renderFrame, movedPoints } from '../src/canvas/render.js';
import { createViewState } from '../src/ui/viewState.js';
import { mountDecisionCards } from '../src/ui/decisionCards.js';
import { mountProposals } from '../src/ui/proposalsPanel.js';

const el = (selector) => document.querySelector(selector);
const stage = createStage(el('.stage'));
const dialog = el('dialog');
const masters = document.querySelectorAll('[data-master]');

function raiseShoulder(session, options) {
  return session.tools.edit([
    { op: 'moveNodes', args: { ids: ['n7', 'n16'], dx: 0, dy: 60, keepHandles: true } },
  ], { why: 'Raise the shoulder by 60 units.', ...options });
}

function start(master) {
  const session = createSession({ font: createSampleFont(), glyph: 'n', master });
  const ui = createViewState(session);
  const name = session.font.masters.find(m => m.id === master).name;
  for (const b of masters) b.setAttribute('aria-pressed', String(b.dataset.master === master));

  let focusAfterDecision = false;
  function decide(id, reject) {
    if (dialog.open) dialog.close();
    focusAfterDecision = true;
    session.tools.commit(id, { byPerson: true, reject });
  }
  const actions = { session, ui, accept: id => decide(id, false), reject: id => decide(id, true) };
  const cards = mountDecisionCards({
    ...actions, chatRoot: el('#card'),
    onChange() {
      if (!focusAfterDecision) return;
      focusAfterDecision = false;
      (el('[data-act="undo"]') ?? el('#reset')).focus();
    },
    showInDecisions() {
      dialog.showModal();
      el('[data-accept]')?.focus();
    },
  });
  const unmount = mountProposals({ ...actions, root: el('#proposals'), badge() {} });
  const { proposal } = raiseShoulder(session, { propose: true });
  cards.refresh();

  function draw() {
    const { width, height } = stage.svg.getBoundingClientRect();
    const layer = session.font.glyphs.n.layers[master];
    const neighbour = session.font.glyphs.o.layers[master];
    const ghost = session.state.proposals.get(proposal)?.after.n.layers[master];
    const zoom = Math.min(height / 740, width / (layer.width + 120));
    const view = createView({ zoom, tx: (width - layer.width * zoom) / 2, ty: height / 2 + 280 * zoom });
    renderFrame(stage, {
      layer, view, metrics: { baseline: 0, xHeight: 500 },
      selection: new Set(['n16', 'n7']), ghost, ghostMoved: ghost && movedPoints(layer, ghost),
      context: [{ layer: neighbour, offset: -neighbour.width }, { layer: neighbour, offset: layer.width }],
      contextKey: master,
    });
    el('#ghost-key').hidden = !ghost;
    const history = session.tools.history();
    const text = ghost ? 'The dashed curve sits 60 units above the selected points. Apply the change or reject it.'
      : history.undo.length ? 'The shoulder has moved up 60 units. Undo returns both points to their original height.'
      : history.redo.length ? 'Undone. Both points are back at their original height.' : 'Rejected. The original outline is unchanged.';
    const message = name + ' · ' + text;
    if (el('#readout').textContent !== message) el('#readout').textContent = message;
  }
  const stop = session.subscribe(() => {
    draw();
    if (session.tools.history().redo.length) el('#reset').focus();
  });
  const observer = new ResizeObserver(draw);
  observer.observe(stage.svg);
  draw();
  return () => {
    observer.disconnect();
    stop();
    cards.dispose();
    unmount();
    ui.dispose();
    el('[data-chat-log]').replaceChildren();
  };
}

let dispose = start('m-bold');
function restart(id) {
  dispose();
  dispose = start(id);
}
el('#reset').onclick = () => restart(el('[data-master][aria-pressed=true]').dataset.master);
for (const b of masters) b.onclick = () => {
  if (b.getAttribute('aria-pressed') !== 'true') restart(b.dataset.master);
};

// Simulate the start and end of a reply, using the real undo stack to decide which mark to draw.
function mountMotion() {
  const session = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-bold' });
  const cell = el('#mark .glyph-cell');
  const button = el('#reply');
  function render() {
    const glyph = session.font.glyphs.n;
    const svg = cellSvg(session, glyph, session.state.master, true);
    cell.innerHTML = cellHtml({ name: 'n', glyph, svg, as: 'cell' });
    const mark = turnMarks(session.state).of(glyph.id);
    if (mark) cell.dataset.agentMark = mark;
    else delete cell.dataset.agentMark;
    const [action, phase] = mark === 'running' ? ['End reply', 'Editing · solid ring']
      : mark === 'ended' ? ['Undo edit', 'Reply finished · dashed ring'] : ['Simulate edit', 'Selected glyph'];
    el('#phase').textContent = phase;
    el('#mark').setAttribute('aria-label', 'Selected n. ' + phase);
    button.textContent = action;
  }
  button.onclick = () => {
    if (session.state.turnRunning) session.endTurn();
    else if (session.tools.history().undo.length) session.tools.history('undo');
    else raiseShoulder(session, { caller: 'agent', turn: session.beginTurn() });
    render();
  };
  render();
}
mountMotion();

const theme = mountTheme({ storage: null, events: null, onChange: refresh });
el('#theme').onchange = e => theme.set(e.target.value);
const css = getComputedStyle(document.documentElement);
function refresh() {
  el('#theme').disabled = theme.forced();
  for (const node of document.querySelectorAll('[data-token]')) node.textContent = css.getPropertyValue(node.dataset.token).trim();
  filterRoles();
}

const featured = [
  ['--ink', 'Text'], ['--bg', 'Canvas'], ['--outline-stroke', 'Outline'],
  ['--selection', 'Selection'], ['--agent', 'Proposal'], ['--accent', 'Action'],
];
el('#palette').innerHTML = featured.map(([token, label]) =>
  `<div><i style="background:var(${token})"></i><strong>${label}</strong><code>${token}</code><code data-token="${token}"></code></div>`).join('');
for (const [token, , usage] of COLORS) {
  const row = document.createElement('div');
  row.innerHTML = `<i style="background:var(${token})"></i><code>${token}</code><span></span><code data-token="${token}"></code>`;
  row.querySelector('span').textContent = usage;
  el('#roles').append(row);
}
el('.filter input').oninput = filterRoles;
function filterRoles() {
  const query = el('.filter input').value.trim().toLowerCase();
  let count = 0;
  for (const row of el('#roles').children) {
    row.hidden = !row.textContent.toLowerCase().includes(query);
    if (!row.hidden) count++;
  }
  el('#total').textContent = query ? '(' + count + ' of ' + COLORS.length + ')' : '(' + COLORS.length + ')';
}
for (const node of document.querySelectorAll('.sample')) {
  const style = getComputedStyle(node);
  node.nextElementSibling.textContent = style.fontSize + ' / ' + style.lineHeight;
}
for (const [icon, label] of [['text-aa', 'Glyphs'], ['bezier-curve', 'Selection'], ['stack', 'Layers'], ['magnifying-glass', 'Find'], ['arrow-u-up-left', 'Undo'], ['arrow-u-up-right', 'Redo']]) {
  el('#icons').insertAdjacentHTML('beforeend', `<span><span class="icon icon-${icon}" aria-hidden="true"></span>${label}</span>`);
}
for (const query of ['(prefers-color-scheme: dark)', '(prefers-contrast: more)', '(color-gamut: p3)']) {
  matchMedia(query).addEventListener('change', refresh);
}
refresh();
