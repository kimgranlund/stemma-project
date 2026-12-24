// The Kerning pane (#72): the gap picked in Proof, explained in every master. For each master
// it lists the first glyph's right group, the second glyph's left group, the four candidate
// records strongest first with the value each holds, and the one that wins. Below it, every pair
// of the master in view, searchable and sortable; a value typed or a pair deleted there runs
// setKerningPair or deleteKerningPair (kernPairSteps) for that master through the session's edit,
// one undo step each.

import { createEffect, createMemo, createSignal, onCleanup } from '../../vendor/solid/solid-js/solid.js';
import { explainPair, groupName } from '../../core/kerning.js';
import { glyphNameOf } from '../../core/ids.js';
import { masterOfTarget } from '../../core/model.js';
import { fieldValue, solidPanel, tpl } from './solid.js';

/** @import { Font } from '../../core/types.js' */

const SCOPES = { exact: 'Exception', glyphGroup: 'Glyph, group', groupGlyph: 'Group, glyph', groupGroup: 'Groups' };
/** @param {string | null} k */
const side = (k) => (k == null ? '—' : k.startsWith('public.kern') ? `@${groupName(k)}` : k);
/** @param {number | null | undefined} v */
const num = (v) => (v == null ? '—' : v < 0 ? `−${Math.abs(v)}` : String(v));

/**
 * The pane's content for a picked gap ({ ids } as the session stores it, or { pair } by name), as
 * plain text per master; null when no gap between two letters is picked. Pure, so tests read it
 * without a DOM.
 * @param {Font} font
 * @param {{ ids?: string[], pair?: (string | null)[] } | null | undefined} gap
 * @param {{ kerningShown?: boolean }} [options]
 */
export function kerningModel(font, gap, { kerningShown = true } = {}) {
  const pair = gap?.pair ?? gap?.ids?.map((id) => glyphNameOf(font, id));
  if (!pair || !pair[0] || !pair[1]) return null;
  const [l, r] = /** @type {[string, string]} */ (pair);
  return {
    pair: `${l} | ${r}`,
    kerningShown,
    masters: font.masters.map((m) => {
      const e = explainPair(m.kerning, m.groups, l, r);
      return {
        id: m.id,
        title: `${m.name}: ${e.winner ? num(e.value) : 'not kerned'}`,
        groups: `Right group of ${l}: ${e.rightGroup ? groupName(e.rightGroup) : 'none'} · left group of ${r}: ${e.leftGroup ? groupName(e.leftGroup) : 'none'}`,
        ambiguous: e.ambiguous.map((a) => `${a.glyph} is in ${a.groups.length} ${a.side} groups (${a.groups.map(groupName).join(', ')})`),
        candidates: e.candidates.map((c) => ({
          scope: SCOPES[c.scope],
          pair: `${side(c.first)} ${side(c.second)}`,
          value: c.value === undefined ? null : num(c.value),
          missing: c.value === undefined ? (c.missing || 'none') : null,
          win: e.winner === c,
        })),
      };
    }),
  };
}

/** The ways the pair list sorts, as Glyphs' Kerning window offers them. */
export const PAIR_SORTS = /** @type {const} */ (['left', 'right', 'value']);

/**
 * Every kerning record of one master as rows, filtered and sorted as Glyphs' Kerning window lists them: every
 * pair, searchable, sortable by left, value or right, groups shown with @ (Glyphs 4 Handbook, Spacing & Kerning >
 * Kerning > Kerning Window, read 10 December 2026). query matches either side, any case, and a group by its name
 * or by @name. Sorting by value puts the tightest pair first; ties keep left then right order. Pure.
 * @param {Font} font
 * @param {string} masterId
 * @param {{ query?: string, sort?: string }} [options]
 * @returns {{ id: string, master: string, total: number, rows: KernRow[] }}
 */
export function kerningListModel(font, masterId, { query = '', sort = 'left' } = {}) {
  const m = font.masters.find((x) => x.id === masterId) ?? font.masters[0];
  const all = Object.entries(m.kerning ?? {}).flatMap(([first, seconds]) =>
    Object.entries(seconds).map(([second, value]) => ({ first, second, left: side(first), right: side(second), value, shown: num(value) })));
  const q = query.trim().toLowerCase();
  const rows = q ? all.filter((r) => [r.left, r.right].some((t) => t.toLowerCase().includes(q))) : all;
  const byName = (/** @type {typeof rows[0]} */ a, /** @type {typeof rows[0]} */ b) => a.left.localeCompare(b.left) || a.right.localeCompare(b.right);
  const order = {
    left: byName,
    right: (/** @type {typeof rows[0]} */ a, /** @type {typeof rows[0]} */ b) => a.right.localeCompare(b.right) || a.left.localeCompare(b.left),
    value: (/** @type {typeof rows[0]} */ a, /** @type {typeof rows[0]} */ b) => a.value - b.value || byName(a, b),
  }[sort] ?? byName;
  return { id: m.id, master: m.name, total: all.length, rows: [...rows].sort(order) };
}

/** @typedef {{ first: string, second: string, left: string, right: string, value: number, shown: string }} KernRow */

/**
 * The value typed into a pair's field, or null when it writes nothing (empty, or not a finite number): the field
 * then shows the stored value again instead of writing 0. Fractions are kept, as the ops keep them. Pure.
 * @param {string} text
 * @returns {number | null}
 */
export function parseKernValue(text) {
  const t = String(text ?? '').trim().replace(/^\u2212/, '-');
  if (t === '') return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/**
 * The steps a list row's field (a value) or Delete button (no value) runs, for the one master in view, by id. Pure,
 * so the pane and the tests run the same steps.
 * @param {Pick<KernRow, 'first' | 'second'>} row
 * @param {string} masterId
 * @param {number} [value]
 */
export function kernPairSteps(row, masterId, value) {
  const args = { first: row.first, second: row.second, masters: [masterId] };
  return value === undefined ? [{ op: 'deleteKerningPair', args }] : [{ op: 'setKerningPair', args: { ...args, value } }];
}

/** Rows drawn when the list opens, and added each time its end nears the view (#556). */
export const ROWS_PAGE = 100;

/**
 * The rows to draw: the first limit of them, and as far as the pair that last had focus (held), so an edit that moves it
 * down the list, here or from the agent, keeps its row and the focus in it. Pure.
 * @param {string[]} keys @param {number} limit @param {string | null} held
 */
export function drawnRows(keys, limit, held) {
  return keys.slice(0, Math.max(limit, held === null ? 0 : keys.indexOf(held) + 1));
}

/** A row's key, stable while the pair exists: a row keeps its elements, and focus, when its value changes. */
const rowKey = (/** @type {Pick<KernRow, "first" | "second">} */ r) => `${r.first} ${r.second}`;

/** @type {import('./index.js').Panel} */
export default {
  id: 'kerning',
  label: 'Kerning',
  icon: 'arrows-in-line-horizontal',
  title: 'Kerning: where the picked gap\'s value comes from',
  mount: solidPanel(Pane),
};

/**
 * The pane, a Solid component.
 * @param {import('./index.js').PanelContext} ctx
 */
function Pane({ ui, session, head }) {
  const model = createMemo(() => kerningModel(ui.font(), ui.proofGap(), { kerningShown: ui.proofKerning() }));
  const [query, setQuery] = createSignal('');
  const [sort, setSort] = createSignal('left');
  const list = createMemo(() => kerningListModel(ui.font(), masterOfTarget(ui.master()), { query: query(), sort: sort() }));
  // The section's header carries the scope: the master whose pairs the list shows.
  createEffect(() => list().master, (/** @type {string} */ t) => head?.setCount(t));
  /** @param {any} name @param {any} [count] */
  const Head = (name, count = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;
  const SORT_LABELS = { left: 'Left', right: 'Right', value: 'Value' };
  // Kerning ops work on the font, not a glyph, so they go through the session's edit, as the Grid's bar does. The
  // note line says what happened: applied, waiting in Decisions (a caller that must propose), or refused.
  const [note, setNote] = createSignal(/** @type {{ text: string, warn: boolean } | null} */ (null));
  /** @returns {boolean} true when the font changed */
  const commit = (/** @type {any[]} */ steps, /** @type {string} */ why) => {
    try {
      const r = session.act('edit', { steps, why });
      if (r?.proposal) { setNote({ text: `Waiting in Decisions: ${r.reason}.`, warn: false }); return false; }
      setNote({ text: r?.warnings?.length ? r.warnings.join(' · ') : `${why}.`, warn: !!r?.warnings?.length });
      return true;
    } catch (err) { setNote({ text: err instanceof Error ? err.message : String(err), warn: true }); return false; }
  };
  // What the last text typed is for: a change can come after another master or font is in view (#951). Taken anew at each
  // input, with its text: Chromium also fires a change for a value the field was reset to, which nobody typed.
  /** @type {{ history: any[], master: string, text: string } | null} */
  let typedFor = null;
  /** The master to write a typed value in, or null when its font was closed, its pair is gone or the field was reset. @param {KernRow} r @param {string} text */
  const typedIn = (r, text) => {
    const at = typedFor ?? { history: session.state.undoStack, master: list().id, text };
    typedFor = null;
    const kerning = at.text === text && at.history === session.state.undoStack ? session.font.masters.find((/** @type {any} */ m) => m.id === at.master)?.kerning : null;
    return kerning?.[r.first]?.[r.second] === undefined ? null : at.master;
  };
  // Rows are keyed by pair, so an edited row keeps its elements and focus, also when the value sort moves it: the
  // field never refocuses, so an edit left by a click elsewhere leaves focus where the click put it (the chat, the page). A
  // row that goes (Delete) drops focus to the page, so Delete alone refocuses: the next row's Delete, and only while
  // focus is still on the page (scripts/panels-smoke.cjs drives each case).
  const keys = createMemo(() => list().rows.map(rowKey));
  const byKey = createMemo(() => new Map(list().rows.map((r) => [rowKey(r), r])));
  // A font can hold thousands of pairs, and every row costs time to build, so the list starts with a page of rows and
  // grows as its end nears the view. A row once drawn stays until the search or the sort changes.
  const [limit, setLimit] = createSignal(ROWS_PAGE);
  const [held, setHeld] = createSignal(/** @type {string | null} */ (null));
  const drawn = createMemo(() => drawnRows(keys(), limit(), held()));
  const restart = () => { setLimit(ROWS_PAGE); setHeld(null); };
  /** Holds the row focus moves to; the rows drawn for the one before it stay. @param {FocusEvent} e */
  const hold = (e) => {
    const key = /** @type {Element} */ (e.target).closest('tr')?.getAttribute('data-kern-key');
    if (!key) return;
    setLimit(Math.max(limit(), drawn().length));
    setHeld(key);
  };
  /** @type {HTMLElement | null} */
  let end = null;
  /** @type {IntersectionObserver | null} */
  let watching = null;
  // Observed again after each draw: an observer reports once when it starts, so a page that does not fill the view asks for the next.
  createEffect(() => drawn().length < keys().length && [drawn().length], (/** @type {number[] | false} */ more) => {
    watching?.disconnect();
    if (!more || !end) return;
    watching = new IntersectionObserver((seen) => { if (seen.some((x) => x.isIntersecting)) setLimit(more[0] + ROWS_PAGE); }, { root: end.closest('.pane-body'), rootMargin: '600px 0px' });
    watching.observe(end);
  });
  onCleanup(() => watching?.disconnect());
  /** @param {Element} from @param {string} key @param {'value' | 'delete'} act @param {number} [fallbackIndex] */
  const refocus = (from, key, act, fallbackIndex) => {
    const root = from.closest('[data-kerning-list]');
    setTimeout(() => {
      // Only focus the page dropped: focus the person moved elsewhere (the chat, the canvas) stays there.
      if (!root?.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
      const rows = [...root.querySelectorAll('tr[data-kern-key]')];
      const row = rows.find((tr) => tr.getAttribute('data-kern-key') === key) ?? (fallbackIndex === undefined ? null : rows[Math.min(fallbackIndex, rows.length - 1)]);
      /** @type {HTMLElement | null} */ (row?.querySelector(`[data-act="${act}"]`) ?? root.querySelector('input[type="search"]'))?.focus();
    }, 0);
  };
  /** @template T @param {T | (() => T)} x @returns {T} */
  const item = (x) => (typeof x === 'function' ? /** @type {() => T} */ (x)() : x);
  return tpl`
    <div class="section-head"><h3><span class="section-title">Picked gap</span></h3><span class="section-count" data-kerning-pair>${() => model()?.pair ?? ''}</span></div>
    <Show when=${model} fallback=${tpl`<div class="empty-state"><p>Pick the gap between two letters in Proof (click between them) to see where its kerning comes from.</p></div>`}>
      <Show when=${() => !model()?.kerningShown}><p class="muted small">Proof is drawn without kerning.</p></Show>
      <For each=${() => model()?.masters ?? []}>${(x) => {
        const m = item(x);
        return tpl`<section data-kerning-master=${m.id}>
          <div class="section-head"><h3><span class="section-title">${m.title}</span></h3></div>
          <p class="small muted">${m.groups}</p>
          <Show when=${m.ambiguous.length > 0}>
            <ul class="plain"><For each=${m.ambiguous}>${(a) => tpl`<li class="warn small">${item(a)}</li>`}</For></ul>
          </Show>
          <ul class="plain kern-candidates">
            <For each=${m.candidates}>${(y) => {
              const c = item(y);
              return tpl`<li class="pane-row" data-candidate aria-current=${c.win ? 'true' : undefined} title=${c.win ? 'This record wins' : c.missing ?? ''}><span class="row-name">${c.scope}</span><code class="row-value">${c.pair}</code><span class="row-value">${c.value ?? 'none'}</span><Show when=${c.win}><span class="visually-hidden"> wins</span></Show></li>`;
            }}</For>
          </ul>
        </section>`;
      }}</For>
      <p class="small muted">Strongest first: an exception beats glyph-group, group-glyph and group pairs. A stored 0 wins; "none" means no record.</p>
    </Show>
    <section data-kerning-list>
      ${Head('Pairs', () => String(list().total || ''))}
      <label class="field-in kern-find"><span class="field-label">Find</span><input type="search" aria-label="Find pairs by either side; @name for a group" placeholder="glyph or @group" value=${query} onInput=${(e) => { restart(); setQuery(e.currentTarget.value); }}
        onKeyDown=${(e) => { if (e.key === 'Escape' && !e.isComposing && e.currentTarget.value) { e.preventDefault(); e.currentTarget.value = ''; restart(); setQuery(''); } }} /></label>
      <p class=${() => (note()?.warn ? 'warn small' : 'muted small')} role="status" aria-live="polite" data-kern-note>${() => note()?.text ?? ''}</p>
      <Show when=${() => list().rows.length > 0} fallback=${tpl`<div class="empty-state"><p>${() => (list().total ? 'No pair matches.' : 'No kerning in this master yet.')}</p></div>`}>
        <table class="kern-list" aria-rowcount=${() => String(keys().length + 1)}>
          <thead><tr>${PAIR_SORTS.map((k) => tpl`<th scope="col" class=${k === 'value' ? 'num' : ''} aria-sort=${() => (sort() === k ? 'ascending' : undefined)}><button type="button" data-sort=${k} title=${`Sort by ${k}`} onClick=${() => { restart(); setSort(k); }}>${SORT_LABELS[k]}</button></th>`)}<th scope="col"><span class="visually-hidden">Delete</span></th></tr></thead>
          <tbody onFocusIn=${hold}>
          <For each=${drawn}>${(/** @type {string} */ k) => {
            const key = item(k);
            const r = /** @type {KernRow} */ (byKey().get(key));
            const pair = `${r.left} ${r.right}`;
            const stored = fieldValue(() => byKey().get(key)?.value ?? r.value, () => [list().id, session.state.undoStack]);
            return tpl`<tr data-kern-key=${key} data-kern-pair=${pair}><td><code>${r.left}</code></td><td><code>${r.right}</code></td>
              <td class="num"><input type="number" step="any" size="5" data-act="value" aria-label=${`Kerning of ${pair}`} value=${stored}
                onInput=${(e) => { typedFor = { history: session.state.undoStack, master: list().id, text: e.currentTarget.value }; }}
                onChange=${(e) => {
                  const field = e.currentTarget, value = parseKernValue(field.value), master = typedIn(r, field.value);
                  if (value !== null && master !== null) commit(kernPairSteps(r, master, value), `Kern ${pair}`);
                  field.value = String(stored());
                }} /></td>
              <td><button type="button" class="icon-btn" data-act="delete" title=${`Delete ${pair}`} aria-label=${`Delete ${pair}`} onClick=${(e) => {
                const at = keys().indexOf(key);
                if (commit(kernPairSteps(r, list().id), `Delete kerning ${pair}`)) refocus(e.currentTarget, key, 'delete', at);
              }}><span class="icon icon-x" aria-hidden="true"></span></button></td></tr>`;
          }}</For>
        </tbody></table>
        <div data-kern-end ref=${(/** @type {HTMLElement} */ el) => { end = el; }}></div>
      </Show>
    </section>`;
}
