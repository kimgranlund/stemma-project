// The Components pane: where the glyph in view is used through components in the
// master in view (issue #62), direct and nested, and the placements it holds
// itself. A host or a source is one click away, and "Back" returns to the glyph,
// master, selection and viewport the designer left. Going and returning only
// change the view: no op, no undo step, the font revision stays.
// A Solid component with html templates (.claude/rules/state.md); the model is
// pure in componentsModel.js. It lives beside Layers rather than inside it,
// because layers.js has its own owner (src/ui/panels/INSTRUCTIONS.md).

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createMemo, createSignal } from '../../vendor/solid/solid-js/solid.js';
import { usesModel, placementsModel, resolveTrail, goToGlyph, goBack } from './componentsModel.js';

// The return trail outlives a mount, so closing and reopening the pane keeps the way back.
// It is this pane's own view state (glyph, master and point ids and a viewport), never font
// data and never a session signal, so it is kept per session here and written only by its
// handlers. Its stops are checked against the font when used, so a reload drops stale ones.
/** @type {WeakMap<object, [() => import('./componentsModel.js').TrailStop[], (v: any) => void]>} */
const trails = new WeakMap();
const trailOf = (session) => {
  if (!trails.has(session)) trails.set(session, /** @type {any} */ (createSignal(/** @type {import('./componentsModel.js').TrailStop[]} */ ([]))));
  return trails.get(session);
};

/** @type {import('./index.js').Panel} */
export default {
  id: 'components',
  label: 'Components',
  railLabel: 'Comp.',
  icon: '⧉',
  title: 'Components: where this glyph is used, and its own placements',
  mount(el, ctx) {
    // html templates need a document when their module loads, and the panel list is imported by
    // node tests, so the template module is loaded here, on first mount (cached after that).
    let stop = null, stopped = false;
    import('../../vendor/solid/html/html.js')
      .then(({ default: html }) => { if (!stopped) stop = mountPane(html.define({ For, Show }), el, ctx); })
      .catch((err) => { if (!stopped) el.textContent = `The Components pane could not start: ${err.message}`; });
    return () => { stopped = true; stop?.(); };
  },
};

/** Draw the pane into el with the template tag tpl. Returns dispose. */
function mountPane(tpl, el, ctx) {
  const { session, ui } = ctx;
  const [trail, setTrail] = trailOf(session);
  const go = (name) => setTrail(goToGlyph(session, trail(), name, ctx.viewport));
  const back = () => setTrail(goBack(session, trail(), ctx.viewport));
  function Pane() {
    const uses = createMemo(() => usesModel(ui.font(), ui.glyph(), ui.master()));
    const placements = createMemo(() => placementsModel(ui.font(), ui.glyph(), ui.master()));
    const backTo = createMemo(() => resolveTrail(ui.font(), trail()).stop);
    return tpl`
      <Show when=${backTo}>
        <p><button type="button" class="link-btn" data-components-back onClick=${back}>${() => `← Back to ${backTo()?.glyph}`}</button></p>
      </Show>
      <h3>Used in</h3>
      <p class="small" data-components-verdict>${() => uses().verdict}</p>
      <ul class="plain small">
        <For each=${() => uses().rows}>${(row) => {
          const r = typeof row === 'function' ? row() : row;
          return tpl`<li><button type="button" class="link-btn" data-host=${r.host} data-placement=${r.placement} onClick=${() => go(r.host)}>${r.host}</button> <code>${r.placement}</code> ${r.via ? `through ${r.via}, ` : ''}${r.where}</li>`;
        }}</For>
      </ul>
      <For each=${() => uses().notes}>${(n) => tpl`<p class="warn small">${typeof n === 'function' ? n() : n}</p>`}</For>
      <h3>${() => `Components in ${ui.glyph()}`}</h3>
      <Show when=${() => placements().length} fallback=${tpl`<p class="muted small">None</p>`}>
        <ul class="plain small">
          <For each=${placements}>${(row) => {
            const p = typeof row === 'function' ? row() : row;
            return tpl`<li><code>${p.id}</code> ${p.exists
              ? tpl`<button type="button" class="link-btn" data-source=${p.base} onClick=${() => go(p.base)}>${p.base}</button>`
              : tpl`<span class="warn">${`${p.base} (missing)`}</span>`} ${p.where}</li>`;
          }}</For>
        </ul>
      </Show>`;
  }
  el.textContent = '';
  return render(Pane, el);
}
