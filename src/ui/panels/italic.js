// The Italic pane (issue #85): a derived italic recipe per master or instance,
// its angle, style name and glyph swaps, and a preview of one glyph slanted on
// a private copy. Each form is the same call as the CLI's `derive set`,
// `derive clear` and `derive preview` lines. set and clear go through the
// session's derive tool (session.act), so they are one undo step and a line in
// the session script; list and preview only read (src/store/files.js). A recipe
// is a font setting, saved with the project, and nothing here touches a drawing.

import { createMemo, createSignal, untrack } from '../../vendor/solid/solid-js/solid.js';
import { solidPanel, tpl } from './solid.js';

/**
 * What derive's list returns, as the pane reads it.
 * @typedef {{ uprights: { id: string, styleName: string, kind: string, recipe?: any }[], derived: { sourceId: string, styleName: string, styleMap: string }[], problems?: any[] }} DeriveList
 */
/** A preview from derive: the upright and its slanted copy as standalone SVGs built from the model. @typedef {{ glyph: string, from: string, angle: number, svg: { upright: string, derived: string }, note: string }} Preview */

/**
 * One row per upright, with its recipe (or none) as the form's values. Pure, so tests read it without a DOM.
 * @param {DeriveList} list
 */
export function italicModel({ uprights, derived, problems = [] }) {
  return {
    rows: uprights.map((u) => {
      const r = u.recipe ?? null;
      const d = derived.find((x) => x.sourceId === u.id) ?? null;
      return {
        id: u.id,
        styleName: u.styleName,
        kind: u.kind,
        /** none: no recipe; off: kept but not built; builds: the derived font's style name and style map */
        status: !r ? { kind: 'none' } : r.enabled === false ? { kind: 'off' } : { kind: 'builds', styleName: d?.styleName ?? r.styleName, styleMap: d?.styleMap ?? null },
        hasRecipe: !!r,
        angle: r ? String(r.angle) : '',
        recipeStyleName: r ? r.styleName : '',
        placeholder: /^(regular|roman|upright)$/i.test(u.styleName) ? 'Italic' : `${u.styleName} Italic`,
        swaps: (r?.swaps ?? []).map((/** @type {string[]} */ p) => p.join('=')).join(', '),
        enabled: r?.enabled !== false,
      };
    }),
    problems: problems.map((p) => (typeof p === 'string' ? p : p.problem ?? JSON.stringify(p))),
  };
}

/**
 * The set form's fields as derive's input. Pure.
 * @param {string | null | undefined} target
 * @param {Record<string, any>} fields
 */
export function recipeInput(target, fields) {
  const swaps = String(fields.swaps ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    action: 'set', target, ...(String(fields.angle ?? '').trim() ? { angle: Number(fields.angle) } : {}), enabled: Boolean(fields.enabled),
    ...(String(fields.styleName ?? '').trim() ? { styleName: String(fields.styleName).trim() } : {}),
    swaps,
  };
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'italic',
  label: 'Italic',
  icon: 'text-italic',
  title: 'Italic: derive a slanted sibling from a master or instance at export',
  mount: solidPanel(Pane),
};

/**
 * A standalone SVG string from the store as a node, sized to the preview row. The store builds it
 * from the model, so it holds no person's text; it is parsed, never set as markup.
 * @param {string} svg
 */
function svgNode(svg) {
  const node = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  node.setAttribute('style', 'height: 100%; width: auto');
  return node;
}

/**
 * The pane, a Solid component.
 * @param {import('./index.js').PanelContext} ctx
 */
function Pane({ session, ui }) {
  const files = session.files;
  if (!files) return tpl`<p class="muted small">No project store is attached.</p>`;
  // A refused change shows its error; the form keeps what the person typed, since the rows only
  // redraw when the font changes. A change made through the pane bumps changed(), so a proposal
  // that leaves the font alone still redraws.
  const [changed, setChanged] = createSignal(0);
  const [error, setError] = createSignal(/** @type {string | null} */ (null));
  // A preview is of the font as it was; a change to the font hides it.
  const [preview, setPreview] = createSignal(/** @type {{ font: any, data: Preview } | null} */ (null));
  const [typedGlyph, setTypedGlyph] = createSignal('');
  const listed = createMemo(() => {
    ui.font(); changed();
    try { return { model: italicModel(files.derive({ action: 'list' })), failed: null }; } catch (err) { return { model: null, failed: err instanceof Error ? err.message : String(err) }; }
  });
  const shown = createMemo(() => { const p = preview(); return p && p.font === ui.font() ? p.data : null; });
  const glyph = () => typedGlyph().trim() || session.state.glyph;
  /** @param {() => void} fn */
  const act = (fn) => {
    setError(null);
    // Only a change that went through redraws the rows; a refused one leaves the typed values where they are.
    try { fn(); setChanged((n) => n + 1); } catch (err) { setError(err instanceof Error ? err.message : String(err)); setPreview(null); }
  };
  /** @param {Event} e @returns {Record<string, any>} */
  const fieldsOf = (e) => Object.fromEntries(new FormData(/** @type {HTMLFormElement} */ (/** @type {HTMLElement} */ (e.currentTarget).closest('form'))));
  /** @param {string} target @param {SubmitEvent} e */
  const submit = (target, e) => { e.preventDefault(); const fields = fieldsOf(e); act(() => session.act('derive', recipeInput(target, fields))); };
  /** @param {string} target */
  const clear = (target) => act(() => { session.act('derive', { action: 'clear', target }); setPreview(null); });
  /** @param {string} target @param {Event} e */
  const showPreview = (target, e) => {
    const { swaps, styleName, angle } = recipeInput(target, fieldsOf(e));
    act(() => setPreview({ font: session.state.font, data: files.derive({ action: 'preview', target, glyph: glyph(), angle: angle || 9, swaps, ...(styleName ? { styleName } : {}) }) }));
  };
  /** @template T @param {T | (() => T)} x @returns {T} */
  const item = (x) => (typeof x === 'function' ? /** @type {() => T} */ (x)() : x);

  return tpl`
    <Show when=${() => listed().model} fallback=${() => tpl`<p class="small" role="alert">${() => listed().failed}</p>`}>
      <p class="small muted">A slanted sibling built at export from one upright; the masters stay upright. Swaps trade drawings, advances and anchors; Unicode values and export flags stay with the names.</p>
      <label>Preview glyph <input data-field="glyph" size="6" value=${() => { const g = ui.glyph(); return untrack(typedGlyph) || g; }}
        onInput=${(/** @type {InputEvent} */ e) => setTypedGlyph(/** @type {HTMLInputElement} */ (e.currentTarget).value)} /></label>
      <ul class="plain">
        <For each=${() => listed().model?.rows ?? []} fallback=${tpl`<li class="empty-state"><p>No masters or instances to derive from.</p></li>`}>${(x) => {
          const u = item(x);
          return tpl`<li data-target=${u.id}>
            <form data-form="set" onSubmit=${(/** @type {SubmitEvent} */ e) => submit(u.id, e)}>
              <p><strong>${u.styleName}</strong> <span class="muted">${u.kind}</span>: <Switch>
                <Match when=${u.status.kind === 'none'}><span class="muted">No italic</span></Match>
                <Match when=${u.status.kind === 'off'}><span class="muted">Off: the recipe is kept and nothing is built</span></Match>
                <Match when=${u.status.kind === 'builds'}>Builds <strong>${u.status.styleName}</strong><Show when=${!!u.status.styleMap}> <span class="muted">(${u.status.styleMap})</span></Show></Match>
              </Switch></p>
              <label>Angle <input name="angle" type="number" step="0.5" min="-45" max="45" size="4" value=${u.angle} placeholder="9" required /></label>
              <label>Style name <input name="styleName" size="12" value=${u.recipeStyleName} placeholder=${u.placeholder} /></label>
              <label>Swaps <input name="swaps" size="16" value=${u.swaps} placeholder="a=a.italic, zero=zero.slash" /></label>
              <label><input name="enabled" type="checkbox" checked=${u.enabled} /> Build it</label>
              <button type="submit">${u.hasRecipe ? 'Update' : 'Add italic'}</button>
              <button type="button" data-act="preview" onClick=${(/** @type {Event} */ e) => showPreview(u.id, e)}>Preview</button>
              <Show when=${u.hasRecipe}><button type="button" data-act="clear" onClick=${() => clear(u.id)}>Clear</button></Show>
            </form>
          </li>`;
        }}</For>
      </ul>
      <Show when=${() => (listed().model?.problems.length ?? 0) > 0}>
        <div class="section-head"><h3><span class="section-title">Problems</span></h3></div>
        <ul class="plain"><For each=${() => listed().model?.problems ?? []}>${(p) => tpl`<li>${item(p)}</li>`}</For></ul>
      </Show>
      <Show when=${error}><p class="small" role="alert">${error}</p></Show>
      <Show when=${shown}>
        <section class="small" data-preview>
          <div class="section-head"><h3><span class="section-title">${() => { const p = shown(); return p ? `${p.glyph} from ${p.from} at ${p.angle}°` : ''; }}</span></h3></div>
          <div style="display: flex; gap: var(--gap-grouped); height: var(--preview-h)">${() => { const p = shown(); return p ? [svgNode(p.svg.upright), svgNode(p.svg.derived)] : []; }}</div>
          <p class="muted">${() => shown()?.note}</p>
        </section>
      </Show>
    </Show>`;
}
