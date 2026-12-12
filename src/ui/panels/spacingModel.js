// The Spacing pane's model, pure and free of Solid so node tests can read it (issue #63):
// the occurrence of the glyph in view that the line edits, its neighbours with the kerning of
// each adjacent pair (and which record it comes from), and the glyph's bearings and width in
// the master in view. Editing goes through setSidebearings and setWidth, so every occurrence
// of the glyph in that master follows, and one undo takes a nudge back.

import { layerMetrics, masterById } from '../../core/model.js';
import { explainPair, groupName } from '../../core/kerning.js';

const round = (v) => Math.round(v * 100) / 100;

/** One pair's kerning in a master, in words, with the record that sets it ("exact", "group-glyph" ...). */
function pairOf(master, first, second) {
  if (!first || !second) return null;
  const e = explainPair(master.kerning, master.groups, first, second);
  const from = e.winner ? `${e.winner.scope}: ${[e.winner.first, e.winner.second].map((x) => (x.startsWith('public.kern') ? `@${groupName(x)}` : x)).join(' ')}` : 'no kerning record';
  return { pair: [first, second], value: e.value, from };
}

/**
 * @param {any} font
 * @param {{ index: number, glyph: string, nth: number, of: number, left: string | null, right: string | null, appended?: boolean } | null} occ
 * @param {string} masterId
 * @returns {{ glyph: string, where: string, left: string | null, right: string | null, metrics: { lsb: number | null, rsb: number | null, width: number }, empty: boolean, pairs: { left: any, right: any }, others: number[] } | null}
 */
export function spacingModel(font, occ, masterId, names = []) {
  if (!occ) return null;
  const layer = font.glyphs[occ.glyph]?.layers[masterId];
  const master = masterById(font, masterId);
  if (!layer || !master) return null;
  const m = layerMetrics(layer, font);
  const empty = !m.bounds;
  const where = occ.appended ? `${occ.glyph}, shown after the line` : occ.of > 1 ? `${occ.glyph}, ${occ.nth} of ${occ.of} in the line` : occ.glyph;
  return {
    glyph: occ.glyph, where, left: occ.left, right: occ.right,
    metrics: { lsb: empty ? null : round(m.left), rsb: empty ? null : round(m.right), width: m.width },
    empty,
    pairs: { left: pairOf(master, occ.left, occ.glyph), right: pairOf(master, occ.glyph, occ.right) },
    // The other occurrences of the same glyph, for stepping between them.
    others: names.map((n, i) => (n === occ.glyph ? i : -1)).filter((i) => i >= 0),
  };
}

/**
 * The step a nudge or a typed value makes: setSidebearings for left or right, setWidth for
 * the advance. A value is the new number; delta adds to the current one. Null when the glyph
 * has no ink and a bearing is asked for (its width can still change).
 * @param {{ metrics: { lsb: number | null, rsb: number | null, width: number }, empty: boolean }} model
 * @param {'left' | 'right' | 'width'} side
 * @param {{ value?: number, delta?: number }} change
 * @returns {{ op: string, args: Record<string, number> } | null}
 */
export function spacingStep(model, side, { value, delta = 0 }) {
  const now = side === 'left' ? model.metrics.lsb : side === 'right' ? model.metrics.rsb : model.metrics.width;
  if (side !== 'width' && (model.empty || now === null)) return null;
  const next = value ?? now + delta;
  if (!Number.isFinite(next)) return null;
  return side === 'width' ? { op: 'setWidth', args: { width: Math.max(0, next) } } : { op: 'setSidebearings', args: { [side]: next } };
}

/** The nudge a key makes in a field: ArrowUp/ArrowDown by 1, by 10 with Shift; else 0. */
export function keyNudge(key, shift) {
  const unit = shift ? 10 : 1;
  return key === 'ArrowUp' ? unit : key === 'ArrowDown' ? -unit : 0;
}
