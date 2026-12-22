// One trace per token. An icon can lead to different actions on different surfaces.
import { COLORS } from '../src/ui/uiColors.js';
import { LENGTHS } from '../src/ui/uiGeometry.js';
import { TOKENS } from '../src/ui/uiMaterial.js';
import { PANELS } from '../src/ui/panels/index.js';
import { uiManifest } from '../src/ui/uiManifest.js';

const css = 'src/app.css';
const geometry = 'src/ui/uiGeometry.js';
const material = 'src/ui/uiMaterial.js';
const shell = 'index.html';
const guide = 'design-system/guide.css';

async function read(path) {
  const response = await fetch(new URL('../' + path, import.meta.url));
  if (!response.ok) throw new Error('Could not read ' + path);
  return response.text();
}

function references(app, editorial) {
  const uses = new Map();
  function record(id, path, label, line) {
    if (!uses.has(id)) uses.set(id, []);
    const refs = uses.get(id);
    if (!refs.some(r => r.path === path && r.line === line && r.label === label)) refs.push({ path, label, line });
  }
  function scan(sheet, path) {
    let selector = '';
    sheet.split('\n').forEach((text, i) => {
      if (text.includes('{')) selector = text.split('{')[0].trim();
      for (const [, id] of text.matchAll(/var\((--[\w-]+)/g)) record(id, path, selector, i + 1);
    });
  }
  scan(app, css);
  for (const [alias, face, edge] of TOKENS) {
    for (const [, id] of (face + edge).matchAll(/var\((--[\w-]+)/g)) record(id, material, alias);
  }
  record('--n', geometry, 'lengthsAt()');
  scan(editorial, guide);
  return uses;
}

// Associate actions with their actual markup. A mask definition alone is not a use.
function iconUses(sources) {
  const uses = new Map();
  function add(id, path, label, line) {
    if (!uses.has(id)) uses.set(id, []);
    uses.get(id).push({ path, label, line });
  }
  for (const panel of PANELS) {
    add(panel.icon, 'src/ui/layout.js', panel.label + ' rail button');
    for (const sub of panel.subpanes ?? []) add(sub.icon, 'src/ui/panels/group.js', sub.label + ' pane');
  }
  for (const [path, source] of sources) {
    source.split('\n').forEach((text, i) => {
      const id = text.match(/\bicon icon-([\w-]+)/)?.[1];
      if (!id) return;
      const label = text.match(/aria-label="([^"]+)"|data-rail="([^"]+)"/);
      const action = (text.includes('id="undo"') && 'Undo in toolbar')
        || (text.includes('id="redo"') && 'Redo in toolbar')
        || (text.includes('data-rail="find"') && 'Find in rail')
        || (text.includes('id="glyph-filter"') && 'Filter in Glyphs')
        || label?.[1] || label?.[2] || ({
          'arrow-u-up-left': 'Back to glyph in Components', quotes: 'Samples in Proof',
          bell: 'Problems', warning: 'Problem notice',
        })[id];
      if (action) add(id, path, action[0].toUpperCase() + action.slice(1), i + 1);
    });
  }
  return uses;
}

async function entries() {
  const paths = [shell, 'src/ui/panels/components.js', 'src/ui/sceneViews.js'];
  const [app, editorial, ...sources] = await Promise.all([
    read(css), read(guide), ...paths.map(async path => [path, await read(path)]),
  ]);
  const uses = references(app, editorial);
  const actions = iconUses(sources);
  const caret = app.split('\n').findIndex(line => line.includes('mask: url(vendor/phosphor/caret-down.svg)'));
  if (caret >= 0) actions.set('caret-down', [{ path: css, label: 'Menu disclosure', line: caret + 1 }]);
  function family(group, rows, owner) {
    return rows.map(row => ({ group, id: row[0], owner, about: row.at(-1), refs: uses.get(row[0]) ?? [] }));
  }
  const masks = app.matchAll(/^\.icon-([\w-]+)\s*\{\s*--icon: url\(vendor\/phosphor\/([\w-]+\.svg)\)/gm);
  return [
    ...family('Colour', COLORS, 'src/ui/uiColors.js'),
    ...family('Geometry', LENGTHS, geometry),
    ...family('Material', TOKENS, material),
    ...Array.from(masks, ([, id, file]) => ({
      group: 'Icon', id, owner: 'src/vendor/phosphor/' + file, about: 'Phosphor · Regular', refs: actions.get(id) ?? [],
    })),
  ];
}

function link(href, text) {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  return a;
}

function render({ group, id, owner, about, refs }) {
  const row = document.createElement('li');
  row.dataset.foundation = id;
  row.dataset.group = group;
  row.innerHTML = '<div><i aria-hidden="true"></i><div><code></code><small></small></div></div><div><span></span><code></code></div><div></div>';
  const [name, description, use] = row.children;
  const source = link('../' + owner, id);
  source.title = owner;
  name.querySelector('code').append(source);
  name.querySelector('small').textContent = group;
  const sample = name.firstChild;
  if (group === 'Icon') sample.className = 'icon icon-' + id;
  else {
    const value = description.querySelector('code');
    value.dataset.token = id;
    value.textContent = getComputedStyle(document.documentElement).getPropertyValue(id).trim();
    if (group === 'Geometry') sample.style.width = 'min(100%,var(' + id + '))';
    else if (id.includes('shadow')) sample.style.boxShadow = 'var(' + id + ')';
    else sample.style.background = 'var(' + id + ')';
  }
  description.firstChild.textContent = about;
  if (!refs.length) use.textContent = 'No direct use found';
  if (!refs.length || refs[0].path === guide) row.dataset.gap = '';
  let target = use;
  for (const [i, { path, line, label }] of refs.entries()) {
    if (i === 1 && group !== 'Icon') {
      target = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = (refs.length - 1) + ' more ' + (refs.length === 2 ? 'reference' : 'references');
      target.append(summary);
      use.append(target);
    }
    const file = path === guide && refs[0].path === guide ? 'Guide only' : path.split('/').at(-1);
    const a = link('../' + path, file + (line ? ' · ' + line : ''));
    const detail = document.createElement('small');
    detail.textContent = label;
    target.append(a, detail);
  }
  return row;
}

function coverage(root) {
  const { scenes, panes } = uiManifest(PANELS);
  const samples = {
    'scene/letter': ['#proposal', 'Outline'],
    'pane/selection': ['#coordinates', 'Coordinates'],
    'pane/glyphs': ['?control=ring.ended#controls', 'Changed glyph'],
  };
  for (const [scope, items] of [['scene', scenes], ['pane', panes]]) {
    const list = document.createElement('ul');
    list.className = 'surface-map';
    list.setAttribute('aria-label', scope === 'scene' ? 'Scenes' : 'Panes');
    for (const item of items) {
      const key = scope + '/' + item.id;
      const li = document.createElement('li');
      li.dataset.surface = key;
      const code = document.createElement('code');
      code.textContent = key;
      li.append(code, samples[key] ? link(...samples[key]) : 'No sample');
      list.append(li);
    }
    root.append(list);
  }
}

export async function mountInventory(root) {
  const rows = (await entries()).map(render);
  root.innerHTML = `
    <div class="inventory-tools">
      <input type="search" aria-label="Search inventory" placeholder="Search names, values or uses">
      <select aria-label="Inventory type">
        <option>All</option><option>Colour</option><option>Geometry</option><option>Material</option><option>Icon</option><option>Review gaps</option>
      </select>
      <span role="status"></span>
    </div>
    <div class="inventory-head" aria-hidden="true"><span>Name and source</span><span>Use and current value</span><span>Reference</span></div>
    <ul id="inventory-list" tabindex="0" aria-label="Foundation results"></ul>
    <p class="note">Names link to their source. Expand a reference for other uses in app.css, material aliases and guide.css. Icon uses come from selected markup and panel definitions. Check gaps in the editor before removing anything.</p>
    <h3>Scenes and panes</h3>
    <p>Each link opens a sample of one detail from that surface. The <a href="../src/ui/uiManifest.js">UI manifest</a> lists scenes and panes separately, even when their names match.</p>`;
  const search = root.querySelector('input');
  const family = root.querySelector('select');
  const list = root.querySelector('ul');
  const empty = document.createElement('li');
  empty.textContent = 'No matches. Try a different term or type.';
  list.append(...rows, empty);
  function filter() {
    const query = search.value.trim().toLowerCase();
    const words = query.split(/\s+/);
    const exact = rows.some(row => row.dataset.foundation === query);
    let count = 0;
    for (const row of rows) {
      const matches = family.value === 'All' || family.value === row.dataset.group
        || (family.value === 'Review gaps' && row.hasAttribute('data-gap'));
      const text = Array.from(row.querySelectorAll('small,span,code,a'), n => n.textContent).join(' ').toLowerCase();
      row.hidden = !matches || (exact ? row.dataset.foundation !== query : !words.every(word => text.includes(word)));
      if (!row.hidden) count++;
    }
    empty.hidden = count > 0;
    root.querySelector('[role=status]').textContent = count + ' of ' + rows.length;
  }
  function change() {
    filter();
    list.scrollTop = 0;
  }
  search.oninput = family.onchange = change;
  search.onkeydown = event => {
    if (event.key !== 'Escape' || !search.value || event.isComposing) return;
    event.preventDefault();
    search.value = '';
    change();
  };
  change();
  coverage(root);
  function show(id) {
    family.value = 'All';
    search.value = id;
    change();
    search.focus({ preventScroll: true });
    search.select();
  }
  show.refresh = filter;
  return show;
}
