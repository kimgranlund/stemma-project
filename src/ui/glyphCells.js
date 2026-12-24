// The glyph cells of the left pane's Glyphs list and of the Grid scene, drawn only where they can be seen
// (docs/design/ui-components.md, "Glyph cells", decision of 16 December 2026). One module serves both:
//
//   cellWindow(o)          pure: the rows to draw for a scroll position, with an overscan above and below
//   cellSvg(session, …)    a cell's SVG string, built once per drawn layer and kept while what it draws is unchanged
//   cellNote(session, …)   what a cell's drawing is not: a base drawn as in its master at the intermediate layer in view
//   cellHtml(o)            a cell's markup: a thumbnail over the name, or a list's row (thumbnail, name, code point)
//   mountGlyphCells(o)     an APG grid on a host element: a spacer as tall as every row, the rows in view drawn
//                          from a pool keyed by glyph name, one Tab stop, and the grid keyboard
//   cellCounts             how many cells and SVG strings were built, read through window.stemma.debug
//
// A cell the chat's last answer changed carries data-agent-mark, "running" while the answer runs and "ended" after
// (src/ui/presence.js); src/app.css rings it in --agent and fades the ring when the answer ends.
//
// Nothing here reads layout while a font opens or an edit lands: the column count, the row height and the grid's
// offset in its scroller are measured in a ResizeObserver callback (after the browser's own layout), and the scroll
// position is kept from scroll events. A draw then only does arithmetic and writes the rows that changed, but for the
// one after a switch between cells and a list, which measures the other shape first.

import { layerToSVG } from '../core/svgpath.js';
import { masterById, layerShown, masterOfTarget } from '../core/model.js';
import { standIns } from '../core/interpolate.js';
import { escapeHtml } from '../core/html.js';
import { LABEL_NAMES, labelCss } from '../core/glyphProperties.js';
import { childController } from './redraw.js';
import { turnMarks, showMark } from './presence.js';

/** Cells and SVG strings built since the page loaded: the smoke reads them to hold the window to its count. */
export const cellCounts = { cells: 0, svgs: 0 };

/**
 * The rows to draw: those that meet the viewport [scrollTop, scrollTop + viewH), plus overscan rows on each side.
 * scrollTop is measured from the top of the first row. Returns { rows, first, last }, last exclusive; first equals
 * last when nothing is drawn (no glyphs, no columns, no height).
 * @param {{ count: number, cols: number, rowH: number, scrollTop: number, viewH: number, overscan?: number }} o
 * @returns {{ rows: number, first: number, last: number }}
 */
export function cellWindow({ count, cols, rowH, scrollTop, viewH, overscan = 2 }) {
  const rows = count > 0 && cols > 0 ? Math.ceil(count / cols) : 0;
  if (!rows || !(rowH > 0) || !(viewH > 0)) return { rows, first: 0, last: 0 };
  const top = Math.max(0, scrollTop);
  const first = Math.max(0, Math.min(rows, Math.floor(top / rowH)) - overscan);
  const last = Math.min(rows, Math.ceil((top + viewH) / rowH) + overscan);
  return { rows, first: Math.min(first, last), last };
}

/** @type {WeakMap<object, { deps: any[], svg: string }>} */
const svgCache = new WeakMap();
const same = (/** @type {any[]} */ a, /** @type {any[]} */ b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * What a cell's drawing depends on besides the drawn layer object: the master's metrics (the viewBox), and for a
 * composite the glyph record of every base it reaches, nested ones too (a record is never changed, P4, so a base
 * edited, added or removed gives another record). Null when the drawing cannot be keyed this way: an intermediate
 * layer (its components are drawn interpolated), or a composite with live treatments (they read the font's settings
 * and other glyphs); those are drawn each time, and there is at most a window of them.
 * @param {any} font @param {any} layer @param {string} target @param {any} metrics
 */
function depsOf(font, layer, target, metrics) {
  if (target.includes('~')) return null;
  if (!layer.components?.length) return [metrics];
  if (layer.treatments?.length) return null;
  const deps = [metrics];
  const seen = new Set();
  /** @param {any} l @param {number} depth */
  const walk = (l, depth) => {
    for (const c of l.components ?? []) {
      if (seen.has(c.base)) continue;
      seen.add(c.base);
      const g = font.glyphs[c.base];
      deps.push(g);
      if (g && depth < 16) for (const bl of Object.values(g.layers ?? {})) walk(bl, depth + 1);
    }
  };
  walk(layer, 0);
  return deps;
}

/**
 * A cell's SVG: the glyph's live outline in the master in view (the glyph in view shows the layer in view, #251).
 * Kept per drawn object: for a simple layer its live outline (session.live keeps it while the layer, the master's
 * treatment defaults and a treatment's own dependencies are the same), for a composite its own record with its bases.
 * @param {any} session @param {any} g @param {string} target the session's master target @param {boolean} inView
 * @returns {string}
 */
export function cellSvg(session, g, target, inView) {
  const font = session.font;
  const shown = layerShown(g, target, inView);
  if (!shown) return '';
  const metrics = masterById(font, masterOfTarget(shown.target))?.metrics;
  const deps = depsOf(font, shown.layer, shown.target, metrics);
  let ink;
  try { ink = session.live(shown.layer, shown.target); } catch { return ''; }
  const key = shown.layer.components?.length ? shown.layer : ink.layer;
  const hit = deps && svgCache.get(key);
  if (hit && same(hit.deps, deps)) return hit.svg;
  let svg = '';
  try { svg = layerToSVG(ink.layer, { metrics, pad: 40, fill: 'currentColor' }); } catch { svg = ''; }
  cellCounts.svgs++;
  if (deps) svgCache.set(key, { deps, svg });
  return svg;
}

/**
 * What the drawing of a cell is not: at an intermediate layer, the bases that could not be blended there and are drawn
 * as in their master, with the reason. '' for a cell drawn as the font draws it.
 * @param {any} session @param {any} g @param {string} target the session's master target @param {boolean} inView
 */
export function cellNote(session, g, target, inView) {
  const shown = layerShown(g, target, inView);
  if (!shown?.target.includes('~')) return '';
  try { return standIns(session.live(shown.layer, shown.target).problems); } catch { return ''; }
}

/** The mark for a glyph's colour label, which a screen reader reads by its name; '' for a glyph with none. @param {number | undefined} label */
export function labelMark(label) {
  const css = labelCss(label);
  return css ? `<i class="cell-label" role="img" aria-label="${LABEL_NAMES[label ?? 0]} label" style="--label: ${css}"></i>` : '';
}

/** A cell's name for a screen reader: the glyph, its colour label, what its drawing is not (cellNote), and in the Grid how to open it. @param {string} name @param {number | undefined} label @param {string} note @param {boolean} opens */
export const cellSays = (name, label, note, opens) => (labelCss(label) ? `${name} (${LABEL_NAMES[/** @type {number} */ (label)]} label)` : name) + (note ? ` (${note})` : '') + (opens ? ': click to select, double-click or Enter to open' : '');

/**
 * A cell's markup. In the pane a cell is the drawing over the name; in the pane's list, and in the Grid, the code point
 * is shown too; a list's row holds the two in one line, which drops the code point in a narrow pane (src/app.css). Pure: svg is the cell's own drawing (cellSvg),
 * and note what that is not (cellNote), said by a warning mark on the cell.
 * @param {{ name: string, glyph: { unicodes?: number[], label?: number }, svg: string, as: 'cell' | 'row' | 'grid', note?: string }} o @returns {string}
 */
export function cellHtml({ name, glyph, svg, as, note = '' }) {
  const code = as !== 'cell' ? `<span class="grid-code">${glyph.unicodes?.[0] != null ? u4(glyph.unicodes[0]) : ''}</span>` : '';
  const text = `<span class="grid-name">${escapeHtml(name)}</span>${code}`;
  return `${svg}${as === 'row' ? `<span class="glyph-row-text">${text}</span>` : text}${labelMark(glyph.label)}${note ? `<i class="cell-note icon icon-warning" role="img" aria-label="${escapeHtml(note)}" title="${escapeHtml(note)}"></i>` : ''}`;
}

const u4 = (/** @type {number} */ u) => `U+${u.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * Whether a glyph matches the Glyphs pane's filter: part of its name (any case), its character, or its code point as
 * U+00E9 or 00e9. An empty query matches every glyph. Pure, so tests read it without a DOM.
 * @param {string} name @param {{ unicodes?: number[] } | undefined} glyph @param {string} query
 */
export function glyphMatches(name, glyph, query) {
  const q = String(query ?? '').trim();
  if (!q) return true;
  const codes = glyph?.unicodes ?? [];
  if ([...q].length === 1 && codes.includes(/** @type {number} */ (q.codePointAt(0)))) return true;
  const hex = /^(?:u\+)?([0-9a-f]{4,6})$/i.exec(q);
  if (hex && codes.includes(parseInt(hex[1], 16))) return true;
  return name.toLowerCase().includes(q.toLowerCase());
}

/** The category menu's value for glyphs that have none. */
export const NO_CATEGORY = '-';

/** A glyph's category for the menu and its filter; a file can hold one that is not text, which counts as none. @param {{ category?: unknown }} glyph */
const categoryOf = (glyph) => (typeof glyph.category === 'string' && glyph.category ? glyph.category : NO_CATEGORY);

/**
 * The categories the font's glyphs have, for the menu beside the filter: [value, label, count], in Glyphs' order, a
 * category it does not know after them by name, and the glyphs with none last. Pure.
 * @param {Record<string, { category?: string }>} glyphs @returns {[string, string, number][]}
 */
export function glyphCategories(glyphs) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const name in glyphs) { const c = categoryOf(glyphs[name]); counts.set(c, (counts.get(c) ?? 0) + 1); }
  const order = ['Letter', 'Mark', 'Number', 'Punctuation', 'Symbol', 'Separator', 'Other'];
  const rank = (/** @type {string} */ c) => (c === NO_CATEGORY ? order.length + 1 : order.includes(c) ? order.indexOf(c) : order.length);
  return [...counts].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([c, n]) => [c, c === NO_CATEGORY ? 'No category' : c, n]);
}

/**
 * Mount the cells on host, an element inside the scroller. kind 'pane' is the left pane's list (a click or Enter or
 * Space shows the glyph); 'grid' is the Grid scene (a click or Space selects, Enter or a double-click opens). The
 * arrows move focus only, never the selection, on both. Returns draw(), which draws the window now and returns how many
 * glyphs the filter leaves, and dispose().
 * filter, when given, returns the query the cells are narrowed to (glyphMatches), and category the category ('' for
 * all, NO_CATEGORY for those with none); draw() reads both each time.
 * asList, when given, says whether the pane shows the glyphs as a list: the same grid with one column of rows, so the
 * keys, the filter, the colour labels and the presence marks are the cells' own.
 * @param {{ session: any, host: HTMLElement, scroller: HTMLElement, kind: 'pane' | 'grid', label: () => string,
 *   select: (name: string) => void, open?: (name: string) => void, filter?: () => string, category?: () => string, asList?: () => boolean, signal: AbortSignal }} o
 */
export function mountGlyphCells({ session, host, scroller, kind, label, select, open = select, filter, category, asList, signal: parent }) {
  const ac = childController(parent);
  const { signal } = ac;
  const doc = host.ownerDocument;
  const cls = kind === 'grid' ? 'grid-cell' : 'glyph-cell';
  host.classList.add('glyph-cells', `glyph-cells-${kind}`);
  host.setAttribute('role', 'grid');
  host.textContent = '';
  const probe = doc.createElement('div');
  probe.className = 'glyph-cells-probe';
  probe.setAttribute('aria-hidden', 'true');
  host.append(probe);

  // Measured after layout (ResizeObserver), and the scroll position from scroll events: a draw reads neither.
  // covered: how much of the scroller's top a header that stays in place hides, its scroll-padding (src/app.css).
  const m = { cols: 0, rowH: 0, offset: 0, viewH: 0, scrollTop: 0, covered: 0 };
  /** @type {Map<number, HTMLElement>} */
  const rows = new Map();
  /** @type {Map<string, HTMLElement>} */
  const cells = new Map();
  /** @type {string[]} */
  let names = [];
  let glyphsSeen = null;
  let querySeen = '', categorySeen = '';
  /** @type {string | null} */
  let focused = null;
  /** @type {string | null} */
  let lastGlyph = null;
  let scrollTo = null;
  let listSeen = false;

  function measure() {
    const gap = parseFloat(getComputedStyle(host).rowGap) || 0;
    const w = host.clientWidth, cw = probe.offsetWidth;
    m.cols = cw > 0 ? Math.max(1, Math.floor((w + gap) / (cw + gap))) : 0;
    m.rowH = probe.offsetHeight + gap;
    m.offset = host.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    m.viewH = scroller.clientHeight;
    m.covered = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0; // 'auto' where nothing covers it
    m.scrollTop = scroller.scrollTop;
  }
  const ro = new ResizeObserver(() => { measure(); draw(); });
  ro.observe(host);
  ro.observe(scroller);
  if (host.previousElementSibling) ro.observe(host.previousElementSibling); // the Grid's bar above the cells
  signal.addEventListener('abort', () => ro.disconnect(), { once: true });

  let frame = 0;
  const later = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (!signal.aborted) draw(); }); };
  scroller.addEventListener('scroll', () => { m.scrollTop = scroller.scrollTop; later(); }, { signal, passive: true });
  signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });

  host.addEventListener('focusin', (e) => {
    const cell = /** @type {HTMLElement} */ (e.target).closest?.('[data-glyph]');
    if (!cell) return;
    focused = /** @type {HTMLElement} */ (cell).dataset.glyph ?? null;
    for (const c of cells.values()) c.tabIndex = c === cell ? 0 : -1;
  }, { signal });
  host.addEventListener('focusout', (e) => {
    if (host.contains(/** @type {Node | null} */ (e.relatedTarget))) return;
    focused = null;
    later(); // not now: a focusout can come from a cell this draw is removing
  }, { signal });
  const cellOf = (/** @type {Event} */ e) => /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.('[data-glyph]'));
  host.addEventListener('click', (e) => { const c = cellOf(e); if (c?.dataset.glyph) select(c.dataset.glyph); }, { signal });
  if (kind === 'grid') host.addEventListener('dblclick', (e) => { const c = cellOf(e); if (c?.dataset.glyph) open(c.dataset.glyph); }, { signal });
  host.addEventListener('keydown', (e) => {
    const c = cellOf(e);
    const name = c?.dataset.glyph;
    if (!c || !name) return;
    // A cell focused by a click leaves its keys to the canvas, as any clicked control does (ui-components.md, decision
    // of 15 December 2026): Space pans, and the arrows nudge while a letter canvas shows (keymap.js). Only a grid reached by the keyboard takes them.
    if (c.dataset.focusBy === 'pointer') return;
    if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); open(name); return; }
    if (e.key === ' ' && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); select(name); return; }
    const to = moveTo(e, names.indexOf(name));
    if (to == null) return;
    e.preventDefault();
    focusCell(names[to]);
  }, { signal });

  /** Where a key moves focus from index i, or null when it is not a move. @param {KeyboardEvent} e @param {number} i */
  function moveTo(e, i) {
    const n = names.length, cols = m.cols || 1;
    if (i < 0 || !n) return null;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.altKey || e.shiftKey) return null;
    if (ctrl) return e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    const row = Math.floor(i / cols), lastRow = Math.floor((n - 1) / cols);
    const page = Math.max(1, Math.floor((m.viewH - m.covered) / (m.rowH || 1)));
    const down = (k) => (row + k <= lastRow ? Math.min(n - 1, i + k * cols) : Math.min(n - 1, lastRow * cols + (i % cols)));
    switch (e.key) {
      case 'ArrowRight': return Math.min(n - 1, i + 1);
      case 'ArrowLeft': return Math.max(0, i - 1);
      case 'ArrowDown': return row < lastRow ? Math.min(n - 1, i + cols) : i;
      case 'ArrowUp': return row > 0 ? i - cols : i;
      case 'Home': return row * cols;
      case 'End': return Math.min(n - 1, row * cols + cols - 1);
      case 'PageDown': return down(page);
      case 'PageUp': return Math.max(i % cols, i - page * cols);
      default: return null;
    }
  }

  /** Move focus to a glyph's cell, scrolling it into view by the least amount and drawing it first. @param {string} name */
  function focusCell(name) {
    const top = reveal(names.indexOf(name));
    focused = name;
    draw();
    if (top != null) { scroller.scrollTop = top; m.scrollTop = top; }
    cells.get(name)?.focus({ preventScroll: true });
  }

  /** The scroll position that shows row of index i by the least amount, or null when it shows already. @param {number} i */
  function reveal(i) {
    if (i < 0 || !m.cols || !m.rowH) return null;
    const y = m.offset + Math.floor(i / m.cols) * m.rowH;
    if (y < m.scrollTop + m.covered) return Math.max(0, y - m.covered);
    if (y + m.rowH > m.scrollTop + m.viewH) return Math.max(0, y + m.rowH - m.viewH);
    return null;
  }

  /** Draw the rows in view, the focused cell's and the glyph in view's; nothing else is touched. */
  function draw() {
    if (signal.aborted) return 0;
    const font = session.font, s = session.state;
    const query = filter?.() ?? '', cat = category?.() ?? '', list = asList?.() ?? false;
    if (list !== listSeen) {
      // The other shape has another row height. This is the one draw that reads layout, once a click on the button;
      // a pane that opens as a list is measured by the ResizeObserver, as cells are. The glyph in view is scrolled to.
      listSeen = list;
      host.classList.toggle('glyph-cells-list', list);
      if (m.cols) measure();
      lastGlyph = null;
    }
    if (font.glyphs !== glyphsSeen || query !== querySeen || cat !== categorySeen) {
      // A new filter shows the glyph in view again, also one it hid when that glyph was chosen (review of #575).
      if (query !== querySeen || cat !== categorySeen) lastGlyph = null;
      glyphsSeen = font.glyphs; querySeen = query; categorySeen = cat;
      names = Object.keys(font.glyphs);
      if (cat) names = names.filter((name) => categoryOf(font.glyphs[name]) === cat);
      if (query.trim()) names = names.filter((name) => glyphMatches(name, font.glyphs[name], query));
    }
    const n = names.length, cols = m.cols;
    // A glyph newly in view (from the canvas, ⌘K or the agent) is scrolled to, also while a cell has focus; the scroll
    // is written in the next frame. Not before the first measure: the pane or the Grid that opens on a far glyph
    // reveals it once the ResizeObserver has measured the columns and the row height.
    if (s.glyph !== lastGlyph && m.cols && m.rowH && names.includes(s.glyph)) {
      lastGlyph = s.glyph;
      const top = reveal(names.indexOf(s.glyph));
      if (top != null) {
        m.scrollTop = top;
        if (scrollTo == null) requestAnimationFrame(() => { if (scrollTo != null && !signal.aborted) scroller.scrollTop = scrollTo; scrollTo = null; });
        scrollTo = top;
      }
    }
    const win = cellWindow({ count: n, cols, rowH: m.rowH, scrollTop: m.scrollTop - m.offset, viewH: m.viewH });
    host.setAttribute('aria-label', label());
    host.setAttribute('aria-rowcount', String(win.rows));
    host.setAttribute('aria-colcount', String(cols));
    host.style.setProperty('--rows', String(win.rows));
    host.style.setProperty('--cols', String(Math.max(1, cols)));
    // A change of column count moves cells between rows, and a move drops focus; it is put back below.
    const heldFocus = focused ? cells.get(focused) : undefined;
    const hadFocus = !!heldFocus && heldFocus === doc.activeElement;
    const want = new Set();
    for (let r = win.first; r < win.last; r++) want.add(r);
    const stop = focused && names.includes(focused) ? focused : names.includes(s.glyph) ? s.glyph : names[0]; // a filter can leave either out
    if (cols) for (const name of [stop, s.glyph]) { const i = names.indexOf(name); if (i >= 0) want.add(Math.floor(i / cols)); }
    // Rows that left: removed, never the one holding focus (it is in want while focused).
    for (const [r, row] of rows) if (!want.has(r)) { row.remove(); rows.delete(r); }
    const drawn = new Set(), marks = turnMarks(s);
    for (const r of [...want].sort((a, b) => a - b)) {
      let row = rows.get(r);
      if (!row) {
        row = doc.createElement('div');
        row.setAttribute('role', 'row');
        row.className = 'glyph-cells-row';
        // Before the next drawn row below it, so the DOM order is the row order (a screen reader reads rows in it).
        /** @type {[number, HTMLElement] | null} */
        let next = null;
        for (const [k, el] of rows) if (k > r && (next == null || k < next[0])) next = [k, el];
        rows.set(r, row);
        host.insertBefore(row, next ? next[1] : null);
      }
      row.setAttribute('aria-rowindex', String(r + 1));
      row.style.setProperty('--r', String(r));
      const list = [];
      for (let c = 0; c < cols; c++) {
        const name = names[r * cols + c];
        if (name === undefined) break;
        list.push(cellFor(name, c, name === stop, marks));
        drawn.add(name);
      }
      place(row, list);
    }
    for (const [name, cell] of cells) if (!drawn.has(name)) { if (cell.isConnected && cell !== doc.activeElement) cell.remove(); cells.delete(name); }
    if (hadFocus && heldFocus.isConnected && heldFocus !== doc.activeElement) heldFocus.focus({ preventScroll: true });
    return n;
  }

  /** Put the row's cells in order without moving the one that has focus (a move would drop it). */
  function place(/** @type {HTMLElement} */ row, /** @type {HTMLElement[]} */ list) {
    const keep = list.find((c) => c === doc.activeElement && c.parentElement === row);
    const at = keep ? list.indexOf(keep) : -1;
    for (let i = at - 1; i >= 0; i--) { const next = list[i + 1]; if (list[i].nextSibling !== next || list[i].parentElement !== row) row.insertBefore(list[i], next); }
    for (let i = at + 1; i < list.length; i++) {
      const prev = i > 0 ? list[i - 1] : null;
      if (prev ? prev.nextSibling !== list[i] : row.firstChild !== list[i]) row.insertBefore(list[i], prev ? prev.nextSibling : row.firstChild);
    }
    for (const child of [...row.children]) if (!list.includes(/** @type {HTMLElement} */ (child)) && child !== doc.activeElement) child.remove();
  }

  /** The cell for a glyph from the pool, its drawing and states brought up to date. */
  function cellFor(/** @type {string} */ name, /** @type {number} */ col, /** @type {boolean} */ isStop, /** @type {import('./presence.js').TurnMarks} */ marks) {
    const s = session.state, g = session.font.glyphs[name];
    let cell = cells.get(name);
    if (!cell) {
      cell = doc.createElement('div');
      cell.setAttribute('role', 'gridcell');
      cell.className = cls;
      cell.dataset.glyph = name;
      cells.set(name, cell);
      cellCounts.cells++;
    }
    const svg = cellSvg(session, g, s.master, name === s.glyph), note = cellNote(session, g, s.master, name === s.glyph);
    const html = cellHtml({ name, glyph: g, svg, note, as: kind === 'grid' ? 'grid' : listSeen ? 'row' : 'cell' });
    const says = cellSays(name, g.label, note, kind === 'grid');
    // The cell carries the glyph's stable id beside its name, the address a presence mark and a script read.
    if (g.id && cell.dataset.id !== g.id) cell.dataset.id = g.id;
    showMark(cell, marks.of(g.id), says); // by id, so a glyph the answer renamed keeps its mark
    if (/** @type {any} */ (cell).drawn !== html) { cell.innerHTML = html; /** @type {any} */ (cell).drawn = html; }
    const sel = String(name === s.glyph);
    if (cell.getAttribute('aria-selected') !== sel) cell.setAttribute('aria-selected', sel);
    if (cell.getAttribute('aria-colindex') !== String(col + 1)) cell.setAttribute('aria-colindex', String(col + 1));
    // The attribute, not the property: a new div reads tabIndex -1 with no attribute, and is not focusable then.
    const ti = isStop ? '0' : '-1';
    if (cell.getAttribute('tabindex') !== ti) cell.setAttribute('tabindex', ti);
    return cell;
  }

  return { draw, dispose: () => ac.abort() };
}
