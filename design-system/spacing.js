// Two real Spacing panes. The edit target stays Bold even when the proof shows Light.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { layerToD } from '../src/core/svgpath.js';
import { createViewState } from '../src/ui/viewState.js';
import spacing from '../src/ui/panels/spacing.js';
import { spacingModel } from '../src/ui/panels/spacingModel.js';

const names = { light: 'Light', bold: 'Bold' };
const weights = Object.keys(names);
const signed = number => (number > 0 ? '+' : '') + number;

function sample(host, run, all, update) {
  const session = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-bold' });
  session.canvas.setAllMasters(all);
  session.canvas.setLine(['n', 'n', 'n']);
  session.canvas.setOccurrence(1);
  const ui = createViewState(session);
  const get = q => host.querySelector(q);
  const title = run === 'nudge' ? 'Shift + ↑' : 'Type 60, then Enter';
  host.dataset.run = run;
  host.setAttribute('role', 'group');
  host.setAttribute('aria-labelledby', 'sp-' + run);
  host.innerHTML = `
    <header><h3 id="sp-${run}"><span>${run === 'nudge' ? '01' : '02'}</span> ${title}</h3>
      <span><b data-edits></b> <span data-unit></span></span>
      <button data-undo aria-label="Undo in ${run === 'nudge' ? 'nudge' : 'typed value'} sample">Undo</button>
    </header>
    <div class="sp-edit"><b>Edit Bold</b><div class="sp-panel"></div></div>
    <div class="sp-art">
      <div class="sp-label"><b data-master-name></b><span data-delta></span></div>
      <svg class="sp-detail" role="img"></svg>
    </div>
    <table aria-label="Stored spacing in font units">
      <thead><tr><th>Master</th><th>Left</th><th>Width</th><th>Right</th><th>n16 X</th></tr></thead>
      <tbody>${weights.map(key => `<tr data-weight="${key}"><th scope="row">${names[key]}</th>
        <td data-lsb></td><td data-width></td><td data-rsb></td><td data-x></td></tr>`).join('')}</tbody>
    </table>
    <div class="sp-line"><svg role="img"></svg><span></span></div>`;
  const unmount = spacing.mount(get('.sp-panel'), { session, ui });
  const undo = get('[data-undo]');
  const left = get('[data-spacing=left] input');
  undo.onclick = () => {
    session.tools.history('undo');
    if (undo.disabled) left.focus({ preventScroll: true });
  };
  function read(key) {
    const id = 'm-' + key;
    const layer = session.font.glyphs.n.layers[id];
    const { metrics } = spacingModel(session.font, session.occurrence(), id);
    const point = layer.paths.flatMap(p => p.points).find(p => p.id === 'n16');
    return { ...metrics, x: point.x, d: layerToD(layer) };
  }
  const original = { light: read('light'), bold: read('bold') };
  const off = session.subscribe(update);
  return {
    scope(on) { session.canvas.setAllMasters(on); },
    replay() {
      // Send the same key to the mounted field. No second implementation of the edit.
      if (run === 'type') left.value = '60';
      left.dispatchEvent(new KeyboardEvent('keydown', {
        key: run === 'nudge' ? 'ArrowUp' : 'Enter', shiftKey: run === 'nudge', bubbles: true, cancelable: true,
      }));
    },
    measure(key) {
      const count = session.state.undoStack.length;
      undo.disabled = count === 0;
      get('[data-edits]').textContent = count;
      get('[data-unit]').textContent = count === 1 ? 'edit' : 'edits';
      const values = {};
      for (const weight of weights) {
        const row = get('[data-weight=' + weight + ']');
        row.classList.toggle('sp-current', weight === key);
        const current = values[weight] = read(weight);
        for (const part of ['lsb', 'width', 'rsb', 'x']) row.querySelector('[data-' + part + ']').textContent = current[part];
      }
      const now = values[key], before = original[key];
      get('[data-master-name]').textContent = names[key];
      get('[data-delta]').textContent = 'Left ' + signed(now.lsb - before.lsb) + ' u';
      return { now, before, host };
    },
    dispose() { off(); unmount(); ui.dispose(); },
  };
}

function proofs(runs, key) {
  // Choose one scale and one origin across the pair. Allow negative bearings and overhangs.
  const layers = runs.flatMap(r => [r.now, r.before]);
  const start = Math.min(0, ...layers.flatMap(m => [m.lsb, m.width])) - 60;
  const end = Math.max(...layers.flatMap(m => [m.width, m.width - m.rsb])) + 60;
  const lineStart = start + Math.min(0, ...layers.map(m => 2 * m.width));
  const lineEnd = Math.max(...layers.map(m => 2 * m.width)) + end;
  for (const { host, now, before } of runs) {
    const { lsb, width, d } = now;
    const detail = host.querySelector('.sp-detail');
    detail.setAttribute('viewBox', [start, -585, end - start, 655].join(' '));
    detail.setAttribute('aria-label', names[key] + ' n. Left ' + lsb + ', width ' + width + ', right ' + now.rsb + '. Original left ' + before.lsb + '.');
    detail.innerHTML = `
      <rect class="sp-bearing" x="${Math.min(lsb, 0)}" y="-500" width="${Math.abs(lsb)}" height="500"/>
      <path class="sp-guides" d="M${start} 0H${end} M${start} -500H${end}"/>
      <path class="sp-edge" d="M0 -550V50 M${width} -550V50"/>
      <g transform="scale(1 -1)"><path data-ink d="${d}"/><path class="sp-original" d="${before.d}"/></g>
      <path class="sp-rule" d="M0 34H${lsb} M${lsb} 20V48"/>`;
    const line = host.querySelector('.sp-line svg');
    line.setAttribute('viewBox', [lineStart, -565, lineEnd - lineStart, 610].join(' '));
    line.setAttribute('aria-label', 'Three ' + names[key] + ' n glyphs, total advance ' + 3 * width + ' units.');
    line.innerHTML = `<path class="sp-guides" d="M${lineStart} 0H${lineEnd}"/>
      ${[0, 1, 2].map(i => `<path d="${d}" transform="translate(${i * width} 0) scale(1 -1)"/>`).join('')}
      <path class="sp-edge" d="M0 -550V40 M${3 * width} -550V40"/>`;
    host.querySelector('.sp-line span').textContent = 3 * width + ' u';
  }
}

export function mountSpacing(root) {
  const get = q => root.querySelector(q);
  const pair = get('.sp-pair'), all = get('[data-all]'), message = get('[data-sp-message]');
  let samples = [], key, preset, last;
  function draw() {
    for (const b of root.querySelectorAll('[data-preview]')) b.setAttribute('aria-pressed', String(b.dataset.preview === key));
    const runs = samples.map(s => s.measure(key));
    proofs(runs, key);
    const [a, b] = runs.map(r => r.now);
    const difference = Math.abs(a.width - b.width);
    get('.sp-difference').textContent = names[key] + ' · ' + (difference
      ? difference + (difference === 1 ? ' unit' : ' units') + ' apart in width. Across three letters the difference is ' + (3 * difference) + ' units.'
      : a.lsb === b.lsb ? 'Both copies have the same spacing.' : 'Same width, different sidebearings.');
  }
  function code() {
    return [all.checked ? 'all' : 'single', key, preset].join('.');
  }
  function save() {
    const url = new URL(location.href);
    url.searchParams.set('spacing', code());
    url.hash = 'spacing';
    history.replaceState(null, '', url);
    last = code();
    message.textContent = '';
  }
  function reset(state, write = true) {
    for (const s of samples) s.dispose();
    preset = state;
    pair.replaceChildren(document.createElement('div'), document.createElement('div'));
    samples = ['nudge', 'type'].map((run, i) => sample(pair.children[i], run, all.checked, draw));
    if (state === 'result') for (const s of samples) s.replay();
    draw();
    if (write) save();
  }
  function restore() {
    const value = new URL(location.href).searchParams.get('spacing') ?? 'all.light.result';
    if (last === value) return;
    last = value;
    const valid = /^(all|single)\.(light|bold)\.(start|result)$/.test(value);
    const [scope, view, state] = (valid ? value : 'all.light.result').split('.');
    key = view;
    all.checked = scope === 'all';
    reset(state, false);
    message.textContent = valid ? '' : 'Unknown exercise. Showing the two edits in Light.';
  }
  for (const b of root.querySelectorAll('[data-preview]')) {
    b.onclick = () => { key = b.dataset.preview; draw(); save(); };
  }
  all.onchange = () => {
    for (const s of samples) s.scope(all.checked);
    preset = 'start';
    save();
    message.textContent = 'Existing edits stay in place. Replay both to compare the new scope.';
  };
  get('[data-sp-reset]').onclick = () => reset('start');
  get('[data-sp-replay]').onclick = () => reset('result');
  get('[data-sp-copy]').onclick = async () => {
    const url = new URL(location.href);
    url.search = '?spacing=' + code();
    url.hash = 'spacing';
    try {
      await navigator.clipboard.writeText(url.href);
      message.textContent = 'Exercise link copied. It opens the preset without your own edits.';
    } catch { window.prompt('Copy exercise link', url.href); }
  };
  window.addEventListener('popstate', restore);
  restore();
}
