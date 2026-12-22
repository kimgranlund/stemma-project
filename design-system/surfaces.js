// A frozen cut through the editor. Only the guide controls are interactive.
import { createStage, renderFrame } from '../src/canvas/render.js';
import { createView } from '../src/canvas/view.js';
import { VIEW_PARTS } from '../src/core/scenes.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { MATERIAL, PARTS, TOKENS, tokensFor } from '../src/ui/uiMaterial.js';
import { reviewParam } from './review.js';

const layers = [
  ['canvas', 'Canvas', ':root', 'The canvas is transparent. The page underneath supplies the paper.'],
  ['panel', 'Pinned pane', '.left-pane', 'The pinned inspector meets the drawing at one vertical edge.'],
  ['field', 'Y field', '.field-in', 'The recess returns to the paper colour. Its stronger edge marks a place to type.'],
  ['apply', 'Held Apply', 'button.primary', 'The held face and border share the active accent. The label stays in the solid ink.'],
  ['floating', 'Floating pane', '.layout.narrow > .left-pane', 'At narrow widths the inspector floats above the drawing. Compare the cast along its right edge.'],
  ['menu', 'View menu', '.menu-items', 'The menu casts a shorter shadow than the floating inspector. The drawing stays at full contrast.'],
  ['palette', 'Command palette', '.cmdk', 'The palette dims the drawing through a scrim. Look at the exposed paper beside the dialog.'],
];

function token(id) {
  return `<a href="#inventory" data-foundation="${id}">${id}</a>`;
}

function trace(id, line) {
  const row = TOKENS.find(t => t[0] === id);
  if (!row) return token(id);
  const alias = row[line ? 2 : 1].match(/^var\((--[\w-]+)\)$/)?.[1];
  // Shadow recipes live in geometry but have no length entry of their own.
  const value = alias?.startsWith('--shadow-') ? `<a href="../src/ui/uiGeometry.js">${alias}</a>` : alias && token(alias);
  return token(id) + ' → ' + (value ?? 'none');
}

// Report sRGB samples of the two flat fills, away from the glyph and shadow.
function mix(paper, scrim) {
  const c = document.createElement('canvas').getContext('2d');
  return [paper, scrim].map(fill => {
    c.fillStyle = fill;
    c.fillRect(0, 0, 1, 1);
    return '#' + Array.from(c.getImageData(0, 0, 1, 1).data.slice(0, 3), v => v.toString(16).padStart(2, '0')).join('');
  }).join(' → ');
}

export function mountSurfaces(root) {
  const layer = createSampleFont().glyphs.n.layers['m-bold'];
  const point = layer.paths.find(p => p.id === 'p1').points.find(p => p.id === 'n16');
  root.innerHTML = `
    <div class="cases" role="group" aria-label="Top surface">
      ${layers.map(([id, label]) => `<button data-top="${id}">${label}</button>`).join('')}
    </div>
    <div class="surface-columns">
      <div>
        <div class="surface-scene layout" inert>
          <svg class="stage"></svg>
          <div class="left-pane">
            <b>Selection</b>
            <div class="pane-row"><span>Node n16</span><span class="row-value">Bold</span></div>
            <label class="field-in"><span class="field-label">Y</span><input type="number" value="${point.y}"></label>
          </div>
          <div class="decision full"><div class="why">Raise the shoulder by 60 units.</div><button class="primary">Apply</button></div>
          <div class="menu-items">${VIEW_PARTS.map(part => `<button>${part.label}</button>`).join('')}</div>
          <div class="surface-scrim"></div>
          <div class="cmdk"><input value="n"><ul class="cmdk-list"><li aria-selected="true"><span class="cmdk-kind">Glyph</span>n</li></ul>
            <p class="cmdk-foot muted">↑ ↓ to choose · Enter to go · Esc to close</p></div>
        </div>
        <div class="surface-actions">
          <button data-peel>Peel back</button>
          <label><input type="checkbox"> Preview line treatment</label>
          <button data-copy-layer>Copy layer link</button>
        </div>
        <p class="muted">Frozen examples over the same Bold n. Preview changes the surfaces here and keeps the current palette.</p>
        <span role="status"></span>
      </div>
      <div>
        <div class="kicker"></div>
        <h3></h3><p class="surface-note"></p>
        <dl></dl>
        <a href="../src/app.css"><code></code></a> · <a href="../src/ui/uiMaterial.js">Material rules</a>
      </div>
    </div>`;

  const get = selector => root.querySelector(selector);
  const scene = get('.surface-scene');
  const stage = createStage(get('svg'), { idPrefix: 'surface-' });
  const draw = () => {
    const zoom = Math.min(1.15, scene.clientWidth / 580);
    const view = createView({ zoom, tx: scene.clientWidth * .66 - point.x * zoom, ty: 72 + point.y * zoom });
    renderFrame(stage, { layer, view, selection: new Set([point.id]), metrics: { baseline: 0, xHeight: 500 } });
  };
  draw();
  new ResizeObserver(draw).observe(scene);

  const line = get('[type=checkbox]');
  const status = get('[role=status]');
  const buttons = [...root.querySelectorAll('[data-top]')];
  let step, preview;

  function refresh() {
    const [id, title, selector, note] = layers[step];
    const part = PARTS.find(p => p.selector === selector);
    const forced = matchMedia('(forced-colors: active)').matches;
    line.disabled = matchMedia(MATERIAL.line).matches;
    line.checked = line.disabled || preview;
    for (const [name, , value] of TOKENS) {
      if (preview && !line.disabled) scene.style.setProperty(name, value);
      else scene.style.removeProperty(name);
    }
    const [face, edge, shadow] = ({
      canvas: ['--bg'], panel: ['--ground-face', '--ground-edge'], field: ['--field-face', '--field-edge'],
      apply: ['--solid-pressed-face', '--solid-pressed-face'],
    })[id] ?? tokensFor(part);
    const css = getComputedStyle(id === 'canvas' ? scene : get(id === 'floating' ? '.left-pane' : selector));
    const pair = (key, name, value) => {
      const detail = key === 'Cast' && value !== 'none'
        ? `<details><summary>Shadow values</summary><code>${value}</code></details>`
        : `<code>${value}</code>`;
      return `<div><dt>${key}</dt><dd><code>${trace(name, line.checked)}</code>${detail}</dd></div>`;
    };
    let rows = pair('Face', face, css.backgroundColor);
    if (edge) rows += pair('Edge', edge, css.borderRightColor);
    if (id === 'apply') rows += pair('Text', '--on-solid', css.color);
    if (shadow) rows += pair('Cast', shadow, css.boxShadow);
    if (id === 'palette') {
      const scrim = getComputedStyle(get('.surface-scrim')).backgroundColor;
      rows += pair('Scrim', '--overlay-backdrop', scrim);
      rows += `<div><dt>sRGB</dt><dd><code>${mix(getComputedStyle(scene).backgroundColor, scrim)}</code>Paper before and under the scrim</dd></div>`;
    }
    get('.kicker').textContent = (forced ? 'Forced colours' : line.checked ? 'Line' : 'Fill') + ' / ' +
      (part?.level ?? part?.relief ?? (id === 'field' ? 'recessed' : 'paper'));
    get('h3').textContent = title;
    get('.surface-note').textContent = line.checked && shadow
      ? 'The strong edge replaces the shadow. ' + (forced ? 'System colours can replace the authored paint.' : 'The boundary stays in place.')
      : note;
    get('dl').innerHTML = rows;
    get('a[href="../src/app.css"] code').textContent = selector + (id === 'apply' ? ' · button:where(:active:not(:disabled))' : id === 'palette' ? ' · .cmdk::backdrop' : '');
  }

  function address(isolated = false) {
    const url = new URL(location.href);
    if (isolated) {
      url.search = '';
      const review = reviewParam();
      if (review) url.searchParams.set('example', review);
    }
    url.searchParams.set('surface', layers[step][0] + (preview ? '.line' : ''));
    url.hash = 'surfaces';
    return url;
  }
  function show(i, save = true) {
    step = i;
    buttons.forEach((button, n) => button.setAttribute('aria-pressed', String(n === step)));
    const visible = name => step >= layers.findIndex(row => row[0] === name);
    scene.classList.toggle('narrow', visible('floating'));
    get('.left-pane').hidden = !visible('panel');
    get('.field-in').hidden = !visible('field');
    get('.decision').hidden = !visible('apply');
    get('.menu-items').hidden = !visible('menu');
    get('.cmdk').hidden = get('.surface-scrim').hidden = !visible('palette');
    get('[data-peel]').disabled = step === 0;
    status.textContent = '';
    refresh();
    if (save && location.href !== address().href) history.pushState(null, '', address());
  }
  function restore() {
    const [id, variant, rest] = (new URL(location.href).searchParams.get('surface') ?? 'floating').split('.');
    const index = layers.findIndex(row => row[0] === id);
    const valid = index >= 0 && (variant === undefined || variant === 'line') && rest === undefined;
    preview = valid && variant === 'line';
    show(valid ? index : layers.findIndex(row => row[0] === 'floating'), false);
    if (!valid) status.textContent = 'Unknown layer. Showing the floating pane.';
  }
  buttons.forEach((button, i) => { button.onclick = () => show(i); });
  get('[data-peel]').onclick = () => {
    show(step - 1);
    status.textContent = 'Showing ' + layers[step][1] + '.';
    if (!step) buttons[0].focus();
  };
  line.onchange = () => { preview = line.checked; show(step); };
  get('[data-copy-layer]').onclick = async () => {
    const recipe = address(true);
    try {
      await navigator.clipboard.writeText(recipe.href);
      status.textContent = 'Layer link copied.';
    } catch {
      window.prompt('Copy the layer link', recipe.href);
    }
  };
  window.addEventListener('popstate', restore);
  restore();
  return refresh;
}
