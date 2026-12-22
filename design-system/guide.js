// The guide hosts the product's renderer and both decision surfaces. No project store or gateway.
import '../src/ui/controls.js';
import { mountInspector } from './inspect.js';
import { mountTheme } from '../src/ui/theme.js';
import { COLORS } from '../src/ui/uiColors.js';
import { mountReview } from './review.js';

const el = (selector) => document.querySelector(selector);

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
mountInspector();
