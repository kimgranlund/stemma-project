// The scene buttons in the header and the three scenes that are views of the
// font rather than the editing stage: Proof, Grid and Table
// (docs/design/screen-layout.md). Letter, Line and Masters draw on an SVG
// stage in app.js, one per half when the split half edits too; this module
// shows and hides the parts each half's scene needs.
//
// Every switch goes through session.canvas.setScene, the same call the
// "scene" command makes, so a transcript that changes scenes replays.

import { SCENES, sceneById, tableRows, readScenes, writeScenes, proofTextOf, proofGapAt } from '../core/scenes.js';
import { runKerning, explainPair, groupName } from '../core/kerning.js';
import { textToGlyphs, textForNames, cmapOf, textCharacters } from '../core/text.js';
import { applyCalt, caltRule } from '../core/alternates.js';
import { layerToD } from '../core/svgpath.js';
import { standIns } from '../core/interpolate.js';
import { masterById, unitsPerEmOf, layerInView, masterOfTarget, targetLabel } from '../core/model.js';
import { escapeHtml } from '../core/html.js';
import { flush } from './viewState.js';
import { createGridBar } from './gridPrepare.js';
import { redrawScope } from './redraw.js';
import { mountGlyphCells } from './glyphCells.js';
import { turnMarks, showMark } from './presence.js';
import { SAMPLES_POPOVER } from './samplesPopover.js';
import { pageStorage } from '../core/pageStorage.js';


/**
 * Wire the scenes. onShow(half, { resized }) runs after a half's scene changes
 * ('main' or 'split'), or with resized when opening or closing the split
 * changed the main half's width, so the app can fit and redraw that half's stage.
 */
export function mountScenes({ session, root = document, storage = pageStorage(), onShow = () => {} }) {
  const ac = new AbortController(); // P7: dispose() takes every listener and subscription with it
  const { signal } = ac;
  // Proof, Grid and Table are drawn from scratch: their listeners go with the markup they sit on.
  const viewSignal = redrawScope(signal);
  const $ = (id) => root.getElementById(id);
  const saved = readScenes(storage);
  const buttons = $('scenes');
  const lineBar = $('line-bar');
  const lineInput = /** @type {HTMLInputElement} */ ($('line-text'));
  const splitButton = $('split-toggle');
  const area = $('scene-area');
  let lineText = saved.lineText;
  let shown = null;
  let shownSplit = undefined;
  // Two places a view can show: over the stage in the main half, and in the split half.
  const panes = { main: { el: $('scene-view'), key: '', font: null }, split: { el: $('split-view'), key: '', font: null } };

  buttons.innerHTML = SCENES.map((s) => `<button type="button" data-scene="${s.id}" aria-pressed="false" title="${escapeHtml(s.title)}">${escapeHtml(s.label)}</button>`).join('');
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (buttons.querySelectorAll('[data-scene]'))) b.onclick = () => session.canvas.setScene(b.dataset.scene);
  splitButton.onclick = () => session.canvas.setSplit(session.state.split ? null : 'proof');
  /** @type {(half: 'main' | 'split', o?: { resized?: boolean }) => void} */
  const show = onShow;
  // A press anywhere in a half focuses it: the scene buttons then change that half.
  $('canvas-wrap').addEventListener('pointerdown', () => session.canvas.setFocus('main'), { capture: true, signal });
  $('split-half').addEventListener('pointerdown', () => session.canvas.setFocus('split'), { capture: true, signal });
  $('split-half').addEventListener('focusin', () => session.canvas.setFocus('split'), { signal });

  // The saved scene and texts come back before the first draw.
  if (saved.proofText) session.canvas.setProofText(saved.proofText);
  if (!saved.proofFeatures.calt) session.canvas.setProofFeature('calt', false);
  if (saved.scene !== 'letter') session.canvas.setScene(saved.scene);
  if (saved.split) { session.canvas.setSplit(saved.split); session.canvas.setFocus(saved.focus); }

  // ------------------------------------------------------------ the Line scene's text
  lineBar.addEventListener('submit', (e) => e.preventDefault(), { signal });
  lineInput.addEventListener('input', () => {
    lineText = lineInput.value;
    const runs = textToGlyphs(session.font, lineText);
    const names = runs.filter((r) => r.glyph).map((r) => r.glyph);
    const missing = runs.filter((r) => r.missing).map((r) => r.missing);
    lineInput.setCustomValidity(missing.length ? `Not in this font: ${missing.join(' ')}` : '');
    lineInput.title = missing.length ? `Not in this font: ${missing.join(' ')}` : 'Type a line; /name spells a glyph by name';
    session.canvas.setLine(names.length ? names : null, { text: lineText });
    if (names.length && !names.includes(session.state.glyph)) session.canvas.setGlyph(names[0]);
    save();
  }, { signal });

  function save() { const s = session.state; writeScenes(storage, { scene: s.scene, proofText: s.proofText, lineText, split: s.split, focus: s.focus, proofFeatures: s.proofFeatures }); }

  /** Show the parts the current scene needs. Cheap when nothing changed. */
  function update() {
    const s = session.state;
    const sc = sceneById(s.scene);
    const inSplit = Boolean(s.split) && s.focus === 'split';
    // The buttons show the focused half's scene; every scene, editing ones included, can show in either half.
    const pressed = inSplit ? s.split : sc.id;
    for (const b of /** @type {NodeListOf<HTMLElement>} */ (buttons.querySelectorAll('[data-scene]'))) b.setAttribute('aria-pressed', String(b.dataset.scene === pressed));
    buttons.setAttribute('aria-label', s.split ? `Scene of the ${inSplit ? 'split' : 'main'} half` : 'Scene');
    splitButton.setAttribute('aria-pressed', String(Boolean(s.split)));
    area.classList.toggle('split', Boolean(s.split));
    area.dataset.focus = s.split ? s.focus : '';
    const changed = shown !== sc.id;
    if (changed) {
      shown = sc.id;
      root.getElementById('canvas-wrap').dataset.scene = sc.id;
      panes.main.el.hidden = sc.canvas;
      panes.main.key = '';
    }
    const splitChanged = shownSplit !== s.split;
    const opened = splitChanged && (shownSplit == null) !== (s.split == null);
    if (splitChanged) {
      shownSplit = s.split;
      $('split-half').hidden = !s.split;
      $('split-half').dataset.scene = s.split ?? '';
      $('split-label').textContent = s.split ? sceneById(s.split).label : '';
      panes.split.el.hidden = !s.split || Boolean(sceneById(s.split).canvas);
      panes.split.key = '';
    }
    if (changed || splitChanged) {
      // The Line scene's text shows while either half shows Line (app.js places it in that half).
      const line = sc.id === 'line' || s.split === 'line';
      if (line && lineBar.hidden && root.activeElement !== lineInput) lineInput.value = lineText ?? textForNames(session.font, session.glyphsInView());
      lineBar.hidden = !line;
    }
    save();
    render();
    if (changed || opened) show('main', { resized: !changed });
    if (splitChanged) show('split');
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
    // Every edit makes a new font object. Proof and Table draw again; the Grid's cells draw only what changed.
    const fontChanged = pane.font !== session.font;
    if (fontChanged) { pane.font = session.font; if (sc !== 'grid') pane.key = ''; }
    // The Grid mounts its cells once while it shows: a change of master or of glyph is the cells' own draw, so the
    // scroll position and a cell's keyboard focus stay (Fable's review of PR #477, findings 2 and 7).
    const key = sc === 'grid' ? sc : `${sc}|${s.master}|${s.master.includes('~') ? s.glyph : ''}|${sc === 'proof' ? `${s.proofText}|${s.glyph}|${s.proofGap?.index ?? ''}|${s.proofKerning}|${s.proofFeatures?.calt !== false}|${JSON.stringify(s.proofOccurrence)}|${Math.round(r.width)}x${Math.round(r.height)}` : ''}`;
    if (key !== pane.key) {
      pane.key = key;
      if (sc === 'proof') renderProof(view, r.width, r.height);
      if (sc === 'grid') renderGrid(view);
      if (sc === 'table') renderTable(view);
    } else if (sc === 'grid' && fontChanged) gridBars.get(view)?.(view.querySelector('[data-grid-bar]'));
    drawMarks(view, sc);
    for (const el of view.querySelectorAll('[data-glyph][aria-pressed], tr[data-glyph]')) {
      const on = el.dataset.glyph === s.glyph;
      if (el.tagName === 'TR') el.setAttribute('aria-selected', String(on)); else el.setAttribute('aria-pressed', String(on));
    }
  }

  /** The agent's answer started or ended: draw the presence marks (src/ui/presence.js) again where they show, and nothing else. */
  function answerChanged() {
    const s = session.state;
    drawMarks(panes.main.el, s.scene);
    if (s.split) drawMarks(panes.split.el, s.split);
  }

  /** Draw a view's presence marks: the Grid's cells draw their own, and a Table's row is marked by its glyph's id. */
  function drawMarks(/** @type {HTMLElement} */ view, /** @type {string} */ sc) {
    if (sc === 'grid') gridCells.get(view)?.draw();
    if (sc !== 'table') return;
    const marks = turnMarks(session.state);
    for (const tr of /** @type {NodeListOf<HTMLElement>} */ (view.querySelectorAll('tr[data-id]'))) showMark(tr, marks.of(tr.dataset.id), '');
  }

  // ------------------------------------------------------------ Proof
  function proofText() {
    return proofTextOf(session.font, session.state.proofText, session.glyphsInView());
  }

  function renderProof(view, w, h) {
    const sig = viewSignal(view);
    const font = session.font;
    const text = proofText();
    const runs = textToGlyphs(font, text, cmapOf(font)).map((run, index) => ({ ...run, index }));
    const s = session.state;
    // The picked gap (#72), if the text still has that pair there: a gap is an index into the text.
    const gap = proofGapAt(font, runs, s.proofGap)?.index ?? null;
    // The active occurrence of a recalled sample (#86), while the proof shows that sample's text.
    const occ = s.proofOccurrence && s.proofOccurrence.text === s.proofText ? s.proofOccurrence : null;
    const active = occ && occ.index != null ? occurrenceRun(runs, occ.index) : null;
    const missing = [...new Set(runs.filter((x) => x.missing).map((x) => x.missing))];
    const masters = font.masters;
    // Contextual alternates, simulated as the font's calt rule reads (src/core/alternates.js); the toggle changes the proof only.
    const rule = caltRule(font);
    const caltOn = session.state.proofFeatures?.calt !== false;
    let swapped = 0, shown = runs;
    // Three sizes per master, the largest scaled to the scene's height.
    const big = Math.max(28, Math.min(120, (h - 60) / masters.length * 0.42));
    const sizes = [big, Math.max(18, Math.round(big * 0.45)), 14];
    const width = Math.max(120, w - 32);
    const upm = unitsPerEmOf(font);
    let y = 0, svg = '', gaps = '';
    // An intermediate layer in view (#251) draws the glyph in view, with its own advance, in its master's
    // row, labelled with the layer; every other glyph stays on the master, as kerning does.
    const parent = masterOfTarget(s.master);
    const sub = s.master !== parent ? { glyph: s.glyph, layer: layerInView(font.glyphs[s.glyph], s.master) } : null;
    for (const m of masters) {
      const here = sub?.layer && m.id === parent ? sub : null;
      const layerOf = (name) => (here && name === here.glyph ? here.layer : font.glyphs[name].layers[m.id]);
      // The glyph in view on its intermediate layer is drawn as that layer (its components as the font draws them there).
      const live = (name) => { try { return session.live(layerOf(name), here && name === here.glyph ? s.master : m.id).layer; } catch { return layerOf(name); } };
      // A base that cannot be blended at that layer is drawn as in its master: the row says so.
      let why = '';
      if (here) try { why = standIns(session.live(here.layer, s.master).problems); } catch { /* drawn below as the stored layer */ }
      svg += `<text class="proof-master" x="0" y="${y + 14}">${escapeHtml(here ? `${targetLabel(font, s.master)}${why ? ` · ${why}` : ''}` : m.name)}${why ? `<title>${escapeHtml(why)}</title>` : ''}</text>`;
      y += 22;
      // Contextual alternates first (one glyph for one, so a run keeps its index), then kerning on what is drawn.
      /** @type {(typeof runs[number] & { input?: string })[]} */
      const drawn = rule ? applyCalt(font, runs, { master: m.id, enabled: caltOn, rule }).runs : runs;
      if (m.id === parent) shown = drawn; // the gap readout names the pair as drawn, after calt
      if (m === masters[0]) swapped = drawn.filter((r) => r.input).length; // the label counts the first master; the rule is the same in every master
      // Kerning by the same resolver as the export, added once between neighbours on one line.
      const kern = s.proofKerning ? runKerning(m, drawn) : drawn.map(() => 0);
      for (const size of sizes) {
        const k = size / upm;
        // Gap targets at the two larger sizes; only the largest takes Tab, so a long text is not
        // hundreds of tab stops. The smallest size is too small to aim at between letters.
        const targets = size !== sizes[2], tab = size === sizes[0];
        for (const line of proofLines(font, drawn, m.id, kern, k, width, here)) {
          y += size * 0.82; // about the cap height above the baseline
          for (const { run, x, adv, gapX, next } of line) {
            if (run.index === active) svg += `<rect class="proof-occurrence" x="${r1(x)}" y="${r1(y + Math.max(2, size * 0.06))}" width="${r1(adv)}" height="${r1(Math.max(2, size * 0.04))}"/>`;
            if (run.glyph) {
              const d = layerToD(live(run.glyph));
              const alt = run.input ? ` data-input="${escapeHtml(run.input)}"` : '';
              const why = run.input ? ` · calt: ${escapeHtml(run.input)} becomes ${escapeHtml(run.glyph)} (simulated)` : '';
              svg += `<path class="proof-glyph${run.input ? ' proof-alt' : ''}" data-glyph="${escapeHtml(run.glyph)}"${alt} data-master="${escapeHtml(m.id)}" transform="translate(${r1(x)} ${r1(y)}) scale(${k} ${-k})" d="${d}"><title>${escapeHtml(run.glyph)} · ${escapeHtml(m.name)}${why}</title></path>`;
            } else if (run.missing) {
              svg += `<rect class="proof-missing" x="${r1(x + 40 * k)}" y="${r1(y - 700 * k)}" width="${r1(adv - 80 * k)}" height="${r1(700 * k)}"><title>${escapeHtml(run.missing)} is not in this font</title></rect>`;
            }
            // The gap after this glyph, where the next glyph's origin is: a narrow target to pick it.
            if (gapX != null) {
              const gx = r1(gapX), top = r1(y - size * 0.82), h = r1(size * 1.02), tw = r1(Math.max(8, Math.min(14, size * 0.12)));
              const label = `Gap between ${run.glyph} and ${next} · ${m.name}`;
              const picked = run.index === gap && m.id === parent;
              if (run.index === gap) gaps += `<line class="proof-gap-caret${picked ? '' : ' other'}" x1="${gx}" y1="${top}" x2="${gx}" y2="${r1(top + h)}"/>`;
              if (targets) gaps += `<rect class="proof-gap" data-gap="${run.index}" data-master="${escapeHtml(m.id)}" x="${r1(gx - tw / 2)}" y="${top}" width="${tw}" height="${h}" ${tab ? `tabindex="0" role="button" aria-pressed="${picked}" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"'}><title>${escapeHtml(label)}</title></rect>`;
            }
          }
          y += size * 0.3;
        }
      }
      y += 12;
    }
    view.innerHTML = `
      <form class="proof-bar" data-proof-form>
        <input data-proof-text aria-label="Proof text" spellcheck="false" autocomplete="off" placeholder="Type to proof; /name spells a glyph by name" value="${escapeHtml(session.state.proofText ?? '')}">
        <button type="button" class="link-btn small" data-proof-kerning aria-pressed="${s.proofKerning}" title="Draw the proof with kerning, or without it to compare. The kerning itself does not change.">Kerning</button>
        <button type="button" class="link-btn small" data-proof-samples popovertarget="${SAMPLES_POPOVER}" title="Samples: saved proof texts, compared with the exact bytes of a build"><span class="icon icon-quotes" aria-hidden="true"></span>Samples</button>
        <span class="muted small">${masters.map((m) => escapeHtml(m.name)).join(', ')}${missing.length ? ` · not in this font: ${escapeHtml(missing.join(' '))}` : ''}</span>
        ${rule ? `<label title="Simulates the font's contextual alternates rule as export writes it; the font is not changed"><input type="checkbox" data-proof-calt${caltOn ? ' checked' : ''}> calt (simulated${caltOn ? `, ${swapped} swapped` : ''})</label>` : ''}
      </form>
      ${occ ? occurrenceBarHtml(occ) : ''}
      ${gap != null ? `<p class="proof-gap-readout small" data-proof-readout>${proofGapReadout(font, shown[gap].glyph, shown[gap + 1].glyph, parent)}</p>` : ''}
      <svg class="proof" width="${Math.round(width)}" height="${Math.ceil(y + 8)}" role="group" aria-label="Proof of ${escapeHtml(text)}">${svg}${gaps}</svg>`;
    const input = view.querySelector('[data-proof-text]');
    view.querySelector('[data-proof-form]').addEventListener('submit', (e) => e.preventDefault(), { signal: sig });
    input.addEventListener('input', () => {
      const pos = input.selectionStart;
      session.canvas.setProofText(input.value);
      flush(); // run the redraw now (Solid holds effects to a microtask), so the focus lands on the new input
      // The proof redraws from scratch: keep typing where it was.
      const again = view.querySelector('[data-proof-text]');
      again.focus(); again.setSelectionRange(pos, pos);
    }, { signal: sig });
    if (!session.state.proofText) input.placeholder = text;
    const calt = view.querySelector('[data-proof-calt]');
    if (calt) calt.addEventListener('change', () => session.canvas.setProofFeature('calt', calt.checked), { signal: sig });
    bindOpen(view.querySelectorAll('.proof-glyph'), sig);
    // Picking redraws the proof from scratch: put the focus back on what was used.
    const refocus = (sel) => { flush(); view.querySelector(sel)?.focus(); };
    view.querySelector('[data-proof-kerning]').onclick = () => { session.canvas.setProofKerning(!session.state.proofKerning); refocus('[data-proof-kerning]'); };
    // Stepping is `sample next` and `sample prev`, and the script says so.
    for (const b of view.querySelectorAll('[data-proof-step]')) {
      b.addEventListener('click', () => {
        const by = Number(b.getAttribute('data-proof-step'));
        // A surface that cannot run the sample tool refuses the step and the bar stays, saying why (src/surfaces/).
        const refused = session.toolRefusal?.('sample');
        if (refused) { b.title = refused.message; return; }
        // The sample can be gone under the bar (deleted elsewhere): then the bar goes too.
        session.act('sample', { action: by > 0 ? 'next' : 'prev' }).catch(() => session.canvas.setProofOccurrence(null));
        refocus(`[data-proof-step="${by}"]`);
      }, { signal: sig });
    }
    for (const el of view.querySelectorAll('.proof-gap')) {
      const pick = () => {
        const i = Number(el.dataset.gap), m = el.dataset.master;
        // The same gap in the same master again clears it; in another master it moves there.
        // Kerning is kept per master: a gap in the row of the intermediate layer in view keeps that layer in view.
        const same = session.canvas.proofGap()?.index === i && m === masterOfTarget(session.state.master);
        if (m !== masterOfTarget(session.state.master)) session.canvas.setMaster(m);
        session.canvas.setProofGap(same ? null : i);
        refocus(`.proof-gap[data-gap="${i}"][data-master="${CSS.escape(m)}"][tabindex]`);
      };
      el.addEventListener('click', pick, { signal: sig });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }, { signal: sig });
    }
  }

  // ------------------------------------------------------------ Grid
  // The glyph-set bar over the Grid (src/ui/gridPrepare.js), one per half, so a Grid in the main
  // half and one in the split each keep their own field and preview.
  const gridBars = new WeakMap();
  // The Grid's cells (src/ui/glyphCells.js), one set per half, mounted when the Grid is drawn for a master and kept
  // across edits: an edit redraws only the cells in view whose drawing changed.
  /** @type {WeakMap<Element, { draw: () => void }>} */
  const gridCells = new WeakMap();
  function renderGrid(view) {
    const sig = viewSignal(view);
    view.innerHTML = '<div class="grid-bar" data-grid-bar></div><div class="scene-grid" data-grid-cells></div>';
    gridCells.set(view, mountGlyphCells({
      session, host: view.querySelector('[data-grid-cells]'), scroller: view, kind: 'grid',
      label: () => `Glyphs in ${masterById(session.font, masterOfTarget(session.state.master))?.name ?? ''}`,
      select: (name) => session.canvas.setGlyph(name), open, signal: sig,
    }));
    if (!gridBars.has(view)) gridBars.set(view, createGridBar({ session, signal }));
    gridBars.get(view)(view.querySelector('[data-grid-bar]'));
  }

  // ------------------------------------------------------------ Table
  function renderTable(view) {
    const sig = viewSignal(view);
    const masters = session.font.masters;
    const rows = tableRows(session.font);
    const head = `<tr><th scope="col">Glyph</th><th scope="col">Unicode</th><th scope="col">Width ${masters.map((m) => escapeHtml(m.name)).join(' / ')}</th><th scope="col">Nodes</th><th scope="col">Compatible</th><th scope="col">Components</th><th scope="col">Live treatments</th></tr>`;
    const body = rows.map((r) => `<tr data-glyph="${escapeHtml(r.name)}" data-id="${escapeHtml(session.font.glyphs[r.name].id ?? '')}" tabindex="0" aria-selected="false"${r.empty ? ' class="empty"' : ''}>
      <th scope="row"><span class="row-name">${escapeHtml(r.name)}</span></th><td class="num">${escapeHtml(r.unicodes.join(' ')) || '—'}</td>
      <td class="num">${r.widths.map((x) => (x == null ? '—' : Math.round(x))).join(' / ')}</td>
      <td class="num">${r.empty ? 'empty' : r.nodes.join(' / ')}</td>
      <td>${r.compatible ? '<span class="ok">✓ yes</span>' : `<span class="warn" title="${escapeHtml(r.problem ?? '')}">✕ no</span>`}</td>
      <td>${escapeHtml(r.components.join(', ')) || '<span class="muted">none</span>'}</td>
      <td>${escapeHtml(r.treatments.join(', ')) || '<span class="muted">none</span>'}</td></tr>`).join('');
    view.innerHTML = `<div class="scene-table-wrap"><table class="scene-table" aria-label="Glyphs: click a row to select, double-click or Enter to open"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
    bindOpen(view.querySelectorAll('tr[data-glyph]'), sig);
  }

  /**
   * Click selects the glyph; double-click or Enter opens it in the Letter scene.
   * @param {Iterable<HTMLElement>} els
   * @param {AbortSignal} sig  the signal of the view the elements were drawn in
   */
  function bindOpen(els, sig) {
    for (const el of els) {
      el.addEventListener('click', () => {
        if (el.dataset.master && el.dataset.master !== masterOfTarget(session.state.master)) session.canvas.setMaster(el.dataset.master);
        session.canvas.setGlyph(el.dataset.glyph);
      }, { signal: sig });
      el.addEventListener('dblclick', () => open(el.dataset.glyph), { signal: sig });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); open(el.dataset.glyph); } }, { signal: sig });
    }
  }
  function open(name) {
    session.canvas.setGlyph(name);
    const s = session.state;
    const inSplit = Boolean(s.split) && s.focus === 'split';
    // The glyph opens in the other half when that half edits, which keeps its scene and this view.
    const other = inSplit ? s.scene : s.split;
    if (other && sceneById(other).canvas) { session.canvas.setFocus(inSplit ? 'main' : 'split'); return; }
    // Otherwise from the split half it opens in the main half's Letter, and in the main half it becomes Letter.
    if (inSplit) session.canvas.setFocus('main');
    session.canvas.setScene('letter');
  }

  return { update, render, answerChanged, get lineText() { return lineText; }, dispose: () => ac.abort() };
}

const r1 = (n) => Math.round(n * 10) / 10;

const SCOPE_WORDS = { exact: 'exception (glyph pair)', glyphGroup: 'glyph and group', groupGlyph: 'group and glyph', groupGroup: 'group pair' };

/** One line under the proof bar for the picked gap in the master in view: the value and the record it comes from. Pure. */
export function proofGapReadout(font, left, right, masterId) {
  const m = font.masters.find((x) => x.id === masterId) ?? font.masters[0];
  const e = explainPair(m.kerning, m.groups, left, right);
  const side = (k) => (k && k.startsWith('public.kern') ? `@${groupName(k)}` : k);
  const from = e.winner ? `from the ${SCOPE_WORDS[e.winner.scope]} ${escapeHtml(side(e.winner.first))} ${escapeHtml(side(e.winner.second))}` : 'no kerning record applies';
  return `<strong>${escapeHtml(left)} | ${escapeHtml(right)}</strong> in ${escapeHtml(m.name)}: ${e.winner ? fmtKern(e.value) : 'not kerned'} · ${from}. <span class="muted">"kerning ${escapeHtml(left)} ${escapeHtml(right)}" shows every candidate.</span>`;
}

const fmtKern = (v) => (v < 0 ? `−${Math.abs(v)}` : String(v));

/** A run's advance in font units: a glyph's width, a space's (the font's space glyph, or 250), a missing box. */
function advance(font, run, master, inView = null) {
  if (run.glyph && inView && run.glyph === inView.glyph) return inView.layer.width ?? 0;
  if (run.glyph) return font.glyphs[run.glyph].layers[master]?.width ?? 0;
  if (run.space) return font.glyphs.space?.layers[master]?.width ?? 250;
  if (run.missing) return 560;
  return 0;
}

/** The run of a text's character index (newlines are runs but not characters), or null. Pure. */
export function occurrenceRun(runs, index) {
  let c = -1;
  for (const run of runs) {
    if (run.newline) continue;
    c += 1;
    if (c === index) return run.index;
  }
  return null;
}

/** "E, 3 of 3": the active character and where it is among the text's characters, as HTML. Pure. */
function occurrenceLabel(text, index) {
  const chars = textCharacters(text);
  if (index == null || chars[index] == null) return `no active letter yet, ${chars.length} in all`;
  return `${escapeHtml(chars[index])}, ${index + 1} of ${chars.length}`;
}

/** The line under the proof bar for a recalled sample: its name, the active letter, Previous and Next. Pure. */
export function occurrenceBarHtml(occ) {
  return `<p class="proof-occurrence-bar small" data-proof-occurrence><span>Sample <strong>${escapeHtml(occ.sample)}</strong>: ${occurrenceLabel(occ.text, occ.index)}</span>
        <button type="button" class="link-btn" data-proof-step="-1" aria-label="Previous occurrence">‹ Previous</button>
        <button type="button" class="link-btn" data-proof-step="1" aria-label="Next occurrence">Next ›</button></p>`;
}

/**
 * Proof lines laid out in pixels: [[{ run, x, adv, gapX, next }]]. kern[i] (font units, from runKerning)
 * is added to run i's advance once, and only when run i + 1 follows it on the same line, so the
 * next glyph's origin, the gap target (gapX, between two glyphs) and wrapping all use one position.
 * Pure: the Proof scene draws from it and tests read it.
 */
export function proofLines(font, runs, master, kern, k, width, inView = null) {
  return wrapRuns(runs, (run) => (advance(font, run, master, inView) + kern[run.index]) * k, width).map((line) => {
    let x = 0;
    return line.map((run, j) => {
      const nextRun = line[j + 1];
      const joined = nextRun && nextRun.index === run.index + 1;
      const adv = (advance(font, run, master, inView) + (joined ? kern[run.index] : 0)) * k;
      const out = { run, x, adv, gapX: joined && run.glyph && nextRun.glyph ? x + adv : null, next: nextRun?.glyph ?? null };
      x += adv;
      return out;
    });
  });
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
