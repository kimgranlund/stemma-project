// Disposable guide compositions. Only the sample font contributes SVG paths.
import { createSampleFont } from '../src/data/sampleFont.js';
import { axesOf, designAxesOf, userToDesign } from '../src/core/designspace.js';
import { glyphAt } from '../src/core/interpolate.js';
import { layerToD } from '../src/core/svgpath.js';
import { glyphMatches } from '../src/ui/glyphCells.js';

const font = createSampleFont();
const names = Object.keys(font.glyphs);
const axes = designAxesOf(font);
const weight = axesOf(font).find(axis => axis.tag === 'wght');
const middle = (weight.minimum + weight.maximum) / 2;

// Fixed scale across weights makes the growing advance visible.
function proof(target, text, value, outline = false) {
  const location = { wght: userToDesign(weight, value) };
  let x = 0;
  const paths = Array.from(text, name => {
    const { layer } = glyphAt(font, name, location, { axes });
    const path = `<path transform="translate(${x} 0)" d="${layerToD(layer)}"/>`;
    x += layer.width;
    return path;
  });
  const width = Math.max(x, text.length * 600);
  target.innerHTML = `<svg role="img" viewBox="0 -590 ${width} 680">
    <g transform="translate(${(width - x) / 2} 0) scale(1 -1)" fill="${outline ? 'none' : 'currentColor'}"
       stroke="${outline ? 'currentColor' : 'none'}" stroke-width="10">${paths.join('')}</g></svg>`;
  target.firstElementChild.setAttribute('aria-label', text + ' at weight ' + value);
  return x;
}

function mountEntry(root, state, changed) {
  const search = state === 'search' || state === 'empty';
  const field = search
    ? `<label class="field-in glyph-filter"><span class="icon icon-magnifying-glass" aria-hidden="true"></span>
         <input type="search" placeholder="Name, character or U+" aria-label="Filter sample glyphs" autocomplete="off" spellcheck="false"></label>`
    : state === 'line'
      ? '<label>Proof line<input type="text" maxlength="12" value="noon" spellcheck="false"></label>'
      : '<label>Proof notes<textarea rows="3">Compare the shoulders.\nCheck the counters.</textarea></label>';
  root.innerHTML = `<div class="kit-inputs">
    <div class="kit-input-row"><b>${search ? 'Glyphs' : 'Proof'} · Bold</b><button class="link-btn">Clear</button></div>
    ${field}<div class="kit-input-art"></div><span role="status"></span>
  </div>`;
  const input = root.querySelector('input, textarea');
  const clear = root.querySelector('button');
  const art = root.querySelector('.kit-input-art');
  const status = root.querySelector('[role=status]');
  if (state === 'empty') input.value = 'U+0053';
  function render() {
    clear.disabled = !input.value;
    art.hidden = true;
    if (state === 'notes') {
      const lines = input.value ? input.value.split('\n').length : 0;
      status.textContent = lines + (lines === 1 ? ' line' : ' lines') + ' · Local draft';
      return;
    }
    const line = search ? names.filter(name => glyphMatches(name, font.glyphs[name], input.value)).join('') : input.value;
    if (search && !line) status.textContent = 'No glyph matches. Clear the filter to see n, o and v.';
    else if (!line || /[^nov]/.test(line)) status.textContent = 'Use n, o and v from the sample font.';
    else {
      art.hidden = false;
      const advance = proof(art, line, weight.maximum);
      status.textContent = search ? line.length + (line.length === 1 ? ' match' : ' matches') : advance + ' units · Unkerned';
    }
  }
  if (search) input.onkeydown = event => {
    if (event.key === 'Escape' && !event.isComposing && input.value) {
      event.preventDefault();
      clear.click();
    }
  };
  clear.onclick = () => {
    input.value = '';
    input.focus();
    render();
    changed();
  };
  input.oninput = () => { render(); changed(); };
  render();
}

function mountChoices(root, state, changed) {
  root.innerHTML = `<div class="kit-inputs">
    <div class="kit-input-row"><label>Master <select>${font.masters.map(m => `<option>${m.name}</option>`).join('')}</select></label>
      <button class="split-toggle" aria-pressed="${state === 'split'}">Split</button></div>
    <div class="kit-input-pair"></div>
    <div class="kit-input-row" role="radiogroup" aria-label="Preview style">
      <label><input type="radio" name="kit-preview" checked> Fill</label>
      <label><input type="radio" name="kit-preview" value="outline"> Outline</label></div>
    <label><input type="checkbox"> All masters</label>
    <span role="status"></span>
  </div>`;
  const pane = root.firstElementChild;
  const master = pane.querySelector('select');
  const split = pane.querySelector('button');
  const all = pane.querySelector('[type=checkbox]');
  const outline = pane.querySelector('[value=outline]');
  const pair = pane.querySelector('.kit-input-pair');
  all.checked = state === 'all';
  function render() {
    const current = font.masters[master.selectedIndex];
    const compare = font.masters.find(m => m !== current);
    const visible = split.getAttribute('aria-pressed') === 'true' ? [current, compare] : [current];
    pair.replaceChildren(...visible.map(m => {
      const figure = document.createElement('figure');
      figure.innerHTML = `<div class="kit-input-art"></div><figcaption>${m.name}</figcaption>`;
      proof(figure.firstElementChild, 'n', m.location.wght, outline.checked);
      return figure;
    }));
    pane.querySelector('[role=status]').textContent = 'Nudge would move ' + (all.checked ? 'both masters.' : current.name + ' only.');
  }
  split.onclick = () => {
    split.setAttribute('aria-pressed', String(split.getAttribute('aria-pressed') !== 'true'));
    render();
    changed();
  };
  pane.onchange = () => { render(); changed(); };
  render();
}

function mountAdjust(root, state, changed) {
  const value = { light: weight.minimum, middle, bold: weight.maximum }[state];
  root.innerHTML = `<div class="kit-inputs" data-subpane="masters">
    <div class="kit-input-row"><b>${weight.name} · Preview</b><button class="link-btn">Reset</button></div>
    <div class="kit-input-art"></div>
    <label class="scrub-axis"><code>${weight.tag}</code>
      <input type="range" min="${weight.minimum}" max="${weight.maximum}" step="any" value="${value}" aria-label="Weight (user)">
      <output></output></label>
    <div class="kit-input-row"><span>Light · ${weight.minimum}</span><span>Bold · ${weight.maximum}</span></div>
    <span data-advance></span>
  </div>`;
  const slider = root.querySelector('input');
  const reset = root.querySelector('button');
  function render() {
    const advance = proof(root.querySelector('.kit-input-art'), 'noon', slider.valueAsNumber);
    root.querySelector('output').value = String(Math.round(slider.valueAsNumber * 100) / 100);
    root.querySelector('[data-advance]').textContent = Math.round(advance * 100) / 100 + ' units · Unkerned';
    reset.disabled = slider.valueAsNumber === weight.default;
  }
  slider.oninput = () => { render(); changed(); };
  reset.onclick = () => {
    slider.value = weight.default;
    slider.focus();
    render();
    changed();
  };
  render();
}

export const inputs = {
  entry: {
    name: 'Text entry', host: 'Glyphs and Proof', terms: 'input filter search multiline textarea notes line query clear',
    role: '--field-face', source: 'ui/glyphCells.js',
    purpose: 'Find a glyph, set a short line or draft a note. This guide combines the editor’s glyph filter with two sample writing tasks.',
    parts: 'The search icon sits inside the field. The proof line and multiline draft have labels above them. Clear returns focus to the field.',
    keys: 'Try U+006F in search, then Escape. In notes, Enter starts another line.',
    rule: 'The filter uses the Glyphs matcher. The line draws up to 12 sample letters. Switching presets discards the text.',
    states: [
      ['search', 'Search', 'Find n, o or v by name, character or code point.'],
      ['empty', 'No matches', 'The sample has no capital S. Clear the query to bring back all three letters.'],
      ['line', 'Single line', 'Compare noon with nono. The total advance stays the same.'],
      ['notes', 'Multiline', 'Add a line to the proof notes. The count follows explicit line breaks.'],
    ],
    mount: mountEntry,
  },
  choices: {
    name: 'Choices', host: 'Sample view', terms: 'split toggle radio checkbox select all masters mode scope dropdown',
    role: '--solid-face', source: 'app.css',
    purpose: 'Compare viewing a second master with editing both. This simulation groups four editor control styles around the same n.',
    parts: 'A select names the first master. Split stays pressed during comparison. The radios share one choice. The checkbox controls the scope of a nudge.',
    keys: 'Tab to Split and press Space. Use the arrow keys in the radio group. Tab to All masters and press Space again.',
    rule: 'Split changes the preview. Only All masters expands the nudge scope. No point moves here.',
    states: [
      ['single', 'One master', 'Choose a master, then switch between the filled shape and its outline.'],
      ['split', 'Split', 'Two masters are visible. Only the first would move.'],
      ['all', 'All masters', 'One master is visible. A nudge would move both.'],
    ],
    mount: mountChoices,
  },
  adjust: {
    name: 'Adjustments', host: 'Masters', terms: 'weight axis slider range wght scrub preview interpolation readout',
    role: '--accent', source: 'ui/panels/masters.js',
    purpose: 'Scrub the weight of noon. Follow the outside of each o and the shrinking white space inside it.',
    parts: 'The Masters range sits between its axis tag and its value. The guide adds a fixed-scale word proof and its total advance in font units.',
    keys: 'Use the arrows for small changes. Home and End reach the masters. Reset returns to the default weight.',
    rule: 'The preview blends the sample outlines with the editor’s interpolation code. Scrubbing never changes a master.',
    states: [
      ['middle', 'Midpoint', 'At weight 500, Light and Bold contribute equally.'],
      ['light', 'Light', 'The minimum is also the sample font’s default. Reset is disabled here.'],
      ['bold', 'Bold', 'The maximum shows the full weight of the Bold master.'],
    ],
    mount: mountAdjust,
  },
};
