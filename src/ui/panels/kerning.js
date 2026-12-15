// The Kerning pane (#72): the gap picked in Proof, explained in every master. For each master
// it lists the first glyph's right group, the second glyph's left group, the four candidate
// records strongest first with the value each holds, and the one that wins. Read-only: the
// kerning changes through edit (setKerningPair, deleteKerningPair, setKerningGroup).

import { createMemo } from '../../vendor/solid/solid-js/solid.js';
import { explainPair, groupName } from '../../core/kerning.js';
import { glyphNameOf } from '../../core/ids.js';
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
function Pane({ ui }) {
  const model = createMemo(() => kerningModel(ui.font(), ui.proofGap(), { kerningShown: ui.proofKerning() }));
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
    </Show>`;
}
