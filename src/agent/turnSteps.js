// The undo steps of one answer (docs/design/undo-authors.md, "Undo a turn"): which ones undo or redo takes
// together, and what the chat's line under an answer says. A step the agent landed while it answered carries
// the request's number in turn; one the person accepted from a proposal the answer made carries it in proposedIn,
// so its glyphs can be marked, but it is the person's step and undoing the answer leaves it. Pure reads of the
// session's stacks; history in commitTools.js moves the steps.

/** @typedef {{ label: string, turn?: number, proposedIn?: number }} TurnStep an undo step, as far as this file reads it */

/** A step the agent undid in an answer: the answer's number, and the step. @typedef {{ turn: number, entry: TurnStep }} Undid */

/**
 * The steps that hold what one answer changed, as the font is now: its own that are applied, those the person accepted
 * from its proposals, the person's earlier ones it undid, and the undone ones it redid. A step it took back itself is
 * no change. This is the one place that says which steps are an answer's (the chat's line and the presence marks read it).
 * @template {TurnStep} T
 * @param {{ undoStack: readonly T[], turnUndid: readonly { turn: number, entry: T }[], turnRedid: readonly { turn: number, entry: T }[] }} state
 * @param {number} turn
 * @returns {{ own: T[], accepted: T[], undid: T[], redid: T[] }}
 */
export function answerSteps({ undoStack, turnUndid, turnRedid }, turn) {
  const others = (/** @type {readonly { turn: number, entry: T }[]} */ list) => [...new Set(list.filter((u) => u.turn === turn && u.entry.turn !== turn).map((u) => u.entry))];
  return {
    own: undoStack.filter((e) => e.turn === turn),
    accepted: undoStack.filter((e) => e.turn !== turn && e.proposedIn === turn),
    undid: others(turnUndid),
    redid: others(turnRedid),
  };
}

/** The answer's own steps that it took back itself: undoing and redoing the answer leaves those undone. @param {readonly Undid[]} turnUndid @param {number} turn */
const ownSlips = (turnUndid, turn) => new Set(turnUndid.filter((u) => u.turn === turn && u.entry.turn === turn).map((u) => u.entry));

/**
 * How many steps undo (or redo) takes to take back (or bring back) one answer. They must be the next ones,
 * with nothing between them: otherwise it throws, naming the step in the way, and nothing has changed.
 * @param {{ undoStack: readonly TurnStep[], redoStack: readonly TurnStep[], turnUndid: readonly Undid[] }} state
 * @param {'undo' | 'redo'} action @param {number | true} turn a request's number, or true for the one the next step belongs to
 * @returns {number}
 */
export function turnStepCount({ undoStack, redoStack, turnUndid }, action, turn) {
  const stack = action === 'undo' ? undoStack : redoStack;
  const next = stack.at(-1);
  if (!next) throw new Error(`${action}: there is nothing to ${action}.`);
  const n = turn === true ? next.turn : turn;
  if (n == null) throw new Error(`${action} --turn: the next step to ${action}, "${next.label}", is not one the agent made while it answered; use ${action} to take it alone. Nothing was changed.`);
  const slips = action === 'redo' ? ownSlips(turnUndid, n) : new Set();
  const ours = (/** @type {TurnStep} */ e) => e.turn === n && !slips.has(e);
  const first = stack.findIndex(ours);
  if (first < 0) throw new Error(`${action}: that answer has no step left to ${action}. Nothing was changed.`);
  const inTheWay = stack.slice(first).filter((e) => !ours(e)).at(-1);
  if (inTheWay) {
    const what = inTheWay !== next ? `came between that answer's edits, so ${action} step by step`
      : action === 'undo' ? "came after that answer's edits, so undo it first" : "comes before that answer's edits, so redo it first";
    throw new Error(`${action}: "${inTheWay.label}" ${what}. Nothing was changed.`);
  }
  return stack.length - first;
}

/** The script lines undo or redo of an answer writes: as many plain ones as it took, since a replay has no chat and cannot know an answer's steps. @param {{ undo?: any, redo?: any }} result @returns {string[]} */
export const plainLines = ({ undo, redo }) => (undo ?? redo).map(() => (undo ? 'undo' : 'redo'));

/**
 * Where one answer's steps are now: how many are applied, how many are undone and can be redone, and the
 * steps from before it that the agent undid in it and that are still undone (undoing the answer leaves those).
 * @param {{ undoStack: readonly TurnStep[], redoStack: readonly TurnStep[], turnUndid: readonly Undid[], turnRedid: readonly Undid[] }} state
 * @param {number} turn
 */
export function turnState(state, turn) {
  const slips = ownSlips(state.turnUndid, turn);
  const { own, undid } = answerSteps(state, turn);
  const undone = state.redoStack.filter((e) => e.turn === turn && !slips.has(e)).length;
  return { applied: own.length, undone, undid: [...new Set(undid.map((e) => e.label))] };
}

/**
 * The chat's line under an answer: what it says, and the act its button does (null for no button).
 * @param {ReturnType<typeof turnState>} now
 * @returns {{ text: string, action: 'undo' | 'redo' | null, button: string, note: string }}
 */
export function turnLine({ applied, undone, undid }) {
  const edits = (/** @type {number} */ n) => `${n} edit${n === 1 ? '' : 's'}`;
  const all = (/** @type {string} */ verb, /** @type {number} */ n) => (n === 1 ? verb : `${verb} all`);
  const names = undid.map((l) => `"${l}"`).join(', ');
  if (applied) return { text: edits(applied), action: 'undo', button: all('Undo', applied), note: names && `The agent also undid ${names}, which stays undone.` };
  if (undone) return { text: `${edits(undone)} undone`, action: 'redo', button: all('Redo', undone), note: '' };
  return { text: names ? `The agent undid ${names}` : 'No edits left to undo', action: null, button: '', note: '' };
}
