// The Components pane: where the glyph in view is used through components in the
// master in view (issue #62), direct and nested, and the placements it holds
// itself. A host or a source is one click away, and "Back" returns to the glyph,
// master, selection and viewport the designer left. Going and returning only
// change the view: no op, no undo step, the font revision stays.
// A Solid component with html templates (.claude/rules/state.md); the model is
// pure in componentsModel.js. It lives beside Layers rather than inside it,
// because layers.js has its own owner (src/ui/panels/INSTRUCTIONS.md).
// It also edits (#79): extract the selected contours into a new component glyph, move a
// placement by typed offsets, and decompose one. Each is one op through the registry, so one
// undo step; handlers read session.state, not the memos, so they never act on a stale view.

import { render } from '../../vendor/solid/web/web.js';
import { For, Show, createMemo, createSignal } from '../../vendor/solid/solid-js/solid.js';
import { usesModel, placementsModel, resolveTrail, goToGlyph, goBack, selectedPaths, partName, editWords, offsetSteps, decomposeStep } from './componentsModel.js';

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
  const [status, setStatus] = createSignal('');
  const run = (fn) => { try { setStatus(fn() ?? ''); } catch (err) { setStatus(err.message); } };
  const layerNow = () => session.state.font.glyphs[session.state.glyph]?.layers[session.state.master];
  // Extract: the closed paths the selection touches become a new glyph, placed back where they were.
  const extract = (input) => run(() => {
    const s = { ...session.state }, { paths, open } = selectedPaths(layerNow(), s.selection);
    if (!paths.length) return open.length ? 'Only closed contours can become a component.' : 'Select a contour first.';
    const name = input.value.trim() || partName(s.font, s.glyph);
    const r = session.tools.edit([{ op: 'convertPathsToComponent', args: { glyph: s.glyph, paths, name } }], { why: `Extract ${paths.length} contour${paths.length > 1 ? 's' : ''} of ${s.glyph} as ${name}` });
    input.value = '';
    // An edit that makes a glyph shows it; here the designer stays on the host, and the part is
    // one click away in the list above. The moved contours are gone, so the selection empties.
    if (r.applied && session.state.glyph !== s.glyph) session.canvas.setGlyph(s.glyph);
    if (r.applied) session.canvas.setSelection([]);
    return editWords(r) || `${name} made, and placed in ${s.glyph}.${open.length ? ' Open contours stayed.' : ''}`;
  });
  // Offsets: a typed x or y moves the placement by the difference in the master in view;
  // with "All masters" on, every master moves by the same amount.
  // Through tools.edit, so live-bound marks follow the moved placement in the same undo step.
  const offset = (id, axis, text) => run(() => {
    const s = session.state, v = Number(text.trim());
    if (!text.trim()) return '';
    const steps = offsetSteps(s.font, s.glyph, s.master, id, axis, v, s.allMasters);
    if (!steps.length) return '';
    return editWords(session.tools.edit(steps, { why: `Move ${id} ${axis} to ${v}${steps.length > 1 ? ' (all masters)' : ''}` }));
  });
  const decompose = (id) => run(() => {
    const s = session.state, d = decomposeStep(s.font, s.glyph, s.master, id);
    if ('problem' in d) return d.problem;
    return editWords(session.tools.edit([d.step], { why: `Decompose ${id}` }));
  });
  function Pane() {
    const uses = createMemo(() => usesModel(ui.font(), ui.glyph(), ui.master()));
    const placements = createMemo(() => placementsModel(ui.font(), ui.glyph(), ui.master()));
    const placementIds = createMemo(() => placements().map((p) => p.id));
    const backTo = createMemo(() => resolveTrail(ui.font(), trail()).stop);
    const picked = createMemo(() => selectedPaths(ui.font().glyphs[ui.glyph()]?.layers[ui.master()], ui.selection()));
    const offsetField = (p, axis) => tpl`<label class="small">${axis}
      <input type="text" inputmode="numeric" size="5" value=${() => String(p()[axis])} data-offset=${axis}
        aria-label=${`${p().id} ${axis} offset in font units`}
        onKeyDown=${(e) => {
          if (e.key === 'Enter') { offset(p().id, axis, e.currentTarget.value); e.currentTarget.value = String(p()[axis]); }
          if (e.key === 'Escape') e.currentTarget.value = String(p()[axis]);
        }}
        onBlur=${(e) => { e.currentTarget.value = String(p()[axis]); }} /></label>`;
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
          <For each=${placementIds}>${(row) => {
            // Rows are keyed by placement id, so a commit updates a row in place and the field
            // being typed in keeps its focus.
            const id = typeof row === 'function' ? row() : row;
            const p = () => placements().find((x) => x.id === id) ?? { id, base: '', where: '', exists: false, x: 0, y: 0 };
            return tpl`<li class="placement-row" data-placement-row=${id}><code>${id}</code>${' '}<Show when=${() => p().exists} fallback=${tpl`<span class="warn">${() => `${p().base} (missing)`}</span>`}><button type="button" class="link-btn" data-source=${() => p().base} title=${() => `Go to ${p().base}`} onClick=${() => go(p().base)}>${() => p().base}</button></Show>${' '}${() => p().where}
              <span class="placement-edit">${offsetField(p, 'x')}${offsetField(p, 'y')}
                <button type="button" data-decompose=${id} disabled=${() => !p().exists} onClick=${() => decompose(id)}>Decompose</button></span></li>`;
          }}</For>
        </ul>
      </Show>
      <h3>Extract</h3>
      <Show when=${() => picked().paths.length} fallback=${tpl`<p class="muted small">Select closed contours to make them a component.</p>`}>
        <form class="extract-row small" onSubmit=${(e) => { e.preventDefault(); extract(e.currentTarget.elements.namedItem('part')); }}>
          <input name="part" type="text" size="12" data-extract-name placeholder=${() => partName(ui.font(), ui.glyph())} aria-label="Name of the new component glyph" />
          <button type="submit" data-extract>${() => `Extract ${picked().paths.length} contour${picked().paths.length > 1 ? 's' : ''}`}</button>
        </form>
      </Show>
      <p class="warn small" data-components-status>${status}</p>`;
  }
  el.textContent = '';
  return render(Pane, el);
}
