// The Decisions tab's list: open edit proposals, export proposals and skill
// proposals, each with Accept (or Confirm) and Reject. The first panel written
// as a Solid component with html templates (docs/design/code-rubric.md,
// section P): it reads the view state's signals and redraws only when the
// open decisions change.

import { render } from '../vendor/solid/web/web.js';
import { For, Show, createMemo } from '../vendor/solid/solid-js/solid.js';
import { tpl } from './panels/solid.js';
import { skillProposalHtml, skillButtonLabel } from './skillProposal.js';
import { renderInline } from '../agent/markdown.js';
import { fieldLines } from '../core/projectFields.js';
import { designspaceLines } from '../agent/designspacePreview.js';

const EMPTY = 'None open. Edits apply directly with undo; edits over 20 glyphs, operations that always ask (overlap removal, export), or edits with --propose wait here for Accept.';

/**
 * Mount the list into root. Returns dispose.
 * @param {{ ui: any, session: any, root: Element, accept: (id: string) => void, acceptExport: (id: string) => void, reject: (id: string) => void, badge: (count: number | null) => void }} opts
 */
export function mountProposals({ ui, session, root, accept, acceptExport, reject, badge }) {
  function Panel() {
    // The decisions root changes when a proposal opens or closes; the records come from the session.
    const exports = createMemo(() => { ui.decisions(); return [...session.state.exports.values()]; });
    const edits = createMemo(() => { ui.decisions(); return [...session.state.proposals.values()]; });
    const count = createMemo(() => edits().length + exports().length);
    return tpl`
      <Show when=${() => count() > 0} fallback=${() => tpl`<p class="muted">${EMPTY}</p>`}>
        <For each=${exports}>${(p) => ExportCard(p)}</For>
        <For each=${edits}>${(p) => EditCard(p)}</For>
      </Show>`;
    function ExportCard(p) {
      if (p.kind === 'skill') {
        return tpl`<div class="proposal" data-proposal=${p.id}>
          <div class="why" ref=${(el) => renderInline(el, p.why)}></div>
          <div class="skill-proposal" innerHTML=${skillProposalHtml(p)}></div>
          <div class="actions"><button class="primary" data-accept-export=${p.id} onClick=${(e) => acceptExport(p.id)}>${skillButtonLabel(p)}</button><button data-reject=${p.id} onClick=${(e) => reject(p.id)}>Reject</button></div>
        </div>`;
      }
      return tpl`<div class="proposal" data-proposal=${p.id}>
        <div class="why" ref=${(el) => renderInline(el, p.why)}></div>
        <div class="muted small">${`${p.id} · ${p.summary.contents} · ${p.summary.glyphs} glyphs, ${p.summary.masters.length} master(s)`}</div>
        ${p.summary.notes.map((n) => tpl`<div class="warn small">${n}</div>`)}
        <div class="actions"><button class="primary" data-accept-export=${p.id} onClick=${(e) => acceptExport(p.id)}>Accept and download</button><button data-reject=${p.id} onClick=${(e) => reject(p.id)}>Reject</button></div>
      </div>`;
    }
    function EditCard(p) {
      return tpl`<div class="proposal" data-proposal=${p.id}>
        <div class="why" ref=${(el) => renderInline(el, p.why)}></div>
        <div class="muted small">${`${p.id} · ${Object.keys(p.after).join(', ') || 'no outlines'} · ${p.steps.length} step(s)`}</div>
        ${fieldLines(session.font, p.fields).map((f) => tpl`<div class="small" data-field>${f}</div>`)}
        ${designspaceLines(p.designspace).map((f) => tpl`<div class="small" data-designspace>${f}</div>`)}
        ${p.warnings.map((w) => tpl`<div class="warn small">${`${w.code}: ${w.message}`}</div>`)}
        <div class="actions"><button class="primary" data-accept=${p.id} onClick=${(e) => accept(p.id)}>${p.personOnly ? 'Confirm' : 'Accept'}</button><button data-reject=${p.id} onClick=${(e) => reject(p.id)}>Reject</button></div>
      </div>`;
    }
  }
  root.textContent = '';
  const dispose = render(Panel, root);
  // The tab's badge counts what waits for the person.
  const offBadge = ui.effect(() => ui.decisions(), () => {
    const n = session.state.proposals.size + session.state.exports.size;
    badge(n || null);
  });
  return () => { offBadge(); dispose(); };
}
