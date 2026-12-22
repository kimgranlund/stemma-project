import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { runStepsOnGlyph } from '../src/core/compose.js';
import { drawing, readDrag, paintDrag } from './drag-proof.js';

const modes = [
  ['carry', 'Drag', 'Carry the handles'],
  ['leave', 'Option / Alt + drag', 'Leave them in place'],
  ['scale', 'Ctrl + Option / Alt + drag', 'Scale and rotate'],
];
const stages = { original: 'Original', preview: 'Preview', release: 'Released', undo: 'Undone' };
const initial = '80.bold.release.carry';

function stepFor(id, dy) {
  return { op: 'moveNodes', args: { ids: ['n8'], dx: 0, dy, keepHandles: id !== 'leave', preserveCurvature: id === 'scale' } };
}

function trial(grid, [id, gesture, name]) {
  const session = createSession({ font: createSampleFont(), glyph: 'o', master: 'm-bold' });
  session.canvas.setSelection(['n8']);
  const card = document.createElement('div');
  card.dataset.dgMode = id;
  card.innerHTML = `<div class="dg-title"><span>${gesture}</span><h3>${name}</h3></div>
    ${drawing('Bold')}
    <details><summary>Light <span></span></summary>${drawing('Light')}</details>`;
  grid.append(card);
  const originals = { Bold: readDrag(session.layer), Light: readDrag(session.glyph.layers['m-light']) };

  function apply(dy, allMasters, stage) {
    // Rebase each comparison on the same sample. Preview never accumulates displacement.
    if (session.state.preview) session.canvas.preview(null);
    if (session.state.undoStack.length) session.tools.history('undo');
    session.canvas.setAllMasters(allMasters);
    const steps = [stepFor(id, dy)];
    if (stage === 'preview') {
      const { glyph } = runStepsOnGlyph(session.registry, session.glyph, session.state.master, steps, {
        allMasters: allMasters || undefined, env: { font: session.font },
      });
      session.canvas.preview(glyph);
    } else if (stage === 'release' || stage === 'undo') {
      session.canvas.commitSteps(steps, 'Move');
      if (stage === 'undo') session.tools.history('undo');
    }
  }

  function paint(guides) {
    const bold = readDrag(session.layer), light = readDrag(session.glyph.layers['m-light']);
    paintDrag(card.querySelector('[data-dg-weight=Bold]'), bold, originals.Bold, guides);
    paintDrag(card.querySelector('[data-dg-weight=Light]'), light, originals.Light, guides);
    card.querySelector('summary span').textContent = `Y ${light.top.y} · ${light.top.continuity}`;
    return bold;
  }
  return { id, session, card, apply, paint };
}

function recipe(get, id, dy, both) {
  const step = stepFor(id, dy);
  const fields = Object.entries(step.args).map(([key, value]) => key + '=' + value).join(' ');
  const cli = [`edit moveNodes ${fields} --glyph o ${both ? '--all-masters' : '--master Bold'}`];
  const edit = { ...step, glyph: 'o', master: 'Bold', scope: both ? 'all' : 'this' };
  const js = [`session.tools.edit([${JSON.stringify(edit)}], { why: 'Raise the top of o' });`];
  for (const [measure, point] of [['continuity', 'n8'], ['turnAngle', 'n8'], ['turnAngle', 'n11'], ['turnAngle', 'n5']]) {
    cli.push(`measure ${measure} o/Bold/p1/${point}`);
    js.push(`session.tools.measure('${measure}', 'o/Bold/p1/${point}');`);
  }
  get('[data-dg-cli]').textContent = `sample=$(node design-system/tension-sample.mjs) &&\nnode bin/stemma.mjs "$sample" ${cli.map(line => "-e '" + line + "'").join(' ')}`;
  get('[data-dg-js]').textContent = js.join('\n');
}

export function mountDrag(root) {
  const get = q => root.querySelector(q);
  const trials = modes.map(mode => trial(get('.dg-grid'), mode));
  const amount = get('[data-dg-amount]'), all = get('[data-dg-all]'), command = get('[data-dg-command]');
  const guides = get('[data-dg-guides]'), notice = get('.dg-notice');
  const session = trials[0].session;
  let stage, dy, last, drag;
  const code = () => [dy, all.checked ? 'both' : 'bold', stage, command.value].join('.');

  function paint() {
    const [carry, leave, scale] = trials.map(t => t.paint(guides.checked));
    get('[data-dg-edits]').textContent = session.state.undoStack.length;
    get('[data-dg-status]').textContent = stages[stage];
    get('[data-dg-y]').textContent = carry.top.y;
    for (const b of root.querySelectorAll('[data-dg-stage]')) {
      if (b.dataset.dgStage === 'undo') b.disabled = !session.state.undoStack.length;
      else b.setAttribute('aria-pressed', String(b.dataset.dgStage === stage));
    }
    const turn = node => node.turnAngle.toFixed(2) + '°';
    get('.dg-result').textContent = stage === 'original' || stage === 'undo'
      ? 'All three start at Y 512. Both shoulders measure ' + carry.rays[0].span.toFixed(1) + ' units.'
      : `All three nodes are Smooth. Carrying the handles gives ${carry.top.continuity} at the top. Leaving them adds a ${turn(leave.top)} turn there. Scaling gives ${turn(scale.nodes.get('n11'))} at each side.`;
  }

  function save() {
    last = code();
    const url = new URL(location.href);
    url.searchParams.set('drag', last);
    url.hash = 'drag';
    history.replaceState(null, '', url);
  }

  function show(next, distance = dy) {
    stage = next;
    dy = distance;
    amount.value = dy;
    notice.textContent = '';
    for (const t of trials) t.apply(dy, all.checked, stage);
    paint();
    recipe(get, command.value, dy, all.checked);
  }

  function restore() {
    const value = new URL(location.href).searchParams.get('drag') ?? initial;
    if (value === last) return;
    last = value;
    const valid = /^([1-9]\d?|1[01]\d|120)\.(bold|both)\.(original|preview|release|undo)\.(carry|leave|scale)$/.test(value);
    const [distance, scope, next, id] = (valid ? value : initial).split('.');
    all.checked = scope === 'both';
    command.value = id;
    show(next, Number(distance));
    if (!valid) notice.textContent = 'Unknown drag. Showing the 80 unit example.';
  }

  for (const b of root.querySelectorAll('[data-dg-stage]')) {
    b.onclick = () => {
      if (b.dataset.dgStage === 'undo') {
        for (const t of trials) t.session.tools.history('undo');
        stage = 'undo';
        paint();
      } else show(b.dataset.dgStage);
      save();
      if (b.disabled) get('[data-dg-stage=release]').focus({ preventScroll: true });
    };
  }
  amount.onkeydown = e => {
    if (e.key === 'Enter') amount.blur();
  };
  amount.onchange = () => {
    if (!amount.validity.valid || !amount.value) {
      amount.value = dy;
      get('.dg-result').textContent = 'Enter a whole number from 1 to 120. The last valid distance has been restored.';
      return;
    }
    show('release', amount.valueAsNumber);
    save();
  };
  get('[data-dg-reset]').onclick = () => { show('release', 80); save(); };
  all.onchange = () => { show(stage); save(); };
  command.onchange = () => { recipe(get, command.value, dy, all.checked); save(); };
  guides.onchange = paint;

  function end(cancel) {
    if (!drag) return;
    const start = drag;
    drag = null;
    if (!start.moved) return;
    if (cancel) {
      command.value = start.id;
      show(start.stage, start.dy);
    } else {
      show('release');
      save();
    }
  }

  for (const trial of trials) {
    const svg = trial.card.querySelector('svg');
    svg.onpointerdown = e => {
      if (drag || e.button !== 0 || !e.target.matches('[data-dg-grab]')) return;
      svg.setPointerCapture(e.pointerId);
      drag = { pointer: e.pointerId, y: e.clientY, scale: svg.getScreenCTM().a,
        origin: readDrag(session.layer).top.y - 512, stage, dy, id: command.value };
    };
    svg.onpointermove = e => {
      if (e.pointerId !== drag?.pointer || (!drag.moved && Math.abs(drag.y - e.clientY) < 1)) return;
      drag.moved = true;
      command.value = trial.id;
      const value = Math.round(drag.origin + (drag.y - e.clientY) / drag.scale);
      show('preview', Math.min(120, Math.max(1, value)));
    };
    svg.onpointerup = e => { if (e.pointerId === drag?.pointer) end(false); };
    svg.onpointercancel = svg.onlostpointercapture = e => { if (e.pointerId === drag?.pointer) end(true); };
  }
  window.addEventListener('keydown', e => { if (e.key === 'Escape') end(true); });
  window.addEventListener('blur', () => end(true));
  window.addEventListener('popstate', () => { end(true); restore(); });
  async function copy(value) {
    try { await navigator.clipboard.writeText(value); notice.textContent = 'Copied to clipboard.'; }
    catch { window.prompt('Copy', value); }
  }
  get('[data-dg-link]').onclick = () => {
    const url = new URL(location.href);
    url.search = '?drag=' + code();
    url.hash = 'drag';
    copy(url.href);
  };
  for (const b of root.querySelectorAll('[data-dg-copy]')) {
    b.onclick = () => copy(get('[data-dg-' + b.dataset.dgCopy + ']').textContent);
  }
  restore();
}
