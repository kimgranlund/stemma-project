// Presence marks (docs/design/ui-components.md, "Glyph cells", decisions of 21 December 2026; Kim's option A on card
// 3 of docs/design/noise-ui-study.md): what the chat's last answer changed, read from the session's undo state, so a
// cell the list draws again keeps its mark. Pure, so tests read it without a DOM.
//
//   turnMarks(state)   which glyphs, by id, the last answer changed, and whether the answer that changed each still runs
//
// The last answer is the one to the newest typed request, with the answers to the card messages sent since (a question
// answered, a proposal decided): state.marksFrom to state.turns. What each answer changed is answerSteps' to say
// (src/agent/turnSteps.js). An undo of a step clears its marks; the next typed request clears them all.

import { answerSteps } from '../agent/turnSteps.js';

/** @typedef {{ label: string, turn?: number, proposedIn?: number, glyphs?: Record<string, { before?: { id?: string } | null, after?: { id?: string } | null }> }} MarkStep an undo step, as far as this file reads it */

/** @type {WeakMap<MarkStep, ReadonlySet<string>>} */
const stepIds = new WeakMap();
/**
 * The ids of the glyphs an undo step changed: its after record's, or its before record's for a glyph it deleted. Kept
 * per step, which never changes once it is made, so a new step costs its own glyphs and not the whole answer's.
 * @param {MarkStep} step
 */
function idsOf(step) {
  let ids = stepIds.get(step);
  if (!ids) stepIds.set(step, ids = new Set(Object.values(step.glyphs ?? {}).flatMap(({ before, after }) => after?.id ?? before?.id ?? [])));
  return ids;
}

/** @typedef {'running' | 'ended'} Mark */
/** @typedef {{ of: (id: string | undefined) => Mark | null, ids: () => Set<string> }} TurnMarks of: a glyph's mark; ids: every marked glyph's id */

/** @type {WeakMap<object, { key: any[], marks: TurnMarks }>} */
const cache = new WeakMap();
/** @type {TurnMarks} */
const NONE = Object.freeze({ of: () => null, ids: () => new Set() });

/**
 * What the last answer changed. Read on every draw of the cells, so it is kept per state object while the stacks'
 * lengths and newest steps, the turns and whether one runs are the same (the undo stack is pushed to, never replaced
 * but by a font that opens; the two lists of steps the answers moved are read by identity and length).
 * @param {{ turns?: number, marksFrom?: number, turnRunning?: boolean, undoStack?: readonly MarkStep[],
 *   turnUndid?: readonly { turn: number, entry: MarkStep }[], turnRedid?: readonly { turn: number, entry: MarkStep }[] }} state
 * @returns {TurnMarks}
 */
export function turnMarks(state) {
  const last = state.turns ?? 0;
  if (!last) return NONE;
  const { marksFrom = last, undoStack = [], turnUndid = [], turnRedid = [] } = state;
  const key = [last, marksFrom, !!state.turnRunning, undoStack, undoStack.length, undoStack.at(-1), turnUndid, turnUndid.length, turnUndid.at(-1), turnRedid, turnRedid.length, turnRedid.at(-1)];
  const hit = cache.get(state);
  if (hit && hit.key.every((v, i) => v === key[i])) return hit.marks;
  const setsOf = (/** @type {number} */ turn) => Object.values(answerSteps({ undoStack, turnUndid, turnRedid }, turn)).flat().map(idsOf);
  const now = state.turnRunning ? setsOf(last) : [], before = [];
  for (let turn = marksFrom; turn < last + (state.turnRunning ? 0 : 1); turn++) before.push(...setsOf(turn));
  const marks = Object.freeze({
    of: (/** @type {string | undefined} */ id) => (id == null ? null : now.some((s) => s.has(id)) ? 'running' : before.some((s) => s.has(id)) ? 'ended' : null),
    ids: () => new Set([...now, ...before].flatMap((s) => [...s])),
  });
  cache.set(state, { key, marks });
  return marks;
}

/** What a marked cell says to a screen reader and in its tooltip, after what it says already. */
export const MARK_NOTE = "Changed in the agent's last answer.";
