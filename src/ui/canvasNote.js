// A message over the canvas that is no problem: what a save kept in originals/ and what a zip holds (docs/design/originals.md,
// "What is told"), and for a few seconds what Copy and Paste of an outline did (src/canvas/selectTool.js). It shows in every scene, Proof, Grid and Table too, where the status line does not, and is not counted
// by the bell or listed in Problems. It looks as the problem notice does, without the warning mark, View and Report.

/**
 * show(text) puts it up in place of the one before; show('') takes it away. It stays until the person closes it, or for ms when the message is
 * one that need not wait for them. One that waits comes back when such a passing one goes, by its time or its button, and its live region is
 * off as it does, so that a screen reader need not read it twice. Escape closes it from inside, and the focus goes back to where it came from.
 * @param {{ root?: Document }} [opts]
 */
export function mountCanvasNote({ root = document } = {}) {
  const ac = new AbortController(); // P7
  const { signal } = ac;
  // The host is a live region that is always there: a screen reader says what is added to it, not one that appears whole.
  const host = /** @type {HTMLElement | null} */ (root.querySelector('#canvas-note'));
  if (!host) return { show() {}, hide() {}, dispose() {} }; // the message is in the save's result too, so a page without it still opens
  const note = /** @type {HTMLElement} */ (host.firstElementChild), text = /** @type {HTMLElement} */ (note.querySelector('[data-text]'));
  /** @type {HTMLElement | null} */
  let from = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let waiting = '', passing = false; // the message that waits for the person, and whether one that does not stands in its place
  const held = () => note.matches(':hover, :focus-within');
  function hide() {
    clearTimeout(timer);
    waiting = '';
    passing = false;
    const back = note.contains(root.activeElement) ? from : null;
    note.hidden = true;
    text.textContent = '';
    host?.removeAttribute('aria-live');
    back?.focus();
  }
  /** The message that shows goes: a passing one gives its place back to the one that waits, which was read out when it came. */
  function close() {
    if (!passing || !waiting) { hide(); return; }
    clearTimeout(timer);
    passing = false;
    host?.setAttribute('aria-live', 'off');
    text.textContent = waiting;
    timer = setTimeout(() => host?.removeAttribute('aria-live'), 1000);
  }
  /** @param {string} message @param {{ ms?: number }} [opts] */
  function show(message, { ms } = {}) {
    if (!message) { hide(); return; }
    clearTimeout(timer);
    passing = !!ms;
    if (!ms) waiting = message;
    host?.removeAttribute('aria-live');
    note.hidden = false;
    text.textContent = message;
    const wait = () => { timer = setTimeout(() => (held() ? wait() : close()), ms); };
    if (ms) wait();
  }
  note.addEventListener('focusin', (e) => { if (!note.contains(/** @type {Node | null} */ (e.relatedTarget))) from = /** @type {HTMLElement | null} */ (e.relatedTarget); }, { signal });
  note.addEventListener('click', (e) => { if (/** @type {HTMLElement} */ (e.target).closest('[data-act="dismiss"]')) close(); }, { signal });
  note.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  return { show, hide, dispose: () => ac.abort() };
}
