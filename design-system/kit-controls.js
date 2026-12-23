// Two small exercises. The artwork, proposal, tool names and keyboard groups come from the editor.
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { compoundFillD } from '../src/canvas/render.js';
import { TOOLS } from '../src/ui/uiManifest.js';
import { SCENES } from '../src/core/scenes.js';
import { prepareProposal } from './review.js';

const proof = '<svg class="kit-letter" viewBox="0 -640 560 680" role="img"><path fill="currentColor" transform="scale(1 -1)"/></svg>';
function draw(root, layer, name) {
  const svg = root.querySelector('.kit-letter');
  svg.setAttribute('aria-label', name);
  svg.querySelector('path').setAttribute('d', compoundFillD(layer.paths));
}

function buttons(root, state, changed) {
  const master = 'm-bold';
  const session = createSession({ font: createSampleFont(), glyph: 'n', master });
  const { proposal } = prepareProposal(session, null, 'simple', master);
  root.innerHTML = proof + `
    <output></output>
    <div class="kit-commands">
      <button class="primary">Apply</button><button>Reject</button>
      <button class="link-btn">Reset</button>
      <button class="icon-btn" aria-label="Undo" title="Undo"><span class="icon icon-arrow-u-up-left" aria-hidden="true"></span></button>
    </div>`;
  const [apply, reject, reset, undo] = root.querySelectorAll('button');
  function show(step) {
    const layer = session.font.glyphs.n.layers[master];
    const y = layer.paths.flatMap(p => p.points).find(p => p.id === 'n16').y;
    draw(root, layer, 'Bold n at ' + y);
    apply.disabled = reject.disabled = step !== 'Pending';
    undo.disabled = !session.state.undoStack.length;
    root.querySelector('output').textContent = step + ' · Bold n · Y ' + y;
  }
  function decide(skip) {
    session.tools.commit(proposal, { byPerson: true, reject: skip });
    show(skip ? 'Rejected' : 'Applied');
  }
  if (state === 'ready') show('Pending');
  else decide(state === 'rejected');
  for (const button of [apply, reject]) button.onclick = () => {
    decide(button === reject);
    (undo.disabled ? reset : undo).focus();
    changed();
  };
  undo.onclick = () => {
    session.tools.history('undo');
    show('Undone');
    reset.focus();
    changed();
  };
  reset.onclick = () => {
    buttons(root, 'ready', changed);
    root.querySelector('.primary').focus();
    changed();
  };
}

function segments(root, state, changed) {
  const font = createSampleFont();
  const masters = state === 'masters';
  const items = masters ? font.masters : state === 'tools' ? TOOLS : SCENES;
  root.innerHTML = (masters ? proof : '') + '<ui-segmented class="segmented noise-axis" role="group"></ui-segmented><output></output>';
  const group = root.querySelector('ui-segmented');
  group.setAttribute('aria-label', 'Sample ' + state);
  function choose(item) {
    for (const b of group.children) b.setAttribute('aria-pressed', String(b.value === item.id));
    if (masters) draw(root, font.glyphs.n.layers[item.id], item.name + ' n');
    root.querySelector('output').textContent = masters ? item.name + ' · ' + item.location.wght : item.title;
  }
  for (const item of items) {
    const b = document.createElement('button');
    b.textContent = item.label ?? item.name;
    b.value = item.id;
    b.onclick = () => { choose(item); changed(); };
    group.append(b);
  }
  choose(masters ? items.find(m => m.id === 'm-bold') : items[0]);
}

export const basics = {
  buttons: {
    name: 'Button styles', host: 'Button row', terms: 'primary secondary neutral text link icon disabled reset reject apply undo',
    source: 'app.css', role: '--solid-face', mount: buttons,
    purpose: 'Raise the shoulder of n by 60 units. Compare a primary action with a neutral button, a text link and an icon.',
    parts: 'The primary face carries the strongest emphasis. Keyboard focus adds an inner gap. The Undo arrow keeps its square target.',
    keys: 'Tab between available actions. Enter or Space decides. After Apply, focus moves to Undo. After Reject it moves to Reset.',
    rule: 'This arrangement demonstrates the four styles together. It uses an isolated proposal. Reset creates a fresh one.',
    states: [
      ['ready', 'Pending', 'Choose Apply or Reject. Undo is disabled until the sample has an edit.'],
      ['applied', 'Applied', 'The shoulder is 60 units higher. Only Reset and Undo are available.'],
      ['rejected', 'Rejected', 'Reject leaves the outline alone. Reset to try again.'],
    ],
  },
  segments: {
    name: 'Segmented control', host: 'Canvas bar', terms: 'master light bold weight scene tool palette pen lasso proof',
    source: 'ui/controls.js', role: '--segment-row', mount: segments,
    purpose: 'Choose one item in a group. Compare a pair of masters with the longer tool and scene selectors.',
    parts: 'A recessed tray holds one solid segment. Keyboard focus can travel to a neighbour while the original choice stays solid.',
    keys: 'Tab into the group. Use Left, Right, Home or End to move focus. Press Space or Enter to select.',
    rule: 'The editor lends the group its keyboard behaviour. Here masters redraw the letter and the other groups describe the choice.',
    states: [
      ['masters', 'Masters', 'Move focus to Light, then choose it to redraw the sample.'],
      ['tools', 'Tools', 'Select a tool to read what it does in the editor.'],
      ['scenes', 'Scenes', 'Compare editing and proofing views by reading their descriptions.'],
    ],
  },
};
