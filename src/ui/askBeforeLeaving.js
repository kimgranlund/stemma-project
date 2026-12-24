// The browser's own question before the page goes away with unsaved work (docs/design/stemma-project-folder.md, decision
// of 23 December 2026). It asks exactly while the File menu's mark says "Unsaved changes" or "Not saved yet": both read
// files.dirty(), as the refusals of open and new do. The words of the question are the browser's, and it asks only a
// person who has used the page. A linked folder that a save did not reach counts as unsaved too.
//
// The listener is on the window only while there is something to lose, as MDN and web.dev advise, because it can keep a
// page out of the back/forward cache: https://developer.mozilla.org/en-US/docs/Web/API/Window/beforeunload_event and
// https://web.dev/articles/bfcache (both read 23 December 2026).

/**
 * @param {{ session: { subscribe: (fn: () => void) => () => void }, dirty: () => boolean, win?: EventTarget }} options
 * @returns {{ dispose: () => void }}
 */
export function mountAskBeforeLeaving({ session, dirty, win = window }) {
  const ac = new AbortController();
  /** Ends the listener that is on now; null while none is. @type {AbortController | null} */
  let on = null;
  // Asked again as the page goes: what was unsaved at the last event may be saved by now.
  const ask = (/** @type {Event} */ e) => { if (dirty()) e.preventDefault(); };
  function update() {
    if (dirty() === !!on) return;
    if (on) { on.abort(); on = null; return; }
    on = new AbortController();
    win.addEventListener('beforeunload', ask, { signal: on.signal });
  }
  ac.signal.addEventListener('abort', session.subscribe(update), { once: true });
  ac.signal.addEventListener('abort', () => on?.abort(), { once: true });
  update();
  return { dispose: () => ac.abort() };
}
