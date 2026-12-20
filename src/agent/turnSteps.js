// The undo steps of one answer (docs/design/undo-authors.md, "Undo a turn"): which ones undo or redo takes
// together, and what the chat's line under an answer says. A step the agent landed while it answered carries
// the request's number in turn. Pure reads of the session's stacks; history in commitTools.js moves the steps.

/** @typedef {{ label: string, turn?: number }} TurnStep an undo step, as far as this file reads it */

/**
 * How many steps undo (or redo) takes to take back (or bring back) one answer. They must be the next ones,
 * with nothing between them: otherwise it throws, naming the step in the way, and nothing has changed.
 * @param {readonly TurnStep[]} stack the stack the act takes from, its next step last
 * @param {'undo' | 'redo'} action @param {number | true} turn a request's number, or true for the one the next step belongs to
 * @returns {number}
 */
export function turnStepCount(stack, action, turn) {
  const next = stack.at(-1);
  if (!next) throw new Error(`${action}: there is nothing to ${action}.`);
  const n = turn === true ? next.turn : turn;
  if (n == null) throw new Error(`${action} --turn: the next step to ${action}, "${next.label}", is not one the agent made while it answered; use ${action} to take it alone. Nothing was changed.`);
  const first = stack.findIndex((e) => e.turn === n);
  if (first < 0) throw new Error(`${action}: that answer has no step left to ${action}. Nothing was changed.`);
  const inTheWay = stack.slice(first).filter((e) => e.turn !== n).at(-1);
  if (inTheWay) throw new Error(`${action}: "${inTheWay.label}" came after that answer's edits, so ${action} it first. Nothing was changed.`);
  return stack.length - first;
}

/**
 * Where one answer's steps are now: how many are applied, how many are undone and can be redone, and the
 * steps from before it that the agent undid in it and that are still undone (undoing the answer leaves those).
 * @param {{ undoStack: readonly TurnStep[], redoStack: readonly TurnStep[], turnUndid: readonly { turn: number, entry: TurnStep }[] }} state
 * @param {number} turn
 */
export function turnState({ undoStack, redoStack, turnUndid }, turn) {
  const count = (/** @type {readonly TurnStep[]} */ stack) => stack.filter((e) => e.turn === turn).length;
  const undid = [...new Set(turnUndid.filter((u) => u.turn === turn && !undoStack.includes(u.entry)).map((u) => u.entry.label))];
  return { applied: count(undoStack), undone: count(redoStack), undid };
}

/**
 * The chat's line under an answer: what it says, and the act its button does (null for no button).
 * @param {ReturnType<typeof turnState>} now
 * @returns {{ text: string, action: 'undo' | 'redo' | null, button: string, note: string }}
 */
export function turnLine({ applied, undone, undid }) {
  const edits = (/** @type {number} */ n) => `${n} edit${n === 1 ? '' : 's'}`;
  const all = (/** @type {string} */ verb, /** @type {number} */ n) => (n === 1 ? verb : `${verb} all`);
  const note = applied && undid.length ? `The agent also undid ${undid.map((l) => `"${l}"`).join(', ')}, which stays undone.` : '';
  if (applied) return { text: edits(applied), action: 'undo', button: all('Undo', applied), note };
  if (undone) return { text: `${edits(undone)} undone`, action: 'redo', button: all('Redo', undone), note };
  return { text: 'No edits left to undo', action: null, button: '', note };
}
