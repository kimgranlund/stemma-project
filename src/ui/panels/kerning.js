// The Kerning pane (#72): the gap picked in Proof, explained in every master. For each master
// it lists the first glyph's right group, the second glyph's left group, the four candidate
// records strongest first with the value each holds, and the one that wins. Read-only: the
// kerning changes through edit (setKerningPair, deleteKerningPair, setKerningGroup).

import { escapeHtml } from '../../core/html.js';
import { explainPair, groupName } from '../../core/kerning.js';
import { glyphNameOf } from '../../core/ids.js';

const SCOPES = { exact: 'Exception', glyphGroup: 'Glyph, group', groupGlyph: 'Group, glyph', groupGroup: 'Groups' };
const side = (k) => (k == null ? '—' : k.startsWith('public.kern') ? `@${groupName(k)}` : k);
const num = (v) => (v == null ? '—' : v < 0 ? `−${Math.abs(v)}` : String(v));

/**
 * The pane's markup for a picked gap: { ids } as the session stores it, or { pair } by name, or null.
 * Pure, so tests can read it without a DOM.
 */
export function kerningHtml(font, gap, { kerningShown = true } = {}) {
  if (gap && !gap.pair) gap = { pair: gap.ids.map((id) => glyphNameOf(font, id)) };
  if (!gap || !gap.pair[0] || !gap.pair[1]) return '<p class="muted small">Pick the gap between two letters in Proof (click between them) to see where its kerning comes from.</p>';
  const [l, r] = gap.pair;
  const rows = font.masters.map((m) => {
    const e = explainPair(m.kerning, m.groups, l, r);
    const cands = e.candidates.map((c) => {
      const win = e.winner === c;
      return `<tr${win ? ' class="win"' : ''}><th scope="row">${SCOPES[c.scope]}</th><td><code>${escapeHtml(side(c.first))} ${escapeHtml(side(c.second))}</code></td><td class="num">${c.value === undefined ? `<span class="muted">${escapeHtml(c.missing ?? 'none')}</span>` : num(c.value)}</td><td>${win ? 'wins' : ''}</td></tr>`;
    }).join('');
    const amb = e.ambiguous.map((a) => `<li class="warn">${escapeHtml(a.glyph)} is in ${a.groups.length} ${a.side} groups (${escapeHtml(a.groups.map(groupName).join(', '))})</li>`).join('');
    return `<h3>${escapeHtml(m.name)}: ${e.winner ? num(e.value) : 'not kerned'}</h3>
      <p class="small muted">Right group of ${escapeHtml(l)}: ${escapeHtml(e.rightGroup ? groupName(e.rightGroup) : 'none')} · left group of ${escapeHtml(r)}: ${escapeHtml(e.leftGroup ? groupName(e.leftGroup) : 'none')}</p>
      ${amb ? `<ul class="plain small">${amb}</ul>` : ''}
      <table class="kern-candidates small"><tbody>${cands}</tbody></table>`;
  }).join('');
  return `<p><strong>${escapeHtml(l)} | ${escapeHtml(r)}</strong>${kerningShown ? '' : ' <span class="muted small">(Proof is drawn without kerning)</span>'}</p>${rows}
    <p class="small muted">Strongest first: an exception beats glyph-group, group-glyph and group pairs. A stored 0 wins; "none" means no record.</p>`;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'kerning',
  label: 'Kerning',
  icon: '⇹',
  title: 'Kerning: where the picked gap\'s value comes from',
  mount(el, { ui }) {
    return ui.effect(() => [ui.font(), ui.proofGap(), ui.proofKerning()], ([font, gap, shown]) => {
      el.innerHTML = kerningHtml(font, gap, { kerningShown: shown });
    });
  },
};
