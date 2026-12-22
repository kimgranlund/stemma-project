// The pane owns drafts and its Bold trace. Both lines use the stored rule and Proof layout.
import { createSession } from '../src/agent/session.js';
import { applyCalt, caltRule } from '../src/core/alternates.js';
import { runKerning } from '../src/core/kerning.js';
import { layerToD } from '../src/core/svgpath.js';
import { textToGlyphs } from '../src/core/text.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import alternates, { draftModel } from '../src/ui/panels/alternates.js';
import { proofLines } from '../src/ui/sceneViews.js';
import { createViewState } from '../src/ui/viewState.js';
import { seedAlternates } from './alternate-sample.js';

const target = { glyph: 'v', master: 'm-bold' };
const text = 'voov';
const names = { class: 'After any default', repeat: 'After the same one' };

function example(name) {
  const seed = createSession({ font: createSampleFont(), ...target });
  seedAlternates(seed);
  const session = createSession({ font: seed.font, ...target });
  session.canvas.setProofText(text);
  const set = mode => {
    const { step } = draftModel(session.font, { defaults: 'v o', alternates: 'v.ss01 o.ss01', mode });
    session.act('edit', { steps: [step], why: names[mode] });
  };
  if (name !== 'start') set('class');
  if (name === 'repeat') set('repeat');
  return session;
}

function proof(session, id, rule) {
  const { font, state } = session;
  const master = font.masters.find(m => m.id === id);
  const input = textToGlyphs(font, text).map((r, index) => ({ ...r, index }));
  const { runs, trace } = applyCalt(font, input, { master: id, enabled: state.proofFeatures.calt !== false, rule });
  const gaps = state.proofKerning ? runKerning(master, runs) : runs.map(() => 0);
  const [line] = proofLines(font, runs, id, gaps, 1, Infinity);
  const width = line.at(-1).x + line.at(-1).adv;
  return { id, name: master.name, line, trace, width, gap: gaps[0] };
}

function paint(el, data, font, position) {
  const { id, name, line, width, gap } = data;
  const pair = line.slice(0, 2).map(item => item.run.glyph).join(' ');
  el.querySelector('[data-alt-width]').textContent = width;
  el.querySelector('.at-gap').textContent = pair + ' · ' + String(gap).replace('-', '−') + ' u';
  const svg = el.querySelector('svg');
  svg.setAttribute('aria-label', name + ', ' + line.map(item => item.run.glyph).join(' ') + '. Advance ' + width + ' units.');
  svg.innerHTML = `
    <path class="at-guide" d="M0 -555V45 M0 0H2280 M2280 -555V45"/>
    ${line.map(({ run, x }) => `<path data-alt-glyph="${run.glyph}" class="${run.input ? 'at-changed' : ''}"
      transform="translate(${x} 0) scale(1 -1)" d="${layerToD(font.glyphs[run.glyph].layers[id])}"/>`).join('')}
    <path class="at-end" d="M${width} -555V45"/>
    <path class="at-origin" d="M${line[position].x} -555V45"/>`;
}

export function mountAlternates(root) {
  const get = q => root.querySelector(q);
  const select = get('[data-alt-preset]'), undo = get('[data-alt-undo]');
  const calt = get('[data-alt-preview]'), kern = get('[data-alt-kern]');
  const pane = get('.at-editor'), notice = get('.at-notice');
  const rows = [...root.querySelectorAll('[data-alt-master]')];
  let session, position, last, dispose;

  function draw() {
    pane.dataset.pick = position + 1;
    const { font, state } = session;
    const rule = caltRule(font);
    const proofs = rows.map(el => proof(session, el.dataset.altMaster, rule));
    const { trace } = proofs[0];
    const count = state.undoStack.length;
    undo.disabled = count === 0;
    get('[data-alt-edits]').textContent = count;
    get('[data-alt-unit]').textContent = count === 1 ? 'edit' : 'edits';
    for (const [button, on, title] of [[calt, state.proofFeatures.calt !== false, 'calt'], [kern, state.proofKerning, 'Kerning']]) {
      button.setAttribute('aria-pressed', String(on));
      button.textContent = title + (on ? ' on' : ' off');
    }
    get('[data-alt-rule]').textContent = rule ? names[rule.mode] : 'No rule';
    get('[data-alt-changes]').textContent = trace.filter(row => row.rule).length + ' replaced';
    for (const [i, el] of rows.entries()) paint(el, proofs[i], font, position);
    for (const [i, button] of [...root.querySelectorAll('[data-position]')].entries()) {
      button.setAttribute('aria-pressed', String(position === i));
      button.querySelector('code').textContent = trace[i].output;
      button.classList.toggle('at-swap', !!trace[i].rule);
    }
    const picked = trace[position];
    const context = picked.context ? ' after ' + picked.context : ' at the start';
    get('.at-result').textContent = 'Position ' + (position + 1) + ' · ' + picked.input + context +
      (picked.rule ? ' becomes ' + picked.output + '.' : ' stays ' + picked.output + '.');
    get('.at-info tbody').innerHTML = proofs.map(p => `<tr><th scope="row">${p.name}</th>
      <td>${p.trace[position].x}</td><td>${p.line[position].x}</td></tr>`).join('');
  }

  function code() { return select.value + '.' + (position + 1); }
  function save() {
    last = code();
    const url = new URL(location.href);
    url.searchParams.set('alternates', last);
    url.hash = 'alternates';
    history.replaceState(null, '', url);
    notice.textContent = '';
  }
  function pick(i) {
    position = i;
    draw();
    save();
  }
  function load(name, i) {
    dispose?.();
    select.value = name;
    position = i;
    session = example(name);
    const ui = createViewState(session);
    const unmount = alternates.mount(pane, { session, ui });
    const off = session.subscribe(draw);
    dispose = () => { off(); unmount(); ui.dispose(); };
    draw();
  }
  for (const el of rows) {
    const id = el.dataset.altMaster;
    el.innerHTML = `<div class="at-label"><b>${id === 'm-bold' ? 'Bold' : 'Light'}</b>
      <span class="at-gap"></span><strong><span data-alt-width></span> u</strong></div>
      <svg role="img" viewBox="-25 -585 2330 670"></svg>`;
    const svg = el.querySelector('svg');
    svg.onclick = event => {
      // Ink can overhang the next origin when a pair tightens.
      const hit = [...svg.querySelectorAll('[data-alt-glyph]')].indexOf(event.target);
      if (hit >= 0) return pick(hit);
      const rect = svg.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width * svg.viewBox.baseVal.width + svg.viewBox.baseVal.x;
      const { line } = proof(session, id, caltRule(session.font));
      pick(Math.max(0, line.findLastIndex(item => item.x <= x)));
    };
  }
  for (let i = 0; i < text.length; i++) {
    const button = document.createElement('button');
    button.dataset.position = i + 1;
    button.className = 'split-toggle';
    button.innerHTML = 'Position ' + (i + 1) + '<code></code>';
    button.onclick = () => pick(i);
    get('.at-letters').append(button);
  }
  calt.onclick = () => session.canvas.setProofFeature('calt', session.state.proofFeatures.calt === false);
  kern.onclick = () => session.canvas.setProofKerning(!session.state.proofKerning);
  undo.onclick = () => {
    session.tools.history('undo');
    if (undo.disabled) calt.focus({ preventScroll: true });
  };
  select.onchange = () => { load(select.value, select.value === 'repeat' ? 2 : 1); save(); };
  get('[data-alt-reset]').onclick = () => { load('start', 1); save(); };
  get('[data-alt-copy]').onclick = async () => {
    const url = new URL(location.href);
    url.search = '?alternates=' + code();
    url.hash = 'alternates';
    try {
      await navigator.clipboard.writeText(url.href);
      notice.textContent = 'Link copied. It opens the loaded example and position without local edits or preview switches.';
    } catch { window.prompt('Copy example link', url.href); }
  };
  function restore() {
    const value = new URL(location.href).searchParams.get('alternates') ?? 'class.2';
    if (last === value) return;
    last = value;
    const valid = /^(start|class|repeat)\.[1-4]$/.test(value);
    const [name, n] = (valid ? value : 'class.2').split('.');
    load(name, Number(n) - 1);
    notice.textContent = valid ? '' : 'Unknown example. Showing the first o after v.';
  }
  window.addEventListener('popstate', restore);
  restore();
}
