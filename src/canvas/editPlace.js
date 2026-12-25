// A drag's edit at the place it began (src/core/editPlace.js). One that is let go once another glyph or master is in view
// still writes where it began, through the edit tool, which names both; the gesture itself runs on what is in view (#963).

import { runStepsOnGlyph } from '../core/compose.js';
import { layerInView, sourceTargets } from '../core/model.js';
import { editPlace, nameAt, samePlace } from '../core/editPlace.js';

/**
 * Run fn after an undo or a redo, whoever made it. The state tells them from a new step: they move steps on and off the one
 * redo list, where every other step begins a new list.
 * @param {any} session @param {() => void} fn @param {AbortSignal | undefined} signal
 */
export function onStepBack(session, fn, signal) {
  let list = session.state.redoStack, length = list.length;
  const deaf = session.subscribe(() => {
    const now = session.state.redoStack, moved = now === list && now.length !== length;
    list = now;
    length = now.length;
    if (moved) fn();
  });
  signal?.addEventListener('abort', deaf, { once: true });
}

/**
 * Commit a drag's steps where it began, as one undo step, whatever is in view by now. null, with nothing written, once
 * that glyph or master is gone or another font is open. Throws, as the gesture does, when what the steps name is gone.
 * @param {any} session
 * @param {import('../core/editPlace.js').EditPlace} at
 * @param {{ op: string, args: Record<string, any> }[]} steps
 * @param {string} label
 * @returns {{ warnings: { message: string }[] } | null}
 */
export function commitAt(session, at, steps, label) {
  if (samePlace(at, editPlace(session))) return session.canvas.commitSteps(steps, label);
  const s = session.state, font = session.font;
  const name = nameAt(session, at);
  const glyph = name ? font.glyphs[name] : null;
  if (!layerInView(glyph, at.master)) return null;
  // All masters as the gesture has it: each source that can take the step, where the scope "all" would refuse one that cannot.
  const takes = (/** @type {{ op: string, args: Record<string, any> }} */ step, /** @type {string} */ master) => {
    try { runStepsOnGlyph(session.registry, glyph, master, [step], { allMasters: false, env: { font } }); return true; } catch { return false; }
  };
  const named = steps.flatMap((step) => {
    const masters = s.allMasters ? sourceTargets(glyph).filter((master) => takes(step, master)) : [];
    return (masters.length ? masters : [at.master]).map((master) => ({ ...step, glyph: name, master }));
  });
  const done = session.act('edit', { steps: named, why: `${label}${s.allMasters ? ' (all masters)' : ''}` });
  return { warnings: done.warnings.map((/** @type {string} */ message) => ({ message })) };
}
