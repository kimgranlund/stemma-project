// The Spacing pane's model, pure and free of Solid so node tests can read it (issue #63):
// the occurrence of the glyph in view that the line edits, its neighbours with the kerning of
// each adjacent pair (and which record it comes from), and the glyph's bearings and width in
// the master in view. Editing goes through setSidebearings and setWidth, so every occurrence
// of the glyph in that master follows, and one undo takes a nudge back.

import { layerMetrics, masterById, settingsOf, layerInView, masterOfTarget } from '../../core/model.js';
import { explainPair, groupName } from '../../core/kerning.js';
import { round2 } from '../../core/geometry.js';
import { componentsAt, standIns, unplaced } from '../../core/interpolate.js';


/** One pair's kerning in a master, in words, with the record that sets it ("exact", "group-glyph" ...). */
function pairOf(master, first, second) {
  if (!first || !second) return null;
  const e = explainPair(master.kerning, master.groups, first, second);
  const from = e.winner ? `${e.winner.scope}: ${[e.winner.first, e.winner.second].map((x) => (x.startsWith('public.kern') ? `@${groupName(x)}` : x)).join(' ')}` : 'no kerning record';
  const ambiguous = e.ambiguous.map((a) => `${a.glyph} is in ${a.groups.length} ${a.side} groups`).join('; ');
  return { pair: [first, second], value: e.value, from: ambiguous ? `${from} (${ambiguous}, so the first is used)` : from };
}

/**
 * @param {any} font
 * @param {{ index: number, glyph: string, nth: number, of: number, left: string | null, right: string | null, appended?: boolean } | null} occ
 * @param {string} masterId
 *   drawnAs: the bases measured as in their master since they could not be blended at this layer, '' for none
 * @returns {{ glyph: string, where: string, left: string | null, right: string | null, metrics: { lsb: number | null, rsb: number | null, width: number }, empty: boolean, drawnAs: string, pairs: { left: any, right: any }, others: number[] } | null}
 */
export function spacingModel(font, occ, masterId, names = []) {
  if (!occ) return null;
  // An intermediate layer in view (#251) has its own advance; kerning stays its master's.
  const layer = layerInView(font.glyphs[occ.glyph], masterId);
  const master = masterById(font, masterOfTarget(masterId));
  if (!layer || !master) return null;
  // Components on an intermediate layer count as the font draws them there (#251 follow-up).
  const at = componentsAt(font, masterId, layer);
  const m = layerMetrics(layer, at.font);
  const empty = !m.bounds;
  const where = occ.appended ? `${occ.glyph}, shown after the line` : occ.of > 1 ? `${occ.glyph}, ${occ.nth} of ${occ.of} in the line` : occ.glyph;
  return {
    glyph: occ.glyph, where, left: occ.left, right: occ.right,
    metrics: { lsb: empty ? null : round2(m.left), rsb: empty ? null : round2(m.right), width: m.width },
    empty, drawnAs: standIns(at.problems),
    pairs: { left: pairOf(master, occ.left, occ.glyph), right: pairOf(master, occ.glyph, occ.right) },
    // The other occurrences of the same glyph, for stepping between them.
    others: names.map((n, i) => (n === occ.glyph ? i : -1)).filter((i) => i >= 0),
  };
}

/**
 * The steps a nudge or a typed value makes, one per master it applies to, each from that
 * master's own value (so a +1 in all masters adds 1 everywhere, not the value in view):
 * setSidebearings for left or right, setWidth for the advance. A value is the new number;
 * delta adds to the current one. With rounding on, the target is rounded to the grid, as the
 * commit would round it. A master where nothing would change, or a bearing of a glyph that
 * draws nothing there or places a base that cannot be placed (heldBearing), gets no step; an empty list means nothing to do.
 * @param {any} font
 * @param {string} glyph
 * @param {string[]} masterIds
 * @param {'left' | 'right' | 'width'} side
 * @param {{ value?: number, delta?: number }} change
 * @returns {{ op: string, args: Record<string, number>, master: string, allMasters: false }[]}
 */
export function spacingSteps(font, glyph, masterIds, side, { value, delta = 0 }) {
  const { rounding } = settingsOf(font).font;
  const grid = rounding.enabled ? rounding.grid : 0;
  const out = [];
  for (const mid of masterIds) {
    const layer = layerInView(font.glyphs[glyph], mid);
    if (!layer) continue;
    const at = componentsAt(font, mid, layer);
    const m = layerMetrics(layer, at.font);
    if (side !== 'width' && (!m.bounds || unplaced(at.problems))) continue;
    const now = side === 'left' ? m.left : side === 'right' ? m.right : m.width;
    let next = value ?? now + delta;
    if (grid) next = Math.round(next / grid) * grid;
    if (side === 'width') next = Math.max(0, next);
    if (!Number.isFinite(next) || Math.abs(next - now) < 1e-9) continue;
    out.push({ op: side === 'width' ? 'setWidth' : 'setSidebearings', args: side === 'width' ? { width: next } : { [side]: next }, master: mid, allMasters: false });
  }
  return out;
}

/**
 * Why a nudge of one side leaves some of these layers as they are: a base they place could not be placed there, so there
 * is no bearing to step from. '' when none is held, and always for the width, which is the layer's own.
 * @param {any} font @param {string} glyph @param {string[]} masterIds @param {'left' | 'right' | 'width'} side
 */
export function heldBearing(font, glyph, masterIds, side) {
  if (side === 'width') return '';
  return [...new Set(masterIds.map((mid) => unplaced(componentsAt(font, mid, layerInView(font.glyphs[glyph], mid)).problems)))].filter(Boolean).join('; ');
}

/** The nudge a key makes in a field: ArrowUp/ArrowDown by 1, by 10 with Shift; else 0. */
export function keyNudge(key, shift) {
  const unit = shift ? 10 : 1;
  return key === 'ArrowUp' ? unit : key === 'ArrowDown' ? -unit : 0;
}
