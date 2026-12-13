// Decision cards: the state behind the chat's cards that shrink
// (docs/design/screen-layout.md, "A decision's states in the chat").
//
// A decision is an open proposal or export ($p id) that waits for the person.
// The tracker reads the session's own records (open proposals and exports, the
// log of commits, the undo and redo stacks) and never changes them, so a
// decision closed from the card, the Decisions tab, the CLI or the agent ends
// the same way. No DOM here: this runs in Node tests.
//
//   const t = createDecisionTracker(session);
//   t.sync();            after the session changes; returns the ids of new cards
//   t.userSent();        the person sent a message: open cards shrink to links
//   t.expand(id);        a link's Open: the card shows in full again
//   t.view(id);          what to draw: { status, size, why, ..., canUndo }
//
// Card status: open, decided, partial (some glyphs left out), stale (nothing
// applied: the glyphs changed), rejected, exported, closed (another project
// was opened). A decided card whose undo step was undone reads undone, and
// decided again after a redo.

import { fieldLines } from '../core/projectFields.js';

export function createDecisionTracker(session) {
  const cards = new Map();
  const claimed = new Set(); // undo entries already bound to a card
  const claimedQuiet = new Set(); // ids that never get a card
  let logSeen = 0;

  const s = () => session.state;

  /** Note what is open now without making cards: proposals that were already there, or reopened from a project. */
  function seed() {
    for (const id of openIds()) if (!cards.has(id)) claimedQuiet.add(id);
    logSeen = s().log.length;
  }

  function openIds() {
    return [...s().proposals.keys(), ...s().exports.keys()];
  }

  function describe(id) {
    const p = s().proposals.get(id);
    if (p) return { kind: 'edit', why: p.why, glyphs: Object.keys(p.after), fields: fieldLines(session.font, p.fields), steps: p.steps.length, confirm: !!p.personOnly, warnings: p.warnings.map((w) => `${w.code}: ${w.message}`) };
    const x = s().exports.get(id);
    if (x.kind === 'skill') return { kind: 'skill', why: x.why, action: x.action, name: x.name, glyphs: [], skill: x, warnings: x.notes ?? [] };
    return { kind: 'export', why: x.why, format: x.format, glyphs: [], summary: x.summary, warnings: x.summary?.notes ?? [] };
  }

  /** Bind a decided card to its undo step: the newest unclaimed step with the card's label. */
  function bindEntry(card) {
    const stack = s().undoStack;
    for (let i = stack.length - 1; i >= 0; i--) {
      const e = stack[i];
      if (e.label === card.why && !claimed.has(e)) { claimed.add(e); card.entry = e; return; }
    }
  }

  function sync() {
    const added = [];
    const st = s();
    const log = st.log;
    // Proposals saved with a project come back when it opens (src/store/files.js).
    // They wait in the Decisions tab; a full card in the chat would be news they are not.
    for (let i = logSeen; i < log.length; i++) {
      const e = log[i];
      if (e.tool === 'open') {
        for (const c of cards.values()) if (c.status === 'open') { c.status = 'closed'; c.size = 'link'; }
      }
      if (e.tool !== 'commit') continue;
      const c = cards.get(e.proposal);
      if (!c || c.status !== 'open') continue;
      if (e.rejected) c.status = 'rejected';
      else if (c.kind === 'export') { c.status = 'exported'; c.file = e.accepted?.[0] ?? null; }
      else if (c.kind === 'skill') { c.status = 'saved'; c.file = e.accepted?.[0] ?? null; }
      else {
        c.accepted = e.accepted ?? [];
        c.left = c.glyphs.filter((g) => !c.accepted.includes(g));
        // A change to project fields alone (a family name) accepts no glyph and is still decided.
        const applied = c.accepted.length || e.fields?.length;
        c.status = !applied ? 'stale' : c.left.length ? 'partial' : 'decided';
        if (applied) bindEntry(c);
      }
      c.size = 'link';
    }
    logSeen = log.length;
    const open = new Set(openIds());
    for (const id of open) {
      if (cards.has(id) || claimedQuiet.has(id)) continue;
      const p = st.proposals.get(id);
      if (p?.fileId) { claimedQuiet.add(id); continue; } // reopened from a saved project
      cards.set(id, { id, ...describe(id), status: 'open', size: 'full', entry: null, accepted: null, left: null, file: null });
      added.push(id);
    }
    // Closed with no commit in the log: the project was replaced (loadFont clears proposals).
    for (const c of cards.values()) if (c.status === 'open' && !open.has(c.id)) { c.status = 'closed'; c.size = 'link'; }
    return added;
  }

  /** The person sent a message: every open card shrinks to a one-line link. */
  function userSent() {
    for (const c of cards.values()) if (c.size === 'full') c.size = 'link';
  }

  function expand(id) {
    const c = cards.get(id);
    if (c && c.status === 'open') c.size = 'full';
  }

  function view(id) {
    const c = cards.get(id);
    if (!c) return null;
    let status = c.status;
    let canUndo = false, undoNote = null;
    if (c.entry) {
      const { undoStack, redoStack } = s();
      if (redoStack.includes(c.entry)) status = 'undone';
      canUndo = undoStack.at(-1) === c.entry;
      if (!canUndo && status !== 'undone') undoNote = 'Later edits came after this one: undo those first, or use Changes.';
    }
    return { ...c, status, canUndo, undoNote, text: line(c, status) };
  }

  function line(c, status) {
    const glyphs = (list) => list.join(', ');
    switch (status) {
      case 'open': return `Decision: ${c.why}`;
      case 'decided': return `Decided: ${c.why}`;
      case 'partial': return `Decided for ${glyphs(c.accepted)}: ${c.why} (${glyphs(c.left)} left out)`;
      case 'stale': return `Not applied: ${c.why} (the glyphs changed since)`;
      case 'rejected': return `Rejected: ${c.why}`;
      case 'exported': return `Exported${c.file ? ` ${c.file}` : ''}: ${c.why}`;
      case 'saved': return `${c.action === 'delete' ? 'Deleted' : 'Saved'} skill ${c.name}: ${c.why}`;
      case 'undone': return `Undone: ${c.why}`;
      case 'closed': return `Closed when another project opened: ${c.why}`;
      default: return c.why;
    }
  }

  /** Undo the decision's own step; refused unless it is the newest undo step. */
  function undo(id) {
    const v = view(id);
    if (!v?.canUndo) throw new Error(v?.undoNote ?? `No undo for ${id}`);
    return session.recorded('undo', () => session.tools.history('undo'));
  }

  return {
    seed, sync, userSent, expand, view, undo,
    get ids() { return [...cards.keys()]; },
    /** Ids of cards still waiting, newest last. */
    get open() { return [...cards.values()].filter((c) => c.status === 'open').map((c) => c.id); },
  };
}
