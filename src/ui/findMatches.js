// The Find pane's matches (docs/design/screen-layout.md, 2026-12-19): a row per glyph with its count; a row opens the
// glyph and selects its matches in the master in view.
//
//   createMatchRows(o)      pure: the rows of a find's result set as the font is now, each read again only when its glyph changes
//   mountFindMatches(o)     the section: show(result) after a command, draw() when the font, the master or the agent's answer changes
//
// The section keeps the find's matches by stable ids (matches in src/agent/resultSets.js), so they follow a renamed glyph
// or master, drop renumbered points, and stay this find's when its handle is given to another. A point deleted from a
// layer that is there is left out here. A row says what the find matched, not what would match now: an edit that fixes a
// corner keeps its row, so a person can step through the list.

import { layerInView, segmentsOf, targetSpelling } from '../core/model.js';
import { glyphNameOf } from '../core/ids.js';
import { turnMarks, showMark } from './presence.js';

/** @typedef {{ glyphIds: string[], of: (glyphId: string) => { target: string, id: string, ink: boolean }[], current: () => boolean }} Matches */
/** A row: the glyph, its matches left in every layer searched, and the ids a click selects in the layer in view. @typedef {{ glyphId: string, glyph: string, count: number, here: string[] }} MatchRow */

/** The ids of what a layer holds: paths, nodes, handles, segments and components. @param {any} layer @returns {Set<string>} */
function idsIn(layer) {
  const ids = new Set(/** @type {string[]} */ ((layer.components ?? []).map((/** @type {any} */ c) => c.id)));
  for (const path of layer.paths) {
    ids.add(path.id);
    for (const p of path.points) ids.add(p.id);
    for (const seg of segmentsOf(path)) ids.add(seg.id);
  }
  return ids;
}

/**
 * One glyph's matches that are still there, by layer. Junctions of the ink outline are counted but not selected: they are
 * not drawn points.
 * @param {any} glyph @param {ReturnType<Matches['of']>} matches
 */
function matchesLeft(glyph, matches) {
  let count = 0;
  /** @type {Map<string, string[]>} */
  const byLayer = new Map();
  /** @type {Map<string, Set<string> | null>} */
  const held = new Map();
  for (const { target, id, ink } of matches) {
    let ids = held.get(target);
    if (ids === undefined) { const layer = layerInView(glyph, target); held.set(target, (ids = layer ? idsIn(layer) : null)); }
    if (!ids || (!ink && !ids.has(id))) continue;
    count++;
    if (ink) continue;
    const list = byLayer.get(target);
    if (list) list.push(id); else byLayer.set(target, [id]);
  }
  return { count, byLayer };
}

/**
 * The rows of a find's matches. Each call reads again only the glyphs whose record is another object (a committed record
 * is never changed, P4), so an edit costs one glyph and a change of master costs none.
 * @param {() => any} fontOf @param {Matches} matches
 * @returns {(target: string) => MatchRow[]} the rows for the layer in view
 */
export function createMatchRows(fontOf, matches) {
  /** @type {Map<string, { record: any, left: ReturnType<typeof matchesLeft> }>} */
  const read = new Map();
  return (target) => {
    const font = fontOf();
    /** @type {MatchRow[]} */
    const rows = [];
    for (const glyphId of matches.glyphIds) {
      const glyph = glyphNameOf(font, glyphId);
      if (glyph == null) continue; // deleted since; undo brings the row back
      const record = font.glyphs[glyph];
      let was = read.get(glyphId);
      if (was?.record !== record) read.set(glyphId, (was = { record, left: matchesLeft(record, matches.of(glyphId)) }));
      if (was.left.count) rows.push({ glyphId, glyph, count: was.left.count, here: was.left.byLayer.get(target) ?? [] });
    }
    return rows;
  };
}

/**
 * Mount the section on its box in index.html.
 * @param {{ session: any, box: HTMLElement, signal: AbortSignal }} o
 * @returns {{ show: (result: any) => void, draw: () => void }}
 */
export function mountFindMatches({ session, box, signal }) {
  const doc = box.ownerDocument;
  const list = /** @type {HTMLElement} */ (box.querySelector('[data-find-matches]'));
  const total = /** @type {HTMLElement} */ (box.querySelector('.section-count'));
  /** The find shown, or null. @type {{ matches: Matches, rows: (target: string) => MatchRow[] } | null} */
  let find = null;
  /** The drawn rows by glyph id, each with the words it shows. @type {Map<string, { li: HTMLElement, says: string }>} */
  const drawn = new Map();

  /** @param {MatchRow} row @param {string} layer */
  function drawRow({ glyphId, glyph, count, here }, layer) {
    const value = `${here.length} of ${count}`, says = `${glyph}\n${value}\n${layer}`;
    let at = drawn.get(glyphId);
    if (at?.says === says) return at.li;
    if (!at) {
      const li = doc.createElement('li');
      li.className = 'pane-row';
      li.innerHTML = '<button type="button" class="row-pick"><span class="row-name"></span><span class="row-value"></span></button>';
      drawn.set(glyphId, (at = { li, says }));
    }
    at.says = says;
    const button = /** @type {HTMLElement} */ (at.li.firstElementChild);
    button.dataset.findGlyph = glyph;
    button.dataset.id = glyphId;
    /** @type {HTMLElement} */ (button.firstElementChild).textContent = glyph;
    /** @type {HTMLElement} */ (button.lastElementChild).textContent = value;
    return at.li;
  }

  // The box is a live region, so only what changed is written, in place: a row keeps its focus, and an edit that changes
  // no row says nothing.
  function draw() {
    if (find && !find.matches.current()) find = null; // another project was opened
    box.hidden = !find;
    if (!find) return;
    const rows = find.rows(session.state.master), layer = targetSpelling(session.font, session.state.master);
    const says = `${rows.reduce((n, r) => n + r.count, 0)} in ${rows.length} glyph${rows.length === 1 ? '' : 's'}`;
    if (total.textContent !== says) total.textContent = says;
    const keep = new Set(rows.map((r) => r.glyphId));
    for (const [id, { li }] of drawn) if (!keep.has(id)) { li.remove(); drawn.delete(id); }
    const marks = turnMarks(session.state);
    rows.forEach((row, i) => {
      const li = drawRow(row, layer);
      const { glyphId, glyph, count, here } = row;
      showMark(/** @type {HTMLElement} */ (li.firstElementChild), marks.of(glyphId), `Open ${glyph} and select its ${here.length} match${here.length === 1 ? '' : 'es'} in ${layer} (${count} in every layer searched)`);
      if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null);
    });
  }

  list.addEventListener('click', (e) => {
    const name = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-find-glyph]'))?.dataset.findGlyph;
    const row = find?.rows(session.state.master).find((r) => r.glyph === name);
    if (!row) return;
    // Opening a glyph can change the layer in view, so the ids are the ones the row showed.
    session.canvas.setGlyph(row.glyph);
    if (session.state.glyph === row.glyph && row.here.length) session.canvas.setSelection(row.here);
  }, { signal });

  return {
    /** A command's result: a find's matches, or anything else, which hides the section. */
    show(result) {
      const matches = result && typeof result === 'object' && result.byGlyph ? session.state.sets.matches(result.handle) : null;
      find = matches ? { matches, rows: createMatchRows(() => session.font, matches) } : null;
      draw();
    },
    draw,
  };
}
