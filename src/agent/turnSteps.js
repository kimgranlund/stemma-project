// The undo steps of one answer (docs/design/undo-authors.md, "Undo a turn"): which ones undo or redo takes
// together, and what the chat's line under an answer says. A step the agent landed while it answered carries
// the request's number in turn; one the person accepted from a proposal the answer made carries it in proposedIn,
// so its glyphs can be marked, but it is the person's step and undoing the answer leaves it. Pure reads of the
// session's stacks; history in commitTools.js moves the steps.

import { kerningChanges } from '../core/kerning.js';

/** @typedef {{ label: string, turn?: number, proposedIn?: number }} TurnStep an undo step, as far as this file reads it */

/**
 * What an undo step changed, as far as the count of a request reads it.
 * @typedef {{ turn?: number, proposedIn?: number, acceptedBy?: string, glyphs?: Record<string, { before?: { id?: string } | null, after?: { id?: string } | null }>, masters?: MastersChange | null }} CountedStep
 */
/** @typedef {{ before: readonly any[], after: readonly any[] }} MastersChange an edit's masters, before and after it */

/** A step the agent undid in an answer: the answer's number, and the step. @typedef {{ turn: number, entry: TurnStep }} Undid */

/**
 * The session's undo state, as far as the marks and the line under an answer read it. turnMoved is every undo and redo
 * the answers made of a step not their own, in order (session.js keeps it); what the person moves is not in it.
 * @template {TurnStep} T
 * @typedef {{ undoStack?: readonly T[], turnMoved?: readonly { turn: number, entry: T, action: 'undo' | 'redo' }[] }} TurnStacks
 */

/**
 * The answers' undos and redos of each step not their own, in order, without the pairs in which one answer put the step
 * straight back; what then stands side by side can be such a pair too. Two moves the same way with none between mean
 * the person moved the step back between them, so the second is a change of its own, in one answer or two.
 * @template {TurnStep} T
 * @param {readonly { turn: number, entry: T, action: 'undo' | 'redo' }[]} turnMoved
 */
function keptMoves(turnMoved) {
  /** @type {Map<T, { turn: number, entry: T, action: 'undo' | 'redo' }[]>} */
  const steps = new Map();
  for (const m of turnMoved) {
    const kept = steps.get(m.entry) ?? [], top = kept.at(-1);
    if (top && top.turn === m.turn && top.action !== m.action) kept.pop();
    else kept.push(m);
    steps.set(m.entry, kept);
  }
  return [...steps.values()].filter((kept) => kept.length);
}

/**
 * The others' steps that are now as one answer left them, and what it did to each: the last move kept (keptMoves) was
 * that answer's, and nobody has moved the step away since, or it is back.
 * @template {TurnStep} T
 * @param {TurnStacks<T>} state
 * @param {number} turn
 * @param {ReturnType<typeof keptMoves<T>>} moves keptMoves of the state's turnMoved
 * @returns {{ entry: T, action: 'undo' | 'redo' }[]}
 */
function heldMoves({ undoStack = [] }, turn, moves) {
  const left = moves.flatMap((kept) => kept.filter((m, i) => i === kept.length - 1 && m.turn === turn));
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
 * @param {ReturnType<typeof keptMoves<T>>} [moves] keptMoves of the state's turnMoved, for a caller that asks for many answers
 * @returns {{ own: T[], accepted: T[], undid: T[], redid: T[] }}
 */
export function answerSteps(state, turn, moves = keptMoves(state.turnMoved ?? [])) {
  const { undoStack = [] } = state;
  const held = heldMoves(state, turn, moves);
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
 * change, nor is one that an answer made and a later one undid. What an answer did and straight
 * away put back is no move at all (keptMoves).
 * @template {TurnStep} T
 * @param {TurnStacks<T> & { turns?: number }} state
 * @param {number} from the first answer's number
 * @returns {Map<number, T[]>}
 */
export function stepsSince(state, from) {
  const turns = Array.from({ length: (state.turns ?? 0) - from + 1 }, (_, i) => from + i);
  /** @type {Map<T, 'undo' | 'redo'>} each step's first kept move: undone by it, the step was applied before it */
  const first = new Map(keptMoves((state.turnMoved ?? []).filter((m) => m.turn >= from)).map(([m]) => [m.entry, m.action]));
  const madeSince = (/** @type {T} */ e) => (e.turn ?? e.proposedIn ?? 0) >= from;
  const moves = keptMoves(state.turnMoved ?? []); // read once, not for each answer
  return new Map(turns.map((turn) => {
    const { own, accepted, undid, redid } = answerSteps(state, turn, moves);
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

/**
 * The kerning pairs an edit changed, each by its master's id and its glyphs. Those of a master the edit adds are not
 * among them, and a rename between two edits can count one pair twice.
 * @param {MastersChange | null | undefined} masters @returns {string[]}
 */
function pairKeys(masters) {
  if (!masters) return [];
  return masters.after.flatMap((m) => {
    const was = masters.before.find((x) => x.id === m.id);
    if (!was || (was.groups === m.groups && was.kerning === m.kerning)) return [];
    return kerningChanges(was, m).map(({ pair }) => `${m.id} ${pair.join(' ')}`);
  });
}

/** Each step's pairs, worked out once: a step never changes. @type {WeakMap<object, string[]>} */
const pairsOf = new WeakMap();

/** The glyphs a change holds, each by its id, so a renamed one counts once; one the edit creates has none yet, and goes by its name. @param {NonNullable<CountedStep['glyphs']>} glyphs */
const glyphKeys = (glyphs) => Object.entries(glyphs).map(([name, g]) => g.before?.id ?? g.after?.id ?? name);

/**
 * What the agent changed since a request, for the review threshold (docs/design/agent-tool-api.md, 25 December 2026):
 * the applied steps that carry its number or a later one, those it accepted itself among them. The person's steps carry
 * none. One the agent accepted from a proposal made before the request is what the person asked for, not the request's work.
 * @param {{ undoStack?: readonly CountedStep[] }} state @param {number} from the first request's number
 * @returns {{ glyphs: Set<string>, pairs: Set<string> }}
 */
export function editedSince({ undoStack = [] }, from) {
  const glyphs = new Set(), pairs = new Set();
  for (const e of undoStack) {
    if (e.turn == null || e.turn < from || (e.acceptedBy && (e.proposedIn ?? 0) < from)) continue;
    for (const k of glyphKeys(e.glyphs ?? {})) glyphs.add(k);
    let held = pairsOf.get(e);
    if (!held) pairsOf.set(e, held = pairKeys(e.masters));
    for (const k of held) pairs.add(k);
  }
  return { glyphs, pairs };
}

/**
 * What the request a call answers changed already, and what an act adds to that, as decide takes them (src/core/policy.js);
 * null for a call that answers none. A message a card sends goes on with the request before it (marksFrom).
 * @param {{ undoStack?: readonly CountedStep[], marksFrom?: number }} state @param {number | null | undefined} turn the request
 * @param {{ glyphs: NonNullable<CountedStep['glyphs']>, masters?: MastersChange | null }} act
 */
export function requestShare(state, turn, { glyphs, masters = null }) {
  if (turn == null) return null;
  const had = editedSince(state, Math.min(state.marksFrom || turn, turn));
  const added = (/** @type {Set<string>} */ set, /** @type {string[]} */ keys) => new Set(keys.filter((k) => !set.has(k))).size;
  return {
    changed: { glyphs: had.glyphs.size, pairs: had.pairs.size },
    adds: { glyphs: added(had.glyphs, glyphKeys(glyphs)), pairs: added(had.pairs, pairKeys(masters)) },
  };
}

/** Why a replayed act is held: the script says it took its request past the threshold, and no longer by how much. */
export const HELD_FOR_REQUEST = 'the request it was part of had changed as much as lands without review';

/** An act refused because of what its request changed before it, so the script marks it to be refused again (cli.js). */
export class RequestLimit extends Error {
  /** @param {string} message */
  constructor(message) { super(message); this.name = 'RequestLimit'; }
}
