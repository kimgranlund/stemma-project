// The Selection pane as an inspector (docs/design/screen-layout.md, 2026-12-19; Kim chose it on 18 December): the
// selection's values, top to bottom as Figma's Design panel orders them. What is selected and its type, then its
// position as label-inside fields, then its shape (corner angles, handle length and tension), then the same point in
// the other masters, then Align for two or more points. It draws infoModel (infoModel.js), as the pinned footer does,
// and turns typing into the same operations a drag or the agent uses. The parts are the pane anatomy's
// (docs/design/ui-components.md). The keyboard shortcuts this pane used to list are in the Cmd-/ sheet (shortcuts.js).

import { render } from '../vendor/solid/web/web.js';
import { Switch, Match, createMemo, onCleanup, untrack } from '../vendor/solid/solid-js/solid.js';
import { tpl } from './panels/solid.js';
import { infoModel } from './infoModel.js';
import { findPoint, layerInView, sourceTargets, targetSpelling } from '../core/model.js';
import { editPlace, nameAt } from '../core/editPlace.js';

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
 * The key of a section of fields: it changes with the thing selected and its glyph (by id: a rename keeps the field) and
 * master, whose fields write elsewhere.
 * @param {any} session @param {ReturnType<typeof infoModel>} m @returns {string}
 */
export function sectionKey(session, m) {
  const { glyphId, master } = editPlace(session);
  return m.kind === 'one' ? `one ${glyphId} ${master} ${m.point.id}` : m.kind === 'component' ? `component ${glyphId} ${master} ${m.id}` : m.kind;
}

/**
 * The handlers of a field in a section that is taken down when something else is selected. Chromium fires a change
 * for the value typed in a field it removes; WebKit fires none (Playwright's WebKit, tried 23 December 2026), so there
 * the value is written once the section is down, unless it is blank or the one shown. Chromium also fires one for a text
 * the program put over a typed one, which is not written. After a change the field shows the value that holds. Called
 * while the section is built.
 * @param {(input: HTMLInputElement) => void} write
 * @param {() => any} shown the value the field shows when nothing is typed
 */
export function typedField(write, shown) {
  /** @type {{ input: HTMLInputElement, text: string, waits: boolean } | null} */
  let typed = null;
  // Not in the clean-up itself, which runs inside the redraw. A value put back by an edit meanwhile is not the typed one.
  onCleanup(() => queueMicrotask(() => { if (typed?.waits && typed.input.value === typed.text) write(typed.input); }));
  return {
    input: (/** @type {any} */ e) => {
      const input = e.currentTarget, text = input.value;
      typed = { input, text, waits: text.trim() !== '' && text !== String(shown()) };
    },
    change: (/** @type {any} */ e) => {
      const input = e.currentTarget, own = !typed || typed.text === input.value;
      typed = null;
      try { if (own) write(input); } finally { input.value = String(shown()); }
    },
    // Left with no change: nothing waits. Still the active element, it is the window that lost the focus.
    blur: (/** @type {any} */ e) => { if (e.currentTarget.isConnected && document.activeElement !== e.currentTarget) typed = null; },
  };
}

/**
 * Run a typed coordinate on the node, handle or component it was typed for, in the glyph and master it was typed for
 * (#926). By the time a field commits, the selection, the glyph or the master in view may be another, so at is taken
 * when the field is built, and the move is worked out from where the thing is now. Gone by then, or with another font
 * opened, nothing is written: history is the undo list of the open font, which only an open replaces.
 * @param {any} session
 * @param {import('../core/editPlace.js').EditPlace & { id: string }} at
 * @param {'x' | 'y'} axis
 * @param {number} value
 * @returns {boolean} whether anything was written
 */
export function setTypedPosition(session, at, axis, value) {
  const s = session.state;
  const glyph = nameAt(session, at);
  const layer = glyph ? layerInView(session.font.glyphs[glyph], at.master) : undefined;
  if (!glyph || !layer) return false;
  const point = findPoint(layer, at.id)?.point;
  const [x, y] = point ? [point.x, point.y] : layer.components?.find((c) => c.id === at.id)?.transform.slice(4, 6) ?? [NaN, NaN];
  const d = { dx: axis === 'x' ? value - x : 0, dy: axis === 'y' ? value - y : 0 };
  if (!Number.isFinite(d.dx + d.dy) || (!d.dx && !d.dy)) return false;
  // The numeric twin of a drag: typing a coordinate runs the same operation.
  const step = !point ? { op: 'moveComponent', args: { id: at.id, ...d } }
    : point.kind === 'handle' ? { op: 'moveHandle', args: { id: at.id, ...d } } : { op: 'moveNodes', args: { ids: [at.id], ...d } };
  // A gesture runs on the glyph and master in view; once the view has left, the step names its own through edit.
  if (glyph === s.glyph && at.master === s.master) session.canvas.commitSteps([step], 'Set position');
  else {
    // All masters as the gesture has it: every source that holds the thing. The scope "all" would refuse one without it.
    const drawing = session.font.glyphs[glyph];
    const holds = (/** @type {string} */ t) => { const l = layerInView(drawing, t); return !!l && (point ? !!findPoint(l, at.id) : !!l.components?.some((c) => c.id === at.id)); };
    const masters = s.allMasters ? sourceTargets(drawing).filter(holds) : [at.master];
    session.act('edit', { steps: masters.map((master) => ({ ...step, glyph, master })), why: `Set position${s.allMasters ? ' (all masters)' : ''}` });
  }
  return true;
}

/**
 * The number field of a coordinate, in Selection and in Info. It writes to the thing it is built for, in the glyph and
 * master in view then. A blank or unreadable value writes nothing, and after a change the field shows the value that holds.
 * @param {any} session @param {string} id @param {'x' | 'y'} axis @param {() => number} value @param {string} [label] its accessible name
 */
function coordinateInput(session, id, axis, value, label) {
  const at = { ...editPlace(session), id };
  // A memo, so an edit elsewhere in the font leaves a value being typed: only a new value here is drawn over it.
  const shown = createMemo(value);
  const on = typedField((input) => { if (input.value.trim() !== '') setTypedPosition(session, at, axis, Number(input.value)); }, shown);
  return tpl`<input type="number" step="1" data-axis=${axis} aria-label=${label} value=${shown} onInput=${on.input} onChange=${on.change} onBlur=${(/** @type {FocusEvent} */ e) => {
    on.blur(e);
    const input = /** @type {HTMLInputElement} */ (e.currentTarget);
    if (!input.value) input.value = String(shown());
  }} onKeyDown=${(/** @type {KeyboardEvent} */ e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    const input = /** @type {HTMLInputElement} */ (e.currentTarget);
    // With no draft, let layout reveal a field covered by a floating pane.
    if (input.value === String(shown())) return;
    e.preventDefault();
    e.stopPropagation();
    input.value = String(shown());
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }} />`;
}

/**
 * Mount the inspector into root. Returns dispose.
 * @param {{ ui: any, session: any, root: Element, measure: (layer: any) => any }} opts
 * @returns {() => void}
 */
export function mountInspector({ ui, session, root, measure }) {
  const commit = (/** @type {any[]} */ steps, /** @type {string} */ label) => session.canvas.commitSteps(steps, label);
  const { One, Component } = inspectorDetails(session, ui);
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
      return m.kind === 'many' ? `many ${ui.selection().join(' ')}` : sectionKey(session, m);
    });
    const history = createMemo(() => { ui.font(); return session.state.undoStack; });
    /** The model while it is still of this kind (a section being taken down may read it once more). @param {string} kind */
    const as = (kind) => () => { const m = model(); return /** @type {any} */ (m.kind === kind ? m : null); };
    return tpl`<${Switch}>
      <${Match} when=${() => model().kind === 'layer' || model().kind === 'none'}>${() => Empty(model())}</${Match}>
      <${Match} when=${() => model().kind === 'one'}>${() => { key(); history(); return untrack(() => One(as('one'))); }}</${Match}>
      <${Match} when=${() => model().kind === 'many'}>${() => { key(); return untrack(() => Many(as('many'))); }}</${Match}>
      <${Match} when=${() => model().kind === 'component'}>${() => { key(); history(); return untrack(() => Component(as('component'))); }}</${Match}>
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
 * @param {any} session @param {any} ui @param {boolean} pinned */
export function inspectorDetails(session, ui, pinned = false) {
  const commit = (/** @type {any[]} */ steps, /** @type {string} */ label) => session.canvas.commitSteps(steps, label);
  /** A label-inside coordinate. @param {string} id @param {'x' | 'y'} axis @param {() => number} value */
  const Field = (id, axis, value) => tpl`<label class="field-in"><span class="field-label">${axis.toUpperCase()}</span>${coordinateInput(session, id, axis, value, `${axis.toUpperCase()} position`)}</label>`;

  const master = () => { ui.font(); ui.master(); return targetSpelling(session.font, session.state.master); };
  /** @param {string} label @param {() => string} address */
  const addressRow = (label, address) => tpl`<details class="inspector-address"><summary>${label}</summary>${address}</details>`;

  /** @param {() => any} m the model while one point is selected */
  function One(m) {
    const first = m();
    const p = () => m()?.point ?? first.point;
    // A smooth node between a line and a curve is stored as tangent (Glyphs' own name for it); it shows as Smooth.
    const type = () => { const t = (m() ?? first).rows.find((/** @type {[string, string]} */ [k]) => k === 'type')?.[1]; return t === 'tangent' ? 'smooth' : t; };
    const shape = () => (m() ?? first).rows.filter((/** @type {[string, string]} */ [k]) => k !== 'type');
    const others = () => (m() ?? first).others;
    return tpl`<div data-inspector="one">
      ${Head(() => inspectorTitle(m() ?? first), master)}
      ${!pinned && first.point.kind === 'node' ? tpl`<ui-segmented role="group" aria-label="Node type" class="segmented inspector-type">${NODE_TYPES.map((t) => tpl`<button type="button" data-node-type=${t.type} title=${t.title} aria-pressed=${() => String(type() === t.type)} onClick=${() => { if (type() !== t.type) commit([{ op: 'setNodeType', args: { ids: [p().id], type: t.type } }], `Make ${t.type === 'g2' ? 'super-smooth' : t.type}`); }}>${t.label}</button>`)}</ui-segmented>` : ''}
      ${pinned ? '' : Head(() => 'Position')}
      <div class="field-grid">${Field(first.point.id, 'x', () => p().x)}${Field(first.point.id, 'y', () => p().y)}</div>
      ${pinned && first.point.kind === 'node' ? () => Rows([['Type', NODE_TYPES.find(t => t.type === type())?.label ?? type()]]) : ''}
      ${() => (shape().length ? [pinned ? '' : Head(() => (first.point.kind === 'node' ? 'Shape' : 'Handle')), Rows(shape())] : '')}
      ${() => (others().length ? [Head(() => 'Other masters'), Rows(others())] : '')}
      ${addressRow('Point ID', () => (m() ?? first).address)}
    </div>`;
  }

  /** @param {() => any} m the model while one component is selected */
  function Component(m) {
    const first = m();
    const c = () => m() ?? first;
    return tpl`<div data-inspector="component">
      ${Head(() => inspectorTitle(c()), () => c().base)}
      ${pinned ? '' : Head(() => 'Position')}
      <div class="field-grid">${Field(first.id, 'x', () => c().x)}${Field(first.id, 'y', () => c().y)}</div>
      ${() => Rows([['Follows', c().bind]])}
      ${addressRow('Component ID', () => c().address)}
    </div>`;
  }

  return { One, Component };
}
