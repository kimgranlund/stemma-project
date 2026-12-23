// The same sample and actual inspector are shared across all visual treatments.
import { createSession } from '../src/agent/session.js';
import { createStage, renderFrame } from '../src/canvas/render.js';
import { createView } from '../src/canvas/view.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { measureLayer } from '../src/measure/index.js';
import { mountInfo } from '../src/ui/infoPanel.js';
import { mountInspector } from '../src/ui/inspector.js';
import { createViewState } from '../src/ui/viewState.js';

const variants = [
  ['current', 'Current Stemma', 'System type, outlined controls and blue selections.'],
  ['noise', 'Noise', 'Warm surfaces, monospaced labels and inverted selections.'],
  ['refined', 'Stemma refined', 'Sans labels, monospaced values and blue drawing tools.'],
];
const session = createSession({ font: createSampleFont(), glyph: 'n', master: 'm-bold' });
session.canvas.setSelection(['n16']);
const ui = createViewState(session);
const stages = [];
const get = selector => document.querySelector(selector);
const segment = labels => `<div class="segmented">${labels.split(' ').map((l,i) => `<button aria-pressed="${!i}">${l}</button>`).join('')}</div>`;
const icon = name => `<span class="icon icon-${name}"></span>`;
const rail = ['text-aa','bezier-curve','stack','arrows-out-line-horizontal','sliders-horizontal','flask','magnifying-glass'];
function panel() {
  return `<div class="left-pane">
    <div class="pane-body"><section class="pane" data-pane="selection">
      <header class="pane-head"><h2>Selection</h2></header>
      <div class="inspector"></div>
    </section></div><div class="pane-foot"><div class="info"></div></div>
  </div>`;
}
function agent(id) {
  const prompts = ['Inspect this point', 'Compare Light and Bold', 'Check the outline'];
  const commands = ['inspect @selection', 'measure continuity', 'check'];
  return `<div class="agent" inert>
    <div class="tabs">${['Chat','Decisions','Changes','Problems'].map((t,i)=>`<button role="tab" aria-selected="${!i}">${t}</button>`).join('')}</div>
    <div class="welcome">${id === 'current' ? 'Chat preview' :
      `<strong>${id === 'noise' ? 'commands' : 'Working on n · Bold'}</strong>
      ${prompts.map((p,i)=>`<div class="prompt">${id === 'noise' ? `<code>$ ${commands[i]}</code>` : ''}${p}</div>`).join('')}`}</div>
    <div class="compose">Ask the agent, or type / for a command
      <div>${icon('image')} ${id === 'current' ? '' : 'n · Bold · 1 point'}<button class="primary">Send</button></div>
    </div>
  </div>`;
}
function editor(id) {
  return `<div class="editor">
    <div class="bar" inert><b>Stemma ${icon('caret-down')}</b> Stemma Test
      ${segment('Letter Line Masters Proof Grid Table')}<button>Split</button>
      <span class="spacer"></span><button>⌘K　Go, do or ask</button>
      ${['bell','arrow-u-up-left','arrow-u-up-right'].map(i=>`<button class="icon-btn">${icon(i)}</button>`).join('')}
    </div>
    <div class="workspace">
      <div class="rail" inert>${rail.map((i,j)=>`<button aria-expanded="${j===1}">${icon(i)}</button>`).join('')}</div>
      ${panel()}
      <div class="drawing">
        <svg class="stage" viewBox="0 0 544 676" role="img" aria-label="Bold n with the top node selected"></svg>
        <div class="readout"></div>
        <div class="dock" inert>${segment('Select Lasso Pen Measure Hand Zoom')}
        ${segment('Bold Light')}<button>View ${icon('caret-down')}</button><label>□ All masters</label><button>Fit</button></div>
      </div>
      ${agent(id)}
    </div>
  </div>`;
}
const observer = new ResizeObserver(entries => {
  for (const {target,contentRect} of entries) {
    target.firstElementChild.style.transform = `scale(${contentRect.width / 1152})`;
  }
});
for (const [i,[id,title,caption]] of variants.entries()) {
  const card = document.createElement('article');
  card.className = id;
  card.innerHTML = `<header><span>0${i+1}</span><h2>${title}</h2><button data-view="${id}">Enlarge</button></header>
    <div class="sample"><div class="frame">${editor(id)}</div></div>
    <p>${caption}</p>
    <div class="detail">
      <div class="detail-head"><b>Actual size</b><div class="choices">
      <button data-detail="inspector">Selection</button><button data-detail="chat">Chat</button></div></div>
      <div class="sample closeup">${panel()}${agent(id)}</div>
    </div>`;
  get('#studies').append(card);
  const options = { session, ui, measure: measureLayer };
  for (const root of card.querySelectorAll('.inspector')) mountInspector({root,...options});
  for (const root of card.querySelectorAll('.info')) mountInfo({root,...options});
  stages.push(createStage(card.querySelector('svg'), {idPrefix:id+'-'}));
  observer.observe(card.querySelector('.frame'));
}
function draw() {
  const view = createView({zoom:0.68, tx:82, ty:503});
  for (const stage of stages) renderFrame(stage, { layer:session.layer, view, selection:session.state.selection,
    metrics:{baseline:0,xHeight:500,capHeight:700,descender:-200} });
  const p = session.layer.paths.flatMap(path=>path.points).find(p=>p.id==='n16');
  for (const line of document.querySelectorAll('.readout')) line.textContent = `x ${p.x}   y ${p.y}    zoom 68%`;
  get('#undo').disabled = !session.state.undoStack.length;
}
session.subscribe(draw);
draw();
get('#undo').onclick = () => session.tools.history('undo');
get('#reset').onclick = () => {
  while (session.state.undoStack.length) session.tools.history('undo');
};
function display() {
  const params = new URLSearchParams(location.search);
  const view = variants.some(([id])=>id===params.get('view')) ? params.get('view') : 'all';
  const detail = params.get('detail') === 'chat' ? 'chat' : 'inspector';
  document.body.dataset.mode = view;
  document.body.dataset.detail = detail;
  for (const card of document.querySelectorAll('article')) card.hidden = view !== 'all' && card.className !== view;
  for (const b of document.querySelectorAll('#views button')) b.setAttribute('aria-pressed',String(b.dataset.view === view));
  for (const b of document.querySelectorAll('[data-detail]:is(button)')) b.setAttribute('aria-pressed',String(b.dataset.detail === detail));
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-view],button[data-detail]');
  if (!button) return;
  const url = new URL(location.href);
  const key = button.dataset.view ? 'view' : 'detail';
  url.searchParams.set(key,button.dataset[key]);
  history.pushState(null,'',url);
  display();
});
window.onpopstate = display;
display();
