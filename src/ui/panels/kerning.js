// The Kerning pane (#72): the gap picked in Proof, explained in every master. For each master
// it lists the first glyph's right group, the second glyph's left group, the four candidate
// records strongest first with the value each holds, and the one that wins. Below it, every pair
// of the master in view, searchable and sortable; a value typed or a pair deleted there runs
// setKerningPair or deleteKerningPair through the session's edit, one undo step each.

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
 * @returns {{ master: string, total: number, rows: { first: string, second: string, left: string, right: string, value: number, shown: string }[] }}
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
  return { master: m.name, total: all.length, rows: [...rows].sort(order) };
}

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
  // Kerning ops work on the font, not a glyph, so they go through the session's edit, as the Grid's bar does;
  // a refusal (a caller that must propose, say) shows where the list is.
  const [problem, setProblem] = createSignal('');
  const commit = (/** @type {any[]} */ steps, /** @type {string} */ why) => {
    try { session.act('edit', { steps, why }); setProblem(''); } catch (err) { setProblem(err instanceof Error ? err.message : String(err)); }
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
      <Show when=${() => problem()}><p class="warn small" aria-live="polite">${problem}</p></Show>
      <Show when=${() => list().rows.length > 0} fallback=${tpl`<p class="muted small">${() => (list().total ? 'No pair matches.' : 'No kerning in this master yet.')}</p>`}>
        <table class="kern-list small"><tbody>
          <For each=${() => list().rows}>${(y) => {
            const r = item(y);
            const pair = `${r.left} ${r.right}`;
            const masters = [list().master];
            return tpl`<tr data-kern-pair=${pair}><td><code>${r.left}</code></td><td><code>${r.right}</code></td>
              <td class="num"><input type="number" step="1" size="5" aria-label=${`Kerning of ${pair}`} value=${r.value}
                onChange=${(e) => { const t = e.currentTarget.value.trim(), value = Number(t); if (t === '' || !Number.isFinite(value)) { e.currentTarget.value = String(r.value); return; } commit([{ op: 'setKerningPair', args: { first: r.first, second: r.second, value, masters } }], `Kern ${pair}`); }} /></td>
              <td><button type="button" aria-label=${`Delete ${pair}`} onClick=${() => commit([{ op: 'deleteKerningPair', args: { first: r.first, second: r.second, masters } }], `Delete kerning ${pair}`)}>Delete</button></td></tr>`;
          }}</For>
        </tbody></table>
      </Show>
    </section>`;
}
