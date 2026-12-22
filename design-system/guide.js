// The guide hosts the product's renderer and both decision surfaces. No project store or gateway.
import { mountSurfaces } from './surfaces.js';
import { mountGeometry } from './geometry.js';
import { mountOwnership } from './ownership.js';
import { mountDrag } from './drag.js';
import { mountContinuity } from './continuity.js';
import { mountTension } from './tension.js';
import { mountShared } from './shared.js';
import { mountAccents } from './accents.js';
import { mountAlternates } from './alternates.js';
import { mountKerning } from './kerning.js';
import { mountSpacing } from './spacing.js';
import { mountKeys } from './keys.js';
import { mountStates } from './states.js';
import { mountKit } from './kit.js';
import { mountMaterials } from './materials.js';
import { mountIdentity } from './identity.js';
import '../src/ui/controls.js';
import { mountTypeTools } from './type-tools.js';
import { mountCoordinates } from './coordinates.js';
import { mountInventory } from './inventory.js';
import { mountEvidence } from './evidence.js';
import { mountTrace } from './trace.js';
import { mountInspector } from './inspect.js';
import { mountTheme } from '../src/ui/theme.js';
import { COLORS } from '../src/ui/uiColors.js';
import { mountReview } from './review.js';

const el = (selector) => document.querySelector(selector);

let showInventory, drawTrace, drawOwnership, drawGeometry, drawSurfaces;
const theme = mountTheme({ storage: null, events: null, onChange: refresh });

const css = getComputedStyle(document.documentElement);
function refresh() {
  el('#theme').disabled = theme.forced();
  for (const node of document.querySelectorAll('[data-token]')) node.textContent = css.getPropertyValue(node.dataset.token).trim();
  filterRoles();
  showInventory?.refresh();
  drawTrace?.();
  drawOwnership?.();
  drawGeometry?.();
  drawSurfaces?.();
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
mountCoordinates(el('#coordinate-demo'));
drawGeometry = mountGeometry(el('#geometry'));
mountTypeTools();
mountIdentity();
mountKit(el('#kit-demo'));
mountStates(el('#state-demo'));
mountKeys(el('#keys'));
mountSpacing(el('#spacing'));
mountKerning(el('#kerning'));
mountAlternates(el('#alternates'));
mountAccents(el('#accents'));
mountShared(el('#shared'));
mountTension(el('#tension'));
mountContinuity(el('#continuity'));
mountDrag(el('#drag'));
mountMaterials(el('#press'));
// Reloading can cancel one source read. Keep the other examples usable if a source is missing.
async function loadSource(selector, mount) {
  const root = el(selector);
  try {
    return await mount(root, theme);
  } catch (error) {
    root.textContent = 'Source unavailable. Reload the guide to try again. ' + error.message;
  }
}
const target = el(':target');
[showInventory, drawTrace, drawOwnership] = await Promise.all([
  loadSource('#inventory-guide', mountInventory), loadSource('#trace', mountTrace), loadSource('#owner-demo', mountOwnership),
]);
drawSurfaces = mountSurfaces(el('#surface-demo'));
await mountEvidence();
refresh();
// The new samples above the destination change its position after the initial fragment scroll.
if (target && target === el(':target') && document.activeElement === document.body) target.scrollIntoView();
document.addEventListener('click', event => {
  const link = event.target.closest('a[data-foundation]');
  if (link && !event.ctrlKey && !event.metaKey && !event.shiftKey) showInventory?.(link.dataset.foundation);
});
