// The specimens work on copies of the teaching font. A diagram never commits to an editor session.
import { createSampleFont } from '../src/data/sampleFont.js';
import { registry } from '../src/kernel/index.js';
import { layerToD, pathToD } from '../src/core/svgpath.js';
import { pathOps } from '../src/pathops/index.js';
import { inkRuns } from '../src/measure/ink.js';
import { whitespace } from '../src/measure/whitespace.js';

const font = createSampleFont();
const layer = (glyph, master = 'Light') => font.glyphs[glyph].layers['m-' + master.toLowerCase()];
const ink = 'var(--ink)', accent = 'var(--selection)', edge = 'var(--line-strong)';
const line = (x, y, a, b, colour = edge) => `<path d="M${x} ${y} L${a} ${b}" fill="none" stroke="${colour}" stroke-width="2"/>`;
const draw = (paths, attrs = '') => `<path d="${paths.map(pathToD).join(' ')}" ${attrs}/>`;
const guide = paths => draw(paths, `fill="none" stroke="${edge}" stroke-width="3" stroke-dasharray="8 7"`);
const filled = paths => draw(paths, `fill="${ink}" fill-rule="nonzero"`);
const baseline = point => line(-24, point, 624, point);
const frame = (content, width = 820) => `<g transform="translate(${width / 2 - 300},565) scale(1,-1)">${content}</g>`;
const both = ['Light', 'Bold'];
const names = ['Handles', 'Overlap', 'Counters', 'Hints', 'Spacing', 'Proof'];
const point = (path, id) => path.points.find(p => p.id === id);

function curve({ reach, rise, coupling }) {
  const original = layer('o');
  const from = original.paths[0];
  const top = point(from, 'n8');
  const step = { op: 'moveHandle', args: { id: 'h7', x: top.x + reach, y: top.y + rise, mirror: coupling === 'Mirror' } };
  const path = registry.apply(original, step).layer.paths[0];
  const handles = ['h9', 'h7'].map(id => point(path, id));
  const links = handles.map(p => line(top.x, top.y, p.x, p.y, accent)).join('');
  const nodes = path.points.filter(p => p.kind === 'node').map(p =>
    `<circle cx="${p.x}" cy="${p.y}" r="7" fill="var(--bg)" stroke="${ink}" stroke-width="3"/>`).join('');
  const ends = handles.map((p, i) => `<circle cx="${p.x}" cy="${p.y}" r="${i ? 10 : 8}" fill="${i ? accent : 'var(--bg)'}" stroke="${accent}" stroke-width="3"/>`).join('');
  const length = p => Math.round(Math.hypot(p.x - top.x, p.y - top.y));
  const hit = `<circle data-grip="" cx="${handles[1].x}" cy="${handles[1].y}" r="30" fill="transparent"/>`;
  return {
    graphic: '<g transform="translate(140 567) scale(.9 -.9)">' + guide([from]) + draw([path], `fill="none" stroke="${ink}" stroke-width="4"`) + links + nodes + ends + hit + '</g>',
    read: 'Right handle ' + length(handles[1]) + ' · Left handle ' + length(handles[0]),
    text: 'Move the filled handle or use the sliders. The top node stays put. Smooth keeps the opposite length. Mirror matches both lengths. Dashes show the original contour.',
  };
}

function overlap({ operation }) {
  const o = layer('o');
  const block = { id: 'p33', closed: true, points: [[300, -60], [600, -60], [600, 300], [300, 300]].map(
    ([x, y], i) => ({ id: 'n' + (34 + i), x, y, kind: 'node', nodeType: 'corner' })) };
  const ops = { Union: 'union', Subtract: 'difference', Intersect: 'intersection', Exclude: 'xor' };
  const results = pathOps.boolean(o.paths, [block], ops[operation]).paths;
  const inputs = filled(o.paths) + draw([block], `fill="${accent}" fill-opacity=".32" stroke="${accent}" stroke-width="3"`);
  const output = filled(results) + guide([...o.paths, block]);
  const kinds = {
    Union: 'Keep the ink of both shapes and remove internal seams.',
    Subtract: 'Cut the rectangle out of the o. The closed counter now opens to the outside.',
    Intersect: 'Keep just the ink shared by both shapes.',
    Exclude: 'Keep areas covered by only one shape. The shared ink drops out.',
  };
  return {
    graphic: frame(inputs, 720) + `<g transform="translate(760 0)">${frame(output, 720)}</g>` + line(740, 90, 740, 550),
    read: 'Inputs on left · ' + operation + ' on right · ' + results.length + (results.length === 1 ? ' contour' : ' contours'),
    text: kinds[operation] + ' This guide calls the path engine directly. Look up Remove overlap for the editing operation.',
  };
}

// Draw the same sampled regions the measure uses, including the open white below n’s shoulder.
function counters({ master, letter, view }) {
  const l = layer(letter, master);
  const { at, regions, h, box } = whitespace(l);
  let cells = '';
  for (let y = box.yMin; y < box.yMax; y += h) {
    let start;
    for (let x = box.xMin; x < box.xMax + h; x += h) {
      const inside = at({ x: x + h / 2, y: y + h / 2 })?.counter;
      if (inside && start === undefined) start = x;
      if (!inside && start !== undefined) {
        cells += `M${start.toFixed(2)} ${y.toFixed(2)}h${(x - start).toFixed(2)}v${(h + .2).toFixed(2)}H${start.toFixed(2)}Z`;
        start = undefined;
      }
    }
  }
  const area = regions.reduce((total, r) => total + (r.counter ? r.area : 0), 0);
  const highlight = `<path d="${cells}" fill="${accent}" opacity=".42"/>`;
  return {
    graphic: frame((view === 'Highlight' ? highlight : '') + filled(l.paths)),
    read: letter + ' · ' + master + ' · Counter ≈ ' + Math.round(area).toLocaleString('en-US') + ' units²',
    text: 'Compare the closed space in o with the open space under n. The measure samples white regions and filters out small notches. The highlight is a guide overlay.',
  };
}

export function stemBands(l) {
  const bands = axis => inkRuns(l, axis).map(pair => pair.map(Math.round));
  return { Horizontal: bands({ x: l.width / 2 }), Vertical: bands({ y: 250 }) };
}

function hints({ master, band }) {
  const l = layer('o', master);
  const pairs = band === 'Zones' ? [[-12, 0], [500, 512]] : stemBands(l)[band];
  const bars = pairs.map(([lo, hi]) => {
    const box = band === 'Vertical' ? [lo, -35, hi - lo, 570] : [-20, lo, 640, hi - lo];
    const [x, y, w, h] = box;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${accent}" fill-opacity=".32" stroke="${accent}" stroke-width="2"/>`;
  }).join('');
  return {
    graphic: frame(baseline(0) + baseline(500) + draw(l.paths, `fill="${ink}" fill-opacity=".65"`) + bars),
    read: master + ' · ' + band + ' · ' + pairs.map(p => p.join(' to ')).join(' / '),
    text: band === 'Zones' ? 'The example supplies 12-unit overshoot zones at the baseline and x-height. The editor’s Zones pane inspects alignment. Set the zones on the master before autohinting.'
      : 'These bands match the stem hints in the sample o exported with CFF autohinting and 12-unit zones. This diagram shows font units. Pixel rendering depends on the rasterizer.',
  };
}

function word({ master, left, effect }) {
  const spacing = left !== undefined;
  const o = layer('o', master);
  const n = layer('n', master);
  const altered = spacing ? registry.apply(o, { op: 'setSidebearings', args: { left } }).layer : o;
  let width = 0;
  const letters = [n, altered, altered, n].map(l => {
    const x = width;
    width += l.width;
    return `<g transform="translate(${x},0)"><path d="${layerToD(l)}" fill="${effect === 'Reverse' ? 'var(--bg)' : ink}"/>${spacing ? line(0, -80, 0, 580, accent) : ''}</g>`;
  }).join('');
  const reverse = effect === 'Reverse' ? `<rect width="2600" height="640" fill="${ink}"/>` : '';
  const mirror = effect === 'Mirror' ? 'translate(2600 0) scale(-1 1)' : '';
  const blur = effect === 'Blur' ? 'filter="url(#study-blur)"' : '';
  return {
    graphic: `<defs><filter id="study-blur" x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="32"/></filter></defs>
      ${reverse}<g transform="${mirror}"><g transform="translate(${(2600 - width) / 2},570) scale(1,-1)" ${blur}>${letters}${spacing ? line(width, -80, width, 580, accent) : ''}</g></g>`,
    read: spacing ? master + ' · o width ' + altered.width + ' · Line advance ' + width : master + ' · noon · ' + effect,
    text: spacing ? 'Adjust the left sidebearing of o. Both occurrences share the glyph. A change of 10 units adds 20 to the line. The blue rules show advances before kerning.'
      : 'Compare the inner spaces with the gaps between letters. Reverse tests polarity, Mirror interrupts familiar reading and Blur softens detail. These are proposed proof aids demonstrated only here.',
  };
}

const studies = {
  Handles: [curve, 820, 'Move a Bézier handle', 'src/ops/handle.js', { coupling: ['Smooth', 'Mirror'], reach: [30, 210, 175], rise: [-75, 75, 34] }],
  Overlap: [overlap, 1480, 'Cut and combine shapes', 'src/pathops/index.js', { operation: ['Subtract', 'Union', 'Intersect', 'Exclude'] }],
  Counters: [counters, 820, 'See negative space', 'src/measure/whitespace.js', { master: both, letter: ['o', 'n'], view: ['Highlight', 'Ink only'] }],
  Hints: [hints, 820, 'Read CFF stem hints', 'src/export/autohint.js', { master: both, band: ['Horizontal', 'Vertical', 'Zones'] }],
  Spacing: [word, 2600, 'Space a repeated letter', 'src/ops/metrics.js', { master: both, left: [10, 100, 50] }],
  Proof: [word, 2600, 'Proposed proof aids', 'src/ui/sceneViews.js', { master: both, effect: ['Original', 'Reverse', 'Mirror', 'Blur'] }],
};

export function mountStudies(root, onChoose) {
  const picker = root.querySelector('.study-picker');
  const fields = root.querySelector('.study-fields');
  const svg = root.querySelector('svg');
  const controls = new Map();
  let values, selected, pointer;
  function paint() {
    const { graphic, read, text } = studies[selected][0](values);
    svg.innerHTML = graphic;
    root.querySelector('.study-read').textContent = read;
    root.querySelector('.study-detail').textContent = text;
  }
  function show(name) {
    selected = name;
    const [, width, title, source, params] = studies[name];
    for (const b of picker.children) b.setAttribute('aria-pressed', String(b.textContent === name));
    root.querySelector('h3').textContent = title;
    const owner = root.querySelector('a');
    owner.href = '../' + source;
    owner.textContent = name === 'Proof' ? 'Proof source' : 'Source';
    svg.setAttribute('viewBox', `0 0 ${width} 660`);
    svg.setAttribute('aria-label', title);
    fields.replaceChildren();
    controls.clear();
    values = {};
    for (const [key, choices] of Object.entries(params)) {
      const slider = typeof choices[0] === 'number';
      const input = document.createElement(slider ? 'input' : 'select');
      const label = document.createElement('label');
      label.append(key === 'left' ? 'Left sidebearing' : key[0].toUpperCase() + key.slice(1), input);
      if (slider) {
        const [min, max, initial] = choices;
        Object.assign(input, { type: 'range', min, max, value: initial });
      } else {
        for (const item of choices) input.add(new Option(item));
      }
      input.dataset.param = key;
      controls.set(key, input);
      const read = () => slider ? input.valueAsNumber : input.value;
      values[key] = read();
      input.oninput = () => {
        values[key] = read();
        if (key === 'master' && name === 'Spacing') {
          values.left = inkRuns(layer('o', values.master), { y: 250 })[0][0];
          controls.get('left').value = values.left;
        }
        paint();
      };
      fields.append(label);
    }
    paint();
  }
  for (const name of names) {
    const button = document.createElement('button');
    button.textContent = name;
    button.onclick = () => { show(name); onChoose(name); };
    picker.append(button);
  }
  root.querySelector('[data-reset-study]').onclick = () => show(selected);
  svg.onpointerdown = event => {
    if (!event.target.hasAttribute('data-grip') || pointer != null) return;
    pointer = event.pointerId;
    svg.setPointerCapture(pointer);
  };
  svg.onlostpointercapture = () => { pointer = null; };
  svg.onpointermove = event => {
    if (event.pointerId !== pointer || selected !== 'Handles') return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.querySelector('g').getScreenCTM().inverse());
    const node = point(layer('o').paths[0], 'n8');
    for (const [key, value] of [['reach', p.x - node.x], ['rise', p.y - node.y]]) {
      const input = controls.get(key);
      input.value = Math.round(value);
      values[key] = input.valueAsNumber;
    }
    paint();
  };
  const initial = new URL(location.href).searchParams.get('study');
  show(names.includes(initial) ? initial : names[0]);
  return show;
}
