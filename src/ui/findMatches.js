// The Find pane's matches (docs/design/screen-layout.md, 2026-12-19): a row per glyph with its count; a row opens the
// glyph and selects its matches in the master in view.
//
//   createMatchRows(o)      pure: the rows of a find's result set as the font is now, each read again only when its glyph changes
//   mountFindMatches(o)     the section: show(result) after a command, draw() when the font or the master changes
//
// The section keeps the find's handle, not its addresses: the session's result set follows a renamed glyph or master
// and drops renumbered points (src/agent/resultSets.js). It still lists a point deleted from a layer that is there, which
// the rows leave out. A row says what the find matched, not what would match now: an edit that fixes a corner keeps its
// row, so a person can step through the list.

import { parseAddress, isInkAddress, masterById, layerInView, targetSpelling, segIdFor } from '../core/model.js';
import { glyphNameOf } from '../core/ids.js';

/** A row: the glyph, its matches left in every layer searched, and the ids a click selects in the layer in view. @typedef {{ glyphId: string, glyph: string, count: number, here: string[] }} MatchRow */

/** The ids of what a layer holds: paths, nodes, handles, segments and components. @param {any} layer @returns {Set<string>} */
function idsIn(layer) {
  const ids = new Set(/** @type {string[]} */ ((layer.components ?? []).map((/** @type {any} */ c) => c.id)));
  for (const path of layer.paths) { ids.add(path.id); for (const p of path.points) { ids.add(p.id); ids.add(segIdFor(p.id)); } }
  return ids;
}

/**
 * One glyph's matches that are still there, by the layer their address names. Junctions of the ink outline are counted
 * but not selected: they are not drawn points.
 * @param {any} font @param {any} glyph @param {string[]} addresses
 */
function matchesLeft(font, glyph, addresses) {
  let count = 0;
  /** @type {Map<string, string[]>} */
  const byLayer = new Map();
  /** @type {Map<string, Set<string> | null>} */
  const held = new Map();
  for (const addr of addresses) {
    const a = parseAddress(addr), id = a.id ?? a.path;
    if (a.master == null || id == null) continue;
    let ids = held.get(a.master);
    if (ids === undefined) {
      const [name, sub] = a.master.split('~'), mid = masterById(font, name)?.id ?? name;
      const layer = layerInView(glyph, sub ? `${mid}~${sub}` : mid);
      held.set(a.master, (ids = layer ? idsIn(layer) : null));
    }
    const ink = isInkAddress(addr);
    if (!ids || (!ink && !ids.has(id))) continue;
    count++;
    if (ink) continue;
    const list = byLayer.get(a.master);
    if (list) list.push(id); else byLayer.set(a.master, [id]);
  }
  return { count, byLayer };
}

/**
 * The rows of a find's result set. Each call reads again only the glyphs whose record is another object (a committed
 * record is never changed, P4), so an edit costs one glyph and a change of master costs none.
 * @param {{ fontOf: () => any, sets: any, handle: string }} o
 * @returns {(target: string) => MatchRow[]} the rows for the layer in view
 */
export function createMatchRows({ fontOf, sets, handle }) {
  const glyphIds = sets.glyphIds(handle);
  /** @type {Map<string, { record: any, masters: any, left: ReturnType<typeof matchesLeft> }>} */
  const read = new Map();
  return (target) => {
    const font = fontOf(), shown = targetSpelling(font, target);
    /** @type {MatchRow[]} */
    const rows = [];
    for (const glyphId of glyphIds) {
      const glyph = glyphNameOf(font, glyphId);
      if (glyph == null) continue; // deleted since; undo brings the row back
      const record = font.glyphs[glyph];
      let was = read.get(glyphId);
      if (was?.record !== record || was?.masters !== font.masters) read.set(glyphId, (was = { record, masters: font.masters, left: matchesLeft(font, record, sets.idsOfGlyph(handle, glyphId)) }));
      if (was.left.count) rows.push({ glyphId, glyph, count: was.left.count, here: was.left.byLayer.get(shown) ?? [] });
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
  /** @type {string | null} */
  let handle = null;
  /** @type {((target: string) => MatchRow[]) | null} */
  let rowsNow = null;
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
    button.title = `Open ${glyph} and select its ${here.length} match${here.length === 1 ? '' : 'es'} in ${layer} (${count} in every layer searched)`;
    /** @type {HTMLElement} */ (button.firstElementChild).textContent = glyph;
    /** @type {HTMLElement} */ (button.lastElementChild).textContent = value;
    return at.li;
  }

  // The box is a live region, so only what changed is written, in place: a row keeps its focus, and an edit that changes
  // no row says nothing.
  function draw() {
    if (handle && !session.state.sets.has(handle)) { handle = null; rowsNow = null; } // another project was opened
    box.hidden = !handle;
    if (!handle || !rowsNow) return;
    const rows = rowsNow(session.state.master), layer = targetSpelling(session.font, session.state.master);
    const says = `${rows.reduce((n, r) => n + r.count, 0)} in ${rows.length} glyph${rows.length === 1 ? '' : 's'}`;
    if (total.textContent !== says) total.textContent = says;
    const keep = new Set(rows.map((r) => r.glyphId));
    for (const [id, { li }] of drawn) if (!keep.has(id)) { li.remove(); drawn.delete(id); }
    rows.forEach((row, i) => { const li = drawRow(row, layer); if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null); });
  }

  list.addEventListener('click', (e) => {
    const name = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest('[data-find-glyph]'))?.dataset.findGlyph;
    const row = rowsNow?.(session.state.master).find((r) => r.glyph === name);
    if (!row) return;
    // Opening a glyph can change the layer in view, so the ids are the ones the row showed.
    session.canvas.setGlyph(row.glyph);
    if (session.state.glyph === row.glyph && row.here.length) session.canvas.setSelection(row.here);
  }, { signal });

  return {
    /** A command's result: a find's matches, or anything else, which hides the section. */
    show(result) {
      handle = result && typeof result === 'object' && result.byGlyph ? result.handle ?? null : null;
      rowsNow = handle ? createMatchRows({ fontOf: () => session.font, sets: session.state.sets, handle }) : null;
      draw();
    },
    draw,
  };
}
