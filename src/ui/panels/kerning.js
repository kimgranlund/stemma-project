// The Kerning pane (#72): the gap picked in Proof, explained in every master. For each master
// it lists the first glyph's right group, the second glyph's left group, the four candidate
// records strongest first with the value each holds, and the one that wins. Below it, every pair
// of the master in view, searchable and sortable; a value typed or a pair deleted there runs
// setKerningPair or deleteKerningPair (kernPairSteps) for that master through the session's edit,
// one undo step each.

import { createMemo, createSignal } from '../../vendor/solid/solid-js/solid.js';
import { explainPair, groupName } from '../../core/kerning.js';
import { glyphNameOf } from '../../core/ids.js';
import { masterOfTarget } from '../../core/model.js';
import { solidPanel, tpl } from './solid.js';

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
function Pane({ ui, session }) {
  const model = createMemo(() => kerningModel(ui.font(), ui.proofGap(), { kerningShown: ui.proofKerning() }));
  const [query, setQuery] = createSignal('');
  const [sort, setSort] = createSignal('left');
  const list = createMemo(() => kerningListModel(ui.font(), masterOfTarget(ui.master()), { query: query(), sort: sort() }));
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
  // Rows are keyed by pair, so an edited row keeps its elements and focus, also when the value sort moves it. A row
  // that goes (Delete) drops focus to the page, so focus goes to the next row's Delete; the field's handler refocuses
  // too, as a guard. Either refocuses only when focus is on the page, never when the person moved it elsewhere, such
  // as the chat composer (scripts/panels-smoke.cjs drives each case).
  const keys = createMemo(() => list().rows.map(rowKey));
  const byKey = createMemo(() => new Map(list().rows.map((r) => [rowKey(r), r])));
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
    <Show when=${model} fallback=${tpl`<p class="muted small">Pick the gap between two letters in Proof (click between them) to see where its kerning comes from.</p>`}>
      <p data-kerning-pair><strong>${() => model()?.pair}</strong><Show when=${() => !model()?.kerningShown}> <span class="muted small">(Proof is drawn without kerning)</span></Show></p>
      <For each=${() => model()?.masters ?? []}>${(x) => {
        const m = item(x);
        return tpl`<section data-kerning-master=${m.id}>
          <h3>${m.title}</h3>
          <p class="small muted">${m.groups}</p>
          <Show when=${m.ambiguous.length > 0}>
            <ul class="plain small"><For each=${m.ambiguous}>${(a) => tpl`<li class="warn">${item(a)}</li>`}</For></ul>
          </Show>
          <table class="kern-candidates small"><tbody>
            <For each=${m.candidates}>${(y) => {
              const c = item(y);
              return tpl`<tr class=${c.win ? 'win' : ''}><th scope="row">${c.scope}</th><td><code>${c.pair}</code></td><td class="num">${c.value ?? tpl`<span class="muted">${c.missing}</span>`}</td><td>${c.win ? 'wins' : ''}</td></tr>`;
            }}</For>
          </tbody></table>
        </section>`;
      }}</For>
      <p class="small muted">Strongest first: an exception beats glyph-group, group-glyph and group pairs. A stored 0 wins; "none" means no record.</p>
    </Show>
    <section data-kerning-list>
      <h3>${() => `Every pair in ${list().master} (${list().total})`}</h3>
      <div class="kern-list-bar">
        <label class="small">Search <input type="search" size="10" aria-label="Find pairs by either side; @name for a group" value=${query} onInput=${(e) => setQuery(e.currentTarget.value)} /></label>
        <label class="small">Sort <select aria-label="Sort the pairs" onChange=${(e) => setSort(e.currentTarget.value)}>${PAIR_SORTS.map((k) => tpl`<option value=${k}>${k}</option>`)}</select></label>
      </div>
      <p class=${() => (note()?.warn ? 'warn small' : 'muted small')} role="status" aria-live="polite" data-kern-note>${() => note()?.text ?? ''}</p>
      <Show when=${() => list().rows.length > 0} fallback=${tpl`<p class="muted small">${() => (list().total ? 'No pair matches.' : 'No kerning in this master yet.')}</p>`}>
        <table class="kern-list small">
          <thead><tr><th scope="col">Left</th><th scope="col">Right</th><th scope="col" class="num">Value</th><th scope="col"><span class="visually-hidden">Delete</span></th></tr></thead>
          <tbody>
          <For each=${keys}>${(/** @type {string} */ k) => {
            const key = item(k);
            const r = /** @type {KernRow} */ (byKey().get(key));
            const pair = `${r.left} ${r.right}`;
            const stored = () => byKey().get(key)?.value ?? r.value;
            return tpl`<tr data-kern-key=${key} data-kern-pair=${pair}><td><code>${r.left}</code></td><td><code>${r.right}</code></td>
              <td class="num"><input type="number" step="any" size="5" data-act="value" aria-label=${`Kerning of ${pair}`} value=${stored}
                onChange=${(e) => {
                  const field = e.currentTarget, value = parseKernValue(field.value);
                  if (value === null || !commit(kernPairSteps(r, list().id, value), `Kern ${pair}`)) field.value = String(stored());
                  refocus(field, key, 'value');
                }} /></td>
              <td><button type="button" data-act="delete" aria-label=${`Delete ${pair}`} onClick=${(e) => {
                const at = keys().indexOf(key);
                if (commit(kernPairSteps(r, list().id), `Delete kerning ${pair}`)) refocus(e.currentTarget, key, 'delete', at);
              }}>Delete</button></td></tr>`;
          }}</For>
        </tbody></table>
      </Show>
    </section>`;
}
