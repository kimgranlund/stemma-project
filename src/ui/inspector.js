// The Selection pane as an inspector (docs/design/screen-layout.md, 2026-12-19; Kim chose it on 18 December): the
// selection's values, top to bottom as Figma's Design panel orders them. What is selected and its type, then its
// position as label-inside fields, then its shape (corner angles, handle length and tension), then the same point in
// the other masters, then Align for two or more points. It draws infoModel (infoModel.js), as the pinned footer does,
// and turns typing into the same operations a drag or the agent uses. The parts are the pane anatomy's
// (docs/design/ui-components.md). The keyboard shortcuts this pane used to list are in the Cmd-/ sheet (shortcuts.js).

import { render } from '../vendor/solid/web/web.js';
import { Switch, Match, createMemo, untrack } from '../vendor/solid/solid-js/solid.js';
import { tpl } from './panels/solid.js';
import { targetSpelling } from '../core/model.js';
import { infoModel } from './infoModel.js';

/** The node types the type control offers, in the order Glyphs' context menu lists them, with the op's spelling.
 * @type {{ type: string, label: string, title: string }[]} */
export const NODE_TYPES = [
  { type: 'corner', label: 'Corner', title: 'Corner: the handles move apart' },
  { type: 'smooth', label: 'Smooth', title: 'Smooth: the handles stay in line' },
  { type: 'g2', label: 'G2', title: 'Super-smooth (G2): curvature continuous' },
];

/**
 * What the inspector's header names: "Node n14", "Handle h3", "3 points", "Component c1", or nothing.
 * @param {ReturnType<typeof infoModel>} m
 * @returns {string}
 */
export function inspectorTitle(m) {
  if (m.kind === 'one') return `${m.point.kind === 'node' ? 'Node' : 'Handle'} ${m.point.id}`;
  if (m.kind === 'component') return `Component ${m.id}`;
  if (m.kind === 'many') {
    const n = (/** @type {number} */ k, /** @type {string} */ one, /** @type {string} */ many) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
    return [...n(m.count - m.components, 'point', 'points'), ...n(m.components, 'component', 'components')].join(' and ');
  }
  return '';
}

/**
 * Mount the inspector into root. Returns dispose.
 * @param {{ ui: any, session: any, root: Element, measure: (layer: any) => any }} opts
 * @returns {() => void}
 */
export function mountInspector({ ui, session, root, measure }) {
  const commit = (/** @type {any[]} */ steps, /** @type {string} */ label) => session.canvas.commitSteps(steps, label);
  const { One, Component } = inspectorDetails(session);
  function Panel() {
    const model = createMemo(() => {
      // As the footer: the preview matters only with one point selected, whose coordinates follow a drag.
      ui.font(); ui.glyph(); ui.master(); ui.allMasters();
      if (ui.selection().length === 1) ui.preview();
      const s = session.state;
      return infoModel({ font: session.font, glyph: s.glyph, master: s.master, layer: session.layer, selection: ui.selection(), agentSelection: s.agentSelection, measure });
    });
    // Each section is built once per thing selected and its values follow the model in place, so a commit from a
    // field or the type control keeps that control (its focus, so Tab from X reaches Y); a new selection builds anew.
    const key = createMemo(() => {
      const m = model();
      if (m.kind === 'one') return m.address;
      if (m.kind === 'component') return m.address;
      if (m.kind === 'many') return `many ${ui.selection().join(' ')}`;
      return m.kind;
    });
    /** The model while it is still of this kind (a section being taken down may read it once more). @param {string} kind */
    const as = (kind) => () => { const m = model(); return /** @type {any} */ (m.kind === kind ? m : null); };
    return tpl`<${Switch}>
      <${Match} when=${() => model().kind === 'layer' || model().kind === 'none'}>${() => Empty(model())}</${Match}>
      <${Match} when=${() => model().kind === 'one'}>${() => { key(); return untrack(() => One(as('one'))); }}</${Match}>
      <${Match} when=${() => model().kind === 'many'}>${() => { key(); return untrack(() => Many(as('many'))); }}</${Match}>
      <${Match} when=${() => model().kind === 'component'}>${() => { key(); return untrack(() => Component(as('component'))); }}</${Match}>
    </${Switch}>`;
  }

  /** Nothing selected: one line, and what the layer holds. @param {any} m */
  function Empty(m) {
    return tpl`<div class="empty-state" data-inspector="empty"><p>Nothing selected. Click a node or handle, or drag a marquee.</p>
      ${m.kind === 'layer' ? tpl`<p>${`${m.paths} ${m.paths === 1 ? 'path' : 'paths'}, ${m.nodes} nodes in this layer.`}</p>` : ''}</div>`;
  }

  /** The selected nodes in the layer in view, with their x and y (anchors, handles and components left out). */
  const selectedNodes = () => {
    const ids = new Set(ui.selection());
    return session.layer.paths.flatMap((/** @type {any} */ path) => path.points.filter((/** @type {any} */ q) => q.kind === 'node' && ids.has(q.id)));
  };

  /** @param {() => any} m the model while several things are selected */
  function Many(m) {
    const first = m();
    // Align moves each node with its handles to the nodes' mean, as a drag of that node would, so curves keep their
    // shape and smooth nodes stay smooth: one moveNodes per node, one undo step.
    const nodes = untrack(selectedNodes);
    const align = (/** @type {'x' | 'y'} */ axis) => {
      const now = selectedNodes();
      const mean = now.reduce((t, q) => t + q[axis], 0) / now.length;
      const steps = now.filter((q) => q[axis] !== mean).map((q) => ({ op: 'moveNodes', args: { ids: [q.id], dx: axis === 'x' ? mean - q.x : 0, dy: axis === 'y' ? mean - q.y : 0 } }));
      if (steps.length) commit(steps, axis === 'x' ? 'Align to one x' : 'Align to one y');
    };
    const size = () => (m() ?? first).size;
    return tpl`<div data-inspector="many">
      ${Head(() => inspectorTitle(m() ?? first), () => ((m() ?? first).byAgent ? 'by the agent' : ''))}
      ${() => (size() ? [Head(() => 'Size'), Rows([['Width', `${size().width} u`], ['Height', `${size().height} u`]])] : '')}
      ${nodes.length >= 2 ? [Head(() => 'Align'), tpl`<div class="pane-actions inspector-align"><button type="button" data-align="x" title="Move the selected nodes and their handles to their mean x" onClick=${() => align('x')}>Align x</button><button type="button" data-align="y" title="Move the selected nodes and their handles to their mean y" onClick=${() => align('y')}>Align y</button></div>`] : ''}
    </div>`;
  }

  root.textContent = '';
  return render(Panel, root);
}

/** A section header with its name and an optional count. @param {() => string} name @param {() => string} [count] */
const Head = (name, count = () => '') => tpl`<div class="section-head"><h3><span class="section-title">${name}</span></h3><span class="section-count">${count}</span></div>`;

/** Read-only rows: a name and a muted value. @param {[string, string][]} rows */
const Rows = (rows) => rows.map(([k, v]) => tpl`<div class="pane-row"><span class="row-name">${k[0].toUpperCase() + k.slice(1)}</span><span class="row-value">${v}</span></div>`);

/** Shared single-selection controls. Keep the footer read-only for node type.
 * @param {any} session @param {boolean} pinned */
export function inspectorDetails(session, pinned = false) {
  const commit = (/** @type {any[]} */ steps, /** @type {string} */ label) => session.canvas.commitSteps(steps, label);
  /** A label-inside number field that commits on change. A blank or unreadable value commits nothing; when the commit
   * changes nothing (refused, or no move) the field shows the point's value again rather than what was typed.
   * @param {string} label @param {string} axis @param {() => number} value @param {(v: number) => void} set */
  const Field = (label, axis, value, set) => tpl`<label class="field-in"><span class="field-label">${label}</span><input type="number" step="1" data-axis=${axis} aria-label=${`${label} position`} value=${value}
    onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      const input = /** @type {HTMLInputElement} */ (e.currentTarget);
      input.value = String(value());
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }}
    onBlur=${(/** @type {FocusEvent} */ e) => {
      const input = /** @type {HTMLInputElement} */ (e.currentTarget);
      if (!input.value) input.value = String(value());
    }}
    onChange=${(/** @type {any} */ e) => {
      const input = /** @type {HTMLInputElement} */ (e.currentTarget);
      const v = input.value.trim() === '' ? NaN : Number(input.value);
      if (Number.isFinite(v)) set(v);
      input.value = String(value());
    }} /></label>`;

  const master = () => targetSpelling(session.font, session.state.master);
  /** @param {string} label @param {string} address */
  const addressRow = (label, address) => tpl`<details class="inspector-address"><summary>${label}</summary>${address}</details>`;

  /** @param {() => any} m the model while one point is selected */
  function One(m) {
    const first = m();
    const p = () => m()?.point ?? first.point;
    // The numeric twin of a drag: typing a coordinate runs the same operation.
    const set = (/** @type {'x' | 'y'} */ axis) => (/** @type {number} */ v) => {
      const pt = p();
      const d = axis === 'x' ? { dx: v - pt.rawX, dy: 0 } : { dx: 0, dy: v - pt.rawY };
      if (!d.dx && !d.dy) return;
      commit([pt.kind === 'handle' ? { op: 'moveHandle', args: { id: pt.id, ...d } } : { op: 'moveNodes', args: { ids: [pt.id], ...d } }], 'Set position');
    };
    // A smooth node between a line and a curve is stored as tangent (Glyphs' own name for it); it shows as Smooth.
    const type = () => { const t = (m() ?? first).rows.find((/** @type {[string, string]} */ [k]) => k === 'type')?.[1]; return t === 'tangent' ? 'smooth' : t; };
    const shape = () => (m() ?? first).rows.filter((/** @type {[string, string]} */ [k]) => k !== 'type');
    const others = () => (m() ?? first).others;
    return tpl`<div data-inspector="one">
      ${Head(() => inspectorTitle(m() ?? first), master)}
      ${!pinned && first.point.kind === 'node' ? tpl`<ui-segmented role="group" aria-label="Node type" class="segmented inspector-type">${NODE_TYPES.map((t) => tpl`<button type="button" data-node-type=${t.type} title=${t.title} aria-pressed=${() => String(type() === t.type)} onClick=${() => { if (type() !== t.type) commit([{ op: 'setNodeType', args: { ids: [p().id], type: t.type } }], `Make ${t.type === 'g2' ? 'super-smooth' : t.type}`); }}>${t.label}</button>`)}</ui-segmented>` : ''}
      ${Head(() => 'Position')}
      <div class="field-grid">${Field('X', 'x', () => p().x, set('x'))}${Field('Y', 'y', () => p().y, set('y'))}</div>
      ${pinned && first.point.kind === 'node' ? () => Rows([['Type', NODE_TYPES.find(t => t.type === type())?.label ?? type()]]) : ''}
      ${() => (shape().length ? [Head(() => (first.point.kind === 'node' ? 'Shape' : 'Handle')), Rows(shape())] : '')}
      ${() => (others().length ? [Head(() => 'Other masters'), Rows(others())] : '')}
      ${addressRow('Point ID', first.address)}
    </div>`;
  }

  /** @param {() => any} m the model while one component is selected */
  function Component(m) {
    const first = m();
    const c = () => m() ?? first;
    const set = (/** @type {'x' | 'y'} */ axis) => (/** @type {number} */ v) => {
      const dx = axis === 'x' ? v - c().rawX : 0, dy = axis === 'y' ? v - c().rawY : 0;
      if (dx || dy) commit([{ op: 'moveComponent', args: { id: c().id, dx, dy } }], 'Set position');
    };
    return tpl`<div data-inspector="component">
      ${Head(() => inspectorTitle(c()), () => c().base)}
      ${Head(() => 'Position')}
      <div class="field-grid">${Field('X', 'x', () => c().x, set('x'))}${Field('Y', 'y', () => c().y, set('y'))}</div>
      ${() => Rows([['Follows', c().bind]])}
      ${addressRow('Component ID', first.address)}
    </div>`;
  }

  return { One, Component };
}
