// Compare two component bindings. Each pane owns its own trail, sample font and history.
import { createSession } from '../src/agent/session.js';
import { componentPaths, transformPoint } from '../src/core/model.js';
import { pathToD } from '../src/core/svgpath.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import components from '../src/ui/panels/components.js';
import { offsetSteps } from '../src/ui/panels/componentsModel.js';
import { createViewState } from '../src/ui/viewState.js';
import { seedAccent } from './accent-sample.js';

const names = { bold: 'Bold', light: 'Light' };
const titles = { live: 'Attached to top', manual: 'Placed once' };

function example(binding, preset) {
  const master = 'm-bold', glyph = 'oacute';
  const seed = createSession({ font: createSampleFont(), glyph: 'o', master });
  seedAccent(seed, binding);
  const session = createSession({ font: seed.font, glyph, master });
  const all = preset === 'both';
  session.canvas.setAllMasters(all);
  if (preset !== 'start') {
    const base = session.font.glyphs[glyph].layers[master].components.find(c => c.base === 'o');
    const steps = offsetSteps(session.font, glyph, master, base.id, 'x', 120, all);
    session.act('edit', { steps, why: 'Move the o by 120 units' });
  }
  return session;
}

function measure(font, master) {
  // Keep the composite visible when the pane visits a source. Decomposed paths belong to the layer.
  const layer = font.glyphs.oacute.layers[master];
  const placements = layer.components ?? [];
  const placed = componentPaths(layer, font);
  function anchor(glyph, name) {
    const c = placements.find(c => c.base === glyph);
    if (!c) return null;
    const point = font.glyphs[glyph].layers[master].anchors.find(a => a.name === name);
    return transformPoint(c.transform, point);
  }
  const base = anchor('o', 'top'), mark = anchor('acutecomb', '_top');
  const gap = base && mark ? Math.hypot(base.x - mark.x, base.y - mark.y) : null;
  const parts = placements.map(c => {
    const d = placed.filter(p => p.id.startsWith(c.id + ':')).map(pathToD).join('');
    return `<path data-ac-part="${c.base}" d="${d}"/>`;
  });
  return { base, mark, gap, parts, layer, points: [...placed, ...layer.paths].flatMap(p => p.points) };
}

function sample(host, binding, preset, update) {
  const session = example(binding, preset);
  const ui = createViewState(session);
  const get = q => host.querySelector(q);
  host.dataset.acSample = binding;
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', titles[binding]);
  host.innerHTML = `
    <div class="ac-art">
      <div class="ac-line"><h3>${titles[binding]}</h3><span data-ac-state></span></div>
      <svg role="img"></svg>
    </div>
    <dl><div><dt>Base top X</dt><dd data-ac-base></dd></div>
      <div><dt>Accent X</dt><dd data-ac-mark></dd></div>
      <div><dt>Gap</dt><dd data-ac-gap></dd></div>
      <div><dt>Edits</dt><dd data-ac-edits></dd></div></dl>
    <div class="ac-pane" data-subpane="components">
      <div class="ac-line"><b data-ac-glyph></b><span class="section-actions"></span>
        <button data-ac-undo aria-label="Undo in ${titles[binding]}">Undo</button></div>
      <div class="ac-controls"></div>
    </div>`;
  const actions = get('.section-actions');
  const unmount = components.mount(get('.ac-controls'), { session, ui, head: { actions } });
  const off = session.subscribe(update);
  const undo = get('[data-ac-undo]');
  undo.onclick = () => {
    session.tools.history('undo');
    if (undo.disabled) get('[data-components-back]:not([hidden]), [data-offset=x]')?.focus({ preventScroll: true });
  };
  // Navigation and decomposition remove the button that initiated the change.
  host.addEventListener('click', event => {
    const button = event.target.closest('[data-source], [data-host], [data-components-back], [data-decompose]');
    if (!button) return;
    const from = session.state.glyph;
    requestAnimationFrame(() => {
      if (!host.isConnected || (document.activeElement !== document.body && document.activeElement !== button)) return;
      if (button.isConnected && !button.hidden) return;
      const next = button.hasAttribute('data-decompose') ? undo
        : get('[data-source="' + from + '"]') ?? get('[data-components-back]:not([hidden])');
      next?.focus({ preventScroll: true });
    });
  }, true);
  function paint(data, weight, box, guides) {
    const { base, mark, gap, parts, layer } = data;
    const distance = gap === null ? '—' : String(Number(gap.toFixed(2)));
    const count = session.state.undoStack.length;
    get('[data-ac-glyph]').textContent = session.state.glyph + ' · Edit Bold';
    get('[data-ac-state]').textContent = names[weight] + ' / ' + (gap === null ? 'Decomposed' : gap ? 'Apart' : 'Aligned');
    get('[data-ac-base]').textContent = base?.x ?? '—';
    get('[data-ac-mark]').textContent = mark?.x ?? '—';
    get('[data-ac-gap]').textContent = distance;
    get('[data-ac-edits]').textContent = count;
    undo.disabled = count === 0;
    const svg = get('svg');
    svg.setAttribute('viewBox', box.join(' '));
    svg.setAttribute('aria-label', names[weight] + ' ó. ' + (gap === null
      ? 'A component has been converted to outlines.' : 'Anchor distance ' + distance + ' units.'));
    svg.innerHTML = `<g transform="scale(1 -1)">
      <path class="ac-grid" d="M0 -30V760 M-35 0H760 M${layer.width} -30V760"/>
      <path d="${layer.paths.map(pathToD).join('')}"/>${parts.join('')}
      ${guides ? `
        ${base && mark ? `<line x1="${base.x}" y1="${base.y}" x2="${mark.x}" y2="${mark.y}"/>` : ''}
        ${base ? `<circle data-ac-anchor="top" cx="${base.x}" cy="${base.y}" r="21"/>` : ''}
        ${mark ? `<circle data-ac-anchor="_top" cx="${mark.x}" cy="${mark.y}" r="10"/>` : ''}` : ''}
      </g>`;
    return distance;
  }
  return {
    measure: weight => measure(session.font, 'm-' + weight),
    paint,
    scope: on => session.canvas.setAllMasters(on),
    dispose() { off(); unmount(); ui.dispose(); },
  };
}

export function mountAccents(root) {
  const get = q => root.querySelector(q);
  const pair = get('.ac-pair'), select = get('[data-ac-preset]'), all = get('[data-ac-all]');
  const guides = get('[data-ac-guides]'), notice = get('.ac-notice');
  let samples = [], weight, last;
  function draw() {
    for (const b of root.querySelectorAll('[data-ac-weight]')) b.setAttribute('aria-pressed', String(b.dataset.acWeight === weight));
    get('.ac-key').hidden = !guides.checked;
    const data = samples.map(s => s.measure(weight));
    // One frame for both drawings, including offsets beyond the original advance.
    const points = data.flatMap(r => [...r.points, r.base, r.mark].filter(Boolean));
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const x = Math.min(-30, ...xs) - 50, y = -Math.max(750, ...ys) - 50;
    const box = [x, y, Math.max(770, ...xs) + 50 - x, 50 - Math.min(-30, ...ys) - y];
    const gaps = samples.map((s, i) => s.paint(data[i], weight, box, guides.checked));
    get('.ac-result').textContent = names[weight] + ' · ' + (data.some(r => r.gap === null)
      ? 'A placement became outlines. Undo to restore its component and anchor.'
      : data.every(r => r.gap === 0) ? 'Both accents line up with their base anchors.'
        : 'Attached gap ' + gaps[0] + ' u · Manual gap ' + gaps[1] + ' u');
  }
  function code() { return select.value + '.' + weight; }
  function save() {
    last = code();
    const url = new URL(location.href);
    url.searchParams.set('accents', last);
    url.hash = 'accents';
    history.replaceState(null, '', url);
    notice.textContent = '';
  }
  function load(preset, view) {
    for (const s of samples) s.dispose();
    weight = view;
    select.value = preset;
    all.checked = preset === 'both';
    guides.checked = true;
    pair.replaceChildren(document.createElement('div'), document.createElement('div'));
    samples = ['live', 'manual'].map((binding, i) => sample(pair.children[i], binding, preset, draw));
    draw();
  }
  for (const b of root.querySelectorAll('[data-ac-weight]')) {
    b.onclick = () => { weight = b.dataset.acWeight; draw(); save(); };
  }
  guides.onchange = draw;
  all.onchange = () => {
    for (const s of samples) s.scope(all.checked);
    notice.textContent = 'All masters sets the scope of the next offset edit. Existing placements stay put.';
  };
  select.onchange = () => { load(select.value, select.value === 'both' ? 'light' : 'bold'); save(); };
  get('[data-ac-reset]').onclick = () => { load('start', 'bold'); save(); };
  get('[data-ac-copy]').onclick = async () => {
    const url = new URL(location.href);
    url.search = '?accents=' + code();
    url.hash = 'accents';
    try {
      await navigator.clipboard.writeText(url.href);
      notice.textContent = 'Link copied. It opens the preset and proof master without your edits.';
    } catch { window.prompt('Copy example link', url.href); }
  };
  function restore() {
    const value = new URL(location.href).searchParams.get('accents') ?? 'moved.bold';
    if (last === value) return;
    last = value;
    const valid = /^(start|moved|both)\.(bold|light)$/.test(value);
    load(...(valid ? value : 'moved.bold').split('.'));
    notice.textContent = valid ? '' : 'Unknown example. Showing the Bold move.';
  }
  window.addEventListener('popstate', restore);
  restore();
}
