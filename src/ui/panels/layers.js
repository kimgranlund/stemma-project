// The Layers pane: the masters, the paths and components of the glyph in view,
// its live treatments and its confirmed stroke endings. The first panel on the
// panel host (src/ui/panels/index.js); it redraws only when the font, the
// glyph or the master in view changes. A Solid component (./solid.js).

import { createMemo, Show } from '../../vendor/solid/solid-js/solid.js';
import { tpl, solidPanel } from './solid.js';

/**
 * What the pane shows for one glyph and master, as plain data. Pure, so tests read it without a DOM.
 * @param {any} font
 * @param {string} glyphName
 * @param {string} masterId
 */
export function layersModel(font, glyphName, masterId) {
  const glyph = font.glyphs[glyphName];
  const layer = glyph?.layers[masterId];
  if (!layer) return null;
  const tags = glyph.anatomy?.endings;
  return {
    glyph: glyphName,
    masters: font.masters.map((m) => ({ id: m.id, name: m.name, current: m.id === masterId })),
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
    <ul class="plain">${() => m().masters.map((ms) => tpl`<li><button type="button" class="link-btn" data-master=${ms.id} aria-pressed=${String(ms.current)} onClick=${() => session.canvas.setMaster(ms.id)}>${ms.name}</button></li>`)}</ul>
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
  icon: '≡',
  title: 'Layers: masters, paths and live treatments',
  mount: solidPanel(Layers),
};
