// Draw the bounds of the editor fields already mounted in the coordinate lab.
import { NARROW_MAX, PANES, paneFit, readLayout, shownWidth } from '../src/ui/layout.js';

const defaults = readLayout(null);
const slim = NARROW_MAX + 1 - (defaults.left - PANES.left.slim) - (defaults.right - PANES.right.slim);
const windows = [320, slim - 1, slim, NARROW_MAX, NARROW_MAX + 1];
const samples = [['number', 'Current Y'], ['decimal', '−1,234.56'], ['script', 'Épaule · 肩 · كتف']];
const link = token => `<a href="#inventory" data-foundation="${token}"><code>${token}</code></a>`;
const px = n => Math.round(n * 100) / 100;
const size = box => px(box.width) + ' × ' + px(box.height);

// Keep the same scale on both drawings. The dashed box is the available content
// area before any native stepper. The test text never enters a number input.
function draw(host, diagram, sample, fallback) {
  const field = host.querySelector('[data-axis=y]');
  const hit = field.closest('.field-in') ?? field;
  const label = hit.querySelector('.field-label') ?? field.parentElement.previousElementSibling;
  const face = hit.getBoundingClientRect(), input = field.getBoundingClientRect(), name = label.getBoundingClientRect();
  const css = getComputedStyle(field), style = getComputedStyle(hit);
  const ring = parseFloat(style.getPropertyValue('--focus-w'));
  const offset = parseFloat(style.getPropertyValue('--focus-o'));
  const left = parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth);
  const right = parseFloat(css.paddingRight) + parseFloat(css.borderRightWidth);
  const x = 110 - face.width / 2, y = 38 - face.height / 2;
  const start = x + input.left - face.left + left, width = input.width - left - right;
  const edge = ring / 2 + offset, radius = parseFloat(style.borderRadius);
  const pane = field.closest('.pane-body, .pane-foot');
  const bounds = pane.getBoundingClientRect();
  const x0 = bounds.left + pane.clientLeft, y0 = bounds.top + pane.clientTop;
  const clearance = Math.min(face.left - x0, face.top - y0,
    x0 + pane.clientWidth - face.right, y0 + pane.clientHeight - face.bottom);
  diagram.innerHTML = `
    <svg viewBox="0 0 220 74" aria-hidden="true">
      <rect x="${x - edge}" y="${y - edge}" width="${face.width + edge * 2}" height="${face.height + edge * 2}"
        rx="${radius + edge}" fill="none" stroke="var(--focus)" stroke-width="${ring}"/>
      <rect x="${x}" y="${y}" width="${face.width}" height="${face.height}" rx="${radius}" fill="var(--field-face)"/>
      <text x="${x + name.left - face.left}" y="42" fill="var(--muted)">${label.textContent}</text>
      <path d="M${start} 66V14h${width}v52" stroke="var(--muted)" stroke-dasharray="2 2" stroke-width=".6" fill="none"/>
      <text x="110" y="10" text-anchor="middle" class="geo-dim">${px(width)} px</text>
      <text x="${start}" y="42" class="geo-text"></text>
      <text x="110" y="72" text-anchor="middle" class="geo-dim">Target  ${size(face)} px</text>
    </svg>
    <div><span>Label ${size(name)}</span><span>Input ${size(input)}</span>
    <span>Focus ${size({ width: face.width + 2 * (ring + offset), height: face.height + 2 * (ring + offset) })}</span></div>
    <p></p>
    <strong ${clearance >= ring + offset ? 'hidden' : ''}>The focus ring crosses the pane edge. Try a wider pane.</strong>`;
  const text = diagram.querySelector('.geo-text');
  text.style.fontFamily = fallback ? 'monospace' : css.fontFamily;
  text.style.fontSize = css.fontSize;
  text.textContent = sample === 'number' ? field.value : samples.find(([id]) => id === sample)[1];
  const length = text.getComputedTextLength();
  const excess = length - width;
  diagram.querySelector('p').textContent = length ? px(length) + ' px of type · ' +
    (excess > 0 ? px(excess) + ' px over' : px(-excess) + ' px spare') : 'Blank or incomplete draft';
}

function layout(root, width) {
  const fit = paneFit(width, defaults);
  const left = shownWidth('left', defaults.left, fit);
  const right = shownWidth('right', defaults.right, fit);
  const rail = parseFloat(getComputedStyle(root).getPropertyValue('--rail-w'));
  const floating = fit === 'float';
  const canvas = width - rail - (floating ? 0 : left + right);
  // Floating panes start closed. Show the left one opened to explain the overlap.
  const bar = root.querySelector('.geo-window');
  bar.dataset.fit = fit;
  bar.style.gridTemplateColumns = [rail, floating ? 0 : left, canvas, floating ? 0 : right].join('fr ') + 'fr';
  bar.style.setProperty('--geo-left', left / width * 100 + '%');
  bar.style.setProperty('--geo-start', rail / width * 100 + '%');
  root.querySelector('.geo-fit').textContent = fit[0].toUpperCase() + fit.slice(1) + ' · ' + canvas + ' px canvas';
  root.querySelector('.geo-note').textContent = floating
    ? 'Panes open over the canvas. Here the left pane covers ' + left + ' px. The right pane is closed.'
    : 'The ' + rail + ' px rail and the ' + left + ' and ' + right + ' px panes sit beside the canvas.';
}

export function mountGeometry(root) {
  const lab = document.getElementById('coordinate-demo');
  const get = s => root.querySelector(s);
  const widths = [...lab.querySelectorAll('[data-width]')];
  const hosts = [...lab.querySelectorAll('[data-coordinate]')];
  root.innerHTML = `
    <div class="geo-top"><h3>Where does focus land?</h3>
      <div class="cases" role="group" aria-label="Measure pane width">
        ${widths.map(b => `<button data-measure="${b.dataset.width}">${b.textContent}</button>`).join('')}
      </div>
    </div>
    <p>Inspect the fields above at the same scale. The ring shows the focus boundary. Dashed lines mark the space for text before any number steppers.</p>
    <div class="geo-top">
      <label>Type specimen <select>${samples.map(([id, name]) => `<option value="${id}">${name}</option>`).join('')}</select></label>
      <label><input type="checkbox"> Monospace fallback</label>
      <button data-copy-geometry>Copy proof link</button>
    </div>
    <div class="geo-pair">
      ${['Selection', 'Pinned Info'].map((name, i) => `<div>
        <h4>${name}</h4>
        <div class="geo-diagram"></div>
        <div><a href="../src/app.css"><code>${i ? '.info-grid input' : '.field-in'}</code></a> · ${link(i ? '--control-h-inline' : '--control-h')}</div>
      </div>`).join('')}
    </div>
    <p class="geo-help">Measurements in CSS pixels. The drawings simulate focus using ${link('--focus-w')} and ${link('--focus-o')}. Text trials use the same space as the draft. They leave the stored point unchanged.</p>
    <div class="geo-top">
      <h3>When do the panes float?</h3>
      <div class="cases" role="group" aria-label="Model a window width">
        ${windows.map(w => `<button data-window="${w}">${w} px</button>`).join('')}
      </div>
    </div>
    <div class="geo-pair">
      <div>
        <div class="geo-window" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
        <strong class="geo-fit"></strong>
        <p class="geo-note"></p>
        <a href="../src/ui/layout.js">paneFit · default widths</a>
      </div>
      <div>
        <h4>One arrow, two actions</h4>
        <div class="geo-icon"><span class="icon icon-arrow-u-up-left" aria-hidden="true"></span>Toolbar · Undo the last edit</div>
        <div class="geo-icon"><span class="icon icon-arrow-u-up-left" aria-hidden="true"></span>Components · Back to the previous glyph</div>
        <p>Read the action name with its host. ${link('arrow-u-up-left')} lists both uses.</p>
      </div>
    </div>
    <p role="status"></p>`;
  const choice = get('select'), fallback = get('input');
  const diagrams = root.querySelectorAll('.geo-diagram');
  const presets = [...root.querySelectorAll('[data-measure]')];
  const sizes = [...root.querySelectorAll('[data-window]')];
  const status = get('[role=status]');
  let windowWidth = slim, inProof = false;
  const active = () => widths.find(b => b.getAttribute('aria-pressed') === 'true').dataset.width;
  function refresh() {
    presets.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.measure === active())));
    hosts.forEach((host, i) => draw(host, diagrams[i], choice.value, fallback.checked));
    sizes.forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.window === windowWidth)));
    layout(root, windowWidth);
  }
  function address(url = new URL(location.pathname, location.origin)) {
    url.searchParams.set('geometry', [active(), windowWidth, choice.value, +fallback.checked].join('.'));
    url.hash = 'geometry';
    return url;
  }
  function restore() {
    const value = new URL(location.href).searchParams.get('geometry');
    // Ordinary fragment navigation must leave a resized coordinate lab alone.
    if (value === null && !inProof) return;
    inProof = value !== null;
    const [pane, width, text, font, ...extra] = (value ?? [defaults.left, slim, 'number', 0].join('.')).split('.');
    const preset = widths.find(b => b.dataset.width === pane);
    if (!preset || !windows.some(w => String(w) === width) || !samples.some(([id]) => id === text)
      || !['0', '1'].includes(font) || extra.length) {
      status.textContent = 'Unknown geometry proof. Choose a width to compare.';
      return;
    }
    status.textContent = '';
    windowWidth = Number(width);
    choice.value = text;
    fallback.checked = font === '1';
    preset.click();
    refresh();
  }
  function update() {
    status.textContent = '';
    refresh();
    const url = address(new URL(location.href));
    if (inProof) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    inProof = true;
  }
  presets.forEach((b, i) => { b.onclick = () => { widths[i].click(); update(); }; });
  sizes.forEach(b => { b.onclick = () => { windowWidth = +b.dataset.window; update(); }; });
  choice.onchange = fallback.onchange = update;
  get('[data-copy-geometry]').onclick = async () => {
    const url = address().href;
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = 'Proof link copied. Draft edits stay in this tab.';
    } catch { window.prompt('Copy the proof link', url); }
  };
  // Info can replace the field when it commits. Observe the published result, not a transient input.
  const observer = new MutationObserver(refresh);
  for (const host of hosts) observer.observe(host, { childList: true, subtree: true });
  lab.addEventListener('scroll', event => {
    if (event.target.matches('.pane-body, .pane-foot')) refresh();
  }, true);
  lab.addEventListener('click', event => {
    if (!inProof || !event.target.closest('[data-width]')) return;
    const url = address(new URL(location.href));
    url.hash = location.hash;
    if (url.href !== location.href) history.replaceState(null, '', url);
  });
  window.addEventListener('popstate', restore);
  restore();
  refresh();
  return refresh;
}
