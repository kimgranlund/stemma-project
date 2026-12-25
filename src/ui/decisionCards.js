// Decision cards in the chat log: a full card when a decision arrives, a
// one-line link once the talk moves on, and "Decided … Undo" once answered.
// The state is src/ui/decisions.js; this file only draws it and routes clicks
// to the same session calls the Decisions tab and the CLI use.

import { createDecisionTracker } from './decisions.js';
// What the agent hears when the person settles its proposal from a card or the Decisions tab.
export { acceptStatus, agentProposal, decisionReply, hearsLater } from './decisions.js';
import { skillProposalHtml, skillButtonLabel } from './skillProposal.js';
import { escapeHtml } from '../core/html.js';
import { masterOfTarget } from '../core/model.js';
import { beforeAfterHtml, changedView } from '../agent/glyphThumbs.js';

/**
 * @param {{ session: any, chatRoot: HTMLElement, accept: (id: string) => unknown, reject: (id: string) => unknown, showInDecisions?: (id: string) => void, onChange?: (open: number) => void,
 *   ui: { decisions: () => string, log: () => number, font: () => any, master: () => string, effect: (compute: () => any, apply: (v: any) => void) => () => void } }} options
 *   ui is the view state (src/ui/viewState.js); the tracker reads proposals, exports, the log and the undo
 *   stacks, and every change to those changes its decisions, log or font root; a card's drawing also follows the master in view.
 */
export function mountDecisionCards({ session, chatRoot, accept, reject, showInDecisions = () => {}, onChange = () => {}, ui }) {
  const tracker = createDecisionTracker(session);
  const log = chatRoot.querySelector('[data-chat-log]');
  const chips = chatRoot.querySelector('[data-open-chips]');
  const els = new Map();
  let queued = false;
  const ac = new AbortController(); // P7: dispose() stops following the session, and a queued refresh
  const { signal } = ac;

  tracker.seed();

  // Sync after the current task: a proposal reopened from a saved project gets
  // its file id right after it is made, and is then known not to be news.
  const stop = ui.effect(() => [ui.decisions(), ui.log(), ui.font(), ui.master()], () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (!signal.aborted) refresh(); });
  });
  signal.addEventListener('abort', stop, { once: true });

  function refresh() {
    for (const id of tracker.sync()) {
      const el = document.createElement('div');
      el.className = 'decision';
      el.dataset.decision = id;
      log.append(el);
      els.set(id, el);
      log.scrollTop = log.scrollHeight;
    }
    for (const id of els.keys()) draw(id);
    drawChips();
    onChange(tracker.open.length);
  }

  function draw(id) {
    const el = els.get(id);
    const v = tracker.view(id);
    const hadFocus = el.contains(document.activeElement);
    el.className = `decision ${v.size} ${v.status}`;
    if (v.size === 'full' && v.kind === 'skill') {
      el.innerHTML = `
        <div class="decision-kicker muted small">Decision</div>
        <div class="why">${escapeHtml(v.why)}</div>
        ${skillProposalHtml(v.skill)}
        <div class="actions">
          <button type="button" class="primary" data-act="accept">${skillButtonLabel(v.skill)}</button>
          <button type="button" data-act="reject">Reject</button>
          <button type="button" class="link-btn" data-act="show">In Decisions</button>
        </div>`;
    } else if (v.size === 'full') {
      const meta = v.kind === 'export'
        ? `${id} · ${escapeHtml(v.summary?.contents ?? v.format)}`
        : `${id} · ${escapeHtml(v.glyphs.join(', ') || 'no outlines')} · ${v.steps} step${v.steps === 1 ? '' : 's'}`;
      el.innerHTML = `
        <div class="decision-kicker muted small">Decision</div>
        <div class="why">${escapeHtml(v.why)}</div>
        <div class="muted small">${meta}</div>
        ${v.kind === 'export' ? '' : proposalGlyphs(id)}
        ${(v.fields ?? []).map((f) => `<div class="small">${escapeHtml(f)}</div>`).join('')}
        ${v.warnings.map((w) => `<div class="warn small">${escapeHtml(w)}</div>`).join('')}
        <div class="actions">
          <button type="button" class="primary" data-act="accept">${v.kind === 'export' ? 'Accept and download' : v.confirm ? 'Confirm' : 'Apply'}</button>
          <button type="button" data-act="reject">Reject</button>
          <button type="button" class="link-btn" data-act="show">In Decisions</button>
        </div>`;
    } else {
      const action = v.status === 'open'
        ? '<button type="button" class="link-btn" data-act="open">Open</button>'
        : v.canUndo ? '<button type="button" class="link-btn" data-act="undo">Undo</button>'
          : v.undoNote ? `<span class="muted small" title="${escapeHtml(v.undoNote)}">Undo: later edits first</span>` : '';
      el.innerHTML = `<span class="decision-line">${escapeHtml(v.text)}</span>${action}`;
    }
    const on = (act, fn) => { const b = el.querySelector(`[data-act="${act}"]`); if (b) b.onclick = fn; };
    on('accept', () => accept(id));
    on('reject', () => reject(id));
    on('show', () => showInDecisions(id));
    on('open', () => { tracker.expand(id); draw(id); drawChips(); el.querySelector('[data-act="accept"]')?.focus(); });
    on('undo', () => { try { tracker.undo(id); } catch (err) { console.warn(err.message); } });
    // A card that shrank or closed under the keyboard keeps focus on what replaced it.
    if (hadFocus && !el.contains(document.activeElement)) (el.querySelector('button') ?? el).focus?.();
  }

  /**
   * The glyphs a proposal changes, drawn before and after from the proposal's own two fonts (so components and
   * changed masters draw as they would), in the layer in view, or in the master the proposal changes when it
   * leaves the one in view alone (Kim's pick of 18 December 2026).
   */
  function proposalGlyphs(id) {
    const sides = session.proposalFonts(id);
    const names = Object.keys(session.state.proposals.get(id)?.after ?? {});
    if (!sides || !names.length) return '';
    // Only the proposal's own glyphs can differ, so the search walks those, not the whole font.
    const only = (/** @type {any} */ f) => ({ ...f, glyphs: Object.fromEntries(names.filter((n) => f.glyphs[n]).map((n) => [n, f.glyphs[n]])) });
    const drawn = changedView(only(sides.before), only(sides.after), session.state.master);
    if (!drawn) return '';
    const masterLabel = sides.after.masters.length > 1 ? sides.after.masters.find((/** @type {any} */ m) => m.id === masterOfTarget(drawn.target))?.name : undefined;
    return beforeAfterHtml({ ...sides, target: drawn.target, names: drawn.names, escape: escapeHtml, masterLabel, live: (layer, target, font) => session.live(layer, target, font) });
  }

  function drawChips() {
    const open = tracker.open;
    const shrunk = open.filter((id) => tracker.view(id).size === 'link');
    chips.innerHTML = shrunk.length ? `<button type="button" class="chip" title="Show the newest open decision">${open.length} open</button>` : '';
    const b = chips.querySelector('button');
    if (b) b.onclick = () => {
      const id = shrunk.at(-1);
      tracker.expand(id);
      draw(id);
      drawChips();
      const el = els.get(id);
      el.scrollIntoView({ block: 'nearest' });
      el.querySelector('[data-act="accept"]')?.focus();
    };
  }

  return {
    tracker,
    /** P7: stop following the session; a refresh already queued does not run. */
    dispose: () => ac.abort(),
    /** The person sent a message: open cards shrink to links. */
    userSent() { tracker.userSent(); for (const id of els.keys()) draw(id); drawChips(); },
    refresh,
    seed() { tracker.seed(); },
  };
}

