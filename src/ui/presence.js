// Presence marks (docs/design/ui-components.md, "Glyph cells", decision of 21 December 2026; Kim's option A on card
// 3 of docs/design/noise-ui-study.md): what the chat's last answer changed, read from the session's undo state, so a
// cell the list draws again keeps its mark. Pure, so tests read it without a DOM.
//
//   turnMarks(state)   the ids of the glyphs the last answer changed, and whether that answer is still running
//
// The last answer is the newest request the chat sent (state.turns). Its glyphs are those of its steps still on the
// undo stack, and those of the person's earlier steps it undid: a step it took back itself left the stack and is
// not a change. An undo of its steps clears their marks; the next request clears them all.

/** @typedef {{ turn?: number, glyphs?: Record<string, { before?: { id?: string } | null, after?: { id?: string } | null }> }} MarkStep an undo step, as far as this file reads it */

/**
 * The ids of the glyphs an undo step changed: its after record's, or its before record's for a glyph it deleted.
 * @param {MarkStep} step @param {Set<string>} into
 */
function addGlyphIds(step, into) {
  for (const { before, after } of Object.values(step.glyphs ?? {})) {
    const id = after?.id ?? before?.id;
    if (id) into.add(id);
  }
}

/** @typedef {{ turn: number | null, running: boolean, ids: ReadonlySet<string> }} TurnMarks */

/** @type {WeakMap<object, { key: any[], marks: TurnMarks }>} */
const cache = new WeakMap();
const EMPTY = Object.freeze({ turn: null, running: false, ids: Object.freeze(new Set()) });

/**
 * What the last answer changed. Read on every draw of the cells, so it is kept per state object while the stacks'
 * lengths and newest steps, the turn and whether it runs are the same (the stacks are pushed to, never replaced).
 * @param {{ turns?: number, turnRunning?: boolean, undoStack?: readonly MarkStep[],
 *   turnUndid?: readonly { turn: number, entry: MarkStep }[] }} state
 * @returns {TurnMarks}
 */
export function turnMarks(state) {
  const turn = state.turns || null;
  if (turn == null) return EMPTY;
  const undo = state.undoStack ?? [], undid = state.turnUndid ?? [];
  const key = [turn, !!state.turnRunning, undo, undo.length, undo.at(-1), undid, undid.length, undid.at(-1)];
  const hit = cache.get(state);
  if (hit && hit.key.length === key.length && hit.key.every((v, i) => v === key[i])) return hit.marks;
  /** @type {Set<string>} */
  const ids = new Set();
  for (const step of undo) if (step.turn === turn) addGlyphIds(step, ids);
  // The person's steps from before the answer that it undid; its own slips are on the redo stack, not changes.
  for (const u of undid) if (u.turn === turn && u.entry.turn !== turn) addGlyphIds(u.entry, ids);
  const marks = Object.freeze({ turn, running: !!state.turnRunning, ids: Object.freeze(ids) });
  cache.set(state, { key, marks });
  return marks;
}

/** What a marked cell says to a screen reader and in its tooltip, after what it says already. */
export const MARK_NOTE = "Changed in the agent's last answer.";
