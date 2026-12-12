// The scene buttons in the header and the three scenes that are views of the
// font rather than the editing stage: Proof, Grid and Table
// (docs/design/screen-layout.md). Letter, Line and Masters draw on the SVG
// stage in app.js; this module shows and hides the parts each scene needs.
//
// Every switch goes through session.canvas.setScene, the same call the
// "scene" command makes, so a transcript that changes scenes replays.

import { SCENES, sceneById, tableRows, readScenes, writeScenes } from '../core/scenes.js';
import { textToGlyphs, textForNames, cmapOf } from '../core/text.js';
import { applyCalt, caltRule } from '../core/alternates.js';
import { layerToSVG, layerToD } from '../core/svgpath.js';
import { masterById } from '../core/model.js';
import { escapeHtml } from '../core/html.js';
import { flush } from './viewState.js';


/**
 * Wire the scenes. openGlyph(name) opens a glyph in the Letter scene (a
 * double-click in Proof, Grid or Table); onShow(scene) runs after the visible
 * scene changes, so the app can fit and redraw the stage.
 */
export function mountScenes({ session, root = document, storage = globalThis.localStorage, onShow = () => {} }) {
  const $ = (id) => root.getElementById(id);
  const saved = readScenes(storage);
  const buttons = $('scenes');
  const lineBar = $('line-bar');
  const lineInput = $('line-text');
  const splitButton = $('split-toggle');
  const area = $('scene-area');
  let lineText = saved.lineText;
  let shown = null;
  let shownSplit = undefined;
  // Two places a view can show: over the stage in the main half, and in the split half.
  const panes = { main: { el: $('scene-view'), key: '', font: null }, split: { el: $('split-view'), key: '', font: null } };

  buttons.innerHTML = SCENES.map((s) => `<button type="button" data-scene="${s.id}" aria-pressed="false" title="${escapeHtml(s.title)}">${escapeHtml(s.label)}</button>`).join('');
  for (const b of buttons.querySelectorAll('[data-scene]')) b.onclick = () => session.canvas.setScene(b.dataset.scene);
  splitButton.onclick = () => session.canvas.setSplit(session.state.split ? null : 'proof');
  // A press anywhere in a half focuses it: the scene buttons then change that half.
  $('canvas-wrap').addEventListener('pointerdown', () => session.canvas.setFocus('main'), true);
  $('split-half').addEventListener('pointerdown', () => session.canvas.setFocus('split'), true);
  $('split-half').addEventListener('focusin', () => session.canvas.setFocus('split'));

  // The saved scene and texts come back before the first draw.
  if (saved.proofText) session.canvas.setProofText(saved.proofText);
  if (saved.scene !== 'letter') session.canvas.setScene(saved.scene);
  if (saved.split) { session.canvas.setSplit(saved.split); session.canvas.setFocus(saved.focus); }

  // ------------------------------------------------------------ the Line scene's text
  lineBar.addEventListener('submit', (e) => e.preventDefault());
  lineInput.addEventListener('input', () => {
    lineText = lineInput.value;
    const runs = textToGlyphs(session.font, lineText);
    const names = runs.filter((r) => r.glyph).map((r) => r.glyph);
    const missing = runs.filter((r) => r.missing).map((r) => r.missing);
    lineInput.setCustomValidity(missing.length ? `Not in this font: ${missing.join(' ')}` : '');
    lineInput.title = missing.length ? `Not in this font: ${missing.join(' ')}` : 'Type a line; /name spells a glyph by name';
    session.canvas.setLine(names.length ? names : null);
    if (names.length && !names.includes(session.state.glyph)) session.canvas.setGlyph(names[0]);
    save();
  });

  function save() { const s = session.state; writeScenes(storage, { scene: s.scene, proofText: s.proofText, lineText, split: s.split, focus: s.focus }); }

  /** Show the parts the current scene needs. Cheap when nothing changed. */
  function update() {
    const s = session.state;
    const sc = sceneById(s.scene);
    const inSplit = Boolean(s.split) && s.focus === 'split';
    // The buttons show the focused half's scene. In the split half the editing scenes are off: they belong to the main half.
    const pressed = inSplit ? s.split : sc.id;
    for (const b of buttons.querySelectorAll('[data-scene]')) {
      b.setAttribute('aria-pressed', String(b.dataset.scene === pressed));
      const off = inSplit && sceneById(b.dataset.scene).canvas;
      b.disabled = off;
      b.title = off ? `${sceneById(b.dataset.scene).label} edits, so it shows in the main half: click the main half first` : sceneById(b.dataset.scene).title;
    }
    buttons.setAttribute('aria-label', s.split ? `Scene of the ${inSplit ? 'split' : 'main'} half` : 'Scene');
    splitButton.setAttribute('aria-pressed', String(Boolean(s.split)));
    area.classList.toggle('split', Boolean(s.split));
    area.dataset.focus = s.split ? s.focus : '';
    const changed = shown !== sc.id;
    if (changed) {
      shown = sc.id;
      root.getElementById('canvas-wrap').dataset.scene = sc.id;
      panes.main.el.hidden = sc.canvas;
      lineBar.hidden = sc.id !== 'line';
      if (sc.id === 'line' && root.activeElement !== lineInput) lineInput.value = lineText ?? textForNames(session.font, session.glyphsInView());
      panes.main.key = '';
    }
    const splitChanged = shownSplit !== s.split;
    if (splitChanged) {
      shownSplit = s.split;
      $('split-half').hidden = !s.split;
      $('split-half').dataset.scene = s.split ?? '';
      $('split-label').textContent = s.split ? sceneById(s.split).label : '';
      panes.split.key = '';
    }
    save();
    render();
    if (changed || splitChanged) onShow(sc.id, { splitChanged });
  }

  /** Draw Proof, Grid or Table when one shows. Only the pressed cell changes when just the glyph does. */
  function render() {
    const s = session.state;
    if (!sceneById(s.scene).canvas) renderPane(panes.main, s.scene);
    if (s.split) renderPane(panes.split, s.split);
  }

  function renderPane(pane, sc) {
    const s = session.state;
    const view = pane.el;
    const r = view.getBoundingClientRect();
    if (pane.font !== session.font) { pane.font = session.font; pane.key = ''; } // every edit makes a new font object
    const key = `${sc}|${s.master}|${sc === 'proof' ? `${s.proofText}|${s.glyph}|${s.proofFeatures?.calt !== false}|${Math.round(r.width)}x${Math.round(r.height)}` : ''}`;
    if (key !== pane.key) {
      pane.key = key;
      if (sc === 'proof') renderProof(view, r.width, r.height);
      if (sc === 'grid') renderGrid(view);
      if (sc === 'table') renderTable(view);
    }
    for (const el of view.querySelectorAll('[data-glyph][aria-pressed], tr[data-glyph]')) {
      const on = el.dataset.glyph === s.glyph;
      if (el.tagName === 'TR') el.setAttribute('aria-selected', String(on)); else el.setAttribute('aria-pressed', String(on));
    }
  }

  // ------------------------------------------------------------ Proof
  function proofText() {
    const s = session.state;
    if (s.proofText) return s.proofText;
    const all = Object.keys(session.font.glyphs);
    return `${textForNames(session.font, session.glyphsInView())} ${textForNames(session.font, all)}`.trim();
  }

  function renderProof(view, w, h) {
    const font = session.font;
    const text = proofText();
    const typed = textToGlyphs(font, text, cmapOf(font), { spans: true });
    const missing = [...new Set(typed.filter((x) => x.missing).map((x) => x.missing))];
    const masters = font.masters;
    // Contextual alternates, simulated as the font's calt rule reads (src/core/alternates.js); the toggle changes the proof only.
    const rule = caltRule(font);
    const caltOn = session.state.proofFeatures?.calt !== false;
    let swapped = 0;
    // Three sizes per master, the largest scaled to the scene's height.
    const big = Math.max(28, Math.min(120, (h - 60) / masters.length * 0.42));
    const sizes = [big, Math.max(18, Math.round(big * 0.45)), 14];
    const width = Math.max(120, w - 32);
    const upm = font.unitsPerEm ?? 1000;
    let y = 0, svg = '';
    for (const m of masters) {
      const live = (name) => { try { return session.live(font.glyphs[name].layers[m.id], m.id).layer; } catch { return font.glyphs[name].layers[m.id]; } };
      svg += `<text class="proof-master" x="0" y="${y + 14}">${escapeHtml(m.name)}</text>`;
      y += 22;
      const runs = rule ? applyCalt(font, typed, { master: m.id, enabled: caltOn, rule }).runs : typed;
      if (m === masters[0]) swapped = runs.filter((r) => r.input).length;
      for (const size of sizes) {
        const k = size / upm;
        const lines = wrapRuns(runs, (run) => advance(font, run, m.id) * k, width);
        for (const line of lines) {
          y += size * 0.82; // about the cap height above the baseline
          let x = 0;
          for (const run of line) {
            const adv = advance(font, run, m.id) * k;
            if (run.glyph) {
              const d = layerToD(live(run.glyph));
              const alt = run.input ? ` data-input="${escapeHtml(run.input)}"` : '';
              const why = run.input ? ` · calt: ${escapeHtml(run.input)} becomes ${escapeHtml(run.glyph)} (simulated)` : '';
              svg += `<path class="proof-glyph${run.input ? ' proof-alt' : ''}" data-glyph="${escapeHtml(run.glyph)}"${alt} data-master="${escapeHtml(m.id)}" transform="translate(${r1(x)} ${r1(y)}) scale(${k} ${-k})" d="${d}"><title>${escapeHtml(run.glyph)} · ${escapeHtml(m.name)}${why}</title></path>`;
            } else if (run.missing) {
              svg += `<rect class="proof-missing" x="${r1(x + 40 * k)}" y="${r1(y - 700 * k)}" width="${r1(adv - 80 * k)}" height="${r1(700 * k)}"><title>${escapeHtml(run.missing)} is not in this font</title></rect>`;
            }
            x += adv;
          }
          y += size * 0.3;
        }
      }
      y += 12;
    }
    view.innerHTML = `
      <form class="proof-bar" data-proof-form>
        <input data-proof-text aria-label="Proof text" spellcheck="false" autocomplete="off" placeholder="Type to proof; /name spells a glyph by name" value="${escapeHtml(session.state.proofText ?? '')}">
        <span class="muted small">${masters.map((m) => escapeHtml(m.name)).join(', ')}${missing.length ? ` · not in this font: ${escapeHtml(missing.join(' '))}` : ''}</span>
        ${rule ? `<label class="small" title="Simulates the font's contextual alternates rule as export writes it; the font is not changed"><input type="checkbox" data-proof-calt${caltOn ? ' checked' : ''}> calt (simulated${caltOn ? `, ${swapped} swapped` : ''})</label>` : ''}
      </form>
      <svg class="proof" width="${Math.round(width)}" height="${Math.ceil(y + 8)}" role="img" aria-label="Proof of ${escapeHtml(text)}">${svg}</svg>`;
    const input = view.querySelector('[data-proof-text]');
    view.querySelector('[data-proof-form]').addEventListener('submit', (e) => e.preventDefault());
    input.addEventListener('input', () => {
      const pos = input.selectionStart;
      session.canvas.setProofText(input.value);
      flush(); // run the redraw now (Solid holds effects to a microtask), so the focus lands on the new input
      // The proof redraws from scratch: keep typing where it was.
      const again = view.querySelector('[data-proof-text]');
      again.focus(); again.setSelectionRange(pos, pos);
    });
    if (!session.state.proofText) input.placeholder = text;
    const calt = view.querySelector('[data-proof-calt]');
    if (calt) calt.addEventListener('change', () => session.canvas.setProofFeature('calt', calt.checked));
    bindOpen(view.querySelectorAll('.proof-glyph'));
  }

  // ------------------------------------------------------------ Grid
  function renderGrid(view) {
    const s = session.state;
    const m = masterById(session.font, s.master);
    view.innerHTML = `<div class="scene-grid" role="list" aria-label="Glyphs in ${escapeHtml(m.name)}">${Object.entries(session.font.glyphs).map(([name, g]) => {
      let svg = '';
      try { svg = layerToSVG(session.live(g.layers[s.master], s.master).layer, { metrics: m.metrics, pad: 40, fill: 'currentColor' }); } catch { svg = ''; }
      const u = g.unicodes?.[0] != null ? `U+${g.unicodes[0].toString(16).toUpperCase().padStart(4, '0')}` : '';
      return `<button type="button" role="listitem" class="grid-cell" data-glyph="${escapeHtml(name)}" aria-pressed="${name === s.glyph}" title="${escapeHtml(name)}: click to select, double-click or Enter to open">${svg}<span class="grid-name">${escapeHtml(name)}</span><span class="grid-code">${u}</span></button>`;
    }).join('')}</div>`;
    bindOpen(view.querySelectorAll('.grid-cell'));
  }

  // ------------------------------------------------------------ Table
  function renderTable(view) {
    const masters = session.font.masters;
    const rows = tableRows(session.font);
    const head = `<tr><th scope="col">Glyph</th><th scope="col">Unicode</th><th scope="col">Width ${masters.map((m) => escapeHtml(m.name)).join(' / ')}</th><th scope="col">Nodes</th><th scope="col">Compatible</th><th scope="col">Components</th><th scope="col">Live treatments</th></tr>`;
    const body = rows.map((r) => `<tr data-glyph="${escapeHtml(r.name)}" tabindex="0" aria-selected="false"${r.empty ? ' class="empty"' : ''}>
      <th scope="row">${escapeHtml(r.name)}</th><td class="num">${escapeHtml(r.unicodes.join(' ')) || '—'}</td>
      <td class="num">${r.widths.map((x) => (x == null ? '—' : Math.round(x))).join(' / ')}</td>
      <td class="num">${r.empty ? 'empty' : r.nodes.join(' / ')}</td>
      <td>${r.compatible ? '<span class="ok">✓ yes</span>' : `<span class="warn" title="${escapeHtml(r.problem ?? '')}">✕ no</span>`}</td>
      <td>${escapeHtml(r.components.join(', ')) || '<span class="muted">none</span>'}</td>
      <td>${escapeHtml(r.treatments.join(', ')) || '<span class="muted">none</span>'}</td></tr>`).join('');
    view.innerHTML = `<div class="scene-table-wrap"><table class="scene-table" aria-label="Glyphs: click a row to select, double-click or Enter to open"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
    bindOpen(view.querySelectorAll('tr[data-glyph]'));
  }

  /** Click selects the glyph; double-click or Enter opens it in the Letter scene. */
  function bindOpen(els) {
    for (const el of els) {
      el.addEventListener('click', () => {
        if (el.dataset.master && el.dataset.master !== session.state.master) session.canvas.setMaster(el.dataset.master);
        session.canvas.setGlyph(el.dataset.glyph);
      });
      el.addEventListener('dblclick', () => open(el.dataset.glyph));
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); open(el.dataset.glyph); } });
    }
  }
  function open(name) {
    session.canvas.setGlyph(name);
    // From the split half, the glyph opens in the main half, which keeps its editing scene if it has one.
    if (session.state.split && session.state.focus === 'split') {
      session.canvas.setFocus('main');
      if (sceneById(session.state.scene).canvas) return;
    }
    session.canvas.setScene('letter');
  }

  return { update, render, get lineText() { return lineText; } };
}

const r1 = (n) => Math.round(n * 10) / 10;

/** A run's advance in font units: a glyph's width, a space's (the font's space glyph, or 250), a missing box. */
function advance(font, run, master) {
  if (run.glyph) return font.glyphs[run.glyph].layers[master]?.width ?? 0;
  if (run.space) return font.glyphs.space?.layers[master]?.width ?? 250;
  if (run.missing) return 560;
  return 0;
}

/** Break runs into lines no wider than width, at spaces where it can, and at every newline. */
export function wrapRuns(runs, adv, width) {
  const lines = [];
  let line = [], x = 0, lastSpace = -1;
  for (const run of runs) {
    if (run.newline) { lines.push(line); line = []; x = 0; lastSpace = -1; continue; }
    const a = adv(run);
    const isSpace = run.space || run.glyph === 'space';
    // A space that would overflow ends the line and is dropped.
    if (isSpace && x + a > width && line.length) { lines.push(line); line = []; x = 0; lastSpace = -1; continue; }
    if (x + a > width && line.length) {
      if (lastSpace >= 0) {
        const rest = line.slice(lastSpace + 1);
        lines.push(line.slice(0, lastSpace));
        line = rest; x = rest.reduce((n, r) => n + adv(r), 0);
      } else { lines.push(line); line = []; x = 0; }
      lastSpace = -1;
    }
    if (isSpace) lastSpace = line.length;
    line.push(run); x += a;
  }
  if (line.length) lines.push(line);
  return lines;
}
