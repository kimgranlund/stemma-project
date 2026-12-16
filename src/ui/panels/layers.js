// The Layers pane: the masters with the glyph's intermediate (brace) layers nested under
// each, the shapes (paths and components) of the layer in view, its live treatments and its
// confirmed stroke endings. The shape list is Glyphs' Shapes sidebar (Glyphs 4 Handbook, Edit View >
// Shapes Sidebar, read 10 December 2026): a row selects its shape, a selected shape on the canvas lights
// its row, and a path moves up or down the order with setPathOrder; components keep their own order. The first panel on the
// panel host (src/ui/panels/index.js); it redraws when the font, the
// glyph, the master in view or the selection changes. A Solid component (./solid.js).

import { createMemo, Show, flush } from '../../vendor/solid/solid-js/solid.js';
import { tpl, solidPanel } from './solid.js';
import { layerInView, masterOfTarget } from '../../core/model.js';

/**
 * What the pane shows for one glyph and master, as plain data. Pure, so tests read it without a DOM.
 * @param {any} font
 * @param {string} glyphName
 * @param {string} masterId the layer in view: a master id, or 'm1~i1' for an intermediate layer (#251)
 * @param {readonly string[]} [selection] the canvas selection: point, anchor and component ids
 */
export function layersModel(font, glyphName, masterId, selection = []) {
  const glyph = font.glyphs[glyphName];
  const layer = layerInView(glyph, masterId);
  if (!layer) return null;
  const tags = glyph.anatomy?.endings;
  // The glyph's own intermediate layers, under the master that holds them, in designspace order.
  const ims = (font.designspace?.intermediates ?? []).filter((/** @type {any} */ im) => glyph.intermediates?.[im.id]);
  return {
    glyph: glyphName,
    masters: font.masters.map((m) => ({
      id: m.id, name: m.name, current: m.id === masterId, parent: m.id === masterOfTarget(masterId),
      intermediates: ims.filter((/** @type {any} */ im) => im.master === m.id).map((/** @type {any} */ im) => ({ id: `${m.id}~${im.id}`, name: im.name, current: `${m.id}~${im.id}` === masterId })),
    })),
    paths: shapeRows(layer, selection),
    hasPaths: layer.paths.length > 0,
    live: (layer.treatments ?? []).map((tr) => ({ id: tr.id ?? tr.type, text: `${tr.type} at ${typeof tr.target === 'string' ? tr.target : JSON.stringify(tr.target)}` })),
    // Ending tags are the designer's confirmed ones; until then the agent only infers endings.
    endings: tags ? tags.map((e) => ({ id: e.segment, text: `${e.part} (${(e.nodes ?? []).join(' to ')})` })) : null,
  };
}

/**
 * One row per shape, paths first in their order, then components. A row selects its nodes (`select`) and takes out all
 * its points, handles too (`points`); a path is selected when all its nodes are. `up` and `down` are the path order
 * with this path moved one place (null at an end, and for a component).
 * @param {any} layer @param {readonly string[]} selection
 */
export function shapeRows(layer, selection) {
  const sel = new Set(selection);
  const ids = layer.paths.map((/** @type {any} */ p) => p.id);
  const moved = (/** @type {number} */ i, /** @type {number} */ j) => (j < 0 || j >= ids.length ? null : ids.map((/** @type {string} */ id, /** @type {number} */ k) => (k === i ? ids[j] : k === j ? ids[i] : id)));
  return [
    ...layer.paths.map((/** @type {any} */ p, /** @type {number} */ i) => {
      const nodes = p.points.filter((/** @type {any} */ q) => q.kind === 'node').map((/** @type {any} */ q) => q.id);
      return { id: p.id, text: `${nodes.length} nodes${p.closed ? '' : ', open'}`, select: nodes, points: p.points.map((/** @type {any} */ q) => q.id), selected: nodes.length > 0 && nodes.every((/** @type {string} */ n) => sel.has(n)), up: moved(i, i - 1), down: moved(i, i + 1) };
    }),
    ...(layer.components ?? []).map((/** @type {any} */ c) => ({ id: c.id, text: `component of ${c.base}`, select: [c.id], points: [c.id], selected: sel.has(c.id), up: null, down: null })),
  ];
}

// The space after </code> goes inside the expression: html templates drop whitespace between a tag and an expression.
const Item = (it) => tpl`<li><code>${it.id}</code>${` ${it.text}`}</li>`;

/** The pane as a Solid component: redraws when the font, the glyph, the master in view or the selection changes. */
function Layers({ session, ui }) {
  const m = createMemo(() => layersModel(ui.font(), ui.glyph(), ui.master(), ui.selection()));
  // Every action draws the rows again (a move reorders them). Run the redraw now and put the focus back on the same
  // row: on the same control, or, when a move took that one to an end and disabled it, on the other move.
  const refocus = (/** @type {Event} */ e, /** @type {string} */ id, /** @type {string} */ act) => {
    const pane = /** @type {HTMLElement} */ (e.currentTarget).closest('[data-pane]');
    flush();
    const row = pane?.querySelector(`.shape-row[data-shape-row="${CSS.escape(id)}"]`);
    const other = { up: 'down', down: 'up' }[act] ?? 'select';
    /** @type {HTMLElement | null | undefined} */ (row?.querySelector(`[data-act="${act}"]:not(:disabled), [data-act="${other}"]:not(:disabled)`) ?? row?.querySelector('[data-act="select"]'))?.focus();
  };
  // Shift adds the shape to the selection, or takes it out, handles too, when it is all selected already.
  const pick = (/** @type {any} */ row, /** @type {MouseEvent} */ e) => {
    const sel = new Set(session.state.selection);
    if (!e.shiftKey) session.canvas.setSelection(row.select);
    else {
      if (row.selected) for (const id of row.points) sel.delete(id);
      else for (const id of row.select) sel.add(id);
      session.canvas.setSelection([...sel]);
    }
    refocus(e, row.id, 'select');
  };
  const move = (/** @type {Event} */ e, /** @type {any} */ row, /** @type {'up' | 'down'} */ act) => {
    session.canvas.commitSteps([{ op: 'setPathOrder', args: { order: row[act] } }], `Move ${row.id} ${act}`);
    refocus(e, row.id, act);
  };
  const Shape = (/** @type {any} */ row) => tpl`<li class="shape-row" data-shape-row=${row.id}>
    <button type="button" class="link-btn" data-shape=${row.id} data-act="select" aria-pressed=${String(row.selected)} title=${`Select ${row.id}; Shift adds it to the selection`} onClick=${(/** @type {MouseEvent} */ e) => pick(row, e)}><code>${row.id}</code>${` ${row.text}`}</button>
    ${row.up || row.down ? tpl`<span class="shape-order">
      <button type="button" class="icon-btn" data-act="up" aria-label=${`Move ${row.id} up`} title="Move up in the path order" disabled=${!row.up} onClick=${(/** @type {Event} */ e) => move(e, row, 'up')}><span class="icon icon-caret-down icon-turned" aria-hidden="true"></span></button>
      <button type="button" class="icon-btn" data-act="down" aria-label=${`Move ${row.id} down`} title="Move down in the path order" disabled=${!row.down} onClick=${(/** @type {Event} */ e) => move(e, row, 'down')}><span class="icon icon-caret-down" aria-hidden="true"></span></button>
    </span>` : ''}</li>`;
  return tpl`<${Show} when=${m} fallback=${() => tpl`<p class="muted small">No layer in this master.</p>`}>${() => tpl`
    <h3>Masters</h3>
    <ul class="plain">${() => m().masters.map((ms) => tpl`<li><button type="button" class="link-btn" data-master=${ms.id} aria-pressed=${String(ms.current)} onClick=${() => session.canvas.setMaster(ms.id)}>${ms.name}</button>${ms.intermediates.length ? tpl`<ul class="plain layer-intermediates">${ms.intermediates.map((im) => tpl`<li><button type="button" class="link-btn" data-master=${im.id} data-intermediate aria-pressed=${String(im.current)} title=${`Intermediate layer ${im.name} of ${ms.name}`} onClick=${() => session.canvas.setMaster(im.id)}>${im.name}</button></li>`)}</ul>` : ''}</li>`)}</ul>
    <h3>${() => `Shapes in ${m().glyph}`}</h3>
    <ul class="plain small shape-list">${() => m().paths.length ? '' : tpl`<li class="muted">No shapes</li>`}${() => m().paths.map(Shape)}</ul>
    <h3>Live treatments</h3>
    <ul class="plain small">${() => m().live.length ? m().live.map(Item) : tpl`<li class="muted">None</li>`}</ul>
    <h3>Stroke endings</h3>
    <ul class="plain small">${() => !m().endings ? tpl`<li class="muted">Not confirmed yet</li>` : m().endings.length ? m().endings.map(Item) : tpl`<li class="muted">None (confirmed)</li>`}</ul>`}</${Show}>`;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'layers',
  label: 'Layers',
  icon: 'stack',
  title: 'Layers: masters, shapes and live treatments',
  mount: solidPanel(Layers),
};
