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

import { createMemo, createSignal, onCleanup } from '../../vendor/solid/solid-js/solid.js';
import { solidPanel, tpl } from './solid.js';
import { usesModel, placementsModel, resolveTrail, goToGlyph, goBack, selectedPaths, partName, editWords, offsetSteps, decomposeStep } from './componentsModel.js';
import { layerInView } from '../../core/model.js';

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
  icon: 'puzzle-piece',
  title: 'Components: where this glyph is used, and its own placements',
  mount: solidPanel(Pane),
};

/** The pane, a Solid component. */
function Pane(ctx) {
  const { session, ui } = ctx;
  const [trail, setTrail] = trailOf(session);
  const go = (name) => setTrail(goToGlyph(session, trail(), name, ctx.viewport));
  const back = () => setTrail(goBack(session, trail(), ctx.viewport));
  const [status, setStatus] = createSignal('');
  const run = (fn) => { try { setStatus(fn() ?? ''); } catch (err) { setStatus(err.message); } };
  const layerNow = () => layerInView(session.state.font.glyphs[session.state.glyph], session.state.master);
  // Extract: the closed paths the selection touches become a new glyph, placed back where they were.
  const extract = (input) => run(() => {
    const s = { ...session.state }, { paths, open } = selectedPaths(layerNow(), s.selection);
    if (!paths.length) return open.length ? 'Only closed paths can become a component.' : 'Select a path first.';
    const name = input.value.trim() || partName(s.font, s.glyph);
    const r = session.act('edit', { steps: [{ op: 'convertPathsToComponent', args: { glyph: s.glyph, paths, name } }], why: `Extract ${paths.length} path${paths.length > 1 ? 's' : ''} of ${s.glyph} as ${name}` });
    input.value = '';
    // An edit that makes a glyph shows it; here the designer stays on the host, and the part is
    // one click away in the list above. The moved paths are gone, so the selection empties.
    if (r.applied && session.state.glyph !== s.glyph) session.canvas.setGlyph(s.glyph);
    if (r.applied) session.canvas.setSelection([]);
    return editWords(r) || `${name} made, and placed in ${s.glyph}.${open.length ? ' Open paths stayed.' : ''}`;
  });
  // Offsets: a typed x or y moves the placement by the difference in the master in view;
  // with "All masters" on, every master moves by the same amount.
  // Through tools.edit, so live-bound marks follow the moved placement in the same undo step.
  const offset = (id, axis, text) => run(() => {
    const s = session.state, v = Number(text.trim());
    if (!text.trim()) return '';
    const steps = offsetSteps(s.font, s.glyph, s.master, id, axis, v, s.allMasters);
    if (!steps.length) return '';
    return editWords(session.act('edit', { steps, why: `Move ${id} ${axis} to ${v}${steps.length > 1 ? ' (all masters)' : ''}` }));
  });
  const decompose = (id) => run(() => {
    const s = session.state, d = decomposeStep(s.font, s.glyph, s.master, id);
    if ('problem' in d) return d.problem;
    return editWords(session.act('edit', { steps: [d.step], why: `Decompose ${id}` }));
  });
  const uses = createMemo(() => usesModel(ui.font(), ui.glyph(), ui.master()));
  const placements = createMemo(() => placementsModel(ui.font(), ui.glyph(), ui.master()));
  const placementIds = createMemo(() => placements().map((p) => p.id));
  const backTo = createMemo(() => resolveTrail(ui.font(), trail()).stop);
  const picked = createMemo(() => selectedPaths(layerInView(ui.font().glyphs[ui.glyph()], ui.master()), ui.selection()));
  // A placement's offset as a label-inside field (docs/design/ui-components.md, "Pane anatomy").
  const offsetField = (p, axis) => tpl`<label class="field-in"><span class="field-label">${axis.toUpperCase()}</span>
    <input type="text" inputmode="numeric" value=${() => String(p()[axis])} data-offset=${axis}
      aria-label=${() => `${p().id} ${axis} offset in font units`}
      onKeyDown=${(e) => {
        if (e.key === 'Enter') { offset(p().id, axis, e.currentTarget.value); e.currentTarget.value = String(p()[axis]); }
        // Escape is the field's only while it has a typed value to put back, as in Spacing.
        if (e.key === 'Escape' && !e.isComposing && e.currentTarget.value !== String(p()[axis])) { e.preventDefault(); e.currentTarget.value = String(p()[axis]); }
      }}
      onBlur=${(e) => { e.currentTarget.value = String(p()[axis]); }} /></label>`;
  /** @param {any} name @param {any} [count] */
  const Head = (name, count = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;
  // Back is the section header's action: it returns to the glyph, master, selection and view the designer left. The
  // header is outside this component's root, where Solid's delegated onClick does not reach, so it listens itself.
  const listening = new AbortController();
  onCleanup(() => listening.abort());
  ctx.head?.actions.append(tpl`<button type="button" data-components-back hidden=${() => !backTo()} aria-label=${() => `Back to ${backTo()?.glyph ?? ''}`} title=${() => `Back to ${backTo()?.glyph ?? ''}`} ref=${(/** @type {HTMLElement} */ el) => el.addEventListener('click', back, { signal: listening.signal })}><span class="icon icon-arrow-u-up-left" aria-hidden="true"></span></button>`);
  return tpl`
    ${Head('Used in', () => String(uses().rows.length || ''))}
    <Show when=${() => uses().rows.length} fallback=${tpl`<div class="empty-state"><p data-components-verdict>${() => uses().verdict}</p></div>`}>
      <p class="muted small" data-components-verdict>${() => uses().verdict}</p>
      <ul class="plain">
        <For each=${() => uses().rows}>${(row) => {
          const r = typeof row === 'function' ? row() : row;
          return tpl`<li class="pane-row"><button type="button" class="row-pick" data-host=${r.host} data-placement=${r.placement} title=${`Go to ${r.host}`} onClick=${() => go(r.host)}><span class="row-name">${r.host}</span><span class="row-value">${r.via ? `through ${r.via}, ${r.where}` : r.where}</span><code class="row-value">${r.placement}</code></button></li>`;
        }}</For>
      </ul>
    </Show>
    <For each=${() => uses().notes}>${(n) => tpl`<p class="warn small">${typeof n === 'function' ? n() : n}</p>`}</For>
    ${Head('Placed here', () => String(placements().length || ''))}
    <Show when=${() => placements().length} fallback=${tpl`<div class="empty-state"><p>${() => `No components in ${ui.glyph()}.`}</p></div>`}>
      <ul class="plain placement-list">
        <For each=${placementIds}>${(row) => {
          // Rows are keyed by placement id, so a commit updates a row in place and the field
          // being typed in keeps its focus.
          const id = typeof row === 'function' ? row() : row;
          const p = () => placements().find((x) => x.id === id) ?? { id, base: '', where: '', exists: false, x: 0, y: 0 };
          return tpl`<li class="placement-row" data-placement-row=${id}>
            <div class="pane-row"><Show when=${() => p().exists} fallback=${tpl`<span class="row-name warn">${() => `${p().base} (missing)`}</span>`}><button type="button" class="row-pick" data-source=${() => p().base} title=${() => `Go to ${p().base}`} onClick=${() => go(p().base)}><span class="icon icon-puzzle-piece" aria-hidden="true"></span><span class="row-name">${() => p().base}</span></button></Show><code class="row-value">${id}</code></div>
            <div class="placement-edit">${offsetField(p, 'x')}${offsetField(p, 'y')}
              <button type="button" data-decompose=${id} disabled=${() => !p().exists} title="Replace the component with its outlines" onClick=${() => decompose(id)}>Decompose</button></div></li>`;
        }}</For>
      </ul>
    </Show>
    ${Head('Make a component')}
    <Show when=${() => picked().paths.length} fallback=${tpl`<div class="empty-state"><p>Select closed paths to make them a component.</p></div>`}>
      <form class="extract-row" onSubmit=${(e) => { e.preventDefault(); extract(e.currentTarget.elements.namedItem('part')); }}>
        <label class="field-in"><span class="field-label">Name</span><input name="part" type="text" data-extract-name placeholder=${() => partName(ui.font(), ui.glyph())} aria-label="Name of the new component glyph" /></label>
        <button type="submit" data-extract>${() => `Extract ${picked().paths.length} path${picked().paths.length > 1 ? 's' : ''}`}</button>
      </form>
    </Show>
    <p class="warn small" data-components-status>${status}</p>`;
}
