// Each pane runs the editor's own change handlers. The guide only reads the draft and the stored point.
import { createSession } from '../src/agent/session.js';
import { createStage, renderFrame } from '../src/canvas/render.js';
import { createView } from '../src/canvas/view.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { measureLayer } from '../src/measure/index.js';
import { mountInfo } from '../src/ui/infoPanel.js';
import { mountInspector } from '../src/ui/inspector.js';
import { PANES } from '../src/ui/layout.js';
import { createViewState } from '../src/ui/viewState.js';

const { min, start, max } = PANES.left;
const pointY = layer => layer.paths.find(path => path.id === 'p1').points.find(point => point.id === 'n16').y;

export function mountCoordinates(root) {
  root.innerHTML = `
    <p>Type <b>525</b> in each Y field. Watch the draft change while Bold stays at 515 font units. Press Enter, then clear Y and press Tab.</p>
    <div class="coordinate-tools">
      <div class="cases" role="group" aria-label="Left pane width in CSS pixels">
        <span>Pane width</span>
        ${[min, start, 280, max].map(px => `<button type="button" data-width="${px}">${px} px</button>`).join('')}
      </div>
      <button type="button" data-reset-coordinates>Reset both</button>
    </div>
    <div class="coordinate-pair">
      <div data-coordinate="selection" role="group" aria-label="Selection inspector"></div>
      <div data-coordinate="info" role="group" aria-label="Pinned Info footer"></div>
    </div>
    <div class="guidance coordinate-note">
      <div><h4>Blank or zero?</h4><p>Selection restores the last value for a blank or a lone minus sign. Info reads either as zero. Type <b>0</b> and both move the point to the baseline. Try <b>526.5</b> to see both store 527.</p></div>
      <div><h4>Which box counts?</h4><p>Tab from X to Y. Selection draws focus around the label and input together. Info draws it around the input alone. The measurements show those boxes in CSS pixels at the chosen pane width.</p></div>
    </div>`;

  const widths = root.querySelectorAll('[data-width]');
  function resize(width) {
    root.style.setProperty('--left-pane', width + 'px');
    for (const button of widths) button.setAttribute('aria-pressed', String(Number(button.dataset.width) === width));
  }
  for (const button of widths) button.onclick = () => resize(Number(button.dataset.width));
  resize(start);

  let dispose = [];
  function reset() {
    for (const stop of dispose) stop();
    dispose = Array.from(root.querySelectorAll('[data-coordinate]'), host => mountPane(host));
  }
  root.querySelector('[data-reset-coordinates]').onclick = reset;
  reset();
}

export function mountPane(host, prefix = 'coordinate') {
  const kind = host.dataset.coordinate;
  const selection = kind === 'selection';
  const title = selection ? 'Selection inspector' : 'Pinned Info footer';
  host.innerHTML = `
    <div class="coordinate-title">
      <h3>${title}</h3>
      <button type="button" data-undo aria-label="Undo in ${title}">Undo</button>
    </div>
    <div class="coordinate-window">
      <div class="left-pane coordinate-pane">
        ${selection ? '<div class="pane-body"><div class="pane"><div class="inspector" data-panel></div></div></div>' :
          '<div class="pane-foot"><div data-panel></div></div>'}
      </div>
    </div>
    <div class="coordinate-size">${selection ? 'Y label and input' : 'Y input'} <code data-field-size></code></div>
    <div class="coordinate-result">
      <svg class="coordinate-canvas" viewBox="0 0 182 164" role="img" aria-label="Current Bold outline with n16 selected"></svg>
      <dl>
        <dt>Draft Y</dt><dd data-draft></dd>
        <dt>Stored Bold Y</dt><dd data-bold aria-live="polite"></dd>
        <dt>Light Y</dt><dd data-light></dd>
        <dt>Undo steps</dt><dd data-steps></dd>
      </dl>
    </div>`;

  const get = selector => host.querySelector(selector);
  const session = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-bold' });
  session.canvas.setSelection(['n16']);
  const ui = createViewState(session);
  const panel = get('[data-panel]');
  const mount = selection ? mountInspector : mountInfo;
  const unmount = mount({ root: panel, ui, session, measure: measureLayer });
  const stage = createStage(get('svg'), { idPrefix: prefix + '-' + kind + '-' });
  const view = createView({ zoom: 0.22, tx: 25, ty: 143 });
  const undo = get('[data-undo]');
  undo.onclick = () => session.tools.history('undo');

  function render() {
    const layers = session.font.glyphs.n.layers;
    get('[data-bold]').textContent = pointY(layers['m-bold']);
    get('[data-light]').textContent = pointY(layers['m-light']);
    get('[data-steps]').textContent = session.state.undoStack.length;
    undo.disabled = !session.state.undoStack.length;
    renderFrame(stage, { layer: session.layer, view, selection: session.state.selection, metrics: { baseline: 0, xHeight: 500 } });
  }

  // Info replaces its inputs on commit. Read the new field after Solid flushes, including after Undo.
  function readField() {
    const field = get('[data-axis=y]');
    if (!field) return;
    if (!selection) {
      get('[data-axis=x]').setAttribute('aria-label', 'X position');
      field.setAttribute('aria-label', 'Y position');
    }
    get('[data-draft]').textContent = field.validity.badInput ? 'Incomplete' : field.value || 'Blank';
    const box = selection ? field.closest('.field-in') : field;
    const { width, height } = box.getBoundingClientRect();
    get('[data-field-size]').textContent = `${width} × ${height} px`;
  }
  let frame;
  function scheduleRead() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(readField);
  }
  const off = session.subscribe(() => { render(); scheduleRead(); });
  const observer = new ResizeObserver(readField);
  observer.observe(get('.coordinate-pane'));
  panel.oninput = scheduleRead;
  panel.addEventListener('change', scheduleRead, true);
  render();
  scheduleRead();
  return () => {
    off();
    observer.disconnect();
    cancelAnimationFrame(frame);
    unmount();
    ui.dispose();
  };
}
