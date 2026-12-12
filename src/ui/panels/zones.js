// The Zones pane: for the glyph in view, in each master, the nodes that sit on a metric line,
// inside its overshoot zone, or just outside it (issue #78). Clicking a node shows that master
// and selects the node. Read-only: the zones themselves are set with setMaster (zones), and the
// agent sees the misses through check (code outsideZone). The model is pure in zonesModel.js.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createMemo } from '../../vendor/solid/solid-js/solid.js';
import { zonesModel } from './zonesModel.js';

/** @type {import('./index.js').Panel} */
export default {
  id: 'zones',
  label: 'Zones',
  icon: '⊟',
  title: 'Zones: nodes on, inside or outside each master\'s overshoot zones',
  mount(el, ctx) {
    // html templates need a document when their module loads, and node tests import the panel
    // list, so the template module is loaded on first mount (cached after that).
    let stop = null, stopped = false;
    import('../../vendor/solid/html/html.js')
      .then(({ default: html }) => { if (!stopped) stop = mountPane(html.define({ For, Show }), el, ctx); })
      .catch((err) => { if (!stopped) el.textContent = `The Zones pane could not start: ${err.message}`; });
    return () => { stopped = true; stop?.(); };
  },
};

/** Draw the pane into el with the template tag tpl. Returns dispose. */
function mountPane(tpl, el, { session, ui }) {
  const pick = (master, id) => {
    if (session.state.master !== master) session.canvas.setMaster(master);
    session.canvas.setSelection([id]);
  };
  function Pane() {
    const sections = createMemo(() => zonesModel(ui.font(), ui.glyph(), ui.master()));
    return tpl`
      <For each=${sections}>${(sec) => {
        const m = typeof sec === 'function' ? sec() : sec;
        return tpl`<section data-zones-master=${m.master}>
          <h3>${m.inView ? `${m.name} (in view)` : m.name}</h3>
          <Show when=${() => m.zones} fallback=${tpl`<p class="muted small">No overshoot zones in this master. Set them with setMaster (zones).</p>`}>
            <p class="muted small">${m.zones}</p>
            <p class="small" data-zones-counts>${`${m.counts.outside} outside, ${m.counts.inside} inside, ${m.counts.on} on the line`}</p>
            <ul class="plain small">
              <For each=${() => m.rows}>${(row) => {
                const r = typeof row === 'function' ? row() : row;
                return tpl`<li class=${r.place === 'outside' ? 'warn' : ''}><button type="button" class="link-btn" data-zone-node=${r.id} onClick=${() => pick(m.master, r.id)}>${r.id}</button> y ${r.y}, ${r.words}</li>`;
              }}</For>
            </ul>
          </Show>
        </section>`;
      }}</For>`;
  }
  el.textContent = '';
  return render(Pane, el);
}
