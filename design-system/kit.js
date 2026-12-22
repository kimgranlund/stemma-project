// A component sheet pairs a named starting state with an independent, disposable editor sample.
import { basics } from './kit-controls.js';
import { mountFamilies } from './kit-index.js';
import { inputs } from './kit-inputs.js';
import { drawing } from './kit-drawing.js';
import { shell } from './kit-shell.js';
import { flush } from '../src/ui/viewState.js';
import { mountPane } from './coordinates.js';
import { controls } from './inspect.js';
import { reviewParam } from './review.js';
import { specimen } from './specimens.js';

const field = {
  kind: 'field', name: 'Y coordinate', terms: 'position height point number field value vertical node n16',
  role: '--field-face',
  purpose: 'Set the outer point of the Bold n in font units. Compare the draft with the stored value. Light stays at 505.',
  keys: 'Tab from X to Y. Type 525, press Enter, then clear Y and Tab away. Try a lone minus sign. Escape has no dedicated cancel handler here.',
  states: [
    ['start', 'Original', 'Bold starts at 515. Undo becomes available after the first move.'],
    ['draft', 'Draft 525', 'Frozen before Enter. The field says 525 while the point still sits at 515. Choose Enter to see the commit.'],
    ['commit', 'Enter', 'Entering 525 moves n16 up ten units. Undo returns it to 515.'],
    ['blank', 'Clear + Tab', 'Clear the field after entering 525. Selection keeps 525. Info moves the point to zero.'],
    ['zero', 'Type 0', 'After entering 525, type a zero and Tab away. Both hosts move the point to the baseline.'],
    ['undo', 'Undo clear', 'Undo once after clearing. Selection reverses the first move to 515. Info reverses the second move to 525.'],
  ],
};
const sheets = {
  ...basics, ...inputs, ...drawing, ...shell,
  selection: {
    ...field, host: 'Selection', source: 'ui/inspector.js',
    parts: 'The Y prefix and number form one label. Clicking the label enters the field. The ring encloses both.',
    rule: 'Blank or incomplete input restores the last value. Only a finite change moves the point.',
  },
  info: {
    ...field, host: 'Pinned Info', source: 'ui/infoPanel.js',
    parts: 'The axis name sits outside the hit area. The ring follows the number input. This guide adds its accessible name.',
    rule: 'The field converts an empty string to zero, including incomplete input. The pane replaces the field after the move.',
  },
  apply: {
    ...controls.apply, parts: 'The whole primary button is the target. An inset gap separates the face from the focus ring.',
    rule: 'The chat card holds preview, explanation and actions. Accept or reject to see which history step remains.',
  },
  accept: {
    ...controls.accept, parts: 'The primary button keeps its focus gap and height beside Reject. The row uses the smaller interface text.',
    rule: 'In the editor, Decisions stays open. The specimen returns to the chat card so you can inspect the result.',
  },
  undo: {
    ...controls.undo, parts: 'The text button belongs to the decided card. A message takes its place when another edit blocks reversal.',
    rule: 'Reverse a later move first. A rejected proposal has no applied step to undo.',
  },
  toolbar: {
    ...controls.toolbar, parts: 'The icon sits in a square button named Undo. The button owns the keyboard ring and hit area.',
    rule: 'An empty history leaves the icon in place. This guide recreates the toolbar button with its own sample history.',
  },
};

// Replay only the named examples. Typed values never become part of a link.
function coordinate(root, id, state, changed) {
  root.innerHTML = '<div data-coordinate="' + id + '"></div>';
  const pane = root.firstElementChild;
  const dispose = mountPane(pane, 'kit');
  function type(value, commit = true) {
    const input = pane.querySelector('[data-axis=y]');
    input.value = value;
    input.dispatchEvent(new Event(commit ? 'change' : 'input', { bubbles: true }));
    // Finish the host's redraw before sending the next change to the replacement field.
    if (commit) flush();
  }
  if (state !== 'start') type('525', state !== 'draft');
  if (state === 'blank' || state === 'undo') type('');
  if (state === 'zero') type('0');
  if (state === 'undo') pane.querySelector('[data-undo]').click();
  if (state === 'draft') pane.querySelector('.coordinate-window').inert = true;
  // Editing a field, changing the node type or invoking Undo leaves the named preset.
  pane.addEventListener('input', changed);
  pane.addEventListener('change', changed, true);
  pane.addEventListener('click', event => {
    if (event.target.closest('button')) changed();
  });
  return dispose;
}

export function mountKit(root) {
  root.innerHTML = `
    <div class="kit-find">
      <label>Find a component <input type="search" placeholder="Try slider, handle or Undo"></label>
      <span role="status"></span><button class="link-btn">Show all</button>
    </div>
    <div class="kit-index" role="group" aria-label="Component families"></div>
    <div class="kit-body">
      <div class="kit-hosts cases" role="group" aria-label="Examples"></div>
      <div class="kit-tools">
        <div role="group" aria-label="Starting state" class="cases"></div>
        <button data-copy-kit>Copy preset link</button>
      </div>
      <p class="kit-status" role="status"></p>
      <div class="kit-sheet">
        <div class="kit-live"></div>
        <div class="kit-guide">
          <div class="kicker"></div><h3></h3><p data-purpose></p>
          <dl>
            <dt>Parts</dt><dd data-parts></dd>
            <dt>Keyboard</dt><dd data-keys></dd>
            <dt>Behaviour</dt><dd data-rule></dd>
            <dt>Binding</dt><dd><a href="#inventory" data-foundation></a> · <a data-file></a></dd>
          </dl>
          <table>
            <caption>Reference · Bold Y after each step</caption>
            <thead><tr><th scope="col">Host</th><th scope="col">Enter 525</th><th scope="col">Clear + Tab</th><th scope="col">Undo</th></tr></thead>
            <tbody>
              <tr data-place="selection"><th scope="row">Selection</th><td>525</td><td>525</td><td>515</td></tr>
              <tr data-place="info"><th scope="row">Pinned Info</th><td>525</td><td>0</td><td>525</td></tr>
            </tbody>
          </table>
          <a data-compare></a>
        </div>
      </div>
    </div>`;
  const get = selector => root.querySelector(selector);
  const input = get('input'), live = get('.kit-live'), status = get('.kit-status');
  const states = get('.kit-tools .cases');
  const index = mountFamilies(root, sheets, key => {
    const next = sheets[key];
    choose(key, next.states === sheets[id].states ? state : next.states[0][0]);
  });
  let id, state, detail, dispose;
  const link = (isolated = false) => {
    const url = new URL(location.href);
    if (isolated) {
      url.search = '';
      const example = reviewParam();
      if (example) url.searchParams.set('example', example);
    }
    url.searchParams.set('kit', [id, state, detail].filter(Boolean).join('.'));
    url.hash = 'kit';
    return url;
  };
  function choose(key, next, { save = true, keep = false, extra = '' } = {}) {
    const sheet = sheets[key];
    if (id !== key) {
      states.replaceChildren(...sheet.states.map(([value, label]) => {
        const button = document.createElement('button');
        button.textContent = label;
        button.dataset.preset = value;
        button.onclick = () => choose(key, value);
        return button;
      }));
    }
    id = key;
    state = next;
    detail = extra;
    index.select(id);
    for (const b of states.children) b.setAttribute('aria-pressed', String(b.dataset.preset === state));
    const isField = sheet.kind === 'field';
    get('.kit-guide table').hidden = !isField;
    for (const row of root.querySelectorAll('[data-place]')) row.classList.toggle('kit-current', row.dataset.place === key);
    const mode = state === 'draft' ? 'Frozen draft' : id === 'toolbar' ? 'Sample toolbar' : 'Live sample';
    get('.kit-guide .kicker').textContent = mode + ' · ' + sheet.host;
    get('.kit-guide h3').textContent = sheet.name;
    for (const part of ['purpose', 'parts', 'keys', 'rule']) get('[data-' + part + ']').textContent = sheet[part];
    const token = get('[data-foundation]');
    token.textContent = token.dataset.foundation = sheet.role;
    get('[data-file]').href = '../src/' + sheet.source;
    get('[data-file]').textContent = sheet.source.split('/').at(-1);
    const compare = get('[data-compare]');
    compare.textContent = isField ? 'Edit both hosts side by side' : 'Measure in the inspector';
    compare.hidden = !!sheet.mount;
    if (sheet.mount) compare.removeAttribute('href');
    else compare.href = isField ? '#coordinates' : '?control=' + [id, state, detail].filter(Boolean).join('.') + '#controls';
    const outcome = detail ? 'The card reversed its edit. Replay it to try again.' : sheet.note ?? sheet.states.find(s => s[0] === state)[2];
    status.textContent = outcome;
    if (!keep) {
      dispose?.();
      live.classList.toggle('kit-field', isField);
      live.replaceChildren();
      live.classList.toggle('kit-example', !!sheet.mount);
      live.dataset.example = id;
      const changed = () => {
        status.textContent = 'Local edits. The link opens the selected starting state. Choose it again to reset.';
      };
      if (sheet.mount) {
        dispose = sheet.mount(live, state, changed);
      } else if (isField) {
        dispose = coordinate(live, id, state, changed);
      } else {
        dispose = specimen(live, id, state, detail, (key, value, preserve, extra) => {
          if (get('[data-sheet=' + key + ']').hidden) clear();
          choose(key, value, { keep: preserve, extra });
          if (!preserve) (live.querySelector(sheets[key].part) ?? live.querySelector('button') ?? states.querySelector('[aria-pressed=true]')).focus();
        });
      }
    }
    if (save && location.href !== link().href) history.pushState(null, '', link());
  }

  function filter() {
    const matches = index.filter(input.value);
    get('.kit-body').hidden = !matches.length;
    const key = matches.includes(id) ? id : matches[0];
    const exact = key && sheets[key].states.find(([, label]) => label.toLowerCase() === input.value.trim().toLowerCase());
    if (id && key && (id !== key || (exact && exact[0] !== state))) {
      choose(key, exact?.[0] ?? sheets[key].states[0][0], { save: false });
      history.replaceState(null, '', link());
    } else index.select(id);
  }
  function clear() {
    input.value = '';
    filter();
  }
  function restore() {
    const param = new URL(location.href).searchParams.get('kit');
    const [key, value, extra, rest] = (param ?? 'buttons.ready').split('.');
    const valid = Object.hasOwn(sheets, key) && sheets[key].states.some(row => row[0] === value)
      && (extra === undefined || (key === 'undo' && extra === 'undone' && !['later', 'rejected'].includes(value)))
      && rest === undefined;
    clear();
    if (valid) choose(key, value, { save: false, extra });
    else {
      choose('selection', 'start', { save: false });
      status.textContent = 'Unknown preset. Showing the original Selection field.';
    }
  }
  input.oninput = filter;
  get('.kit-find button').onclick = () => { clear(); input.focus(); };
  get('[data-copy-kit]').onclick = async () => {
    const url = link(true).href;
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = 'Preset link copied. ' + status.textContent.replace(/^Preset link copied. /, '');
    } catch {
      window.prompt('Copy the preset link', url);
    }
  };
  window.addEventListener('popstate', restore);
  restore();
}
