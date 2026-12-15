// The Layers pane: the masters with the glyph's intermediate (brace) layers nested under
// each, the paths and components of the layer in view, its live treatments and its
// confirmed stroke endings. The first panel on the
// panel host (src/ui/panels/index.js); it redraws only when the font, the
// glyph or the master in view changes. A Solid component (./solid.js).

import { createMemo, Show } from '../../vendor/solid/solid-js/solid.js';
import { tpl, solidPanel } from './solid.js';
import { layerInView, masterOfTarget } from '../../core/model.js';

/**
 * What the pane shows for one glyph and master, as plain data. Pure, so tests read it without a DOM.
 * @param {any} font
 * @param {string} glyphName
 * @param {string} masterId the layer in view: a master id, or 'm1~i1' for an intermediate layer (#251)
 */
export function layersModel(font, glyphName, masterId) {
  const glyph = font.glyphs[glyphName];
  const layer = layerInView(glyph, masterId);
  if (!layer) return null;
  const tags = glyph.anatomy?.endings;
  // The glyph's own intermediate layers, under the master that holds them, in designspace order.
  const ims = (font.designspace?.intermediates ?? []).filter((/** @type {any} */ im) => glyph.intermediates?.[im.id]);
  return {
    glyph: glyphName,
    masters: font.masters.map((m) => ({
      id: m.id, name: m.name, current: m.id === masterId, parent: m.id === masterOfTarget(masterId),
      intermediates: ims.filter((/** @type {any} */ im) => im.master === m.id).map((/** @type {any} */ im) => ({ id: `${m.id}~${im.id}`, name: im.name, current: `${m.id}~${im.id}` === masterId })),
    })),
    paths: [
      ...layer.paths.map((p) => ({ id: p.id, text: `${p.points.filter((q) => q.kind === 'node').length} nodes${p.closed ? '' : ', open'}` })),
      ...(layer.components ?? []).map((c) => ({ id: c.id, text: `component of ${c.base}` })),
    ],
    hasPaths: layer.paths.length > 0,
    live: (layer.treatments ?? []).map((tr) => ({ id: tr.id ?? tr.type, text: `${tr.type} at ${typeof tr.target === 'string' ? tr.target : JSON.stringify(tr.target)}` })),
    // Ending tags are the designer's confirmed ones; until then the agent only infers endings.
    endings: tags ? tags.map((e) => ({ id: e.segment, text: `${e.part} (${(e.nodes ?? []).join(' to ')})` })) : null,
  };
}

// The space after </code> goes inside the expression: html templates drop whitespace between a tag and an expression.
const Item = (it) => tpl`<li><code>${it.id}</code>${` ${it.text}`}</li>`;

/** The pane as a Solid component: redraws only when the font, the glyph or the master in view changes. */
function Layers({ session, ui }) {
  const m = createMemo(() => layersModel(ui.font(), ui.glyph(), ui.master()));
  return tpl`<${Show} when=${m} fallback=${() => tpl`<p class="muted small">No layer in this master.</p>`}>${() => tpl`
    <h3>Masters</h3>
    <ul class="plain">${() => m().masters.map((ms) => tpl`<li><button type="button" class="link-btn" data-master=${ms.id} aria-pressed=${String(ms.current)} onClick=${() => session.canvas.setMaster(ms.id)}>${ms.name}</button>${ms.intermediates.length ? tpl`<ul class="plain layer-intermediates">${ms.intermediates.map((im) => tpl`<li><button type="button" class="link-btn" data-master=${im.id} data-intermediate aria-pressed=${String(im.current)} title=${`Intermediate layer ${im.name} of ${ms.name}`} onClick=${() => session.canvas.setMaster(im.id)}>${im.name}</button></li>`)}</ul>` : ''}</li>`)}</ul>
    <h3>${() => `Paths in ${m().glyph}`}</h3>
    <ul class="plain small">${() => m().hasPaths ? '' : tpl`<li class="muted">No paths</li>`}${() => m().paths.map(Item)}</ul>
    <h3>Live treatments</h3>
    <ul class="plain small">${() => m().live.length ? m().live.map(Item) : tpl`<li class="muted">None</li>`}</ul>
    <h3>Stroke endings</h3>
    <ul class="plain small">${() => !m().endings ? tpl`<li class="muted">Not confirmed yet</li>` : m().endings.length ? m().endings.map(Item) : tpl`<li class="muted">None (confirmed)</li>`}</ul>`}</${Show}>`;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'layers',
  label: 'Layers',
  icon: 'stack',
  title: 'Layers: masters, paths and live treatments',
  mount: solidPanel(Layers),
};
