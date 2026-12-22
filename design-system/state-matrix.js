// Compare only combinations the control can enter. Frozen rows are labelled
// outside the inert sample, so they add no stops to the keyboard exercise.
import { createStage, renderFrame } from '../src/canvas/render.js';
import { createView } from '../src/canvas/view.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { appearances, freeze, tile } from './state-proofs.js';

const hover = 'data-hover', press = 'data-hover data-active', focus = 'data-focus-visible';
const pointer = [['Rest', ''], ['Hover', hover], ['Pressed', press], ['Focus', focus]];
const disabled = [['Disabled', 'disabled'], ['Disabled + hover', 'disabled ' + hover]];
const button = [...pointer, ['Focus + hover', focus + ' ' + hover], ...disabled];
const chosen = attribute => [
  ['Selected', attribute], ['Selected + hover', attribute + ' ' + hover], ['Selected + focus', attribute + ' ' + focus],
];
const selected = 'aria-selected="true"', on = 'aria-pressed="true"';

function point(id, agent) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '116');
  svg.setAttribute('height', '74');
  const layer = createSampleFont().glyphs.n.layers['m-bold'];
  const p = layer.paths[0].points.find(p => p.id === id);
  renderFrame(createStage(svg, { idPrefix: 'frozen-' }), {
    layer, selection: new Set([id]), agentSelection: agent,
    view: createView({ zoom: .5, tx: 58 - p.x / 2, ty: 37 + p.y / 2 }),
  });
  return svg.outerHTML;
}

const rows = {
  glyphs: ['Glyph cell', 'glyphs.tiles', [
    ...pointer, ...chosen(selected), ['Agent busy', '', 'running'], ['Reply ended', '', 'ended'],
    ['Selected + focus + edit', selected + ' ' + focus, 'ended'],
  ], (flags, agent) => '<div class="glyph-cells-pane">' + tile('n', flags, agent) + '</div>'],
  segments: ['Master segment', 'segments.masters', [...pointer, ...chosen(on)],
    flags => '<div class="segmented"><button ' + flags + '>Bold</button></div>'],
  buttons: ['Primary action', 'buttons.ready', button, flags => '<button class="primary" ' + flags + '>Apply</button>'],
  secondary: ['Neutral action', 'buttons.ready', button, flags => '<button ' + flags + '>Reject</button>'],
  commands: ['Menu row', 'commands.open', [...pointer, ...disabled],
    flags => '<div class="menu-items"><button ' + flags + '>Reset view</button></div>'],
  feedback: ['Problems bell', 'feedback.failed', [...pointer, ['Unread', '', true], ['Unread + focus', focus, true]],
    (flags, unread) => '<button class="icon-btn bell" ' + flags + '><span class="icon icon-bell"></span>' +
      (unread ? '<span class="badge alert">1</span>' : '') + '</button>'],
  field: ['Coordinate field', 'selection.start', [
    ['Rest', ''], ['Hover', hover], ['Focus', 'data-focus-within'], ['Focus + hover', 'data-focus-within ' + hover],
  ], flags => '<label class="field-in" ' + flags + '><span class="field-label">Y</span><input type="number" value="515"></label>'],
  entry: ['Proof line', 'entry.line', [pointer[0], pointer[1], pointer[3], ...disabled],
    flags => '<input type="text" value="noon" ' + flags + '>'],
  choices: ['Split toggle', 'choices.split', [...pointer, ...chosen(on)],
    flags => '<button class="split-toggle" ' + flags + '>Split</button>'],
  adjust: ['Weight axis', 'adjust.middle', [
    ['Light', '', 300], ['Midpoint', '', 500], ['Bold', '', 700], ['Focus', focus, 500],
  ], (flags, value) => '<input type="range" min="300" max="700" value="' + value + '" ' + flags + '>'],
  navigation: ['Pane tab', 'navigation.docked', [...pointer, ...chosen(selected)],
    flags => '<div class="tabs"><button role="tab" ' + flags + '>Changes</button></div>'],
  drawing: ['Drawing marks', 'drawing.smooth', [
    ['Smooth', 'n16'], ['Corner', 'n19'], ['Tangent', 'n13'], ['Handle', 'h17'], ['Agent · smooth', 'n16', true],
  ], point],
  decisions: ['Decision link', 'undo.applied', button, flags => '<button class="link-btn" ' + flags + '>Undo</button>'],
};

export function mountMatrix(root) {
  root.innerHTML = `
    <div class="state-bar">
      <h3>Control states</h3>
      <label>Control <select data-row></select></label>
      <label>Appearance <select data-mode></select></label>
      <a>Open live example</a>
    </div>
    <div class="state-cells"></div>`;
  const row = root.querySelector('[data-row]'), mode = root.querySelector('[data-mode]');
  for (const [key, [label]] of Object.entries(rows)) row.add(new Option(label, key));
  for (const [key, label] of Object.entries(appearances)) mode.add(new Option(label, key));

  let preferred = mode.value;
  function refresh() {
    const [name, preset, cells, draw] = rows[row.value];
    const forced = matchMedia('(forced-colors: active)').matches;
    mode.disabled = forced;
    mode.value = forced ? 'system' : preferred;
    const link = root.querySelector('a');
    link.href = '?kit=' + preset + '#kit';
    link.setAttribute('aria-label', 'Open live example for ' + name);
    root.querySelector('.state-cells').replaceChildren(...cells.map(([label, ...args]) => {
      const figure = document.createElement('figure');
      figure.innerHTML = '<div aria-hidden="true"></div><figcaption></figcaption>';
      figure.lastElementChild.textContent = label;
      freeze(figure.firstElementChild, mode.value, draw(...args));
      return figure;
    }));
  }
  row.onchange = refresh;
  mode.onchange = () => { preferred = mode.value; refresh(); };
  return { refresh, show(key) { row.value = key; refresh(); } };
}
