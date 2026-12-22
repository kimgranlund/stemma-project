// The endpoints are real edits of a disposable sample. Only the film frames interpolate.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { raiseShoulder } from './review.js';
import { idNames, motion, paint, studies } from './plates.js';

function sample() {
  const master = 'm-bold';
  const session = createSession({ font: createSampleFont(), glyph: 'n', master });
  function snapshot() {
    const path = session.font.glyphs.n.layers[master].paths.find(p => p.id === 'p1');
    return new Map(path.points.map(({ id, x, y }) => [id, { x, y }]));
  }
  const before = snapshot();
  const { proposal } = raiseShoulder(session, { propose: true });
  session.tools.commit(proposal, { byPerson: true });
  const after = snapshot();
  session.tools.history('undo');
  const undone = snapshot();
  return Array.from(before, ([id, { x, y }]) => {
    if (x !== after.get(id).x || x !== undone.get(id).x || y !== undone.get(id).y) {
      throw new Error('The sample edit no longer matches this study.');
    }
    return [id, x, y, after.get(id).y - y];
  });
}

const views = ['glyph', 'macro', 'field', 'stock', 'mask'];
const frames = 144;
const still = 66;
const shots = [0, still, frames];
const number = i => String(i + 1).padStart(2, '0');
const digits = frame => String(frame).padStart(3, '0');

function readPlate(value) {
  const [id, mode, format, n, type, ...extra] = value.split('.');
  if (!idNames.includes(id) || !views.includes(mode) || !['wide', 'square', 'tall'].includes(format)
    || !/^\d{1,3}$/.test(n) || +n > frames || !['0', '1'].includes(type) || extra.length) return null;
  return { index: idNames.indexOf(id), mode, format, frame: +n, type: type === '1' };
}

export function mountMaterials(root) {
  const shape = sample();
  const get = s => root.querySelector(s);
  root.innerHTML = `
    <div class="plate-strip" role="group" aria-label="Printing treatment">
      ${studies.map(([name], i) => `<button data-plate="${idNames[i]}"><canvas aria-hidden="true"></canvas><span>${number(i)}</span> ${name}</button>`).join('')}
    </div>
    <div class="plate-layout">
      <div class="plate-player">
        <div class="plate-stage"><canvas role="img"></canvas></div>
        <div class="plate-transport">
          <button id="plate-play">Play</button>
          <input type="range" aria-label="Proof frame" min="0" max="${frames}" step="1">
          <span class="plate-time"></span>
        </div>
        <div class="plate-line">
          <div class="cases" role="group" aria-label="Edit checkpoints">
            <button>Before</button><button>Applied</button><button>Undo</button>
          </div>
          <span class="plate-readout"></span>
        </div>
      </div>
      <div class="plate-desk">
        <div class="kicker"></div>
        <h3></h3>
        <p class="plate-proof"></p>
        <p class="plate-rule"></p>
        <p class="plate-use"></p>
        <div class="plate-settings">
          <label>View <select id="plate-view">${views.map(v =>
            `<option value="${v}">${v === 'mask' ? 'Glyph mask' : v[0].toUpperCase() + v.slice(1)}</option>`).join('')}</select></label>
          <label>Format <select id="plate-format"><option value="wide">16 ∶ 9</option><option value="square">1 ∶ 1</option><option value="tall">9 ∶ 16</option></select></label>
          <label><input type="checkbox"> Captions</label>
        </div>
        <div class="plate-actions">
          <button class="primary" id="plate-save">Save PNG</button>
          <button id="plate-link">Copy frame link</button>
          <button id="plate-print">Print proof</button>
        </div>
        <div id="plate-status" role="status"></div>
      </div>
    </div>
    <p class="plate-notes">Six seconds at 24 fps. Before, Applied and Undo follow a real sample edit. In between, the points travel along an illustrated timeline. Field staggers the repeats. Stock isolates the surface. Glyph mask exports the silhouette on transparency.</p>`;

  const canvas = get('.plate-stage canvas'), timeline = get('[type=range]');
  const format = get('#plate-format'), view = get('#plate-view'), type = get('[type=checkbox]');
  const play = get('#plate-play'), status = get('#plate-status');
  const choices = [...root.querySelectorAll('[data-plate]')];
  const stops = [...root.querySelectorAll('.cases button')];
  let index, frame, timer = null;

  function render(target, size) {
    paint(target, index, frame / frames, view.value, type.checked && !type.disabled, format.value, size, shape);
  }

  function draw() {
    timeline.value = frame;
    get('.plate-time').textContent = digits(frame) + ' / ' + frames;
    const k = motion(frame / frames);
    const y = id => {
      const [, , start, dy] = shape.find(point => point[0] === id);
      return Math.round(start + dy * k);
    };
    get('.plate-readout').textContent = 'Y · n16 ' + y('n16') + '   n7 ' + y('n7') + ' u';
    stops.forEach((b, i) => b.setAttribute('aria-pressed', String(frame === shots[i])));
    render(canvas, timer === null ? 1600 : 960);
  }

  function address(isolated = false) {
    const url = new URL(location.href);
    if (isolated) url.search = '';
    url.searchParams.set('plate', [idNames[index], view.value, format.value, frame, Number(type.checked)].join('.'));
    url.hash = 'materials';
    return url;
  }

  function show(save = true) {
    if (timer !== null) cancelAnimationFrame(timer);
    timer = null;
    play.textContent = 'Play';
    const [name, subtitle, rule, use] = studies[index];
    choices.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
    get('.kicker').textContent = number(index) + ' / ' + subtitle;
    get('h3').textContent = name;
    get('.plate-rule').textContent = rule;
    get('.plate-use').textContent = use;
    get('.plate-stage').dataset.view = view.value;
    type.disabled = ['stock', 'mask'].includes(view.value);
    const subject = view.value === 'mask' ? 'Bold n in black on transparency' :
      view.value === 'stock' ? name + ' surface alone' : name + ', ' + view.value + '. ' + rule;
    canvas.setAttribute('aria-label', subject);
    status.textContent = '';
    draw();
    if (save) history.replaceState(null, '', address());
  }

  function restore() {
    const value = new URL(location.href).searchParams.get('plate');
    const plate = value === null ? null : readPlate(value);
    index = plate?.index ?? 0;
    frame = plate?.frame ?? still;
    format.value = plate?.format ?? 'wide';
    view.value = plate?.mode ?? 'glyph';
    type.checked = plate?.type ?? true;
    show(false);
    if (value !== null && !plate) status.textContent = 'Unknown frame. Showing Carbon pull.';
  }

  choices.forEach((button, i) => {
    const crop = ['glyph', 'macro', 'macro', 'field', 'macro', 'macro'][i];
    paint(button.querySelector('canvas'), i, still / frames, crop, false, 'wide', 384, shape);
    button.onclick = () => { index = i; show(); };
  });
  stops.forEach((button, i) => {
    button.onclick = () => { frame = shots[i]; show(); };
  });
  for (const control of [format, view, type]) control.onchange = () => show();
  timeline.oninput = () => { frame = timeline.valueAsNumber; show(); };
  play.onclick = () => {
    if (timer !== null) return show();
    status.textContent = '';
    play.textContent = 'Pause';
    const start = performance.now() - frame * 1000 / 24;
    function tick(now) {
      const next = Math.floor(Math.max(0, now - start) * 24 / 1000) % frames;
      if (frame !== next) { frame = next; draw(); }
      timer = requestAnimationFrame(tick);
    }
    timer = requestAnimationFrame(tick);
  };
  // Stop off screen without redirecting a visitor who has jumped to another chapter.
  function stop() {
    if (timer === null) return;
    show(false);
    if (location.hash === '#materials') history.replaceState(null, '', address());
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) stop(); }).observe(get('.plate-player'));
  get('#plate-save').onclick = () => {
    show();
    const out = document.createElement('canvas');
    render(out, 1920);
    const a = document.createElement('a');
    const label = type.checked && !type.disabled ? 'captioned' : 'clean';
    a.download = ['Stemma', idNames[index], view.value, format.value, digits(frame), label].join('-') + '.png';
    a.href = out.toDataURL();
    a.click();
    status.textContent = 'PNG prepared · ' + out.width + ' × ' + out.height + ' px';
  };
  get('#plate-link').onclick = async () => {
    show();
    const link = address(true).href;
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = 'Frame link copied.';
    } catch {
      window.prompt('Copy the frame link', link);
    }
  };
  get('#plate-print').onclick = () => {
    show();
    get('.plate-proof').textContent = ['Stemma', 'Bold n', view.selectedOptions[0].textContent,
      format.selectedOptions[0].textContent, 'Frame ' + digits(frame), get('.plate-readout').textContent].join('  /  ');
    document.body.classList.add('printing-plate');
    window.print();
  };
  window.addEventListener('afterprint', () => document.body.classList.remove('printing-plate'));
  window.addEventListener('popstate', restore);
  restore();
}
