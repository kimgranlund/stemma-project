// The Italic pane (issue #85): a derived italic recipe per master or instance,
// its angle, style name and glyph swaps, and a preview of one glyph slanted on
// a private copy. Each form is the same call as the CLI's `derive set`,
// `derive clear` and `derive preview` lines. set and clear go through the
// session's derive tool (session.act), so they are one undo step and a line in
// the session script; list and preview only read (src/store/files.js). A recipe
// is a font setting, saved with the project, and nothing here touches a drawing.

import { escapeHtml } from '../../core/html.js';

/**
 * One row per upright: its recipe (or none) as a form. Pure, so tests can read it without a DOM.
 * @param {{ uprights: { id: string, styleName: string, kind: string, recipe?: any }[], derived: { sourceId: string, styleName: string, styleMap: string }[], problems?: any[], preview?: any, error?: string | null, glyph?: string }} state
 */
export function italicHtml({ uprights, derived, problems = [], preview = null, error = null, glyph = 'H' }) {
  const rows = uprights.map((u) => {
    const r = u.recipe ?? null;
    const d = derived.find((x) => x.sourceId === u.id) ?? null;
    const swaps = (r?.swaps ?? []).map((p) => p.join('=')).join(', ');
    const status = !r ? '<span class="muted">No italic</span>'
      : r.enabled === false ? '<span class="muted">Off: the recipe is kept and nothing is built</span>'
        : `Builds <strong>${escapeHtml(d?.styleName ?? r.styleName)}</strong>${d ? ` <span class="muted">(${escapeHtml(d.styleMap)})</span>` : ''}`;
    return `<li data-target="${escapeHtml(u.id)}">
      <form data-form="set" class="small">
        <p><strong>${escapeHtml(u.styleName)}</strong> <span class="muted">${escapeHtml(u.kind)}</span>: ${status}</p>
        <label>Angle <input name="angle" type="number" step="0.5" min="-45" max="45" size="4" value="${r ? escapeHtml(String(r.angle)) : ''}" placeholder="9" required></label>
        <label>Style name <input name="styleName" size="12" value="${r ? escapeHtml(r.styleName) : ''}" placeholder="${escapeHtml(/^(regular|roman|upright)$/i.test(u.styleName) ? 'Italic' : `${u.styleName} Italic`)}"></label>
        <label>Swaps <input name="swaps" size="16" value="${escapeHtml(swaps)}" placeholder="a=a.italic, zero=zero.slash"></label>
        <label><input name="enabled" type="checkbox" ${r?.enabled === false ? '' : 'checked'}> Build it</label>
        <button type="submit">${r ? 'Update' : 'Add italic'}</button>
        <button type="button" data-act="preview">Preview</button>
        ${r ? '<button type="button" data-act="clear">Clear</button>' : ''}
      </form>
    </li>`;
  }).join('') || '<li class="muted small">No masters or instances to derive from.</li>';
  const probs = problems.map((p) => `<li>${escapeHtml(typeof p === 'string' ? p : p.problem ?? JSON.stringify(p))}</li>`).join('');
  return `
    <p class="small muted">A slanted sibling built at export from one upright; the masters stay upright. Swaps trade drawings, advances and anchors; Unicode values and export flags stay with the names.</p>
    <label class="small">Preview glyph <input data-field="glyph" size="6" value="${escapeHtml(preview?.glyph ?? glyph)}"></label>
    <ul class="plain">${rows}</ul>
    ${probs ? `<h3>Problems</h3><ul class="plain small">${probs}</ul>` : ''}
    ${error ? `<p class="small" role="alert">${escapeHtml(error)}</p>` : ''}
    ${preview ? previewHtml(preview) : ''}`;
}

/** The upright and its slanted copy side by side. The SVGs are built in the store from the model, so they hold no person's text. */
function previewHtml(p) {
  return `
    <section class="small" data-preview>
      <h3>${escapeHtml(p.glyph)} from ${escapeHtml(p.from)} at ${escapeHtml(String(p.angle))}°</h3>
      <div style="display: flex; gap: 8px; height: 120px">${p.svg.upright.replace('<svg ', '<svg style="height: 100%; width: auto" ')}${p.svg.derived.replace('<svg ', '<svg style="height: 100%; width: auto" ')}</div>
      <p class="muted">${escapeHtml(p.note)}</p>
    </section>`;
}

/** The set form's fields as derive's input. Pure. */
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
  icon: '⁄',
  title: 'Italic: derive a slanted sibling from a master or instance at export',
  mount(el, { session, ui }) {
    const files = session.files;
    if (!files) { el.innerHTML = '<p class="muted small">No project store is attached.</p>'; return undefined; }
    const ac = new AbortController(); // P7: the listeners go when the pane closes
    const on = { signal: ac.signal };
    let preview = null;
    let error = null;
    let typedGlyph = null; // the preview glyph the person typed, kept across redraws
    const draw = () => {
      try {
        el.innerHTML = italicHtml({ ...files.derive({ action: 'list' }), preview, error, glyph: typedGlyph ?? session.state.glyph });
      } catch (err) {
        el.innerHTML = `<p class="small" role="alert">${escapeHtml(err.message)}</p>`;
      }
    };
    // A refused change redraws with the error, and the form keeps what the person typed.
    const act = (fn, form = null) => {
      error = null;
      const typed = form ? { target: form.closest('[data-target]')?.getAttribute('data-target'), fields: [...new FormData(form)] } : null;
      try { fn(); } catch (err) { error = err.message; preview = null; }
      draw();
      if (error && typed) {
        const again = el.querySelector(`[data-target="${CSS.escape(typed.target ?? '')}"] form`);
        if (again) {
          for (const input of again.querySelectorAll('input')) {
            const v = typed.fields.find(([k]) => k === input.name);
            if (input.type === 'checkbox') input.checked = Boolean(v); else if (v) input.value = String(v[1]);
          }
        }
      }
    };
    const fieldsOf = (form) => Object.fromEntries(new FormData(form));
    const glyph = () => {
      typedGlyph = /** @type {HTMLInputElement | null} */ (el.querySelector('[data-field="glyph"]'))?.value.trim() || null;
      return typedGlyph ?? session.state.glyph;
    };
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = /** @type {HTMLFormElement} */ (e.target);
      const target = form.closest('[data-target]')?.getAttribute('data-target');
      act(() => session.act('derive', recipeInput(target, fieldsOf(form))), form);
    }, on);
    el.addEventListener('click', (e) => {
      const b = /** @type {HTMLElement} */ (e.target).closest('button[data-act]');
      if (!b) return;
      const form = /** @type {HTMLFormElement} */ (b.closest('form'));
      const target = b.closest('[data-target]')?.getAttribute('data-target');
      if (b.getAttribute('data-act') === 'clear') act(() => { session.act('derive', { action: 'clear', target }); preview = null; });
      else {
        const { swaps, styleName, angle } = recipeInput(target, fieldsOf(form));
        act(() => { preview = files.derive({ action: 'preview', target, glyph: glyph(), angle: angle || 9, swaps, ...(styleName ? { styleName } : {}) }); }, form);
      }
    }, on);
    // A preview is of the font as it was; a change to the font drops it.
    let shownFont = null;
    const stop = ui.effect(() => [ui.font(), ui.glyph()], ([font]) => { if (shownFont && font !== shownFont) preview = null; shownFont = font; draw(); });
    return () => { stop(); ac.abort(); };
  },
};
