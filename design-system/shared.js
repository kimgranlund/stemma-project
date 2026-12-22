// One shared mark, two composites. The proof stays on screen while the pane visits a glyph.
import { createSession } from '../src/agent/session.js';
import { componentPaths } from '../src/core/model.js';
import { pathToD } from '../src/core/svgpath.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { measureLayer } from '../src/measure/index.js';
import { mountInfo } from '../src/ui/infoPanel.js';
import components from '../src/ui/panels/components.js';
import { decomposeStep } from '../src/ui/panels/componentsModel.js';
import { createViewState } from '../src/ui/viewState.js';
import { seedShared } from './accent-sample.js';

const source = 'acutecomb', master = 'm-bold', tipId = 'n4';
const names = { acutecomb: 'Acute source', oacute: 'ó', nacute: 'ń' };
const outline = paths => paths.map(pathToD).join('');

function measure(font, glyph, weight) {
  const layer = font.glyphs[glyph].layers['m-' + weight];
  const placements = layer.components ?? [];
  const placed = componentPaths(layer, font);
  const accent = placements.find(c => c.base === source);
  const isMark = p => accent && p.id.startsWith(accent.id + ':');
  // The only part that can become local outlines in this exercise is the accent.
  const mark = accent ? placed.filter(isMark) : layer.paths;
  const points = mark.flatMap(p => p.points);
  return {
    linked: !!accent, count: placements.length, width: layer.width,
    tip: points.find(p => p.id === tipId), peak: Math.max(...points.map(p => p.y)),
    points: [...points, ...placed.flatMap(p => p.points)],
    mark: outline(mark), base: outline(placed.filter(p => !isMark(p))),
  };
}

function setup(preset) {
  const seed = createSession({ font: createSampleFont(), glyph: 'o', master });
  seedShared(seed);
  const session = createSession({ font: seed.font, glyph: source, master });
  const original = {};
  for (const weight of ['bold', 'light']) {
    original[weight] = Object.keys(names).map(glyph => measure(session.font, glyph, weight));
  }
  const all = preset === 'both' || preset === 'shared';
  session.canvas.setAllMasters(all);
  if (preset !== 'start' && preset !== 'shared') {
    const layer = session.font.glyphs.oacute.layers[master];
    const accent = layer.components.find(c => c.base === source);
    const { step } = decomposeStep(session.font, 'oacute', master, accent.id);
    session.act('edit', { steps: [step], why: 'Decompose the accent in ó' });
  }
  if (['raised', 'both', 'shared'].includes(preset)) {
    session.canvas.setSelection([tipId]);
    const dy = 300 - original.bold[0].tip.y;
    session.canvas.commitSteps([{ op: 'moveNodes', args: { ids: [tipId], dx: 0, dy } }], 'Set position');
  }
  return { session, original, all };
}

function frame(points, left, top, right, bottom) {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const x = Math.min(left, ...xs) - 34, y = -Math.max(top, ...ys) - 34;
  return [x, y, Math.max(right, ...xs) + 34 - x, 34 - Math.min(bottom, ...ys) - y].join(' ');
}

function card(glyph, current, initial, weight, box, guides) {
  const { linked, count, width, tip, peak, base, mark } = current;
  const isSource = glyph === source;
  const label = isSource ? weight : linked ? 'Shared' : 'Local outline';
  const delta = isSource ? tip.y - initial.tip.y : 0;
  const grid = isSource ? 'M-120 0H170 M0 -20V325' : `M-20 0H${width + 20} M0 -20V870 M${width} -20V870`;
  return `<div data-sh-glyph="${glyph}" data-linked="${linked}">
    <div class="sh-line sh-label"><h3>${names[glyph]}</h3><span>${label}</span></div>
    <svg role="img" aria-label="${weight} ${names[glyph]} · ${isSource ? 'Tip Y ' + tip.y : label + ' · Accent peak ' + peak}" viewBox="${box}">
      <g transform="scale(1 -1)">
        ${guides ? `<path class="sh-grid" d="${grid}"/>` : ''}
        ${isSource ? `<path data-sh-source d="${mark}"/>` : `<path data-sh-base d="${base}"/><path data-sh-mark d="${mark}"/>`}
        ${guides && initial.mark !== mark ? `<path class="sh-before" d="${initial.mark}"/>` : ''}
        ${isSource && guides ? `<path class="sh-guide" d="M-120 ${tip.y}H${tip.x}"/>
          <rect data-sh-point x="${tip.x - 6}" y="${tip.y - 6}" width="12" height="12"/>` : ''}
      </g>
    </svg>
    <dl class="sh-line">
      <div><dt>${isSource ? 'Tip Y' : 'Accent peak'}</dt><dd data-sh-peak>${isSource ? tip.y : peak}</dd></div>
      <div><dt>${isSource ? 'Change' : 'Components'}</dt><dd>${isSource ? (delta > 0 ? '+' : '') + delta : count}</dd></div>
    </dl></div>`;
}

export function mountShared(root) {
  const get = q => root.querySelector(q);
  const select = get('[data-sh-preset]'), all = get('[data-sh-all]'), guides = get('[data-sh-guides]');
  const undo = get('[data-sh-undo]'), pick = get('[data-sh-pick]'), notice = get('.sh-notice');
  const actions = get('.section-actions'), info = get('.sh-info');
  let session, original, dispose, weight, last;
  function draw() {
    const proof = weight === 'bold' ? 'Bold' : 'Light';
    for (const b of root.querySelectorAll('[data-sh-weight]')) b.setAttribute('aria-pressed', String(b.dataset.shWeight === weight));
    const glyphs = Object.keys(names);
    const rows = glyphs.map(g => measure(session.font, g, weight));
    const [mark, o, n] = rows;
    const hosts = frame([...o.points, ...n.points], -26, 880, 635, -25);
    const zoom = frame(mark.points, -125, 320, 170, -20);
    get('.sh-proof').dataset.guides = guides.checked;
    get('.sh-proof').innerHTML = glyphs.map((g, i) => card(g, rows[i], original[weight][i], proof, i ? hosts : zoom, guides.checked)).join('');
    get('[data-sh-current]').textContent = session.state.glyph + ' · Edit Bold';
    const count = session.state.undoStack.length;
    get('[data-sh-edits]').textContent = count;
    undo.disabled = !count;
    const links = o.linked && n.linked ? 'Both letters use the source.'
      : o.linked ? 'Only ó uses the source.' : n.linked ? 'Only ń uses the source.' : 'Both accents are local outlines.';
    get('.sh-result').textContent = `${links} In ${proof}, the accent peaks at ${o.peak} units on ó and ${n.peak} on ń.`;
  }
  function load(preset, view) {
    dispose?.();
    actions.replaceChildren();
    weight = view;
    select.value = preset;
    guides.checked = true;
    ({ session, original, all: all.checked } = setup(preset));
    const ui = createViewState(session);
    const unmount = components.mount(get('.sh-components'), { session, ui, head: { actions } });
    const unmountInfo = mountInfo({ root: info, ui, session, measure: measureLayer });
    const off = session.subscribe(draw);
    dispose = () => { off(); unmountInfo(); unmount(); ui.dispose(); };
    draw();
  }
  // Info replaces both fields after each edit.
  new MutationObserver(() => {
    for (const field of info.querySelectorAll('[data-axis]')) field.setAttribute('aria-label', field.dataset.axis.toUpperCase() + ' position');
  }).observe(info, { childList: true, subtree: true });
  pick.onclick = () => {
    if (session.state.glyph !== source) session.canvas.setGlyph(source);
    session.canvas.setSelection([tipId]);
    const target = document.activeElement;
    requestAnimationFrame(() => {
      if (document.activeElement === target) get('[data-axis=y]')?.focus();
    });
  };
  info.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !event.target.dataset.axis) return;
    const axis = event.target.dataset.axis;
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) get('[data-axis=' + axis + ']')?.focus({ preventScroll: true });
    });
  });
  get('.sh-proof').onclick = e => { if (e.target.closest('[data-sh-point]')) pick.click(); };
  undo.onclick = () => {
    session.tools.history('undo');
    if (undo.disabled) pick.focus({ preventScroll: true });
  };
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-source], [data-host], [data-components-back], [data-decompose]');
    if (!button) return;
    const from = session.state.glyph;
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement !== button) return;
      if (button.isConnected && !button.hidden) return;
      const next = button.hasAttribute('data-decompose') ? undo
        : get('[data-source="' + from + '"]') ?? get('[data-host="' + from + '"]') ?? get('[data-components-back]:not([hidden])') ?? pick;
      next.focus({ preventScroll: true });
    });
  }, true);
  function code() { return select.value + '.' + weight; }
  function save() {
    last = code();
    const url = new URL(location.href);
    url.searchParams.set('shared', last);
    url.hash = 'shared';
    history.replaceState(null, '', url);
    notice.textContent = '';
  }
  for (const b of root.querySelectorAll('[data-sh-weight]')) {
    b.onclick = () => { weight = b.dataset.shWeight; draw(); save(); };
  }
  guides.onchange = draw;
  all.onchange = () => session.canvas.setAllMasters(all.checked);
  select.onchange = () => { load(select.value, select.value === 'both' ? 'light' : 'bold'); save(); };
  get('[data-sh-reset]').onclick = () => { load('start', 'bold'); save(); };
  get('[data-sh-copy]').onclick = async () => {
    const url = new URL(location.href);
    url.search = '?shared=' + code();
    url.hash = 'shared';
    try {
      await navigator.clipboard.writeText(url.href);
      notice.textContent = 'Link copied. It opens the preset and proof master without your edits.';
    } catch { window.prompt('Copy example link', url.href); }
  };
  function restore() {
    const value = new URL(location.href).searchParams.get('shared') ?? 'raised.bold';
    if (last === value) return;
    last = value;
    const valid = /^(start|detached|raised|both|shared)\.(bold|light)$/.test(value);
    load(...(valid ? value : 'raised.bold').split('.'));
    notice.textContent = valid ? '' : 'Unknown example. Showing the tip raised in Bold.';
  }
  window.addEventListener('popstate', restore);
  restore();
}
