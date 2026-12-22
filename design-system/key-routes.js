// The live side reads the mounted specimen, independently of the frozen steps.
import { basics } from './kit-controls.js';
import { drawing } from './kit-drawing.js';
import { shell } from './kit-shell.js';

export const routes = {
  glyphs: {
    sheet: drawing.glyphs, preset: 'tiles', labels: ['Selection', 'Agent edit'],
    keys: ['Tab', 'Right', 'Space', 'Left', 'Space'],
    hint: 'Right moves focus to o. Space selects it. Return to n and select it again. The dashed ring stays with the glyph the simulated reply changed.',
    read: get => [
      get('[data-glyph][aria-selected=true]')?.dataset.glyph,
      get('[data-glyph][data-agent-mark]')?.dataset.glyph,
    ],
  },
  segments: {
    sheet: basics.segments, preset: 'masters', labels: ['Master', 'Weight'],
    keys: ['Tab', 'Left', 'Space'],
    hint: 'Tab enters on Bold. Left moves focus to Light. The selected master and the letter change together when you press Space.',
    read: get => [get('[aria-pressed=true]').textContent, get('output').value.split(' · ')[1]],
  },
  buttons: {
    sheet: basics.buttons, preset: 'ready', labels: ['Decision', 'Undo'],
    keys: ['Tab', 'Enter', 'Space'],
    hint: 'Apply raises the shoulder and hands focus to Undo. Space restores the point and moves focus to Reset. Try Reject to see where focus goes without an edit.',
    read: get => [get('output').value.split(' · ')[0], get('[aria-label=Undo]').disabled ? 'Unavailable' : 'Available'],
  },
  commands: {
    sheet: shell.commands, preset: 'proof', labels: ['View menu', 'Palette'],
    keys: ['Tab', 'Down', 'Escape', 'Tab', 'Enter', 'Escape'],
    hint: 'Down opens View. Escape returns to View. Tab to the palette button and press Enter. A second Escape returns there. Commands only preview a choice.',
    read: get => [get('details').open ? 'Open' : 'Closed', get('dialog').open ? 'Open' : 'Closed'],
  },
  feedback: {
    sheet: shell.feedback, preset: 'failed', labels: ['Unread', 'Trace'],
    keys: ['Tab', 'Tab', 'Enter', 'Enter', 'Tab', 'Enter'],
    hint: 'Tab past the bell to View. Enter reads the simulated failure and focuses its row. Enter again reveals the trace. Tab to Retry preview and press Enter to recover.',
    read: get => [get('.badge').hidden ? '0' : get('.badge').textContent, get('.trace').hidden ? 'Hidden' : 'Visible'],
  },
};

function focusName(live) {
  const item = document.activeElement;
  if (!live.contains(item)) return 'Outside';
  if (item.matches('[data-glyph]')) return item.dataset.glyph;
  if (item.matches('.problem-row')) return item.querySelector('.message').textContent;
  if (item.matches('.cmdk-open')) return 'Go, do or ask';
  return item.getAttribute('aria-label') ?? item.labels?.[0]?.textContent.trim() ?? item.textContent.trim();
}

export function mountRoutes(root, key) {
  const route = routes[key];
  root.innerHTML = `
    <div class="kit-live kit-example" data-example="${key}"></div>
    <div class="route-notes">
      <dl aria-live="polite" aria-atomic="true">${['Focus', ...route.labels].map(label =>
        `<div><dt>${label}</dt><dd></dd></div>`).join('')}</dl>
      <p class="route-keys">From Reset live example ${route.keys.map(k => `<kbd>${k}</kbd>`).join(' ')}</p>
      <p>${route.hint}</p>
      <p class="route-help">If Tab skips a button on Mac, try Option + Tab.</p>
    </div>`;
  const live = root.querySelector('.kit-live');
  const values = root.querySelectorAll('.route-notes dd');
  const get = selector => live.querySelector(selector);
  function read() {
    const current = [focusName(live), ...route.read(get)];
    current.forEach((value, i) => {
      const text = value ?? '—';
      if (values[i].textContent !== text) values[i].textContent = text;
    });
  }

  const release = route.sheet.mount(live, route.preset, read, 'route-');
  // The grid may draw after measuring its host. Dismissal and disclosure also
  // change state without performing an action in the specimen.
  // Keep the first Tab after Reset in the grid even before its first ResizeObserver callback.
  const grid = live.querySelector('[role=grid]');
  if (grid && !grid.querySelector('[data-glyph]')) grid.tabIndex = 0;
  const observer = new MutationObserver(() => {
    if (grid?.tabIndex === 0) {
      const cell = grid.querySelector('[data-glyph][tabindex="0"]');
      if (cell) {
        if (document.activeElement === grid) cell.focus();
        grid.removeAttribute('tabindex');
      }
    }
    read();
  });
  observer.observe(live, {
    subtree: true, childList: true,
    attributeFilter: ['open', 'hidden', 'aria-pressed', 'aria-selected', 'data-agent-mark'],
  });
  live.addEventListener('focusin', read);
  live.addEventListener('focusout', read);
  read();
  return () => {
    observer.disconnect();
    live.removeEventListener('focusin', read);
    live.removeEventListener('focusout', read);
    release?.();
    root.replaceChildren();
  };
}
