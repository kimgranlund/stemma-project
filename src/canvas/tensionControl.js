// The tension slider: when the selection is one curve (one of its handles, or
// its two nodes), a slider over the canvas sets both handle tensions of that
// segment. Moving it previews setTension (the same op the agent and the CLI
// use) with nothing in history; releasing commits once; Escape puts the curve
// back. Nodes and handle directions never move. A curve without a Tunni point
// (parallel handles) shows why and offers no slider.

import { runOnGlyph } from '../core/compose.js';
import { tensionTarget } from './selectionActions.js';

const fmt = (n) => (Math.round(n * 100) / 100).toFixed(2);

/**
 * @param {{ session: any, root: HTMLElement, onStatus?: (s: any) => void, signal?: AbortSignal }} o
 */
export function mountTensionControl({ session, root, onStatus, signal }) {
  root.innerHTML = '<label><span data-label></span> <input type="range" min="0.3" max="1" step="0.01" aria-label="Handle tension"></label><output></output>';
  const input = /** @type {HTMLInputElement} */ (root.querySelector('input'));
  const label = /** @type {HTMLElement} */ (root.querySelector('[data-label]'));
  const out = /** @type {HTMLOutputElement} */ (root.querySelector('output'));
  let target = null; // { segment, tensions, glyph, master }
  let previewing = false;

  function step(v) { return { op: 'setTension', args: { segments: [target.segment], tension: v } }; }

  function preview() {
    if (!target) return;
    const v = Number(input.value);
    out.value = fmt(v);
    try {
      const r = runOnGlyph(session.registry, session.glyph, session.state.master, step(v), { allMasters: session.state.allMasters || undefined });
      previewing = true;
      session.canvas.preview(r.glyph);
    } catch (err) { onStatus?.({ error: err.message }); }
  }

  /** End the gesture: commit when the value moved, else drop the preview. Focus goes back to the canvas. */
  function commit() {
    if (!target || !previewing) return;
    previewing = false;
    const v = Number(input.value);
    if (Math.abs(v - start) < 1e-9) session.canvas.preview(null);
    else onStatus?.({ warnings: session.canvas.commitSteps([step(v)], 'Set tension').warnings });
    input.blur();
  }
  let start = 0; // the slider's value when the gesture began

  function cancel() {
    if (!previewing) return;
    previewing = false;
    session.canvas.preview(null);
    if (target) { input.value = String(start); out.value = `${fmt(target.tensions[0])} / ${fmt(target.tensions[1])}`; }
  }

  input.addEventListener('pointerdown', () => { if (!previewing) start = Number(input.value); }, { signal });
  input.addEventListener('focus', () => { if (!previewing) start = Number(input.value); }, { signal });
  input.addEventListener('input', preview, { signal });
  // A release on the starting value fires no change event: pointerup and blur end the gesture too.
  input.addEventListener('change', commit, { signal });
  input.addEventListener('pointerup', commit, { signal });
  input.addEventListener('blur', commit, { signal });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); input.blur(); } }, { signal });

  return {
    /** Follow the selection: show, refill or hide the slider. Never during its own preview. */
    update() {
      const s = session.state;
      const t = s.scene === 'letter' || s.scene === 'line' || s.scene === 'masters' ? tensionTarget(session.layer, s.selection) : null;
      // Still tuning the same curve: leave the slider alone. Anything else ends the preview first.
      if (previewing && t && target && 'segment' in t && t.segment === target.segment) return;
      cancel();
      if (!t) { target = null; root.hidden = true; return; }
      root.hidden = false;
      if ('error' in t) {
        target = null;
        label.textContent = t.error;
        input.hidden = true; out.value = '';
        return;
      }
      target = t;
      input.hidden = false;
      label.textContent = `Tension ${t.segment}`;
      input.value = String((t.tensions[0] + t.tensions[1]) / 2);
      out.value = `${fmt(t.tensions[0])} / ${fmt(t.tensions[1])}`;
    },
  };
}
