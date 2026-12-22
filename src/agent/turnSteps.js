// The undo steps of one answer (docs/design/undo-authors.md, "Undo a turn"): which ones undo or redo takes
// together, and what the chat's line under an answer says. A step the agent landed while it answered carries
// the request's number in turn; one the person accepted from a proposal the answer made carries it in proposedIn,
// so its glyphs can be marked, but it is the person's step and undoing the answer leaves it. Pure reads of the
// session's stacks; history in commitTools.js moves the steps.

/** @typedef {{ label: string, turn?: number, proposedIn?: number }} TurnStep an undo step, as far as this file reads it */

/** A step the agent undid in an answer: the answer's number, and the step. @typedef {{ turn: number, entry: TurnStep }} Undid */

/**
 * The session's undo state, as far as the marks and the line under an answer read it. turnMoved is every undo and redo
 * the answers made of a step not their own, in order (session.js keeps it); what the person moves is not in it.
 * @template {TurnStep} T
 * @typedef {{ undoStack?: readonly T[], turnMoved?: readonly { turn: number, entry: T, action: 'undo' | 'redo' }[] }} TurnStacks
 */

/**
 * The others' steps that are now as one answer left them, and what it did to each. An answer that put a
 * step back as it found it did nothing to it, so the answer before it still counts; a step a later answer left the
 * other way, or one the person has moved since, is not here, until they put it back as the answers left it.
 * @template {TurnStep} T
 * @param {TurnStacks<T>} state
 * @param {number} turn
 * @returns {{ entry: T, action: 'undo' | 'redo' }[]}
 */
function heldMoves({ undoStack = [], turnMoved = [] }, turn) {
  /** @type {Map<T, { turn: number, first: string, last: string, before: any, held: any }>} */
  const steps = new Map();
  for (const m of turnMoved) {
    const was = steps.get(m.entry);
    const now = was?.turn === m.turn ? was : { turn: m.turn, first: m.action, last: m.action, before: was?.held ?? null, held: null };
    now.last = m.action;
    now.held = m.action === now.first ? m : now.before;
    steps.set(m.entry, now);
  }
  const left = [...steps.values()].flatMap(({ last, held }) => (held?.turn === turn && held.action === last ? [held] : []));
  const applied = new Set(left.length ? undoStack : []); // read only when asked: the chat has a line for each answer
  return left.filter((m) => applied.has(m.entry) === (m.action === 'redo'));
}

/**
 * The steps that hold what one answer changed, as the font is now: its own that are applied, those the person accepted
 * from its proposals, and others' that it undid or redid and that are as it left them (heldMoves). A step it took back
 * itself is no change. This is the one place that says which steps are an answer's (the chat and the presence marks
 * read it).
 * @template {TurnStep} T
 * @param {TurnStacks<T>} state
 * @param {number} turn
 * @returns {{ own: T[], accepted: T[], undid: T[], redid: T[] }}
 */
export function answerSteps(state, turn) {
  const { undoStack = [] } = state;
  const held = heldMoves(state, turn);
  const did = (/** @type {'undo' | 'redo'} */ action) => held.filter((m) => m.action === action).map((m) => m.entry);
  return {
    own: undoStack.filter((e) => e.turn === turn),
    accepted: undoStack.filter((e) => e.turn !== turn && e.proposedIn === turn),
    undid: did('undo'),
    redid: did('redo'),
  };
}

/**
 * The steps that hold what the answers from one to the newest changed together, by answer: answerSteps' without those
 * the first of these answers to move them found as they are now. A step one answer undid and a later one redid is no
 * change, nor is one that an answer made and a later one undid. An answer that moved a step and put it back itself is
 * not the first to move it.
 * @template {TurnStep} T
 * @param {TurnStacks<T> & { turns?: number }} state
 * @param {number} from the first answer's number
 * @returns {Map<number, T[]>}
 */
export function stepsSince(state, from) {
  const turns = Array.from({ length: (state.turns ?? 0) - from + 1 }, (_, i) => from + i);
  /** @type {{ entry: T, turn: number, first: 'undo' | 'redo', last: 'undo' | 'redo' }[]} what each answer did to each step, in order */
  const moves = [];
  /** @type {Map<T, typeof moves[number]>} */
  const latest = new Map();
  for (const { turn, entry, action } of state.turnMoved ?? []) {
    if (turn < from) continue;
    const move = latest.get(entry);
    if (move?.turn === turn) { move.last = action; continue; }
    const next = { entry, turn, first: action, last: action };
    latest.set(entry, next);
    moves.push(next);
  }
  /** @type {Map<T, 'undo' | 'redo'>} each step's first move by an answer that did not put it back itself: undone by it, the step was applied before it */
  const first = new Map();
  for (const m of moves) if (m.first === m.last && !first.has(m.entry)) first.set(m.entry, m.first);
  const madeSince = (/** @type {T} */ e) => (e.turn ?? e.proposedIn ?? 0) >= from;
  return new Map(turns.map((turn) => {
    const { own, accepted, undid, redid } = answerSteps(state, turn);
    return [turn, [...own, ...accepted, ...undid.filter((e) => first.get(e) === 'undo' && !madeSince(e)), ...redid.filter((e) => first.get(e) === 'redo' || madeSince(e))]];
  }));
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
 * others' steps that the agent undid in it and that are still undone, or redid and that are still applied
 * (undoing the answer leaves those).
 * @param {TurnStacks<TurnStep> & { redoStack: readonly TurnStep[], turnUndid: readonly Undid[] }} state
 * @param {number} turn
 */
export function turnState(state, turn) {
  const slips = ownSlips(state.turnUndid, turn);
  const { own, undid, redid } = answerSteps(state, turn);
  const labels = (/** @type {TurnStep[]} */ steps) => [...new Set(steps.map((e) => e.label))];
  const undone = state.redoStack.filter((e) => e.turn === turn && !slips.has(e)).length;
  return { applied: own.length, undone, undid: labels(undid), redid: labels(redid) };
}

/**
 * The chat's line under an answer: what it says, and the act its button does (null for no button).
 * @param {ReturnType<typeof turnState>} now
 * @returns {{ text: string, action: 'undo' | 'redo' | null, button: string, note: string }}
 */
export function turnLine({ applied, undone, undid, redid }) {
  const edits = (/** @type {number} */ n) => `${n} edit${n === 1 ? '' : 's'}`;
  const all = (/** @type {string} */ verb, /** @type {number} */ n) => (n === 1 ? verb : `${verb} all`);
  const list = (/** @type {string[]} */ labels) => labels.map((l, i) => `${i ? (i === labels.length - 1 ? ' and ' : ', ') : ''}"${l}"`).join('');
  const did = [{ verb: 'undid', labels: undid, as: 'undone' }, { verb: 'redid', labels: redid, as: 'applied' }].filter((d) => d.labels.length);
  const says = (/** @type {string} */ also, /** @type {(d: typeof did[number]) => string} */ stays) => (did.length ? `The agent ${also}${did.map((d) => `${d.verb} ${list(d.labels)}${stays(d)}`).join(', and ')}` : '');
  if (applied) return { text: edits(applied), action: 'undo', button: all('Undo', applied), note: did.length ? `${says('also ', (d) => `, which ${d.labels.length === 1 ? 'stays' : 'stay'} ${d.as}`)}.` : '' };
  if (undone) return { text: `${edits(undone)} undone`, action: 'redo', button: all('Redo', undone), note: '' };
  return { text: says('', () => '') || 'No edits left to undo', action: null, button: '', note: '' };
}
