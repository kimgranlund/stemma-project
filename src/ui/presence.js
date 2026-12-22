// Presence marks (docs/design/ui-components.md, "Glyph cells", decisions of 21 December 2026; Kim's option A on card
// 3 of docs/design/noise-ui-study.md): what the chat's last answer changed, read from the session's undo state, so a
// cell or a row the list draws again keeps its mark.
//
//   turnMarks(state)            pure: which glyphs, by id, the last answer changed, and whether the answer that changed each still runs
//   showMark(el, mark, says)    write a glyph's mark on its cell or its row (the Table's, a find's), with its tooltip and description
//
// The last answer is the one to the newest typed request, with the answers to the card messages sent since (a question
// answered, a proposal decided): state.marksFrom to state.turns. What they changed is stepsSince's to say
// (src/agent/turnSteps.js). An undo of a step clears its marks; the next typed request clears them all.

import { stepsSince } from '../agent/turnSteps.js';

/** @typedef {{ label: string, turn?: number, proposedIn?: number, glyphs?: Record<string, { before?: { id?: string } | null, after?: { id?: string } | null }> }} MarkStep an undo step, as far as this file reads it */

/** @typedef {'running' | 'ended'} Mark */
/** @typedef {{ of: (id: string | undefined) => Mark | null, ids: () => Set<string> }} TurnMarks of: a glyph's mark; ids: every marked glyph's id */

/** What one answer changed: its steps, and for each glyph id how many of them changed it. @typedef {{ steps: Set<MarkStep>, count: Map<string, number> }} Changed */

/** The ids of the glyphs an undo step changed: its after record's, or its before record's for a glyph it deleted. @param {MarkStep} step */
const idsOf = (step) => Object.values(step.glyphs ?? {}).flatMap(({ before, after }) => after?.id ?? before?.id ?? []);

/** Make an answer's record hold these steps, at the cost of the glyphs of the steps that came or went. @param {Changed} changed @param {MarkStep[]} list */
function update({ steps, count }, list) {
  const next = new Set(list);
  for (const step of steps) {
    if (next.has(step)) continue;
    steps.delete(step);
    for (const id of idsOf(step)) { const n = (count.get(id) ?? 0) - 1; if (n > 0) count.set(id, n); else count.delete(id); }
  }
  for (const step of next) {
    if (steps.has(step)) continue;
    steps.add(step);
    for (const id of idsOf(step)) count.set(id, (count.get(id) ?? 0) + 1);
  }
}

/** @type {WeakMap<object, { key: any[], marks: TurnMarks, answers: Map<number, Changed> }>} */
const cache = new WeakMap();
/** @type {TurnMarks} */
const NONE = Object.freeze({ of: () => null, ids: () => new Set() });

/**
 * What the last answer changed. Read on every draw of the cells, so it is kept per state object while the stacks'
 * lengths and newest steps, the turns and whether one runs are the same (the undo stack is pushed to, never replaced
 * but by a font that opens; the list of what the answers moved is only added to). When one of them changed, the record
 * of each answer is brought up to date, not made again, so read the marks and let them go: a later call moves what an
 * earlier result says.
 * @param {import('../agent/turnSteps.js').TurnStacks<MarkStep> & { turns?: number, marksFrom?: number, turnRunning?: boolean }} state
 * @returns {TurnMarks}
 */
export function turnMarks(state) {
  const last = state.turns ?? 0;
  if (!last) return NONE;
  const { marksFrom = last, turnRunning = false } = state;
  const key = [last, marksFrom, turnRunning, ...[state.undoStack, state.turnMoved].flatMap((l) => [l, l?.length, l?.at(-1)])];
  const hit = cache.get(state);
  if (hit && hit.key.every((v, i) => v === key[i])) return hit.marks;
  /** @type {Map<number, Changed>} */
  const answers = new Map();
  for (const [turn, steps] of stepsSince(state, marksFrom)) {
    const changed = hit?.answers.get(turn) ?? { steps: new Set(), count: new Map() };
    update(changed, steps);
    answers.set(turn, changed);
  }
  const now = turnRunning ? answers.get(last)?.count : undefined;
  const before = [...answers.values()].map((a) => a.count).filter((c) => c !== now);
  const marks = Object.freeze({
    of: (/** @type {string | undefined} */ id) => (id == null ? null : now?.has(id) ? 'running' : before.some((c) => c.has(id)) ? 'ended' : null),
    ids: () => new Set([...answers.values()].flatMap((a) => [...a.count.keys()])),
  });
  cache.set(state, { key, marks, answers });
  return marks;
}

/** What a marked cell or row says to a screen reader and in its tooltip, after what it says already. */
export const MARK_NOTE = "Changed in the agent's last answer.";

/**
 * Write a mark on a glyph's cell or row, attributes only and only those that change, so a live region says nothing. The
 * description holds the whole tooltip, the note after it, since a description replaces the title for a screen reader.
 * @param {HTMLElement} el
 * @param {Mark | null} mark
 * @param {string} says  what its tooltip says without the mark, or ''
 */
export function showMark(el, mark, says) {
  const tip = !mark ? says : says ? `${says}. ${MARK_NOTE}` : MARK_NOTE;
  const set = (/** @type {string} */ name, /** @type {string} */ v) => { if ((el.getAttribute(name) ?? '') !== v) { if (v) el.setAttribute(name, v); else el.removeAttribute(name); } };
  set('title', tip);
  set('data-agent-mark', mark ?? '');
  set('aria-description', mark ? tip : '');
}
