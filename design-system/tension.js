import { createSession } from '../src/agent/session.js';
import { mountTensionControl } from '../src/canvas/tensionControl.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { proof, paint } from './tension-proof.js';

function sample() {
  const session = createSession({ font: createSampleFont(), glyph: 'o', master: 'm-bold' });
  session.canvas.setAllMasters(false);
  session.canvas.setSelection(['h7']);
  return session;
}

function tune(session, tension, allMasters) {
  const step = { op: 'setTension', args: { segments: ['s8'], tension } };
  session.canvas.commitSteps([step], 'Set tension', { allMasters });
}

// A proof needs at most two commands. Set both first if Light changed, then override Bold.
function commands({ bold, light }) {
  const steps = [];
  if (light) steps.push({ tension: light, all: true });
  if (bold && bold !== light) steps.push({ tension: bold, all: false });
  return steps;
}

function recipe(get, state, all) {
  const steps = commands(state);
  get('[data-tn-caption]').textContent = steps.length
    ? 'Recreate the committed curves from the original sample, then read the handle ratios.'
    : 'The original has unequal ratios. Try 0.80 on the sample, then read the handle ratios.';
  if (!steps.length) steps.push({ tension: 0.8, all });
  const edits = steps.map(({ tension, all }) =>
    `-e 'edit setTension segments=s8 tension=${tension} --glyph o ${all ? '--all-masters' : '--master Bold'}'`);
  get('[data-tn-cli]').textContent = `sample=$(node design-system/tension-sample.mjs) &&\nnode bin/stemma.mjs "$sample" ${edits.join(' ')} -e 'measure tension o/Bold/p1/s8'`;
  const calls = steps.map(({ tension, all }) => {
    const step = { op: 'setTension', glyph: 'o', master: 'Bold', scope: all ? 'all' : 'this', args: { segments: ['s8'], tension } };
    return `session.tools.edit([${JSON.stringify(step)}], { why: 'Tune the upper right of o' });`;
  });
  get('[data-tn-js]').textContent = calls.join('\n') + "\nsession.tools.measure('tension', 'o/Bold/p1/s8');";
}

function decode(code) {
  const valid = /^(start|(?:[3-9]\d|100)(?:-(?:0|[3-9]\d|100))?)\.(bold|both)$/.test(code);
  const [data, scope] = (valid ? code : '80.bold').split('.');
  const [bold, light] = data === 'start' ? [0, 0] : data.split('-').map(n => Number(n) / 100);
  return { valid, all: scope === 'both', bold, light: light ?? (scope === 'both' ? bold : 0) };
}

function encode({ bold, light }, all) {
  const scope = all ? '.both' : '.bold';
  if (!bold) return 'start' + scope;
  const suffix = light === (all ? bold : 0) ? '' : '-' + Math.round(light * 100);
  return Math.round(bold * 100) + suffix + scope;
}

export function mountTension(root) {
  const get = selector => root.querySelector(selector);
  const all = get('[data-tn-all]'), guides = get('[data-tn-guides]'), undo = get('[data-tn-undo]');
  const slider = get('[data-tn-slider]'), notice = get('.tn-notice');
  const initial = sample().glyph.layers;
  const start = { bold: proof(initial['m-bold']), light: proof(initial['m-light']) };
  let session, control, dispose, last, states;
  const committed = () => states.at(-1);
  const code = () => encode(committed(), all.checked);

  function draw() {
    control.update();
    const preview = !!session.state.preview;
    const count = session.state.undoStack.length;
    const bold = paint(get, session, start, guides.checked);
    get('[data-tn-status]').textContent = preview ? 'Preview' : count ? 'Committed' : 'Original';
    get('[data-tn-edits]').textContent = count;
    undo.disabled = !count;
    for (const b of root.querySelectorAll('[data-tn-value]')) {
      b.setAttribute('aria-pressed', String(!preview && Number(b.dataset.tnValue) === committed().bold));
    }
    get('.tn-result').textContent = preview
      ? `Preview · ${bold.span.toFixed(1)} units of ink. Release to commit or press Escape to cancel.`
      : count ? `At ${committed().bold.toFixed(2)} tension, the Bold diagonal crosses ${bold.span.toFixed(1)} units of ink. The endpoints stay fixed.`
        : 'The original handles reach 57% and 62% of the way to the intersection of their tangents.';
    if (!preview) recipe(get, committed(), all.checked);
  }

  function save() {
    last = code();
    const url = new URL(location.href);
    url.searchParams.set('tension', last);
    url.hash = 'tension';
    history.replaceState(null, '', url);
    notice.textContent = '';
  }

  function load(value) {
    dispose?.();
    const state = decode(value);
    session = sample();
    states = [{ bold: 0, light: 0 }];
    all.checked = state.all;
    session.canvas.setAllMasters(state.all);
    const abort = new AbortController();
    control = mountTensionControl({
      session, root: slider, signal: abort.signal,
      onStatus({ error, warnings }) { notice.textContent = error ?? warnings?.map(w => w.message).join(' ') ?? ''; },
    });
    const input = get('[data-tn-slider] input');
    // WebKit can start a pointer drag without giving the range Escape events.
    input.oninput = () => input.focus({ preventScroll: true });
    input.onkeydown = event => {
      if (!event.key.startsWith('Arrow') && !['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
      requestAnimationFrame(() => {
        if (input.isConnected && document.activeElement === document.body) input.focus({ preventScroll: true });
      });
    };
    let restoring = true;
    const off = session.subscribe(reason => {
      if (reason === 'gesture') {
        const event = session.state.log.at(-1);
        const bold = event.steps[0].args.tension;
        states.push({ bold, light: event.allMasters ? bold : committed().light });
      }
      if (reason === 'history') states.length = session.state.undoStack.length + 1;
      draw();
      if (!restoring && (reason === 'gesture' || reason === 'history')) save();
    });
    dispose = () => { off(); abort.abort(); };
    for (const step of commands(state)) tune(session, step.tension, step.all);
    restoring = false;
    draw();
    notice.textContent = state.valid ? '' : 'Unknown proof. Showing 0.80 in Bold.';
  }

  const samples = get('.tn-samples');
  for (const value of [0.4, 0, 0.8]) {
    const example = sample();
    if (value) tune(example, value, false);
    const m = proof(example.layer);
    const button = document.createElement('button');
    button.dataset.tnValue = value;
    button.innerHTML = `${value ? value.toFixed(2) : 'Original'}
      <svg viewBox="0 -545 600 580" aria-hidden="true"><path transform="scale(1 -1)" fill-rule="evenodd" d="${m.d}"/></svg>
      <b>${m.span.toFixed(1)} u</b>`;
    button.onclick = () => {
      if (value) tune(session, value, all.checked);
      else { load('start.bold'); save(); }
    };
    samples.append(button);
  }
  undo.onclick = () => {
    session.tools.history('undo');
    if (undo.disabled) get('[data-tn-slider] input').focus({ preventScroll: true });
  };
  all.onchange = () => { session.canvas.setAllMasters(all.checked); save(); };
  guides.onchange = draw;
  async function copy(text, message) {
    try { await navigator.clipboard.writeText(text); notice.textContent = message; }
    catch { window.prompt('Copy', text); }
  }
  get('[data-tn-link]').onclick = () => {
    const url = new URL(location.href);
    url.search = '?tension=' + code();
    url.hash = 'tension';
    copy(url.href, 'Link copied. It restores the committed curves and master setting without the full edit history.');
  };
  for (const b of root.querySelectorAll('[data-tn-copy]')) {
    b.onclick = () => copy(get('[data-tn-' + b.dataset.tnCopy + ']').textContent, 'Copied to clipboard.');
  }
  function restore() {
    const value = new URL(location.href).searchParams.get('tension') ?? '80.bold';
    if (last === value) return;
    last = value;
    load(value);
  }
  window.addEventListener('popstate', restore);
  restore();
}
