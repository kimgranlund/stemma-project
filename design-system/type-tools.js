import { guides, references } from './tool-catalog.js';
import { mountStudies } from './tool-studies.js';

const entries = [...guides, ...references];
const studies = {
  Handles: ['bezier-handles', 'node-type', 'point-readings', 'tangent-triangle', 'operation/moveHandle'],
  Overlap: ['boolean-tools', 'remove-overlap', 'export-overlap', 'operation/removeOverlap'],
  Counters: ['white-map', 'counter-area', 'counter-faces', 'measure/faces', 'ink-slice'],
  Hints: ['autohint', 'stem-hints', 'blue-zones', 'overshoot-bands'],
  Spacing: ['sidebearings', 'advance-readings', 'operation/setSidebearings'],
  Proof: ['squint-proof', 'mirror-proof', 'polarity', 'text-proof'],
};
const normalize = s => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[-_/]/g, ' ');
const index = entries.map(e => ({
  entry: e, title: normalize(e.name),
  text: normalize([e.name, e.terms, e.group, e.id, e.where, e.action, e.look].join(' ')),
}));
const el = selector => document.querySelector(selector);
function node(tag, text, key = '') {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = key;
  return n;
}
function link(key, id) {
  const url = new URL(location.href);
  url.searchParams.set(key, id);
  url.hash = key === 'tool' ? 'tool-index' : 'type-tools';
  return url;
}

export function mountTypeTools() {
  const search = el('#tool-search'), group = el('#tool-group'), status = el('#tool-status');
  const list = el('#tool-list'), info = el('#tool-info');
  const show = mountStudies(el('.studies'), name => {
    history.replaceState(null, '', link('study', name));
  });
  group.add(new Option('All areas', ''));
  for (const g of new Set(guides.map(e => e.group))) group.add(new Option(g));
  const related = document.createElement('optgroup');
  related.label = 'Related to a study';
  for (const name of Object.keys(studies)) related.append(new Option(name + ' study', 'study/' + name));
  group.append(related);
  el('#study-related').onclick = () => {
    search.value = status.value = '';
    group.value = 'study/' + el('.study-picker [aria-pressed=true]').textContent;
    render();
    list.querySelector('[tabindex="0"]').focus({ preventScroll: true });
    el('#tool-index').scrollIntoView();
  };
  status.add(new Option('All entries', ''));
  for (const [label, subset] of [['Guides', guides], ['Reference', references]]) {
    status.add(new Option(label + ' (' + subset.length + ')', label));
    for (const s of new Set(subset.map(e => e.status))) {
      status.add(new Option(s + ' (' + subset.filter(e => e.status === s).length + ')', s));
    }
  }

  const shortcuts = el('.tool-shortcuts');
  for (const topic of ['Curves', 'Paths', 'Optical balance', 'Hinting', 'Spacing', 'Proposed', 'Reference']) {
    const b = node('button', topic);
    b.onclick = () => {
      const reset = b.getAttribute('aria-pressed') === 'true';
      group.value = status.value = search.value = '';
      if (!reset) (['Reference', 'Proposed'].includes(topic) ? status : group).value = topic;
      render();
    };
    shortcuts.append(b);
  }

  function describe(e) {
    const proposed = e.status === 'Proposed';
    const heading = node('h3', e.name);
    const path = node('p', (proposed ? 'Possible location · ' : '') + e.where, 'tool-path');
    info.replaceChildren(node('div', e.status + ' / ' + e.group, 'kicker'), heading, path, node('p', e.action));
    if (e.look) info.append(node('p', e.look));
    if (e.example) info.append(node('p', 'Example data · IDs depend on the target', 'tool-path'), node('pre', JSON.stringify(e.example, null, 2)));
    const strip = node('div', '', 'strip');
    if (e.source) {
      const source = node('a', 'Source');
      source.href = '../' + e.source;
      strip.append(source);
    }
    const study = Object.keys(studies).find(key => studies[key].includes(e.id));
    if (study) {
      const jump = node('a', study + ' study');
      jump.href = link('study', study);
      jump.onclick = event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        show(study);
        history.replaceState(null, '', jump.href);
        el('.study-picker [aria-pressed=true]').focus({ preventScroll: true });
        el('#type-tools').scrollIntoView();
      };
      strip.append(jump);
    }
    const copy = node('button', 'Copy entry link');
    copy.onclick = async () => {
      const url = link('tool', e.id).href;
      try {
        await navigator.clipboard.writeText(url);
        copy.textContent = 'Copied';
      } catch {
        history.replaceState(null, '', url);
        copy.textContent = 'Copy from address bar';
      }
    };
    strip.append(copy);
    info.append(strip);
  }

  // A held arrow can cross hundreds of entries. Retire an old deep link once,
  // then let Copy entry link address the selection without rewriting history per key.
  function clearEntryLink() {
    const url = new URL(location.href);
    if (!url.searchParams.has('tool')) return;
    url.searchParams.delete('tool');
    history.replaceState(null, '', url);
  }
  function render(wanted) {
    for (const b of shortcuts.children) {
      const active = b.textContent === group.value || b.textContent === status.value;
      b.setAttribute('aria-pressed', String(active));
    }
    const query = normalize(search.value.trim());
    const words = query.split(/\s+/);
    const kind = status.value;
    const subset = kind === 'Guides' ? guides : kind === 'Reference' ? references : null;
    const relatedIds = group.value.startsWith('study/') && studies[group.value.slice(6)];
    const results = index.filter(({ entry: e, text }) => {
      if (subset ? !subset.includes(e) : kind && kind !== e.status) return false;
      if (relatedIds ? !relatedIds.includes(e.id) : group.value && group.value !== e.group) return false;
      return words.every(word => text.includes(word));
    });
    if (query) {
      const rank = r => r.title === query || normalize(r.entry.id) === query ? 0 : r.title.includes(query) ? 1 : 2;
      results.sort((a, b) => rank(a) - rank(b));
    }
    el('#tool-count').textContent = results.length + ' of ' + entries.length;
    list.replaceChildren();
    list.scrollTop = 0;
    if (!results.length) {
      clearEntryLink();
      info.textContent = 'No matches. Clear the filters or try another term.';
      return;
    }
    let selected;
    function select(i, focus) {
      if (selected) {
        selected.tabIndex = -1;
        selected.setAttribute('aria-pressed', 'false');
      }
      selected = list.children[i];
      selected.tabIndex = 0;
      selected.setAttribute('aria-pressed', 'true');
      if (focus) selected.focus({ preventScroll: true });
      const delta = selected.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (delta < 0 || delta + selected.offsetHeight > list.clientHeight) list.scrollTop += delta;
      const entry = results[i].entry;
      describe(entry);
      if (focus || !wanted) clearEntryLink();
    }
    results.forEach(({ entry }, i) => {
      const button = node('button', entry.name);
      button.append(node('small', entry.status));
      button.tabIndex = -1;
      button.dataset.entry = entry.id;
      button.setAttribute('aria-pressed', 'false');
      button.onclick = () => select(i, true);
      button.onkeydown = event => {
        const next = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: results.length - 1 };
        if (!Object.hasOwn(next, event.key)) return;
        event.preventDefault();
        select(Math.max(0, Math.min(results.length - 1, next[event.key])), true);
      };
      list.append(button);
    });
    const pos = results.findIndex(r => r.entry.id === wanted);
    select(Math.max(0, pos), false);
    if (wanted && pos < 0) el('#tool-count').textContent = 'Unknown entry. Showing all tools.';
  }
  for (const input of [group, status, search]) input.oninput = () => render();
  el('#clear-tools').onclick = () => {
    group.value = status.value = search.value = '';
    render();
    search.focus();
  };
  render(new URL(location.href).searchParams.get('tool') ?? guides[0].id);
}
