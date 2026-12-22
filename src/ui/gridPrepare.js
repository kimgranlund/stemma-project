// The Grid's glyph-set bar (#78): add the glyphs of a character set to the open family, with a
// preview of what would be created, what is already there and what clashes, before anything is
// written; and start a new family (one master, a units-per-em and a set) from the same bar.
// Adding is one createGlyphs edit, so one undo step; a new family goes through the files
// service, which refuses over unsaved work unless the person saves first or discards.
// The plan is planGlyphSet in core/unicode.js, which node tests read; the bar draws plain DOM.

import { planGlyphSet } from '../core/unicode.js';
import { escapeHtml } from '../core/html.js';
import { copyNamesText, COPY_NAME_FORMATS } from '../core/text.js';
import { unitsPerEmOf } from '../core/model.js';
import { redrawScope, childController } from './redraw.js';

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
 * @param {{ session: any, signal?: AbortSignal }} opts  signal: the mount's, whose abort disposes the bar
 * @returns {(el: HTMLElement) => void}
 */
export function createGridBar({ session, signal: parent }) {
  // P7: dispose(), or the mount's signal, takes every listener with it. The bar is drawn from
  // scratch, so each drawing's listeners get their own signal, aborted by the next drawing.
  const ac = childController(parent);
  const drawSignal = redrawScope(ac.signal);
  const service = () => session.files ?? null;
  // The bar's own view state, kept across redraws of the Grid.
  const st = { chars: 'A-Z', preview: null, previewRev: null, message: '', form: null, busy: false, copyFormat: 'space', copied: null, copiedRev: null };
  let host = null;
  const redraw = () => { if (host?.isConnected) draw(host); };
  const list = (label, items, cls = '') => (items.length
    ? `<details class="small${cls}"><summary>${items.length} ${label}</summary><p class="grid-bar-list">${items.map(escapeHtml).join(', ')}</p></details>`
    : '');

  function draw(el) {
    host = el;
    // A preview is of the font as it was: after any change (an undo, the agent) it is worked out again.
    if (st.preview && st.previewRev !== session.font.rev) { st.preview = glyphSetPreview(session.font, st.chars); st.previewRev = session.font.rev; }
    // Text the browser would not copy is of one format and one state of the font: drop it once either moves on.
    if (st.copied != null && st.copiedRev !== session.font.rev) st.copied = null;
    const p = st.preview;
    const f = st.form;
    el.innerHTML = `
      <form class="grid-bar-row" data-grid-add>
        <label>Add characters <input name="chars" type="text" size="14" value="${escapeHtml(st.chars)}" aria-label="Characters to add, such as A-Z"></label>
        <button type="submit" data-grid-preview>Preview</button>
        ${p && !p.error && p.missing.length && !p.conflicts.length ? `<button type="button" data-grid-create>Add ${p.missing.length} glyph${p.missing.length === 1 ? '' : 's'}</button>` : ''}
        ${service() ? `<button type="button" data-grid-new aria-expanded="${!!f}">New family…</button>` : ''}
      </form>
      ${p ? `<div class="grid-bar-preview" data-grid-preview-result>${p.error ? `<p class="warn small">${escapeHtml(p.error)}</p>` : `
        <p class="small">${p.missing.length} to create, ${p.existing.length} already there, ${p.conflicts.length} clash${p.conflicts.length === 1 ? '' : 'es'}${p.conflicts.length ? ': nothing is created until they are resolved (renameGlyph or setUnicodes)' : ''}.</p>
        ${list('to create', p.missing)}${list('already there, kept as they are', p.existing)}${list(p.conflicts.length === 1 ? 'clash' : 'clashes', p.conflicts, ' warn')}`}</div>` : ''}
      ${f ? `<form class="grid-bar-new" data-grid-new-form>
        <label>Family <input name="family" type="text" size="14" required value="${escapeHtml(f.family)}"></label>
        <label>Master <input name="master" type="text" size="10" value="${escapeHtml(f.master)}"></label>
        <label>Units per em <input name="upm" type="text" inputmode="numeric" size="5" value="${escapeHtml(f.upm)}"></label>
        <label>Characters <input name="chars" type="text" size="10" value="${escapeHtml(f.chars)}"></label>
        ${f.unsaved ? `<span class="warn small">There are unsaved changes.</span>
          <button type="button" data-grid-new-save>Save, then create</button>
          <button type="button" data-grid-new-discard>Discard them and create</button>`
          : '<button type="submit" data-grid-new-create>Create</button>'}
        <button type="button" data-grid-new-cancel>Cancel</button>
      </form>` : ''}
      <div class="grid-bar-row" data-grid-copy>
        <label>Copy names <select name="format" aria-label="Format of the copied names">${COPY_NAME_FORMATS.map(([k, label]) => `<option value="${k}"${k === st.copyFormat ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select></label>
        <button type="button" data-grid-copy-go>Copy ${Object.keys(session.font.glyphs).length} glyph${Object.keys(session.font.glyphs).length === 1 ? '' : 's'}</button>
      </div>
      ${st.copied != null ? `<label class="grid-bar-copied">The browser did not allow copying; select this text and copy it <textarea readonly rows="3" data-grid-copied>${escapeHtml(st.copied)}</textarea></label>` : ''}
      <p class="small muted" data-grid-bar-message aria-live="polite">${escapeHtml(st.message)}</p>`;
    bind(el);
  }

  function bind(el) {
    // Keyed by the bar's state, not its element: renderGrid makes a new element on every redraw.
    const signal = drawSignal(st);
    const add = el.querySelector('[data-grid-add]');
    // Typed text outlives a redraw of the Grid.
    add.elements.namedItem('chars').addEventListener('input', (e) => { st.chars = e.currentTarget.value; }, { signal });
    add.addEventListener('submit', (e) => {
      e.preventDefault();
      st.chars = add.elements.namedItem('chars').value;
      st.preview = glyphSetPreview(session.font, st.chars);
      st.previewRev = session.font.rev;
      st.message = '';
      redraw();
    }, { signal });
    el.querySelector('[data-grid-create]')?.addEventListener('click', () => {
      const chars = st.chars;
      // Add makes exactly what the preview showed: if the font has moved on, show the new plan instead.
      const now = glyphSetPreview(session.font, chars);
      if (st.previewRev !== session.font.rev || JSON.stringify(now) !== JSON.stringify(st.preview)) {
        st.preview = now; st.previewRev = session.font.rev;
        st.message = 'The font changed since the preview; check it again, then Add.';
        redraw();
        return;
      }
      try {
        // The person saw the preview and pressed Add: that is the review, so the edit is made as a
        // proposal and accepted at once, one undo step, whatever its size.
        const r = session.act('edit', { steps: [{ op: 'createGlyphs', args: { chars } }], why: `Add ${chars}`, propose: true });
        const c = session.act('commit', { proposal: r.proposal });
        st.message = `Added ${c.accepted?.length ?? 0} glyph${c.accepted?.length === 1 ? '' : 's'} (${chars}); one undo takes them back.`;
        st.preview = null;
      } catch (err) {
        st.message = err.message;
        st.preview = glyphSetPreview(session.font, chars);
      }
      redraw();
    }, { signal });
    const copy = el.querySelector('[data-grid-copy]');
    copy.querySelector('select').addEventListener('change', (e) => {
      st.copyFormat = e.currentTarget.value;
      // Removed in place rather than redrawn, so the focus stays on the select.
      if (st.copied != null) { st.copied = null; el.querySelector('.grid-bar-copied')?.remove(); }
    }, { signal });
    copy.querySelector('[data-grid-copy-go]').addEventListener('click', () => {
      // Every glyph in the Grid, in its order: the Grid selects one glyph at a time.
      const names = Object.keys(session.font.glyphs);
      const { text, left } = copyNamesText(session.font, names, st.copyFormat);
      const label = COPY_NAME_FORMATS.find(([k]) => k === st.copyFormat)?.[1].toLowerCase() ?? st.copyFormat;
      const done = `Copied ${names.length} glyph${names.length === 1 ? '' : 's'} (${label})${left ? `; ${left} with no Unicode value ${left === 1 ? 'is' : 'are'} written as "- # name"` : ''}.`;
      // A redraw replaces the bar's controls, so the focus is put back: on the text to copy by hand, or on Copy.
      const refused = () => {
        if (ac.signal.aborted) return;
        st.copied = text; st.copiedRev = session.font.rev; st.message = ''; redraw();
        const box = host?.querySelector('[data-grid-copied]');
        box?.focus(); box?.select();
      };
      const clip = globalThis.navigator?.clipboard;
      if (!clip?.writeText) { refused(); return; }
      clip.writeText(text).then(() => { if (ac.signal.aborted) return; // the bar was disposed while copying
        st.copied = null; st.message = done; redraw(); host?.querySelector('[data-grid-copy-go]')?.focus(); }, refused);
    }, { signal });
    el.querySelector('[data-grid-new]')?.addEventListener('click', () => {
      st.form = st.form ? null : { family: '', master: 'Regular', upm: String(unitsPerEmOf(session.font)), chars: 'A-Z', unsaved: false };
      st.message = '';
      redraw();
      if (st.form) el.querySelector('[data-grid-new-form] [name="family"]')?.focus();
    }, { signal });
    const form = el.querySelector('[data-grid-new-form]');
    if (!form) return;
    for (const name of ['family', 'master', 'upm', 'chars']) form.elements.namedItem(name).addEventListener('input', () => read(), { signal });
    const read = () => {
      const v = (n) => form.elements.namedItem(n).value;
      Object.assign(st.form, { family: v('family'), master: v('master'), upm: v('upm'), chars: v('chars') });
    };
    const create = async ({ save = false, discard = false } = {}) => {
      read();
      if (st.busy) return;
      st.busy = true;
      let ofSave = ''; // what the save says is of the family it saved, and stands whether or not the new one is made
      try {
        if (save) {
          const family = session.font.familyName;
          const { notice } = await service().save();
          if (notice) ofSave = ` · ${family}: ${notice}`;
        }
        const r = await service().newFamily({ familyName: st.form.family, master: st.form.master, unitsPerEm: st.form.upm, chars: st.form.chars, discard });
        st.form = null;
        st.preview = null;
        st.message = `${r.opened}: ${r.created} glyph${r.created === 1 ? '' : 's'} in ${r.masters.join(', ')}. ${r.note}${ofSave}`;
      } catch (err) {
        st.message = `${err.message}${ofSave}`;
      } finally {
        st.busy = false;
      }
      redraw();
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      read();
      // Cancel must leave the work as it is: over unsaved changes, ask how first.
      if (service().dirty()) { st.form.unsaved = true; redraw(); return; }
      create();
    }, { signal });
    form.querySelector('[data-grid-new-save]')?.addEventListener('click', () => create({ save: true }), { signal });
    form.querySelector('[data-grid-new-discard]')?.addEventListener('click', () => create({ discard: true }), { signal });
    form.querySelector('[data-grid-new-cancel]').addEventListener('click', () => { st.form = null; st.message = ''; redraw(); }, { signal });
  }

  return Object.assign(draw, { dispose: () => ac.abort() });
}
