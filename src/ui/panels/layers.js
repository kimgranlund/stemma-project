// The Layers pane: the masters, the paths and components of the glyph in view,
// its live treatments and its confirmed stroke endings. The first panel on the
// panel host (src/ui/panels/index.js); it redraws only when the font, the
// glyph or the master in view changes.

import { escapeHtml } from '../../core/html.js';

/** The pane's markup for one glyph and master. Pure, so tests can read it without a DOM. */
export function layersHtml(font, glyphName, masterId) {
  const glyph = font.glyphs[glyphName];
  const layer = glyph?.layers[masterId];
  if (!layer) return '<p class="muted small">No layer in this master.</p>';
  const masters = font.masters.map((m) => `<li><button type="button" class="link-btn" data-master="${escapeHtml(m.id)}" aria-pressed="${m.id === masterId}">${escapeHtml(m.name)}</button></li>`).join('');
  const paths = layer.paths.map((p) => `<li><code>${escapeHtml(p.id)}</code> ${p.points.filter((q) => q.kind === 'node').length} nodes${p.closed ? '' : ', open'}</li>`).join('') || '<li class="muted">No paths</li>';
  const comps = (layer.components ?? []).map((c) => `<li><code>${escapeHtml(c.id)}</code> component of ${escapeHtml(c.base)}</li>`).join('');
  const live = (layer.treatments ?? []).map((tr) => `<li><code>${escapeHtml(tr.id ?? tr.type)}</code> ${escapeHtml(tr.type)} at ${escapeHtml(typeof tr.target === 'string' ? tr.target : JSON.stringify(tr.target))}</li>`).join('') || '<li class="muted">None</li>';
  // Ending tags are the designer's confirmed ones; until then the agent only infers endings.
  const tags = glyph.anatomy?.endings;
  const endings = !tags ? '<li class="muted">Not confirmed yet</li>'
    : tags.map((e) => `<li><code>${escapeHtml(e.segment)}</code> ${escapeHtml(e.part)} (${escapeHtml((e.nodes ?? []).join(' to '))})</li>`).join('') || '<li class="muted">None (confirmed)</li>';
  return `
    <h3>Masters</h3><ul class="plain">${masters}</ul>
    <h3>Paths in ${escapeHtml(glyphName)}</h3><ul class="plain small">${paths}${comps}</ul>
    <h3>Live treatments</h3><ul class="plain small">${live}</ul>
    <h3>Stroke endings</h3><ul class="plain small">${endings}</ul>`;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'layers',
  label: 'Layers',
  icon: '≡',
  title: 'Layers: masters, paths and live treatments',
  mount(el, { session, ui }) {
    return ui.effect(() => [ui.font(), ui.glyph(), ui.master()], ([font, glyph, master]) => {
      el.innerHTML = layersHtml(font, glyph, master);
      for (const b of el.querySelectorAll('button')) b.onclick = () => session.canvas.setMaster(b.dataset.master);
    });
  },
};
