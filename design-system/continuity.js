import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { measureLayer } from '../src/measure/index.js';
import { mountInspector } from '../src/ui/inspector.js';
import { createViewState } from '../src/ui/viewState.js';
import { drawContinuity } from './continuity-proof.js';

const tune = value => ({ op: 'setTension', args: { segments: ['s8'], tension: Number(value) / 100 } });
const type = value => ({ op: 'setNodeType', args: { ids: ['n8'], type: value } });
const initial = '80.g2.bold';

function label(step) {
  if (!step) return 'Original';
  if (step.op === 'setTension') return 'After tuning Bold to ' + step.args.tension.toFixed(2);
  if (step.op === 'moveNodes') return 'After move';
  return 'After ' + ({ g2: 'G2', smooth: 'Smooth', corner: 'Corner' })[step.args.type];
}

// Only this sample's fixed node, fixed segment and inspector gestures can be replayed.
function decode(value) {
  const parts = value.split('.');
  const weight = parts.pop(), preset = parts.shift();
  if (!['bold', 'light'].includes(weight) || !['start', '75', '80'].includes(preset) || parts.length > 64) return null;
  const steps = preset === 'start' ? [] : [tune(preset)];
  for (const part of parts) {
    if (['g2', 'smooth', 'corner'].includes(part)) steps.push(type(part));
    else if (/^[xy]-?\d{1,7}(?:_\d{1,16})?$/.test(part)) {
      const value = Number(part.slice(1).replace('_', '.'));
      steps.push({ op: 'moveNodes', args: { ids: ['n8'], dx: part[0] === 'x' ? value : 0, dy: part[0] === 'y' ? value : 0 } });
    } else return null;
  }
  return { weight, steps };
}

function encode(steps, weight) {
  const parts = steps[0]?.op === 'setTension' ? [] : ['start'];
  for (const { op, args } of steps) {
    if (op === 'setTension') parts.push(Math.round(args.tension * 100));
    else if (op === 'setNodeType') parts.push(args.type);
    else parts.push((args.dx ? 'x' + args.dx : 'y' + args.dy).replace('.', '_'));
  }
  return [...parts, weight].join('.');
}

function recipe(get, steps) {
  const cli = [], js = [];
  for (const { op, args } of steps) {
    const all = op === 'setNodeType';
    const fields = Object.entries(args).map(([key, value]) => key + '=' + value).join(' ');
    cli.push(`edit ${op} ${fields} --glyph o${all ? '' : ' --master Bold'}`);
    const step = { op, glyph: 'o', master: 'Bold', scope: all ? 'all' : 'this', args };
    js.push(`session.tools.edit([${JSON.stringify(step)}], { why: '${label(step)}' });`);
  }
  for (const measure of ['continuity', 'x', 'y']) {
    cli.push('measure ' + measure + ' o/Bold/p1/n8');
    js.push(`session.tools.measure('${measure}', 'o/Bold/p1/n8');`);
  }
  get('[data-cj-cli]').textContent = 'sample=$(node design-system/tension-sample.mjs) &&\nnode bin/stemma.mjs "$sample" '
    + cli.map(line => `-e '${line}'`).join(' ');
  get('[data-cj-js]').textContent = js.join('\n');
}

export function mountContinuity(root) {
  const get = q => root.querySelector(q);
  const undo = get('[data-cj-undo]'), notice = get('.cj-notice'), link = get('[data-cj-link]');
  let session, weight, steps, last, dispose;

  function draw() {
    for (const button of root.querySelectorAll('[data-cj-weight]')) {
      button.setAttribute('aria-pressed', String(button.dataset.cjWeight === weight));
    }
    const labels = [label(steps.at(-2)), steps.length ? label(steps.at(-1)) : 'Current'];
    drawContinuity(get, session, weight, labels);
    get('[data-cj-edits]').textContent = steps.length;
    undo.disabled = !steps.length;
    recipe(get, steps);
  }

  function save() {
    const code = encode(steps, weight);
    const url = new URL(location.href);
    link.disabled = !decode(code);
    notice.textContent = link.disabled ? 'These edits exceed the proof link limits. Copy the commands below to replay it.' : '';
    last = link.disabled ? initial : code;
    url.searchParams.set('continuity', last);
    url.hash = 'continuity';
    history.replaceState(null, '', url);
  }

  function load(value) {
    dispose?.();
    const state = decode(value);
    ({ weight, steps } = state ?? decode(initial));
    session = createSession({ font: createSampleFont(), glyph: 'o', master: 'm-bold' });
    session.canvas.setAllMasters(false);
    session.canvas.setSelection(['n8']);
    for (const step of steps) session.canvas.commitSteps([step], label(step));
    const ui = createViewState(session);
    const unmount = mountInspector({ root: get('.inspector'), session, ui, measure: measureLayer });
    const off = session.subscribe(reason => {
      if (reason === 'gesture') steps.push(session.state.log.at(-1).steps[0]);
      else if (reason === 'history') steps.length = session.state.undoStack.length;
      else return;
      draw();
      save();
    });
    dispose = () => { off(); unmount(); ui.dispose(); };
    link.disabled = false;
    notice.textContent = state ? '' : 'Unknown proof. Showing G2 after 0.80 in Bold.';
    draw();
  }

  for (const b of root.querySelectorAll('[data-cj-tune]')) {
    b.onclick = () => { load(b.dataset.cjTune + '.bold'); save(); };
  }
  for (const b of root.querySelectorAll('[data-cj-weight]')) {
    b.onclick = () => { weight = b.dataset.cjWeight; draw(); save(); };
  }
  get('[data-cj-guides]').onchange = draw;
  undo.onclick = () => {
    session.tools.history('undo');
    if (undo.disabled) get('[data-node-type][aria-pressed=true]').focus({ preventScroll: true });
  };
  async function copy(text, message) {
    try { await navigator.clipboard.writeText(text); notice.textContent = message; }
    catch { window.prompt('Copy', text); }
  }
  link.onclick = () => {
    const url = new URL(location.href);
    url.search = '?continuity=' + encode(steps, weight);
    url.hash = 'continuity';
    copy(url.href, 'Link copied. It restores both drawings and the edit history.');
  };
  for (const b of root.querySelectorAll('[data-cj-copy]')) {
    b.onclick = () => copy(get('[data-cj-' + b.dataset.cjCopy + ']').textContent, 'Copied to clipboard.');
  }
  function restore() {
    const value = new URL(location.href).searchParams.get('continuity') ?? initial;
    if (last === value) return;
    last = value;
    load(value);
  }
  window.addEventListener('popstate', restore);
  restore();
}
