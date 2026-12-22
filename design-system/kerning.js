// Edit a disposable copy of a seeded sample. Only the exercise belongs in Undo.
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { explainPair, runKerning } from '../src/core/kerning.js';
import { layerToD } from '../src/core/svgpath.js';
import { textToGlyphs } from '../src/core/text.js';
import { proofLines } from '../src/ui/sceneViews.js';
import { createViewState } from '../src/ui/viewState.js';
import kerning, { kernPairSteps } from '../src/ui/panels/kerning.js';

const bold = 'm-bold';
const target = { glyph: 'v', master: bold };
const pair = { first: 'v', second: 'o' };
const number = n => String(Number(n.toPrecision(12))).replace('-', '−');

function example(name) {
  const seed = createSession({ font: createSampleFont(), ...target });
  const add = (op, args) => seed.tools.edit({ op, args }, { why: 'Prepare the kerning sample', propose: false });
  add('setKerningGroup', { side: 'right', group: 'V', glyphs: ['v'] });
  add('setKerningGroup', { side: 'left', group: 'round', glyphs: ['o'] });
  for (const [master, value] of [['Light', -40], ['Bold', -80]]) {
    add('setKerningPair', { first: '@V', second: '@round', value, masters: [master] });
  }
  add('setKerningPair', { ...pair, value: -30, masters: [bold] });
  const session = createSession({ font: seed.font, ...target });
  session.canvas.setProofText('vovo');
  session.canvas.setProofGap(0);
  if (name !== 'start') session.act('edit', { steps: kernPairSteps(pair, bold, 0), why: 'Set the exception to zero' });
  if (name === 'delete' || name === 'off') session.act('edit', { steps: kernPairSteps(pair, bold), why: 'Delete the exception' });
  session.canvas.setProofKerning(name !== 'off');
  return session;
}

function measure(session, master) {
  const { font, state } = session;
  const runs = textToGlyphs(font, state.proofText).map((r, index) => ({ ...r, index }));
  const adjustments = state.proofKerning ? runKerning(master, runs) : runs.map(() => 0);
  const [line] = proofLines(font, runs, master.id, adjustments, 1, Infinity);
  const letters = line.map(({ x, run }) => ({ x, layer: font.glyphs[run.glyph].layers[master.id] }));
  const plain = letters.reduce((sum, l) => sum + l.layer.width, 0);
  const width = line.at(-1).x + line.at(-1).adv;
  const { winner } = explainPair(master.kerning, master.groups, 'v', 'o');
  const kind = winner ? (winner.scope === 'exact' ? 'Exception' : 'Group') : 'No record';
  const source = winner ? kind + ' ' + number(winner.value) : kind;
  const label = state.proofKerning ? kind : source;
  return { master, letters, line, plain, width, source, label, applied: adjustments[0] };
}

function paint(el, proof, selected, start, end) {
  const { master, letters, line, plain, width, label, applied } = proof;
  el.querySelector('[data-kr-width]').textContent = number(width);
  el.querySelector('.kr-values').textContent = label + ' · ' + number(applied) + ' per gap';
  const svg = el.querySelector('svg');
  svg.setAttribute('viewBox', [start, -580, end - start, 660].join(' '));
  svg.setAttribute('aria-label', master.name + ' v o v o. Advance ' + width + ' units, ' + plain + ' without kerning.');
  svg.innerHTML = `
    <path class="kr-guide" d="M${start} 0H${end} M0 -550V45 M${plain} -550V45"/>
    ${letters.map(({ x, layer }) => `<path data-kr-glyph transform="translate(${x} 0) scale(1 -1)" d="${layerToD(layer)}"/>`).join('')}
    <path class="kr-end" d="M${width} -550V45"/>
    ${selected == null ? '' : `<path class="kr-pick" d="M${line[selected].gapX} -540V80"/>`}`;
  for (const button of el.querySelectorAll('[data-kr-gap]')) {
    const index = Number(button.dataset.krGap);
    button.setAttribute('aria-pressed', String(index === selected));
    const position = (line[index].gapX - start) / (end - start);
    button.style.setProperty('--gap-x', position * 100 + '%');
  }
  // Extreme adjustments can reverse or crowd the two targets. Give each half its own button.
  el.classList.toggle('kr-tight', line[2].gapX - line[0].gapX < (end - start) / 4);
}

export function mountKerning(root) {
  const get = q => root.querySelector(q);
  const pane = get('.kr-pane'), toggle = get('[data-kr-toggle]'), undo = get('[data-kr-undo]');
  const preset = get('[data-kr-preset]'), notice = get('.kr-notice');
  let session, dispose, last;
  function draw() {
    const { master, proofKerning, undoStack } = session.state;
    const gap = session.canvas.proofGap();
    const proofs = session.font.masters.map(m => measure(session, m));
    const letters = proofs.flatMap(p => p.letters);
    const start = Math.min(0, ...letters.map(l => l.x)) - 55;
    const end = Math.max(...proofs.map(p => p.plain), ...letters.map(l => l.x + l.layer.width)) + 55;
    for (const p of proofs) {
      const active = p.master.id === master;
      paint(get('[data-kr-master=' + p.master.id + ']'), p, active ? gap?.index : null, start, end);
      if (active) {
        get('[data-kr-title]').textContent = 'Edit ' + p.master.name;
        pane.dataset.active = master;
        const delta = p.width - p.plain;
        get('.kr-result').textContent = p.master.name + ' · ' + p.source + '. ' + (proofKerning
          ? delta === 0 ? 'The line matches its unkerned width.'
            : number(Math.abs(delta)) + (Math.abs(delta) === 1 ? ' unit ' : ' units ') + (delta < 0 ? 'shorter' : 'longer') + ' than the unkerned line.'
          : 'Proof hides kerning in both masters. Stored values stay in place.');
      }
    }
    toggle.setAttribute('aria-pressed', String(proofKerning));
    toggle.textContent = 'Proof kerning ' + (proofKerning ? 'on' : 'off');
    undo.disabled = undoStack.length === 0;
    get('[data-kr-edits]').textContent = undoStack.length;
    get('[data-kr-unit]').textContent = undoStack.length === 1 ? 'edit' : 'edits';
  }

  function load(name, write) {
    dispose?.();
    last = name;
    const valid = [...preset.options].some(o => o.value === name);
    preset.value = valid ? name : 'start';
    notice.textContent = valid ? '' : 'Unknown example. Showing the original Bold pair.';
    session = example(preset.value);
    const ui = createViewState(session);
    const unmount = kerning.mount(pane, { session, ui });
    const off = session.subscribe(draw);
    dispose = () => { off(); unmount(); ui.dispose(); };
    get('.kr-proofs').innerHTML = [bold, 'm-light'].map(id => {
      const { name } = session.font.masters.find(m => m.id === id);
      return `<div data-kr-master="${id}">
        <div class="kr-label"><b>${name}</b><span class="kr-values"></span><strong><span data-kr-width></span> u</strong></div>
        <svg role="img"></svg>
        <div class="kr-gaps">${[0, 2].map((index, i) => `<button class="split-toggle" data-kr-gap="${index}" aria-label="${name}, v o gap ${i + 1}">${i + 1}</button>`).join('')}</div>
      </div>`;
    }).join('');
    for (const button of root.querySelectorAll('[data-kr-gap]')) {
      button.onclick = () => {
        const master = button.closest('[data-kr-master]').dataset.krMaster;
        const index = Number(button.dataset.krGap);
        const same = session.state.master === master && session.canvas.proofGap()?.index === index;
        if (master !== session.state.master) session.canvas.setMaster(master);
        session.canvas.setProofGap(same ? null : index);
      };
    }
    draw();
    if (write) {
      const url = new URL(location.href);
      url.searchParams.set('kerning', name);
      url.hash = 'kerning';
      history.replaceState(null, '', url);
    }
  }
  function restore() {
    const name = new URL(location.href).searchParams.get('kerning') ?? 'start';
    if (name !== last) load(name, false);
  }
  undo.onclick = () => {
    session.tools.history('undo');
    if (undo.disabled) toggle.focus({ preventScroll: true });
  };
  toggle.onclick = () => session.canvas.setProofKerning(!session.state.proofKerning);
  preset.onchange = () => load(preset.value, true);
  get('[data-kr-reset]').onclick = () => load('start', true);
  get('[data-kr-copy]').onclick = async () => {
    const url = new URL(location.href);
    url.search = '?kerning=' + preset.value;
    url.hash = 'kerning';
    try {
      await navigator.clipboard.writeText(url.href);
      notice.textContent = 'Example link copied. It reopens the preset without manual edits.';
    } catch { window.prompt('Copy example link', url.href); }
  };
  window.addEventListener('popstate', restore);
  restore();
}
