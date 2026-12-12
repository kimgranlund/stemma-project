// Deep-freeze a font (or any record) for tests, so a test fails the moment code
// writes to a committed record (.claude/rules/state.md, P4).

/**
 * Freeze v and everything reachable from it. Typed arrays and Maps keep their own contents.
 * @template T
 * @param {T} v
 * @returns {T}
 */
export function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v) && !ArrayBuffer.isView(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}
