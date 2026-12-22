// This window contains only a sample session. The Select tool listens on its
// own window, so it can never handle a key from the other copy or the guide.
import '../src/ui/controls.js';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createView } from '../src/canvas/view.js';
import { createStage, renderFrame } from '../src/canvas/render.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { mountCmdk } from '../src/ui/cmdk.js';
import { SCENES } from '../src/core/scenes.js';
import { mountInfo } from '../src/ui/infoPanel.js';
import { createViewState } from '../src/ui/viewState.js';
import { measureLayer } from '../src/measure/index.js';

const get = q => document.querySelector(q);
const query = new URL(location.href).searchParams;
const click = query.get('via') === 'click';
const exercise = query.get('exercise');
const field = exercise === 'field';
const session = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-bold' });
session.canvas.setSelection(['n16']);
const svg = get('.stage'), stage = createStage(svg), view = createView();
const enter = get('#enter'), select = get('[data-tool=select]'), undo = get('#undo');
const origin = get('#origin'), message = get('#change');
const value = name => get('[data-value="' + name + '"]');
let center, active = select;
get('h3').textContent = click ? '02   Click Select' : field ? '01   Edit X' : '01   Tab to Select';
message.textContent = click ? 'Click Select.' : field ? 'Click inside X.' : 'Focus the first button and press Tab.';
if (click) {
  // A keyboard alternative to a physical click. Normal visits use controls.js.
  enter.textContent = 'Use click path';
  enter.onclick = () => {
    select.focus();
    select.dataset.focusBy = 'pointer';
    select.click();
  };
} else {
  enter.onclick = () => { enter.focus(); message.textContent = 'Now press Tab.'; };
}
if (field) {
  const root = get('#field');
  root.hidden = false;
  mountInfo({ root, session, ui: createViewState(session), measure: measureLayer });
  function label() {
    root.querySelector('[data-axis=x]')?.setAttribute('aria-label', 'X position');
  }
  new MutationObserver(label).observe(root, { subtree: true, childList: true });
  label();
}
function selected() {
  return session.layer.paths.flatMap(path => path.points).find(p => session.state.selection.has(p.id));
}
function render() {
  const point = selected();
  if (!point) return; // A master switch clears the selection before reselecting n16.
  const { selection, undoStack, master } = session.state;
  const weight = master === 'm-bold' ? 'Bold' : 'Light';
  renderFrame(stage, { layer: session.layer, view, selection, metrics: { baseline: 0, xHeight: 500 } });
  svg.setAttribute('aria-label', weight + ' n, ' + point.id + ' at X ' + point.x + ', Y ' + point.y);
  const dx = Math.round(view.tx - center.x), dy = Math.round(view.ty - center.y);
  get('#pan').textContent = dx || dy ? 'Pan ' + dx + ', ' + dy + ' px' : '';
  value('tool').textContent = active.textContent;
  value('point').textContent = point.id;
  value('x').textContent = point.x;
  value('edits').textContent = undoStack.length;
  undo.disabled = undoStack.length === 0;
  // Magnify X around the starting coordinate, then follow the point beyond the scale.
  const mid = Math.round(point.x / 10) * 10;
  const anchor = point.id === 'n16' && master === 'm-bold' && Math.abs(point.x - 320) <= 10 ? 320 : mid;
  const ruler = get('.key-ruler');
  ruler.querySelectorAll('span').forEach((tick, i) => { tick.textContent = anchor + (i - 1) * 10; });
  ruler.style.setProperty('--position', 50 + (point.x - anchor) * 4 + '%');
}
function fit() {
  view.fit({ xMin: 0, xMax: 560, yMin: 0, yMax: 515 }, svg.clientWidth, svg.clientHeight, 24);
  center = { x: view.tx, y: view.ty };
  render();
}
fit();
new ResizeObserver(fit).observe(svg);
session.subscribe(render);
const palette = mountCmdk({
  font: () => session.font, scenes: SCENES, run: item => 'Preview only · ' + item.label,
});
get('#dismiss').onclick = palette.close;
get('#cmdk').onclose = () => {
  if (document.activeElement === document.body) get('#cmdk-open').focus();
};
undo.onclick = () => {
  session.tools.history('undo');
  message.textContent = 'Undo · X ' + selected().x;
  if (undo.disabled) enter.focus();
};
for (const button of document.querySelectorAll('ui-segmented button')) {
  button.onclick = () => {
    for (const item of button.parentElement.children) item.setAttribute('aria-pressed', String(item === button));
    if (button.dataset.master) {
      session.canvas.setMaster(button.dataset.master);
      session.canvas.setSelection(['n16']);
    } else active = button;
    button.focus();
    reportFocus(button);
    render();
  };
}
function reportFocus(el) {
  const name = el.matches('[data-axis]') ? 'X' : el.id === 'cmdk-input' ? 'Palette' : el.textContent;
  if (!el.matches('ui-segmented button, [data-axis], #cmdk-input, #cmdk-open')) return;
  value('focus').textContent = name;
  origin.textContent = el.dataset.focusBy === 'pointer' ? 'Pointer' : el.matches('input') ? 'Field' : 'Keyboard';
  message.textContent = 'Focus · ' + name;
}
document.addEventListener('focusin', e => reportFocus(e.target));

// Pass only the demonstrated keys from the two groups to the editor. The
// palette binds to document, before the canvas takes keys on window.
document.addEventListener('keydown', e => {
  if (get('#cmdk').open || !e.target.closest('ui-segmented')) return e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    get('#cmdk-open').focus();
  } else if (/^(Arrow(Left|Right|Up|Down)|Tab| )$/.test(e.key) ||
    ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z')) return;
  e.stopPropagation();
});

// Leave scrolling to the guide and allow just Space-drag on the drawing.
stage.input.addEventListener('wheel', e => e.stopImmediatePropagation(), { passive: true });
stage.input.addEventListener('pointerdown', e => {
  e.preventDefault();
  if (!tool.panning) e.stopImmediatePropagation();
});
function attach() {
  const tool = createSelectTool({ session, view, input: stage.input, requestRender: render, lasso: () => active.dataset.tool === 'lasso' });
  // Install readouts after the tool, including when returning from another window.
  window.addEventListener('keydown', afterKeyDown);
  window.addEventListener('keyup', afterKeyUp);
  return tool;
}
let tool = attach();
function panState() {
  svg.classList.toggle('panning', tool.panning);
}
window.addEventListener('blur', () => {
  if (tool.panning) {
    window.removeEventListener('keydown', afterKeyDown);
    window.removeEventListener('keyup', afterKeyUp);
    tool.dispose();
    message.textContent = 'Pan released';
    tool = attach();
    panState();
  }
});
function afterKeyDown(e) {
  if (e.key === ' ' && tool.panning) message.textContent = 'Pan · Drag the letter';
  else if (e.key === 'Tab' && e.defaultPrevented) message.textContent = 'Point · ' + selected().id;
  else if (e.defaultPrevented && !get('#cmdk').open) {
    const p = selected();
    if (document.activeElement === e.target) message.textContent = p.id + ' · X ' + p.x + ', Y ' + p.y;
  }
  panState();
}
function afterKeyUp(e) {
  if (e.key === ' ' && svg.classList.contains('panning')) message.textContent = 'Pan released';
  panState();
}
window.addEventListener('pointerup', panState);
document.body.dataset.ready = 'true';
