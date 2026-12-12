// The Grid's glyph-set bar (#78): add the glyphs of a character set to the open family, with a
// preview of what would be created, what is already there and what clashes, before anything is
// written; and start a new family (one master, a units-per-em and a set) from the same bar.
// Adding is one createGlyphs edit, so one undo step; a new family goes through the files
// service, which refuses over unsaved work unless the person saves first or discards.
// The preview model is pure, so node tests read it; the bar draws plain DOM.

import { planGlyphSet } from '../core/unicode.js';
import { escapeHtml } from '../core/html.js';

const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * What adding chars to font would do, in words for the bar: { missing, existing, conflicts }
 * as "name U+XXXX" strings, conflicts as sentences; or { error } for a spec that can't be read.
 * @returns {{ missing: string[], existing: string[], conflicts: string[] } | { error: string }}
 */
function glyphSetPreview(font, chars) {
  try {
    const p = planGlyphSet(font, chars);
    return {
      missing: p.missing.map((x) => `${x.name} ${hex(x.cp)}`),
      existing: p.existing.map((x) => `${x.name} ${hex(x.cp)}`),
      conflicts: p.conflicts.map((x) => x.message),
    };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * The bar's drawing function. New family uses the session's files service (newFamily, dirty,
 * save), read on use, since the app attaches it after the scenes; with none it is not offered.
 * @returns {(el: HTMLElement) => void}
 */
export function createGridBar({ session }) {
  const service = () => session.files ?? null;
  // The bar's own view state, kept across redraws of the Grid.
  const st = { chars: 'A-Z', preview: null, message: '', form: null };
  let host = null;
  const redraw = () => { if (host?.isConnected) draw(host); };
  const list = (label, items, cls = '') => (items.length
    ? `<details class="small${cls}"><summary>${items.length} ${label}</summary><p class="grid-bar-list">${items.map(escapeHtml).join(', ')}</p></details>`
    : '');

  function draw(el) {
    host = el;
    const p = st.preview;
    const f = st.form;
    el.innerHTML = `
      <form class="grid-bar-row" data-grid-add>
        <label class="small">Add characters <input name="chars" type="text" size="14" value="${escapeHtml(st.chars)}" aria-label="Characters to add, such as A-Z"></label>
        <button type="submit" data-grid-preview>Preview</button>
        ${p && !p.error && p.missing.length && !p.conflicts.length ? `<button type="button" data-grid-create>Add ${p.missing.length} glyph${p.missing.length === 1 ? '' : 's'}</button>` : ''}
        ${service() ? `<button type="button" data-grid-new aria-expanded="${!!f}">New family…</button>` : ''}
      </form>
      ${p ? `<div class="grid-bar-preview" data-grid-preview-result>${p.error ? `<p class="warn small">${escapeHtml(p.error)}</p>` : `
        <p class="small">${p.missing.length} to create, ${p.existing.length} already there, ${p.conflicts.length} clash${p.conflicts.length === 1 ? '' : 'es'}${p.conflicts.length ? ': nothing is created until they are resolved (renameGlyph or setUnicodes)' : ''}.</p>
        ${list('to create', p.missing)}${list('already there, kept as they are', p.existing)}${list(p.conflicts.length === 1 ? 'clash' : 'clashes', p.conflicts, ' warn')}`}</div>` : ''}
      ${f ? `<form class="grid-bar-new" data-grid-new-form>
        <label class="small">Family <input name="family" type="text" size="14" required value="${escapeHtml(f.family)}"></label>
        <label class="small">Master <input name="master" type="text" size="10" value="${escapeHtml(f.master)}"></label>
        <label class="small">Units per em <input name="upm" type="text" inputmode="numeric" size="5" value="${escapeHtml(f.upm)}"></label>
        <label class="small">Characters <input name="chars" type="text" size="10" value="${escapeHtml(f.chars)}"></label>
        ${f.unsaved ? `<span class="warn small">There are unsaved changes.</span>
          <button type="button" data-grid-new-save>Save, then create</button>
          <button type="button" data-grid-new-discard>Discard them and create</button>`
          : '<button type="submit" data-grid-new-create>Create</button>'}
        <button type="button" data-grid-new-cancel>Cancel</button>
      </form>` : ''}
      <p class="small muted" data-grid-bar-message aria-live="polite">${escapeHtml(st.message)}</p>`;
    bind(el);
  }

  function bind(el) {
    const add = el.querySelector('[data-grid-add]');
    add.addEventListener('submit', (e) => {
      e.preventDefault();
      st.chars = add.elements.namedItem('chars').value;
      st.preview = glyphSetPreview(session.font, st.chars);
      st.message = '';
      redraw();
    });
    el.querySelector('[data-grid-create]')?.addEventListener('click', () => {
      const chars = st.chars;
      try {
        // The person saw the preview and pressed Add: that is the review, so the edit is made as a
        // proposal and accepted at once, one undo step, whatever its size.
        const r = session.tools.edit([{ op: 'createGlyphs', args: { chars } }], { why: `Add ${chars}`, propose: true });
        const c = session.tools.commit(r.proposal);
        st.message = `Added ${c.accepted?.length ?? 0} glyph${c.accepted?.length === 1 ? '' : 's'} (${chars}); one undo takes them back.`;
        st.preview = null;
      } catch (err) {
        st.message = err.message;
        st.preview = glyphSetPreview(session.font, chars);
      }
      redraw();
    });
    el.querySelector('[data-grid-new]')?.addEventListener('click', () => {
      st.form = st.form ? null : { family: '', master: 'Regular', upm: String(session.font.unitsPerEm ?? 1000), chars: 'A-Z', unsaved: false };
      st.message = '';
      redraw();
      if (st.form) el.querySelector('[data-grid-new-form] [name="family"]')?.focus();
    });
    const form = el.querySelector('[data-grid-new-form]');
    if (!form) return;
    const read = () => {
      const v = (n) => form.elements.namedItem(n).value;
      Object.assign(st.form, { family: v('family'), master: v('master'), upm: v('upm'), chars: v('chars') });
    };
    const create = async ({ save = false, discard = false } = {}) => {
      read();
      try {
        if (save) await service().save();
        const r = await service().newFamily({ familyName: st.form.family, master: st.form.master, unitsPerEm: st.form.upm, chars: st.form.chars, discard });
        st.form = null;
        st.preview = null;
        st.message = `${r.opened}: ${r.created} glyph${r.created === 1 ? '' : 's'} in ${r.masters.join(', ')}. ${r.note}`;
      } catch (err) {
        st.message = err.message;
      }
      redraw();
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      read();
      // Cancel must leave the work as it is: over unsaved changes, ask how first.
      if (service().dirty()) { st.form.unsaved = true; redraw(); return; }
      create();
    });
    form.querySelector('[data-grid-new-save]')?.addEventListener('click', () => create({ save: true }));
    form.querySelector('[data-grid-new-discard]')?.addEventListener('click', () => create({ discard: true }));
    form.querySelector('[data-grid-new-cancel]').addEventListener('click', () => { st.form = null; st.message = ''; redraw(); });
  }

  return draw;
}
