// The small drawings are navigation cues. Only the live specimens carry editor measurements.
const families = [
  ['Actions', ['buttons', 'toolbar'], '<rect x="6" y="6" width="32" height="20" rx="5" class="solid"/><path d="M16 16h12" class="knockout"/><rect x="42" y="6" width="20" height="20" rx="5"/><path d="M48 16h8m-4-4v8"/>'],
  ['Coordinates', ['selection', 'info'], '<rect x="5" y="5" width="58" height="22" rx="5"/><text x="12" y="20">Y</text><text x="29" y="20" class="strong">525</text><path class="tint" d="M54 10v12"/>'],
  ['Segments', ['segments'], '<rect x="3" y="5" width="62" height="22" rx="5"/><rect x="25" y="8" width="18" height="16" rx="3" class="solid"/><path d="M10 16h8m32 0h8"/><path d="M31 16h6" class="knockout"/>'],
  ['Text entry', ['entry'], '<rect x="3" y="5" width="62" height="22" rx="5"/><circle cx="15" cy="15" r="4"/><path d="M18 18l4 4M29 16h18"/><path class="tint" d="M51 10v12"/>'],
  ['Choices', ['choices'], '<rect x="7" y="8" width="16" height="16" rx="3" class="solid"/><path d="M11 16l3 3 5-6" class="knockout"/><circle cx="36" cy="16" r="7"/><circle cx="56" cy="16" r="7"/><circle cx="56" cy="16" r="4" class="solid"/>'],
  ['Adjustments', ['adjust'], '<path d="M5 16h58M5 12v8m58-8v8"/><path class="tint" stroke-width="3" d="M5 16h34"/><circle cx="39" cy="16" r="6" class="solid"/>'],
  ['Commands', ['commands'], '<rect x="11" y="3" width="46" height="26" rx="4"/><path d="M18 10h14m-14 6h22m-22 6h17"/><text x="42" y="20" class="strong">⌘</text>'],
  ['Navigation', ['navigation'], '<path d="M4 23h60M9 14h12m7 0h12m7 0h12"/><path class="tint" d="M24 23h20" stroke-width="3"/>'],
  ['Glyph cells', ['glyphs'], '<rect x="7" y="4" width="25" height="24" rx="4" class="tint"/><rect x="36" y="4" width="25" height="24" rx="4"/><text class="letter" x="14" y="21">n</text><text class="letter" x="43" y="21">o</text>'],
  ['Drawing marks', ['drawing'], '<path d="M6 26C12 26 13 11 33 11S56 26 62 26"/><path d="M13 11h40" class="tint"/><circle cx="33" cy="11" r="4" class="solid"/><circle cx="13" cy="11" r="2" class="solid"/><circle cx="53" cy="11" r="2" class="solid"/>'],
  ['Feedback', ['feedback'], '<path d="M6 12h26M6 20h18"/><circle cx="49" cy="16" r="10" class="solid"/><text x="46" y="20" class="count">2</text>'],
  ['Agent decisions', ['apply', 'accept', 'undo'], '<path d="M5 25v-8q15-13 30 0v8"/><path stroke="var(--agent)" stroke-dasharray="2 3" d="M5 15q15-21 30 0"/><circle cx="53" cy="16" r="10" class="solid"/><path d="M48 16l4 4 6-8" class="knockout"/>'],
];

export function mountFamilies(root, sheets, open) {
  const grid = root.querySelector('.kit-index');
  const hosts = root.querySelector('.kit-hosts');
  const count = root.querySelector('.kit-find span');
  const groups = families.map(([name, keys, art]) => {
    const button = document.createElement('button');
    button.dataset.family = keys[0];
    button.innerHTML = `<svg viewBox="0 0 68 32" aria-hidden="true">${art}</svg><b>${name}</b>`;
    grid.append(button);
    const parts = keys.map(key => {
      const sheet = sheets[key];
      const tab = document.createElement('button');
      tab.dataset.sheet = key;
      tab.textContent = sheet.name + ' · ' + sheet.host;
      tab.onclick = () => open(key);
      hosts.append(tab);
      const search = [name, sheet.name, sheet.host, sheet.terms, ...sheet.states.map(([, label]) => label)].join(' ').toLowerCase();
      return { key, tab, search };
    });
    button.onclick = () => open(parts.find(p => p.match).key);
    return { button, parts };
  });

  function select(key) {
    for (const group of groups) {
      const selected = group.parts.some(p => p.key === key);
      group.button.setAttribute('aria-pressed', String(selected));
      for (const p of group.parts) {
        p.tab.hidden = !selected || group.parts.length === 1 || !p.match;
        p.tab.setAttribute('aria-pressed', String(p.key === key));
      }
    }
  }
  function filter(value) {
    const words = value.trim().toLowerCase().split(/\s+/);
    const matches = [];
    for (const group of groups) {
      for (const p of group.parts) {
        p.match = words.every(word => word === 'y' ? sheets[p.key].kind === 'field' : p.search.includes(word));
        if (p.match) matches.push(p.key);
      }
      group.button.hidden = !group.parts.some(p => p.match);
    }
    count.textContent = matches.length ? groups.filter(g => !g.button.hidden).length + ' of ' + groups.length + ' families' : 'No match. Try Y or Apply.';
    return matches;
  }
  return { select, filter };
}
