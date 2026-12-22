// A link describes a sequence of edits to a fresh sample. Never take operations or document data from the URL.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createView } from '../src/canvas/view.js';
import { createStage, renderFrame, movedPoints } from '../src/canvas/render.js';
import { createViewState } from '../src/ui/viewState.js';
import { mountDecisionCards } from '../src/ui/decisionCards.js';
import { mountProposals } from '../src/ui/proposalsPanel.js';

const el = selector => document.querySelector(selector === '#theme' ? selector : '#proposal ' + selector);
const cases = document.querySelectorAll('#proposal [data-id]');
const masters = document.querySelectorAll('#proposal [data-master]');
const initial = { id: 'simple', weight: 'bold', theme: 'system', surface: 'chat', step: 'open' };

function parse(value) {
  const [id, weight, theme, surface, step, extra] = value.split('.');
  if (extra !== undefined || !Array.from(cases).some(b => b.dataset.id === id)
    || !['bold', 'light'].includes(weight) || !['system', 'light', 'dark'].includes(theme)
    || !['chat', 'decisions'].includes(surface) || !['open', 'applied', 'rejected', 'undone', 'later'].includes(step)
    || (surface === 'decisions' && step !== 'open') || (step === 'later' && id !== 'later')
    || (step === 'undone' && id === 'gone')) return null;
  return { id, weight, theme, surface, step };
}

export function reviewParam() {
  const value = new URL(location.href).searchParams.get('example');
  return value && parse(value) ? value : null;
}

function link({ id, weight, theme, surface, step }) {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('example', [id, weight, theme, surface, step].join('.'));
  url.hash = 'proposal';
  return url;
}

export function mountReview(theme) {
  const stage = createStage(el('.stage'));
  const notice = el('#notice');
  let current, dispose;
  function save(change) {
    current = { ...current, ...change };
    notice.textContent = '';
    const url = link(current);
    const params = new URL(location.href).searchParams;
    for (const key of ['control', 'kit', 'plate', 'owner', 'surface', 'geometry', 'states', 'keys', 'spacing', 'kerning', 'alternates', 'accents', 'shared', 'tension', 'continuity', 'drag']) {
      if (params.has(key)) url.searchParams.set(key, params.get(key));
    }
    if (change.theme) url.hash = location.hash;
    if (url.href !== location.href) history.pushState(null, '', url);
  }
  function start() {
    dispose?.();
    for (const b of cases) b.setAttribute('aria-pressed', String(b.dataset.id === current.id));
    for (const b of masters) b.setAttribute('aria-pressed', String(b.dataset.master === 'm-' + current.weight));
    dispose = sample(stage, current, save);
  }
  function restore() {
    const value = new URL(location.href).searchParams.get('example');
    const state = value === null ? initial : parse(value);
    notice.textContent = state ? '' : 'Unknown example. Showing the original proposal.';
    current = state ?? initial;
    el('#theme').value = current.theme;
    theme.set(current.theme);
    start();
  }
  const reset = change => {
    save({ surface: 'chat', step: 'open', ...change });
    start();
  };
  for (const b of cases) b.onclick = () => reset({ id: b.dataset.id });
  for (const b of masters) b.onclick = () => {
    if (b.getAttribute('aria-pressed') !== 'true') reset({ weight: b.dataset.master.slice(2) });
  };
  el('#reset').onclick = () => reset({});
  el('#theme').onchange = e => {
    theme.set(e.target.value);
    save({ theme: theme.get() });
  };
  el('#copy').onclick = async () => {
    const url = link(current).href;
    try {
      await navigator.clipboard.writeText(url);
      notice.textContent = 'Example link copied.';
    } catch {
      window.prompt('Copy the example link', url);
    }
  };
  window.addEventListener('popstate', restore);
  restore();
}

const move = (ids, dy) => ({ op: 'moveNodes', args: { ids, dx: 0, dy, keepHandles: true } });
export function raiseShoulder(session, options, width) {
  const steps = [{ ...move(['n7', 'n16'], 60), glyph: 'n' }];
  if (width) steps.push({ op: 'setWidth', glyph: 'o', args: { width: width + 90 } });
  const why = 'Raise the shoulder by 60 units.' + (width ? ' Widen o by 90 units.' : '');
  return session.tools.edit(steps, { why, ...options });
}

export const movePoint = session => session.canvas.commitSteps([move(['n16'], 10)], 'Move the outer point');

export function prepareProposal(session, cards, id, master) {
  const width = id === 'partial' ? session.font.glyphs.o.layers[master].width : undefined;
  const { proposal } = raiseShoulder(session, { propose: true }, width);
  cards?.refresh();
  const target = heightOf(session.state.proposals.get(proposal).after.n.layers[master]);
  if (id === 'partial' || id === 'gone') session.canvas.commitSteps([{ op: 'deleteNodes', args: { ids: ['n7'] } }], 'Remove the inner point');
  if (id === 'moved') movePoint(session);
  return { proposal, target };
}

const heightOf = layer => layer.paths.flatMap(path => path.points).find(point => point.id === 'n16').y;

function sample(stage, { id, weight, step, surface }, save) {
  const master = 'm-' + weight;
  const session = createSession({ font: createSampleFont(), glyph: 'n', master });
  const ui = createViewState(session);
  const layer = name => session.font.glyphs[name].layers[master];
  const partial = id === 'partial';
  const removed = partial || id === 'gone';
  const measure = () => partial ? layer('o').width : heightOf(layer('n'));
  const before = measure();
  let ready = false;

  function show(decisions) {
    el('#surface').textContent = decisions ? 'Decisions · guide panel' : 'Chat';
    el('#card').hidden = decisions;
    el('#decisions').hidden = !decisions;
  }
  function switchPanel(decisions) {
    show(decisions);
    save({ surface: decisions ? 'decisions' : 'chat' });
    el(decisions ? '[data-accept]' : '[data-act=show]').focus();
  }
  function decide(reject) {
    session.tools.commit(proposal, { byPerson: true, reject });
    show(false);
    cards.refresh();
    display(reject ? 'rejected' : 'applied');
    (el('[data-act=undo]') ?? el('#reset')).focus();
  }
  const actions = { session, ui, accept: () => decide(false), reject: () => decide(true) };
  const cards = mountDecisionCards({
    ...actions, chatRoot: el('#card'), showInDecisions: () => switchPanel(true),
    onChange() {
      // The card owns its Undo. Other entries can be on either stack, so read this decision.
      if (ready && step !== 'undone' && cards.tracker.view(proposal).status === 'undone') {
        display('undone');
        el('#reset').focus();
      }
    },
  });
  const unmount = mountProposals({ ...actions, root: el('#proposals'), badge() {} });
  const { proposal, target } = prepareProposal(session, cards, id, master);
  const prior = measure();

  // Register the open card before replaying a decision so it binds to its own undo entry.
  if (step !== 'open') {
    session.tools.commit(proposal, { byPerson: true, reject: step === 'rejected' });
    cards.refresh();
  }
  let applied = measure();
  if (step === 'later') movePoint(session);
  if (step === 'undone') cards.tracker.undo(proposal);
  cards.refresh();

  function display(next) {
    step = next;
    if (ready) save({ step, surface: 'chat' });
    if (step === 'applied') applied = measure();
    const view = cards.tracker.view(proposal);
    const value = measure();
    el('#proposal-title').textContent = partial ? 'Review n and o' : 'Raise the shoulder';
    el('#metric').textContent = 'y = ' + heightOf(layer('n'));
    el('#readout').textContent = explain(id, view, { before, prior, target, value });
    el('#later').hidden = !(id === 'later' && view.canUndo);
    el('#rewind').hidden = step !== 'later';
    el('#measure').textContent = partial ? 'o · Advance width' : 'n · Outer point y';
    const trace = [[before, 'Start']];
    if (id === 'moved') trace.push([prior, 'Your move']);
    if (removed) trace.push([prior, 'Point removed']);
    if (step !== 'open') trace.push([applied, view.status === 'stale' ? 'Skipped'
      : step === 'rejected' ? 'Rejected' : partial ? 'Only o applied' : 'Applied']);
    if (step === 'later' || step === 'undone') trace.push([value, step === 'later' ? 'Your move' : 'Undo']);
    el('#sequence').innerHTML = trace.map(([n, action]) => `<li><b>${n}</b><span>${action}</span></li>`).join('');
    draw();
  }
  el('#later').onclick = () => {
    movePoint(session);
    cards.refresh();
    display('later');
    el('#rewind').focus();
  };
  el('#rewind').onclick = () => {
    session.tools.history('undo');
    cards.refresh();
    display('applied');
    el('[data-act=undo]').focus();
  };
  el('#back').onclick = () => switchPanel(false);
  el('#decisions').onkeydown = e => { if (e.key === 'Escape') switchPanel(false); };

  function draw() {
    const { width, height } = stage.svg.getBoundingClientRect();
    const n = layer('n'), o = layer('o');
    const ghost = session.state.proposals.get(proposal)?.after.n.layers[master];
    const zoom = Math.min(height / 740, width / (n.width + 120));
    const view = createView({ zoom, tx: (width - n.width * zoom) / 2, ty: height / 2 + 280 * zoom });
    renderFrame(stage, {
      layer: n, view, metrics: { baseline: 0, xHeight: 500 },
      selection: new Set(removed ? ['n16'] : ['n16', 'n7']), ghost, ghostMoved: ghost && movedPoints(n, ghost),
      context: [{ layer: o, offset: -o.width }, { layer: o, offset: n.width }],
      contextKey: master + o.width,
    });
    el('#ghost-key').hidden = !ghost;
  }
  show(surface === 'decisions');
  display(step);
  ready = true;
  const observer = new ResizeObserver(draw);
  observer.observe(stage.svg);
  return () => {
    observer.disconnect();
    cards.dispose();
    unmount();
    ui.dispose();
    el('[data-chat-log]').replaceChildren();
  };
}

function explain(id, view, { before, prior, target, value }) {
  switch (view.status) {
    case 'open': return {
      simple: 'The dashed curve sits 60 units above the selected points. Apply the change or reject it.',
      moved: `You moved the outer point up 10 units. The dashes still show the original proposal at ${target}. Apply adds 60 to the current height of ${prior}.`,
      later: 'Apply the 60-unit change first. Then move the outer point up 10 units and check which Undo is available.',
      gone: 'You removed the inner point after the proposal arrived. The dashed curve still includes it. Try applying the edit.',
      partial: 'You removed a point from n. The proposal also widens o. Try applying both changes.',
    }[id];
    case 'stale': return 'The required point is gone. Nothing applied. Your deletion remains and the card has no edit to undo.';
    case 'partial': return `Only o changed. Its advance width grew from ${before} to ${value}. Undo restores the width and keeps the deletion in n.`;
    case 'undone': return 'The proposal is undone. ' + (id === 'partial' ? 'The point you deleted is still gone.'
      : id === 'moved' ? 'Your 10-unit move remains.' : 'The original shoulder is back.');
    case 'rejected': return 'You rejected the proposal. ' + (['gone', 'partial'].includes(id) ? 'Your deletion remains.'
      : id === 'moved' ? 'Your 10-unit move remains.' : 'The drawing is unchanged.');
    case 'decided':
      if (!view.canUndo) return 'Your 10-unit move came last. Undo that move first to bring back Undo on the chat card.';
      if (id === 'moved') return `The shoulder reached ${value}. Undo on the card keeps your 10-unit move and returns to ${prior}.`;
      if (id === 'later') return 'The proposal applied. Move the point now to put your edit above the proposal in history.';
      return `The shoulder moved up 60 units. Undo on the card returns it to ${before}.`;
  }
}
