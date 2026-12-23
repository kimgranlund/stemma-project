// Use the editor's cascade inside each inert proof. Project pointer and focus
// selectors onto attributes without changing their specificity or layer order.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { cellHtml, cellSvg } from '../src/ui/glyphCells.js';
import { raiseShoulder } from './review.js';

export const appearances = {
  light: 'Light', dark: 'Dark', 'light-more': 'Light · More contrast',
  'dark-more': 'Dark · More contrast', system: 'Forced colour rules',
};

const styles = new Map();
function editorCSS(name) {
  const href = new URL('../src/' + name + '.css', import.meta.url).href;
  const sheet = [...document.styleSheets].find(s => s.href === href);
  return Array.from(sheet.cssRules, rule => rule.cssText).join('\n')
    .replaceAll(':root', '.proof-root')
    .replace(/(url\(["']?)vendor\//g, '$1' + new URL('vendor/', href).href)
    .replace(/:(hover|focus-visible|focus-within|active)\b/g, '[data-$1]');
}

function sheetFor(mode) {
  if (styles.has(mode)) return styles.get(mode);
  const more = mode.endsWith('-more');
  const css = ['colors', 'tokens', 'app'].map(editorCSS).join('\n')
    .replaceAll('(prefers-contrast: more)', more ? '(min-width: 0px)' : '(max-width: -1px)')
    .replaceAll('(forced-colors: active)', mode === 'system' ? '(min-width: 0px)' : '(max-width: -1px)');
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css + `
    :host { display: grid; min-width: 0; }
    .proof-root {
      display: flex; justify-content: center; align-items: center;
      padding: var(--gutter); gap: var(--gap-grouped); background: var(--ground-face);
      min-block-size: var(--preview-min, var(--thumb-sm));
    }
    .proof-root * { transition: none; animation: none; }
    .glyph-cells-pane { display: flex; gap: var(--gutter); }
    .glyph-cell { width: var(--cell-min); }
    .menu-items { position: static; min-width: 0; }
    .menu-check { display: flex; align-items: center; }
    .proof-root .field-in, .proof-root input[type=text] { width: 7em; }
    .proof-root input[type=range] { width: 8em; }
    .proof-root .problem-notice { position: static; transform: none; max-width: none; }
    .proof-root details { margin: 0; }
    .proof-root .cmdk { margin: 0; width: 100%; min-width: 0; box-shadow: none; }
    .proof-root [data-column] { display: grid; gap: var(--inset); justify-items: start; }
  `);
  styles.set(mode, sheet);
  return sheet;
}

export function freeze(host, mode, html) {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [sheetFor(mode)];
  const theme = mode === 'system' ? '' : mode.split('-')[0] + (mode.endsWith('-more') ? ' contrast-more' : '');
  shadow.innerHTML = '<div class="proof-root ' + theme + '" inert>' + html + '</div>';
}

// Use the same post-edit n as the live Glyphs sheet. The drawings stay fixed
// while the selected, focused and marked cells change independently.
let cells;
export function tile(name, flags = '', mark = '') {
  if (!cells) {
    const session = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-bold' });
    raiseShoulder(session, { caller: 'agent', turn: session.beginTurn() });
    session.endTurn();
    cells = {};
    for (const letter of ['n', 'o', 'v']) {
      const glyph = session.font.glyphs[letter];
      const svg = cellSvg(session, glyph, 'm-bold', true);
      cells[letter] = cellHtml({ name: letter, glyph, svg, as: 'cell' });
    }
  }
  const agent = mark ? 'data-agent-mark="' + mark + '"' : '';
  return `<div class="glyph-cell" role="gridcell" data-glyph="${name}" ${flags} ${agent}>${cells[name]}</div>`;
}

export function grid(focus, selected) {
  const tiles = ['n', 'o', 'v'].map(name => tile(name,
    'aria-selected="' + (selected === name) + '"' + (focus === name ? ' data-focus-visible' : ''),
    name === 'n' ? 'ended' : ''));
  return '<div class="glyph-cells-pane">' + tiles.join('') + '</div>';
}

export function masters(focus, selected) {
  return '<div class="segmented noise-axis">' + ['Light', 'Bold'].map(name =>
    `<button aria-pressed="${selected === name}" ${name === focus ? 'data-focus-visible' : ''}>${name}</button>`
  ).join('') + '</div>';
}
