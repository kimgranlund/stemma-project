// The Layers pane: the masters with the glyph's intermediate (brace) layers nested under
// each, the shapes (paths and components) of the layer in view and its confirmed stroke
// endings, as rows of the shared pane anatomy (docs/design/ui-components.md). Live treatments
// are listed once, in the Cuts section below it. The shape list is Glyphs' Shapes sidebar (Glyphs 4 Handbook, Edit View >
// Shapes Sidebar, read 10 December 2026): a row selects its shape, a selected shape on the canvas lights
// its row, and a path moves up or down the order with setPathOrder; components keep their own order. The first panel on the
// panel host (src/ui/panels/index.js); it redraws when the font, the
// glyph, the master in view or the selection changes. A Solid component (./solid.js).

import { createMemo, createEffect, Show, flush } from '../../vendor/solid/solid-js/solid.js';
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
      id: m.id, name: m.name, where: place(m.location), current: m.id === masterId, parent: m.id === masterOfTarget(masterId),
      intermediates: ims.filter((/** @type {any} */ im) => im.master === m.id).map((/** @type {any} */ im) => ({ id: `${m.id}~${im.id}`, name: im.name, current: `${m.id}~${im.id}` === masterId })),
    })),
    paths: shapeRows(layer, selection),
    hasPaths: layer.paths.length > 0,
    // Ending tags are the designer's confirmed ones; until then the agent only infers endings.
    endings: tags ? tags.map((e) => ({ id: e.segment, name: e.part ? e.part[0].toUpperCase() + e.part.slice(1) : 'Ending', text: (e.nodes ?? []).join(' to ') })) : null,
  };
}

/** A master's location as a designer reads it: "wght 300", axes joined by commas. @param {Record<string, number> | undefined} loc */
const place = (loc) => Object.entries(loc ?? {}).map(([k, v]) => `${k} ${v}`).join(', ');

/**
 * One row per shape, paths first in their order, then components. A path is named by its place in the order ("Path 1"),
 * a component by its base glyph; the id goes beside it, muted. A row selects its nodes (`select`) and takes out all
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
      return { id: p.id, kind: 'path', name: `Path ${i + 1}`, text: `${nodes.length} nodes${p.closed ? '' : ', open'}`, select: nodes, points: p.points.map((/** @type {any} */ q) => q.id), selected: nodes.length > 0 && nodes.every((/** @type {string} */ n) => sel.has(n)), up: moved(i, i - 1), down: moved(i, i + 1) };
    }),
    ...(layer.components ?? []).map((/** @type {any} */ c) => ({ id: c.id, kind: 'component', name: c.base, text: 'component', select: [c.id], points: [c.id], selected: sel.has(c.id), up: null, down: null })),
  ];
}

/** A section header of the pane anatomy: its name and a muted count. */
const Head = (/** @type {any} */ name, /** @type {any} */ count = '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;

/** The pane as a Solid component: redraws when the font, the glyph, the master in view or the selection changes. */
/** @param {import('./index.js').PanelContext} ctx */
function Layers(ctx) {
  const { session, ui, head } = ctx;
  const m = createMemo(() => layersModel(ui.font(), ui.glyph(), ui.master(), ui.selection()));
  // The section's header carries the scope, the glyph and the layer in view, instead of each heading naming them.
  createEffect(() => {
    const v = m();
    const im = v?.masters.flatMap((ms) => ms.intermediates).find((x) => x.current);
    return v ? `${v.glyph}, ${im?.name ?? v.masters.find((ms) => ms.current)?.name ?? ''}` : '';
  }, (/** @type {string} */ text) => head?.setCount(text));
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
  const Icon = (/** @type {string} */ name) => tpl`<span class=${`icon icon-${name}`} aria-hidden="true"></span>`;
  const Layer = (/** @type {any} */ l, /** @type {string} */ parent = '') => tpl`<li class=${`pane-row${parent ? ' row-nested' : ''}`} aria-current=${l.current ? 'true' : undefined}>
    <button type="button" class="row-pick" data-master=${l.id} data-intermediate=${parent ? '' : undefined} aria-pressed=${String(l.current)} title=${parent ? `Intermediate layer ${l.name} of ${parent}` : `Show the ${l.name} master`} onClick=${() => session.canvas.setMaster(l.id)}>${Icon('stack')}<span class="row-name">${l.name}</span><span class="row-value">${parent ? 'intermediate' : l.where}</span></button></li>`;
  const Shape = (/** @type {any} */ row) => tpl`<li class="pane-row shape-row" data-shape-row=${row.id}>
    <button type="button" class="row-pick" data-shape=${row.id} data-act="select" aria-pressed=${String(row.selected)} title=${`Select ${row.id}; Shift adds it to the selection`} onClick=${(/** @type {MouseEvent} */ e) => pick(row, e)}>${Icon(row.kind === 'path' ? 'bezier-curve' : 'puzzle-piece')}<span class="row-name">${row.name}</span><span class="row-value">${row.kind === 'path' ? row.text : ''}</span><code class="row-value">${row.id}</code></button>
    ${row.up || row.down ? tpl`<span class="shape-order">
      <button type="button" class="icon-btn" data-act="up" aria-label=${`Move ${row.id} up`} title="Move up in the path order" disabled=${!row.up} onClick=${(/** @type {Event} */ e) => move(e, row, 'up')}><span class="icon icon-caret-down icon-turned" aria-hidden="true"></span></button>
      <button type="button" class="icon-btn" data-act="down" aria-label=${`Move ${row.id} down`} title="Move down in the path order" disabled=${!row.down} onClick=${(/** @type {Event} */ e) => move(e, row, 'down')}><span class="icon icon-caret-down" aria-hidden="true"></span></button>
    </span>` : ''}</li>`;
  return tpl`<${Show} when=${m} fallback=${() => tpl`<div class="empty-state"><p>No layer in this master.</p></div>`}>${() => tpl`
    ${Head('Layers', () => String(m().masters.length + m().masters.reduce((n, ms) => n + ms.intermediates.length, 0)))}
    <ul class="plain layer-list">${() => m().masters.map((ms) => [Layer(ms), ...ms.intermediates.map((im) => Layer(im, ms.name))])}</ul>
    ${Head('Shapes', () => String(m().paths.length || ''))}
    ${() => m().paths.length ? tpl`<ul class="plain shape-list">${() => m().paths.map(Shape)}</ul>` : tpl`<div class="empty-state"><p>No shapes. Draw with the Pen (P).</p></div>`}
    ${Head('Stroke endings', () => (m().endings?.length ? String(m().endings.length) : ''))}
    ${() => !m().endings ? tpl`<div class="empty-state" data-endings="unconfirmed"><p>Not confirmed. The agent infers them until you confirm its proposal.</p></div>`
      : m().endings.length ? tpl`<ul class="plain">${m().endings.map((e) => tpl`<li class="pane-row"><span class="row-name">${e.name}</span><span class="row-value">${e.text}</span><code class="row-value">${e.id}</code></li>`)}</ul>`
      : tpl`<div class="empty-state"><p>None: confirmed that this glyph has no stroke endings.</p></div>`}`}</${Show}>`;
}

/** @type {import('./index.js').Panel} */
export default {
  id: 'layers',
  label: 'Layers',
  icon: 'stack',
  title: 'Layers: the masters and intermediate layers, shapes and stroke endings of the glyph in view',
  mount: solidPanel(Layers),
};
