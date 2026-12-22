// The key strip explains an expected step. The live example has its own focus and history.
import { mountRoutes, routes } from './key-routes.js';
import { appearances, freeze, grid, masters } from './state-proofs.js';
import { mountMatrix } from './state-matrix.js';

const examples = {
  glyphs: {
    name: 'Glyph cells',
    steps: [
      ['Outside', 'n', 'n', 'The dashed edge records the completed edit.'],
      ['n', 'n', 'n', 'Focus joins selection on n. Look inside the dashed ring.'],
      ['o', 'n', 'n', 'Focus moves to o. The selection stays on n.'],
      ['o', 'o', 'n', 'Space selects o. The agent mark stays on n.'],
      ['n', 'o', 'n', 'Focus returns to n. Look at the edge of o before continuing.'],
      ['n', 'n', 'n', 'All three cues meet on n. Compare the previous step.'],
    ],
    proof: grid,
  },
  segments: {
    name: 'Masters',
    steps: [
      ['Outside', 'Bold', '700', 'Bold owns the solid face.'],
      ['Bold', 'Bold', '700', 'The inset gap separates the ring from the selected face.'],
      ['Light', 'Bold', '700', 'Left moves focus. The preview still uses Bold.'],
      ['Light', 'Light', '300', 'Space changes the master and redraws the letter.'],
    ],
    proof: masters,
  },
  buttons: {
    name: 'Apply and Undo',
    steps: [
      ['Outside', 'Pending', 'Unavailable', 'Undo has no edit to reverse.'],
      ['Apply', 'Pending', 'Unavailable', 'Tab reaches the primary action.'],
      ['Undo', 'Applied', 'Available', 'The shoulder rises to 575. Focus moves to the arrow.'],
      ['Reset', 'Undone', 'Unavailable', 'The shoulder returns to 515. Reset starts a new proposal.'],
    ],
    proof(focus, decision) {
      const flag = name => focus === name ? 'data-focus-visible' : '';
      const locked = decision === 'Pending' ? '' : 'disabled';
      return `<button class="primary" ${flag('Apply')} ${locked}>Apply</button>
        <button ${locked}>Reject</button><button class="link-btn" ${flag('Reset')}>Reset</button>
        <button class="icon-btn" ${flag('Undo')} ${decision === 'Applied' ? '' : 'disabled'}>
          <span class="icon icon-arrow-u-up-left"></span></button>`;
    },
  },
  commands: {
    name: 'Menu and palette',
    steps: [
      ['Outside', 'Closed', 'Closed', 'Start with both command surfaces closed.'],
      ['View', 'Closed', 'Closed', 'The focus ring sits on the menu trigger.'],
      ['Metrics', 'Open', 'Closed', 'Down opens View and enters the first checkable item.'],
      ['View', 'Closed', 'Closed', 'Escape returns to the trigger.'],
      ['Go, do or ask', 'Closed', 'Closed', 'Tab moves to the command palette trigger.'],
      ['Find a sample command', 'Closed', 'Open', 'The search field has focus. Show Proof is the active result.'],
      ['Go, do or ask', 'Closed', 'Closed', 'Escape returns to the palette trigger without running anything.'],
    ],
    proof(focus, menu, palette) {
      if (menu === 'Open') return '<div class="menu-items"><label class="menu-check" data-focus-within><input type="checkbox" checked data-focus-visible>Metrics</label><label class="menu-check"><input type="checkbox" checked>Fill</label></div>';
      if (palette === 'Open') return `<div class="cmdk"><input role="combobox" value="Proof" data-focus-visible>
        <ul class="cmdk-list"><li role="option" aria-selected="true"><span class="cmdk-kind cmdk-scene">scene</span>
          <span class="cmdk-label">Show Proof</span></li></ul></div>`;
      return `<details class="menu"><summary ${focus === 'View' ? 'data-focus-visible' : ''}>View</summary></details>
        <button class="cmdk-open" ${focus === 'Go, do or ask' ? 'data-focus-visible' : ''}><kbd>⌘K</kbd>Go, do or ask</button>`;
    },
  },
  feedback: {
    name: 'Recovery',
    steps: [
      ['Outside', '1', 'Hidden', 'A failed preview leaves a count on the bell.'],
      ['Problems, 1 new', '1', 'Hidden', 'The bell announces one new problem.'],
      ['View', '1', 'Hidden', 'View leads to the problem row.'],
      ['Preview failed', '0', 'Hidden', 'Reading the problem clears the count.'],
      ['Preview failed', '0', 'Visible', 'The trace explains why the preview failed.'],
      ['Retry preview', '0', 'Visible', 'Tab reaches the recovery action.'],
      ['Start again', '0', 'Hidden', 'The preview recovers. The same button now offers another run.'],
    ],
    proof(focus, count, trace) {
      if (count === '1') return `<button class="icon-btn bell" ${focus.startsWith('Problems') ? 'data-focus-visible' : ''}>
        <span class="icon icon-bell"></span><span class="badge alert">1</span></button>
        <div class="problem-notice"><span>Preview failed</span><button ${focus === 'View' ? 'data-focus-visible' : ''}>View</button></div>`;
      if (focus === 'Preview failed') return `<div data-column><button class="problem-row" data-focus-visible>Preview failed</button>
        ${trace === 'Visible' ? '<span>Retry the preview.</span>' : ''}</div>`;
      return '<button data-focus-visible>' + focus + '</button>';
    },
  },
};

export function mountStates(root) {
  root.innerHTML = `
    <div class="state-bar"><div class="cases" role="group" aria-label="Keyboard example"></div>
      <button data-copy-state>Copy step link</button></div>
    <div class="state-bar"><h3>Try the keys</h3><button data-reset-route>Reset live example</button></div>
    <div id="state-live"></div>
    <div class="state-bar"><h3>Compare a step</h3><label><input type="checkbox" data-mask> Hide answers</label></div>
    <div class="state-steps" role="group" aria-label="Frozen steps"></div>
    <div class="state-proofs"></div>
    <div class="state-result" aria-live="polite"></div>
    <p class="state-note"></p>
    <p role="status" class="state-message"></p>
    <div id="state-matrix"></div>`;
  const get = q => root.querySelector(q);
  const strip = get('.state-steps'), proofs = get('.state-proofs'), message = get('.state-message');
  const forced = matchMedia('(forced-colors: active)');
  const matrix = mountMatrix(get('#state-matrix'));
  let current, step, release;

  function reset() {
    release?.();
    release = mountRoutes(get('#state-live'), current);
  }
  function compare() {
    const example = examples[current];
    const values = example.steps[step - 1];
    const html = example.proof(...values);
    const modes = forced.matches ? ['system'] : Object.keys(appearances);
    proofs.replaceChildren(...modes.map(mode => {
      const figure = document.createElement('figure');
      figure.dataset.appearance = mode;
      figure.innerHTML = '<div aria-hidden="true"></div><figcaption></figcaption>';
      figure.lastElementChild.textContent = forced.matches ? 'System forced colours' : appearances[mode];
      freeze(figure.firstElementChild, mode, html);
      return figure;
    }));
    get('.state-note').textContent = 'Frozen details at interface size. Stepping leaves the live example alone. ' +
      (forced.matches ? 'Your system colours take precedence.' : 'The final preview applies the editor’s forced colour rules. System settings can change the result.');
    const result = get('.state-result');
    const labels = ['Focus', ...routes[current].labels];
    result.innerHTML = get('[data-mask]').checked
      ? '<span>Where is focus? What else changed?</span>'
      : '<span>' + values[3] + '</span>' + labels.map((label, i) => '<span>' + label + ' <b>' + values[i] + '</b></span>').join('');
  }
  function address(copy = false) {
    const url = new URL(location.href);
    if (copy) url.search = '';
    url.searchParams.set('states', current + '.' + step);
    url.hash = 'states';
    return url;
  }
  function show(key, number, save = true) {
    if (key !== current) {
      current = key;
      reset();
      for (const b of root.querySelectorAll('[data-route]')) b.setAttribute('aria-pressed', String(b.dataset.route === key));
      strip.replaceChildren(...['Start', ...routes[key].keys].map((name, i) => {
        const button = document.createElement('button');
        button.dataset.frame = i + 1;
        button.innerHTML = '<span>' + String(i + 1).padStart(2, '0') + '</span> ' + name;
        button.onclick = () => show(key, i + 1);
        return button;
      }));
      matrix.show(key);
    }
    step = number;
    for (const b of strip.children) b.setAttribute('aria-pressed', String(Number(b.dataset.frame) === step));
    message.textContent = '';
    compare();
    if (save && address().href !== location.href) history.pushState(null, '', address());
  }
  function restore() {
    const value = new URL(location.href).searchParams.get('states') ?? 'glyphs.3';
    const [key, n, extra] = value.split('.');
    if (Object.hasOwn(examples, key) && /^[1-9]$/.test(n) && examples[key].steps[n - 1] && extra === undefined) {
      show(key, Number(n), false);
    } else {
      show('glyphs', 3, false);
      message.textContent = 'Unknown step. Showing focus moving to o.';
    }
  }
  for (const [key, example] of Object.entries(examples)) {
    const button = document.createElement('button');
    button.textContent = example.name;
    button.dataset.route = key;
    button.onclick = () => show(key, 3);
    get('.cases').append(button);
  }
  get('[data-reset-route]').onclick = reset;
  get('[data-mask]').onchange = compare;
  get('[data-copy-state]').onclick = async () => {
    const url = address(true).href;
    try {
      await navigator.clipboard.writeText(url);
      message.textContent = 'Step link copied. It opens a fresh live example.';
    } catch {
      window.prompt('Copy step link', url);
    }
  };
  window.addEventListener('popstate', restore);
  forced.addEventListener('change', () => { compare(); matrix.refresh(); });
  restore();
}
