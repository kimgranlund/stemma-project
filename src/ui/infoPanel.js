// The Info panel under the canvas: what is selected, its coordinates as
// fields, its measures, the same point in the other masters, and a slider
// per smart-component axis. A Solid component with html templates
// (docs/design/code-rubric.md, section P). It draws infoModel (infoModel.js)
// and turns typing into the same operations a drag or the agent uses. The parts the Selection pane's inspector
// repeats are marked data-info-selection, and hide while it shows; the glyph's line and the smart sliders stay.

import { render } from '../vendor/solid/web/web.js';
import { Switch, Match, createMemo } from '../vendor/solid/solid-js/solid.js';
import { tpl } from './panels/solid.js';
import { infoModel, glyphInfo } from './infoModel.js';


/**
 * Mount the panel into root. Returns dispose.
 * @param {{ ui: any, session: any, root: Element, measure: (layer: any) => any }} opts
 */
export function mountInfo({ ui, session, root, measure }) {
  const commit = (steps, label) => session.canvas.commitSteps(steps, label);
  function Panel() {
    const model = createMemo(() => {
      // The preview matters only with one point selected: its coordinates follow a drag.
      ui.font(); ui.glyph(); ui.master(); ui.allMasters();
      if (ui.selection().length === 1) ui.preview();
      const s = session.state;
      return infoModel({ font: session.font, glyph: s.glyph, master: s.master, layer: session.layer, selection: ui.selection(), agentSelection: s.agentSelection, measure });
    });
    // The glyph's own line, whatever is selected, as Glyphs' Info box shows it above the selection.
    const glyphLine = createMemo(() => { ui.font(); ui.glyph(); ui.master(); ui.allMasters(); const s = session.state; return glyphInfo(session.font, s.glyph, session.layer); });
    return tpl`${() => GlyphLine(glyphLine())}<${Switch}>
      <${Match} when=${() => model().kind === 'layer'}>${() => Layer(model())}</${Match}>
      <${Match} when=${() => model().kind === 'many'}>${() => tpl`<p data-info-selection>${`${manyText(model())} selected${model().byAgent ? ' by the agent' : ''}${model().size ? `, ${model().components ? 'the points ' : ''}${model().size.width} × ${model().size.height} u` : ''}.`}</p>`}</${Match}>
      <${Match} when=${() => model().kind === 'one'}>${() => One(model())}</${Match}>
      <${Match} when=${() => model().kind === 'component'}>${() => Component(model())}</${Match}>
    </${Switch}>`;
  }

  /** "3 points", "2 components", "2 points and 1 component". @param {{ count: number, components: number }} m */
  function manyText(m) {
    const n = (k, one, many) => (k ? [`${k} ${k === 1 ? one : many}`] : []);
    return [...n(m.count - m.components, 'point', 'points'), ...n(m.components, 'component', 'components')].join(' and ');
  }

  /** Name and Unicode, then left sidebearing, width and right sidebearing, each with its spacing link if it has one. */
  function GlyphLine(g) {
    // The space is in the string: a template drops one between its start and an element.
    const side = (label, value, key) => [tpl`<span class="muted">${label}</span>`, tpl`<span>${value}${key ? tpl`<span class="muted">${` ${key}`}</span>` : ''}</span>`];
    return tpl`<div class="info-grid" data-info-glyph>
      <span class="muted">glyph</span><span>${`${g.name}  ${g.unicode}`}</span>
      ${side('left', g.left, g.keys.left)}
      <span class="muted">width</span><span>${g.width}</span>
      ${side('right', g.right, g.keys.right)}
    </div>`;
  }

  function Layer(m) {
    return tpl`<p class="muted" data-info-selection>${`${m.paths} paths, ${m.nodes} nodes. Click a node or handle, or drag a marquee.`}</p>
      ${m.smart.length ? tpl`<h3>Smart components</h3>${m.smart.map(SmartRow)}` : ''}`;
  }

  function SmartRow(c) {
    return tpl`<h3 class="smart-head"><code>${c.id}</code>${` ${c.base}`}</h3>
      <div class="info-grid smart-grid">${c.axes.map((a) => {
        const id = `smart-${c.id}-${a.name}`;
        let out;
        // Releasing the slider runs the same operation the agent and the CLI use, as one undo step.
        return [
          tpl`<label class="muted" for=${id}>${a.name}</label>`,
          tpl`<span class="smart-slider"><input id=${id} type="range" data-comp=${c.id} data-smart-axis=${a.name} min=${a.min} max=${a.max} step="1" value=${a.value}
            onInput=${(e) => { out.value = e.currentTarget.value; }}
            onChange=${(e) => commit([{ op: 'setComponentValues', args: { id: c.id, values: { [a.name]: Number(e.currentTarget.value) } } }], `Set ${a.name}`)} /><output ref=${(el) => { out = el; }}>${a.shown}</output></span>`,
        ];
      })}</div>`;
  }

  /** One selected component: its base, offset (typing runs moveComponent, as a drag does) and its own sliders. */
  function Component(m) {
    const set = (axis) => (e) => {
      const v = Number(e.currentTarget.value);
      commit([{ op: 'moveComponent', args: { id: m.id, dx: axis === 'x' ? v - m.rawX : 0, dy: axis === 'y' ? v - m.rawY : 0 } }], 'Set position');
    };
    return tpl`<div class="info-grid" data-info-selection>
      <span class="muted">id</span><span>${m.address}</span>
      <span class="muted">base</span><span>${m.base}</span>
      <span class="muted">x</span><span><input data-axis="x" type="number" step="1" value=${m.x} onChange=${set('x')} /></span>
      <span class="muted">y</span><span><input data-axis="y" type="number" step="1" value=${m.y} onChange=${set('y')} /></span>
      <span class="muted">follows</span><span>${m.bind}</span>
    </div>
    ${m.smart.map(SmartRow)}`;
  }

  function One(m) {
    const p = m.point;
    // The numeric twin of a drag: typing a coordinate runs the same operation.
    const set = (axis) => (e) => {
      const v = Number(e.currentTarget.value);
      const d = axis === 'x' ? { dx: v - p.rawX, dy: 0 } : { dx: 0, dy: v - p.rawY };
      const step = p.kind === 'handle' ? { op: 'moveHandle', args: { id: p.id, ...d } } : { op: 'moveNodes', args: { ids: [p.id], ...d } };
      commit([step], 'Set position');
    };
    return tpl`<div class="info-grid" data-info-selection>
      <span class="muted">id</span><span>${m.address}</span>
      <span class="muted">x</span><span><input data-axis="x" type="number" step="1" value=${p.x} onChange=${set('x')} /></span>
      <span class="muted">y</span><span><input data-axis="y" type="number" step="1" value=${p.y} onChange=${set('y')} /></span>
      ${[...m.rows, ...m.others].map(([k, v]) => [tpl`<span class="muted">${k}</span>`, tpl`<span>${v}</span>`])}
    </div>`;
  }

  root.textContent = '';
  return render(Panel, root);
}
