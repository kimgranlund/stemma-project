// The guide hosts the product's renderer and both decision surfaces. No project store or gateway.
import '../src/ui/controls.js';
import { cellHtml, cellSvg } from '../src/ui/glyphCells.js';
import { turnMarks } from '../src/ui/presence.js';
import { mountTheme } from '../src/ui/theme.js';
import { COLORS } from '../src/ui/uiColors.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { mountReview, raiseShoulder } from './review.js';

const el = (selector) => document.querySelector(selector);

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
mountReview(theme);
