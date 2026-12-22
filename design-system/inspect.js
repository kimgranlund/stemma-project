import { reviewParam } from './review.js';
import { specimen } from './specimens.js';

const byId = id => document.getElementById(id);
const root = byId('specimen');
const search = byId('find-control');
const notice = byId('inspect-notice');
const widths = [['360', '360 px'], ['280', '280 px'], ['480', '480 px']];
export const controls = {
  undo: {
    name: 'Undo', host: 'Chat card', terms: 'reverse proposal restore change history later edits undo later move replay edit',
    purpose: 'The card can reverse its own proposal only while it is the newest edit. Compare the same shoulder at 585 after two different sequences.',
    keys: 'Press Enter or Space on Undo. If another edit came later, undo that edit first.',
    source: 'ui/decisions.js', role: '--accent-text', part: '[data-act=undo]',
    states: [
      ['moved', 'Move first', 'Card Undo returns the point to 525, preserving your earlier move.'],
      ['later', 'Move last', 'A message replaces the button. Undo your later move to reach 575.'],
      ['recovered', 'Recovered', 'The later move is undone. Card Undo can now return the point to 515.'],
      ['partial', 'Partial', 'Only o changed. Undo restores its width from 690 to 600 and keeps the deletion in n.'],
      ['applied', 'Applied', 'The proposal raised the shoulder to 575. Undo takes it back to 515.'],
      ['rejected', 'Rejected', 'Rejection leaves the outline unchanged. There is no proposal step to undo.'],
    ],
  },
  toolbar: {
    name: 'Undo', host: 'Toolbar', terms: 'reverse change global history icon arrow command z',
    purpose: 'Toolbar Undo reverses the newest edit by anyone. The arrow also means Back in Components. The host and accessible name tell you which action it is.',
    keys: 'Tab to Undo, then press Enter or Space. This guide uses the editor icon style and an isolated history.',
    source: 'app.js', role: '--control-h', part: '.icon-btn',
    states: [['edited', 'After move', 'Undo reverses one move of the outer point.'], ['empty', 'Empty history', 'The icon looks the same when no edit remains.']],
  },
  apply: {
    name: 'Apply', host: 'Chat card', terms: 'accept proposal decision reject button raise shoulder in decisions',
    purpose: 'Compare the proposed glyphs before applying an edit. Apply here and Accept in Decisions commit the same proposal.',
    keys: 'Tab through Apply, Reject and In Decisions. Enter or Space activates the focused action.',
    source: 'ui/decisionCards.js', role: '--solid-face', part: '[data-act=accept]', states: widths,
    note: 'Chat uses the reading size. Compare how In Decisions wraps as the pane narrows.',
  },
  accept: {
    name: 'Accept', host: 'Decisions', terms: 'apply proposal decision reject button raise shoulder',
    purpose: 'Decisions lists pending edits without the glyph thumbnails. Accept here and Apply in Chat have the same effect.',
    keys: 'Tab between Accept and Reject. This guide returns to the chat card after a decision. The editor keeps Decisions open.',
    source: 'ui/proposalsPanel.js', role: '--solid-face', part: '[data-accept]', states: widths,
    note: 'The compact interface type changes the text size while the primary action keeps its height.',
  },
  ghost: {
    name: 'Proposal outline', host: 'Canvas', terms: 'ghost selection point preview dashed shoulder agent',
    purpose: 'The dashed line records the original proposal. Moving a point after the proposal arrived changes the solid drawing.',
    keys: 'Choose a state with Enter or Space. Open the live example to act on the proposal from Chat or Decisions.',
    source: 'canvas/render.js', role: '--agent', part: '.ghost',
    states: [['simple', 'Original', 'The proposed outer point is at 575. The blue point starts at 515.'],
      ['moved', 'Point moved', 'The point is now at 525. Applying the relative move reaches 585.']],
  },
  master: {
    name: 'Light / Bold', host: 'Sample master', terms: 'switch weight layer segment',
    purpose: 'The sample switch restarts the proposal on another master. The theme selector also offers Light, which changes only the interface colours.',
    keys: 'Tab to the selected segment. Left and Right move focus. Space or Enter chooses a master.',
    source: 'ui/controls.js', role: '--segment-row', part: '[aria-pressed=true]',
    states: [['bold', 'Bold', 'The outer point starts at 515 units.'], ['light', 'Light', 'The outer point starts at 505 units.']],
  },
  ring: {
    name: 'Changed glyph', host: 'Glyphs', terms: 'selection selected focus keyboard ring agent mark reply dashed simulate edit end reply',
    purpose: 'The selected edge, inner keyboard focus and outer agent ring are separate. Select o while the agent edits n to see all three.',
    keys: 'Tab into the grid. Use Left and Right to move focus, then Space or Enter to select. Advance the simulated reply below the cells.',
    source: 'ui/glyphCells.js', role: '--agent', part: '[data-glyph=n]',
    states: [['idle', 'Before reply', 'Selection follows you. A reply can mark another glyph.'],
      ['running', 'Editing', 'A solid outer ring marks the changed glyph.'],
      ['ended', 'Finished', 'The solid ring fades to dashes. Reduced motion skips the fade. The dashes persist until the next typed request or undo.']],
  },
};

let id, state, extra, dispose, frame;
function address(preserve = false) {
  const url = new URL(location.pathname, location.origin);
  const review = reviewParam();
  if (review) url.searchParams.set('example', review);
  url.searchParams.set('control', [id, state, extra].filter(Boolean).join('.'));
  if (preserve) {
    const params = new URL(location.href).searchParams;
    for (const name of ['kit', 'plate', 'owner', 'surface', 'geometry', 'states', 'keys', 'spacing', 'kerning', 'alternates', 'accents', 'shared', 'tension', 'continuity', 'drag']) {
      if (params.has(name)) url.searchParams.set(name, params.get(name));
    }
  }
  url.hash = 'controls';
  return url;
}

function choose(key, variant = controls[key].states[0][0], { keep = false, save = true, detail = '' } = {}) {
  const c = controls[key];
  if (id !== key) {
    byId('variants').replaceChildren(...c.states.map(([value, label]) => {
      const b = document.createElement('button');
      b.dataset.state = value;
      b.textContent = label;
      b.onclick = () => choose(key, value, { detail: key === 'ring' ? extra : '' });
      return b;
    }));
  }
  id = key;
  state = variant;
  extra = detail;
  for (const b of byId('matches').children) b.setAttribute('aria-pressed', String(b.dataset.control === id));
  for (const b of byId('variants').children) b.setAttribute('aria-pressed', String(b.dataset.state === state));
  byId('part-name').textContent = c.name;
  byId('ring-decision').hidden = id !== 'ring';
  byId('host').textContent = c.host;
  byId('purpose').textContent = c.purpose;
  byId('inspect-keys').textContent = c.keys;
  byId('outcome').textContent = extra === 'undone' ? 'The card reversed its own edit. Replay the sample to try again.' : c.note ?? c.states.find(row => row[0] === state)[2];
  byId('mode').textContent = ({ ring: 'Simulated reply', toolbar: 'Sample toolbar', master: 'Guide switch', ghost: 'Canvas preview' })[id] ?? 'Live sample';
  byId('owner').href = '../src/' + c.source;
  notice.textContent = '';
  if (!keep) {
    dispose?.();
    dispose = specimen(root, id, state, extra, (next, variant, preserve, detail) => {
      if (byId('matches').querySelector('[data-control=' + next + ']').hidden) clear();
      choose(next, variant, { keep: preserve, detail });
      if (!preserve) (root.querySelector(controls[next].part) ?? root.querySelector('button') ?? byId('variants').querySelector('[aria-pressed=true]')).focus();
    });
  }
  if (save && address(true).href !== location.href) history.pushState(null, '', address(true));
  updateLink();
  schedule();
}

function updateLink() {
  const example = byId('try-part');
  const editor = id === 'toolbar' || id === 'ring';
  const preset = id === 'ghost' || (id === 'undo' && ['partial', 'later', 'moved'].includes(state)) ? state : 'simple';
  const master = id === 'master' ? state : 'bold';
  const surface = id === 'accept' ? 'decisions' : 'chat';
  const step = id !== 'undo' ? 'open' : extra === 'undone' ? 'undone' : ['later', 'rejected'].includes(state) ? state : 'applied';
  example.textContent = editor ? 'Open editor' : 'Open in proposal review';
  example.href = editor ? '../' : '?example=' + [preset, master, byId('theme').value, surface, step].join('.') + '#proposal';
}

function clear() {
  search.value = '';
  filter();
}
function filter() {
  const matches = [];
  const words = search.value.toLowerCase().trim().split(/\s+/);
  for (const b of byId('matches').children) {
    const key = b.dataset.control;
    const wordsForPart = (b.textContent + ' ' + controls[key].terms).toLowerCase();
    b.hidden = !words.every(word => wordsForPart.includes(word));
    if (!b.hidden) matches.push(key);
  }
  byId('match-count').textContent = matches.length ? matches.length + ' of ' + Object.keys(controls).length + ' results' : 'No matches. Try Undo.';
  byId('inspection').hidden = !matches.length;
  if (id && matches.length && !matches.includes(id)) {
    choose(matches[0], undefined, { save: false });
    history.replaceState(null, '', address(true));
  }
}

function restore() {
  const param = new URL(location.href).searchParams.get('control');
  const [key, variant, detail, rest] = (param ?? 'undo.moved').split('.');
  const supported = detail === undefined || (key === 'ring' && detail === 'o')
    || (key === 'undo' && detail === 'undone' && !['later', 'rejected'].includes(variant));
  const valid = supported && rest === undefined && Object.hasOwn(controls, key) && controls[key].states.some(row => row[0] === variant);
  clear();
  choose(valid ? key : 'undo', valid ? variant : 'moved', { save: false, detail: valid ? detail : '' });
  if (!valid) notice.textContent = 'Unknown control or state. Showing Undo in Chat.';
}

function schedule() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(measure);
}

function measure() {
  const c = controls[id];
  const target = root.querySelector(c.part) ?? root.querySelector('.decision.link .muted') ?? root.querySelector('.decision-line');
  const rect = target?.getBoundingClientRect();
  if (!rect?.width) return;
  const origin = root.parentElement.getBoundingClientRect();
  const style = getComputedStyle(target);
  const message = target.matches('.decision-line, .decision.link .muted');
  const box = byId('measure-box');
  Object.assign(box.style, { left: rect.left - origin.left + 'px', top: rect.top - origin.top + 'px', width: rect.width + 'px', height: rect.height + 'px' });
  box.hidden = !byId('bounds').checked;
  box.classList.toggle('outside-ring', id === 'ring');
  byId('size-label').textContent = message ? 'Message bounds' : 'Part bounds';
  byId('size').textContent = +rect.width.toFixed(2) + ' × ' + +rect.height.toFixed(2) + ' px';
  byId('type-label').textContent = id === 'ghost' ? 'Stroke / dash' : 'Text / line';
  byId('part-type').textContent = id === 'ghost' ? style.strokeWidth + ' / ' + style.strokeDasharray : style.fontSize + ' / ' + style.lineHeight;
  const solid = target.matches('button.primary');
  byId('compare-fills').hidden = !solid;
  const token = byId('part-token');
  token.textContent = token.dataset.foundation = solid && target.matches(':active') ? '--solid-pressed-face'
    : solid && target.matches(':hover') ? '--solid-hover-face'
    : message ? '--muted' : id === 'ring' && state === 'idle' ? (extra === 'o' ? '--raised-face' : '--accent') : c.role;

  const detail = byId('detail-copy');
  const area = detail.parentElement;
  const scale = Math.min(4, (area.clientWidth - 24) / rect.width, (area.clientHeight - 62) / rect.height);
  byId('factor').textContent = 'Detail · ' + +scale.toFixed(1) + '×';
  const clone = (id === 'ghost' ? target.ownerSVGElement : target).cloneNode(true);
  for (const item of [clone, ...clone.querySelectorAll('*')]) {
    for (const attr of [...item.attributes]) if (attr.name === 'id' || attr.name.startsWith('data-')) item.removeAttribute(attr.name);
  }
  if (id === 'ghost') {
    const svg = target.ownerSVGElement.getBoundingClientRect();
    clone.setAttribute('viewBox', [rect.left - svg.left - 3, rect.top - svg.top - 3, rect.width + 6, rect.height + 6].join(' '));
  } else {
    if (target.dataset.agentMark) clone.dataset.agentMark = target.dataset.agentMark;
    Object.assign(clone.style, { font: style.font, color: style.color, backgroundColor: style.backgroundColor,
      borderColor: style.borderColor, outline: style.outline, outlineOffset: style.outlineOffset, boxShadow: style.boxShadow });
  }
  Object.assign(clone.style, { width: rect.width + 'px', height: rect.height + 'px', display: style.display === 'inline' ? 'block' : style.display });
  detail.classList.toggle('segmented', id === 'master');
  detail.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
  detail.replaceChildren(clone);
}

export function mountInspector() {
  for (const [key, c] of Object.entries(controls)) {
    const b = document.createElement('button');
    b.dataset.control = key;
    b.append(c.name + ' ', Object.assign(document.createElement('span'), { textContent: c.host }));
    b.onclick = () => choose(key);
    byId('matches').append(b);
  }
  search.oninput = filter;
  byId('clear-search').onclick = () => { clear(); search.focus(); };
  byId('bounds').onchange = schedule;
  byId('control-link').onclick = async () => {
    try {
      await navigator.clipboard.writeText(address().href);
      notice.textContent = 'Control link copied.';
    } catch {
      window.prompt('Copy the control link', address().href);
    }
  };
  // Keep the chosen theme, proposal and draft coordinates on in-page specimen links.
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href^="?control="]');
    if (!link || link.closest('#evidence') || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const [key, variant, detail] = new URL(link.href).searchParams.get('control').split('.');
    event.preventDefault();
    clear();
    choose(key, variant, { detail });
    byId('matches').querySelector('[aria-pressed=true]').focus({ preventScroll: true });
    byId('controls').scrollIntoView();
  });
  window.addEventListener('popstate', restore);
  byId('theme').addEventListener('change', updateLink);
  const observer = new ResizeObserver(schedule);
  for (const node of [root, root.parentElement, byId('detail-copy').parentElement]) observer.observe(node);
  const changes = new MutationObserver(schedule);
  changes.observe(root, { attributes: true, childList: true, subtree: true });
  changes.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  for (const type of ['focusin', 'focusout', 'pointerover', 'pointerout', 'pointerdown', 'keydown', 'keyup']) root.addEventListener(type, schedule);
  // A press can end outside the specimen. Clear the held material there too.
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, schedule);
  for (const query of ['(prefers-color-scheme: dark)', '(prefers-contrast: more)', '(forced-colors: active)']) {
    matchMedia(query).addEventListener('change', schedule);
  }
  restore();
}
