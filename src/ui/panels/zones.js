// The Zones pane: for the glyph in view, in each master, the nodes that sit on a metric line,
// inside its overshoot zone, or just outside it (issue #78). Clicking a node shows that master
// and selects the node; "Show on the canvas" draws the zones of the master in view as bands, a
// dot on each node inside one and a ring on each just outside. Read-only: the zones themselves are set with setMaster (zones), and the
// agent sees the misses through check (code outsideZone). The model is pure in zonesModel.js.

import { createMemo } from '../../vendor/solid/solid-js/solid.js';
import { solidPanel, tpl } from './solid.js';
import { zonesModel } from './zonesModel.js';

/** @type {import('./index.js').Panel} */
export default {
  id: 'zones',
  label: 'Zones',
  icon: 'align-top',
  title: 'Zones: nodes on, inside or outside each master\'s overshoot zones',
  mount: solidPanel(Pane),
};

/** The pane, a Solid component. */
function Pane({ session, ui }) {
  const pick = (master, id) => {
    if (session.state.master !== master) session.canvas.setMaster(master);
    session.canvas.setSelection([id]);
  };
  const sections = createMemo(() => zonesModel(ui.font(), ui.glyph(), ui.master()));
    return tpl`
      <p class="small"><label><input type="checkbox" data-zones-show checked=${ui.showZones}
        onChange=${(e) => session.canvas.setShowZones(e.currentTarget.checked)} /> Show on the canvas</label></p>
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
