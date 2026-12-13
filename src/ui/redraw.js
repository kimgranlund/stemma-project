// Listeners on markup that is thrown away and drawn again (P7; recipe in src/ui/INSTRUCTIONS.md).
// Hanging them off a mount's own signal keeps one entry per listener alive until the mount goes,
// so a view that redraws on every keystroke would hold every detached node it ever drew. Instead
// each redrawn subtree gets its own signal: drawing it again aborts the last one, and the
// parent's abort takes them all.

/**
 * @param {AbortSignal} parent  the mount's signal
 * @returns {(key: object) => AbortSignal}  call once per redraw of `key` (usually the host element)
 */
export function redrawScope(parent) {
  /** @type {WeakMap<object, AbortController>} */
  const live = new WeakMap();
  return (key) => {
    live.get(key)?.abort();
    const ac = new AbortController();
    live.set(key, ac);
    if (parent.aborted) ac.abort();
    // Removed again when this subtree is redrawn, so the parent holds one entry per live subtree.
    else parent.addEventListener('abort', () => ac.abort(), { once: true, signal: ac.signal });
    return ac.signal;
  };
}

/**
 * A child of `parent`: aborts with it, or on its own.
 * @param {AbortSignal} [parent]
 */
export function childController(parent) {
  const ac = new AbortController();
  if (parent?.aborted) ac.abort();
  else parent?.addEventListener('abort', () => ac.abort(), { once: true, signal: ac.signal });
  return ac;
}
