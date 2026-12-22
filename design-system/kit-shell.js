// Disposable hosts. Menu keys and palette matching come from the editor.
// No command reaches a project, an agent, the clipboard or a report endpoint.
import { nextIndex, modified } from '../src/ui/controls.js';
import { mountCmdk } from '../src/ui/cmdk.js';
import { RAIL_INFO, TAB_INFO } from '../src/ui/layout.js';
import { SCENES } from '../src/core/scenes.js';
import { layerToD } from '../src/core/svgpath.js';
import { createSampleFont } from '../src/data/sampleFont.js';

function drawing(font) {
  const layer = font.glyphs.n.layers['m-bold'];
  return `<svg class="ks-letter" viewBox="-35 -625 630 735" role="img" aria-label="Bold n">
    <path class="ks-metrics" d="M-35 -500H595 M-35 0H595"/>
    <path class="ks-ink" transform="scale(1 -1)" d="${layerToD(layer)}"/>
  </svg>`;
}

function commands(root, state, changed, prefix = '') {
  const font = createSampleFont();
  root.innerHTML = `
    <div class="kit-shell ks-commands">
      <div class="ks-bar">
        <ui-menu-button><details class="menu" ${state === 'open' ? 'open' : ''}>
          <summary>View</summary>
          <div class="menu-items" role="menu" aria-label="Sample view">
            <label class="menu-check"><input type="checkbox" role="menuitemcheckbox" checked data-guide>Metrics</label>
            <label class="menu-check"><input type="checkbox" role="menuitemcheckbox" checked data-fill>Fill</label>
            <button role="menuitem" disabled>Background image</button>
            <hr><button role="menuitem" data-reset-view>Reset view</button>
          </div>
        </details></ui-menu-button>
        <button class="cmdk-open" data-palette="cmdk-open" aria-haspopup="dialog"><kbd>⌘K</kbd>Go, do or ask</button>
      </div>
      ${drawing(font)}
      <div class="ks-line" role="status">Bold n · Sample view</div>
      <dialog class="cmdk" data-palette="cmdk" aria-label="Sample command palette">
        <input data-palette="cmdk-input" role="combobox" aria-expanded="true" aria-label="Find a sample command"
          aria-controls="${prefix}kit-shell-options" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="Try Proof or Balance handles">
        <ul id="${prefix}kit-shell-options" data-palette="cmdk-list" class="cmdk-list" role="listbox" aria-label="Choices"></ul>
        <pre data-palette="cmdk-out" class="out small cmdk-out" hidden></pre>
        <div class="ks-bar"><span>Preview only · Enter to choose</span><button data-dismiss>Close</button></div>
      </dialog>
    </div>`;
  const host = root.firstElementChild;
  const get = selector => host.querySelector(selector);
  const output = get('[role=status]');
  const metrics = get('[data-guide]'), fill = get('[data-fill]');
  function paint() {
    get('.ks-metrics').style.display = metrics.checked ? '' : 'none';
    get('.ks-ink').style.fill = fill.checked ? '' : 'none';
    output.textContent = 'Bold n · Metrics ' + (metrics.checked ? 'on' : 'off') + ' · Fill ' + (fill.checked ? 'on' : 'off');
    changed();
  }
  metrics.onchange = fill.onchange = paint;
  get('[data-reset-view]').onclick = () => { metrics.checked = fill.checked = true; paint(); };
  // Bind the editor dialog to this sample alone. A query without a local match
  // still offers Ask. The only effect of any choice is a local receipt.
  const query = { proof: 'Proof', unmatched: 'zzz' }[state];
  // Two examples may have searched at different times. A closed palette retains its options.
  // Give the second copy its own active descendant each time the editor rebuilds the list.
  const field = get('[role=combobox]');
  const options = get('[role=listbox]');
  function scopeOptions() {
    if (!prefix) return;
    for (const option of options.children) option.id = prefix + option.id;
    field.setAttribute('aria-activedescendant', options.querySelector('[aria-selected=true]')?.id ?? '');
  }
  const palette = mountCmdk({
    root: {
      getElementById: id => get('[data-palette="' + id + '"]'),
      addEventListener: host.addEventListener.bind(host),
    },
    font: () => font, scenes: SCENES,
    onOpen() {
      get('details').open = false;
      if (!query) { scopeOptions(); return; }
      field.value = query;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.select();
    },
    run(item) { output.textContent = 'Preview only · ' + item.label; changed(); },
  });
  if (prefix) {
    field.addEventListener('input', scopeOptions);
    field.addEventListener('keydown', e => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') scopeOptions();
    });
  }
  const open = get('.cmdk-open');
  if (query) output.textContent = 'Open the palette to search for “' + query + '”.';
  get('[data-dismiss]').onclick = palette.close;
  // A delayed close event can arrive after the next Tab. Only recover lost focus.
  get('dialog').onclose = () => {
    if (document.activeElement === document.body && !get('dialog').open) open.focus();
  };
  return () => { palette.close(); palette.dispose(); };
}

function navigation(root, state, changed) {
  const tabIds = ['chat', 'decisions', 'changes'];
  const panes = { glyphs: 'text-aa', selection: 'bezier-curve' };
  root.innerHTML = `
    <div class="kit-shell">
      <div class="ks-layout" data-mode="${state}">
        <div class="rail">${Object.entries(panes).map(([id, icon]) =>
          `<button data-rail="${id}" aria-label="${RAIL_INFO[id].label}" aria-controls="kit-rail-pane" title="${RAIL_INFO[id].title}">
            <span class="icon icon-${icon}" aria-hidden="true"></span>
          </button>`).join('')}</div>
        <div id="kit-rail-pane" class="ks-pane">
          <details open><summary></summary><div class="ks-line"></div></details>
        </div>
        ${drawing(createSampleFont())}
      </div>
      <div class="tabs" role="tablist" aria-label="Sample agent pane">${tabIds.map(id =>
        `<button role="tab" id="kit-shell-${id}" aria-controls="kit-shell-panel">${TAB_INFO[id].label}</button>`).join('')}
      </div>
      <div role="tabpanel" id="kit-shell-panel" class="ks-line" tabindex="0"></div>
    </div>`;
  const pane = root.querySelector('.ks-pane');
  const rail = [...root.querySelectorAll('[data-rail]')];
  function showPane(key) {
    for (const item of rail) item.setAttribute('aria-expanded', String(item.dataset.rail === key));
    pane.hidden = !key;
    if (key) {
      pane.querySelector('details').open = true;
      pane.querySelector('summary').textContent = RAIL_INFO[key].label;
      pane.querySelector('.ks-line').textContent = key === 'glyphs' ? 'n · U+006E' : 'Point n16 · Y 515';
    }
  }
  for (const item of rail) item.onclick = () => {
    showPane(item.getAttribute('aria-expanded') === 'true' ? null : item.dataset.rail);
    changed();
  };
  showPane(state === 'closed' ? null : 'glyphs');
  const tabs = [...root.querySelectorAll('[role=tab]')];
  const panel = root.querySelector('[role=tabpanel]');
  function activate(tab) {
    for (const t of tabs) {
      t.setAttribute('aria-selected', String(t === tab));
      t.tabIndex = t === tab ? 0 : -1;
    }
    panel.setAttribute('aria-labelledby', tab.id);
    panel.textContent = ['Inspect the shoulder of n.', 'No proposals to review.', 'No changes yet.'][tabs.indexOf(tab)];
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => { activate(tab); changed(); };
    tab.onkeydown = e => {
      if (modified(e) || tab.dataset.focusBy === 'pointer') return;
      const index = nextIndex(e.key, i, tabs.length);
      if (index === null) return;
      e.preventDefault();
      activate(tabs[index]);
      tabs[index].focus();
      changed();
    };
  });
  activate(tabs[0]);
}

function feedback(root, state, changed) {
  root.innerHTML = `
    <div class="kit-shell">
      <div class="ks-bar">
        <strong>Preview · Bold n</strong>
        <button class="icon-btn bell" aria-label="Problems" data-problems>
          <span class="icon icon-bell" aria-hidden="true"></span><span class="badge alert">1</span>
        </button>
      </div>
      <div class="ks-line" role="status"></div>
      <div class="problem-notice"><span data-text>Preview failed</span><button data-view>View</button></div>
      <div class="ks-log" hidden>
        <p class="ks-line muted">No problems.</p>
        <div class="problem error">
          <button class="problem-row" aria-expanded="false">
            <span class="when">12:04</span><span class="source">worker</span><span class="message">Preview failed</span>
          </button>
          <pre class="trace" hidden>The sample worker stopped before drawing n. Retry the preview.</pre>
        </div>
      </div>
      <div class="ks-bar"><span class="muted">Simulation</span><button data-step></button></div>
    </div>`;
  const get = selector => root.querySelector(selector);
  const bell = get('[data-problems]'), log = get('.ks-log'), row = get('.problem-row'), step = get('[data-step]');
  function show(next, expanded = false) {
    state = next;
    const failed = state === 'failed';
    const unread = failed && !expanded;
    get('[role=status]').textContent = { empty: 'Ready to preview.', waiting: 'Waiting for the worker…', failed: 'Preview unavailable.', recovered: 'Preview ready.' }[state];
    get('.badge').hidden = get('.problem-notice').hidden = !unread;
    bell.setAttribute('aria-label', unread ? 'Problems, 1 new' : 'Problems');
    bell.setAttribute('aria-expanded', String(expanded));
    log.hidden = !expanded;
    get('.problem').hidden = !failed;
    log.querySelector('p').hidden = failed;
    get('.trace').hidden = true;
    row.setAttribute('aria-expanded', 'false');
    step.textContent = { empty: 'Start preview', waiting: 'Simulate failure', failed: 'Retry preview', recovered: 'Start again' }[state];
  }
  function inspect() {
    show(state, true);
    (state === 'failed' ? row : bell).focus();
    changed();
  }
  get('[data-view]').onclick = inspect;
  bell.onclick = () => {
    if (log.hidden) inspect();
    else { log.hidden = true; bell.setAttribute('aria-expanded', 'false'); }
  };
  row.onclick = () => {
    const trace = get('.trace');
    trace.hidden = !trace.hidden;
    row.setAttribute('aria-expanded', String(!trace.hidden));
  };
  step.onclick = () => {
    show({ empty: 'waiting', waiting: 'failed', failed: 'recovered', recovered: 'empty' }[state]);
    changed();
  };
  show(state);
}

export const shell = {
  commands: {
    name: 'Commands', host: 'View and palette', terms: 'menu command search shortcuts keyboard cmd k unavailable row checkbox',
    role: '--overlay-face', source: 'ui/cmdk.js', mount: commands,
    purpose: 'Toggle metrics on the sample n, then compare the menu with a palette search.',
    parts: 'View groups two checks, an unavailable row and a reset command. The palette pairs a match with its destination.',
    keys: 'Down opens View. Space toggles a check. Escape closes. In the palette, use Up or Down and Enter.',
    rule: 'These sample menu rows affect only this drawing. The editor palette previews choices here. Nothing runs or sends.',
    states: [
      ['open', 'Menu', 'Turn off Fill, then choose Reset view.'],
      ['proof', 'Scene match', 'Open Go, do or ask. Compare Show Proof with Ask the agent.'],
      ['unmatched', 'No local match', 'With no local match, the palette still offers a question.'],
    ],
  },
  navigation: {
    name: 'Navigation', host: 'Rail and tabs', terms: 'panels selection pane docked floating collapse disclosure sidebar chat',
    role: '--ground-face', source: 'ui/layout.js', mount: navigation,
    purpose: 'Open Selection beside the glyph or over it. Compare the rail indicator with the underline on the active tab.',
    parts: 'A rail button opens a pane. The disclosure folds its content. The tab row switches the sample conversation.',
    keys: 'Use Enter on a rail button or disclosure. Tab into the tab row, then use Left, Right, Home or End.',
    rule: 'This miniature layout simulates placement. The editor uses available width to choose when panes float.',
    states: [
      ['docked', 'Docked', 'The pane takes space from the glyph.'],
      ['floating', 'Floating', 'Close the pane to see the unchanged canvas underneath.'],
      ['closed', 'Closed', 'Choose a rail icon to reopen the pane.'],
    ],
  },
  feedback: {
    name: 'Feedback', host: 'Problems', terms: 'badge status notification error recovery pending retry trace warning toast bell empty',
    role: '--toast-face', source: 'ui/problems.js', mount: feedback,
    purpose: 'Follow one simulated failure from the count on the bell to its details and a successful retry.',
    parts: 'The bell counts unseen problems. View reveals the row. Expand the row to read the trace.',
    keys: 'Press Enter on View, then Enter on the focused problem. Tab to Retry preview.',
    rule: 'Reading clears the badge. This guided retry clears the sample list. The editor keeps its own problem history.',
    states: [
      ['failed', 'Failure', 'Open View to read the issue before retrying.'],
      ['empty', 'Empty', 'Open the bell to check the empty list.'],
      ['waiting', 'Waiting', 'Advance the simulation manually. No worker runs.'],
      ['recovered', 'Recovered', 'Start again to walk through a failed preview.'],
    ],
  },
};
