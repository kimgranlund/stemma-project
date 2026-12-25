// Operate the editor's controls on an independent sample. A specimen never touches the review above it.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createView } from '../src/canvas/view.js';
import { createStage, renderFrame, movedPoints } from '../src/canvas/render.js';
import { createViewState } from '../src/ui/viewState.js';
import { mountDecisionCards } from '../src/ui/decisionCards.js';
import { mountProposals } from '../src/ui/proposalsPanel.js';
import { prepareProposal, movePoint } from './review.js';
import { mountCell } from './cell.js';

const master = 'm-bold';
const fresh = () => createSession({ font: createSampleFont(), glyph: 'n', master });

export function specimen(root, id, state, detail, change) {
  root.replaceChildren();
  root.classList.toggle('noise-toolbar', id === 'toolbar');
  root.parentElement.style.setProperty('--pane', ['apply', 'accept'].includes(id) ? state + 'px' : id === 'undo' ? '360px' : '0px');
  if (id === 'ring') return mountCell(root, state, (next, glyph) => change(id, next, true, glyph === 'o' ? 'o' : ''), detail || 'n');
  if (id === 'master') {
    const group = document.querySelector('#proposal ui-segmented').cloneNode(true);
    for (const b of group.children) {
      const weight = b.dataset.master.slice(2);
      b.removeAttribute('data-master');
      b.setAttribute('aria-pressed', String(weight === state));
      b.onclick = () => change(id, weight);
    }
    root.append(group);
  } else if (id === 'toolbar') {
    // The editor owns its toolbar in index.html. Reproduce the icon recipe, with local history only.
    const session = fresh();
    if (state === 'edited') movePoint(session);
    root.innerHTML = '<button type="button" class="icon-btn" aria-label="Undo"><span class="icon icon-arrow-u-up-left" aria-hidden="true"></span></button><span role="status"></span>';
    const status = root.lastElementChild;
    status.textContent = state === 'edited' ? 'One move in history' : 'No edits in history';
    root.firstElementChild.onclick = () => {
      if (!session.state.undoStack.length) { status.textContent = 'Nothing to undo'; return; }
      session.tools.history('undo');
      change(id, 'empty');
    };
  } else if (id === 'ghost') {
    const s = fresh();
    const { proposal } = prepareProposal(s, null, state, master);
    const layer = s.font.glyphs.n.layers[master];
    const ghost = s.state.proposals.get(proposal).after.n.layers[master];
    root.innerHTML = '<svg class="outline-sample" role="img" aria-label="The proposed shoulder above the current outline"></svg>';
    renderFrame(createStage(root.firstElementChild, { idPrefix: 'sample-' }), {
      layer, ghost, ghostMoved: movedPoints(layer, ghost), selection: new Set(['n16', 'n7']),
      view: createView({ zoom: 0.28, tx: 35, ty: 182 }), metrics: { baseline: 0, xHeight: 500 },
    });
  } else return decision(root, id, state, detail, change);
}

function decision(root, id, state, detail, change) {
  const session = fresh();
  const ui = createViewState(session);
  const actions = {
    session, ui,
    accept: () => change('undo', 'applied'),
    reject: () => change('undo', 'rejected'),
  };
  root.innerHTML = '<div class="pane-sample"><div data-open-chips></div><div data-chat-log class="chat-log"></div></div>';
  const pane = root.firstElementChild;
  const cards = mountDecisionCards({
    ...actions, chatRoot: pane,
    showInDecisions: () => change('accept', state),
  });
  const { proposal } = prepareProposal(session, cards, id === 'undo' ? state : 'simple', master);
  let unmount;
  if (id === 'accept') {
    cards.dispose();
    unmount = mountProposals({ ...actions, root: pane, badge() {} });
  } else if (id === 'undo') {
    session.tools.commit(proposal, { byPerson: true, reject: state === 'rejected' });
    cards.refresh();
    if (state === 'later' || state === 'recovered') {
      movePoint(session);
      if (state === 'recovered') session.tools.history('undo');
      cards.refresh();
    }
    if (state === 'later') {
      const button = document.createElement('button');
      button.textContent = 'Undo later move';
      button.onclick = () => change(id, 'recovered');
      root.append(button);
    }
    function replayButton() {
      const repeat = document.createElement('button');
      repeat.textContent = 'Replay edit';
      repeat.onclick = () => change(id, state);
      root.append(repeat);
      return repeat;
    }
    if (detail === 'undone') {
      cards.tracker.undo(proposal);
      cards.refresh();
      replayButton();
    }
    pane.onclick = e => {
      if (!e.target.closest('[data-act=undo]') || cards.tracker.view(proposal).status !== 'undone') return;
      change(id, state, true, 'undone');
      replayButton().focus();
    };
  }
  return () => {
    unmount?.();
    cards.dispose();
    ui.dispose();
  };
}
