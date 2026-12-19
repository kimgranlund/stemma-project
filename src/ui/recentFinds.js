// The Find pane's recent lines (docs/design/screen-layout.md, 2026-12-18): the last finds run there, newest first, as rows
// that fill the field, like the examples below them. The lines are the session's (canvas.addRecentFinds) and are kept with
// the project (src/store/savedView.js).
//
//   mountRecentFinds(o)   draws the section on its box in index.html, and again when the lines change

/**
 * @param {{ ui: any, box: HTMLElement, fill: (line: string) => void, signal: AbortSignal }} o fill puts a line in the field
 */
export function mountRecentFinds({ ui, box, fill, signal }) {
  const list = /** @type {HTMLElement} */ (box.querySelector('ul'));
  /** The rows drawn, by line: a line that stays keeps its row. @type {Map<string, HTMLElement>} */
  const drawn = new Map();

  /** @param {string} line */
  function rowOf(line) {
    const li = box.ownerDocument.createElement('li');
    li.className = 'pane-row';
    li.innerHTML = '<button type="button" class="row-pick"><code class="row-name"></code></button>';
    const button = /** @type {HTMLButtonElement} */ (li.firstElementChild);
    button.title = line;
    /** @type {HTMLElement} */ (button.firstElementChild).textContent = line;
    button.addEventListener('click', () => fill(line), { signal });
    return li;
  }

  const stop = ui.effect(() => ui.recentFinds(), (/** @type {string[]} */ lines) => {
    const focused = /** @type {HTMLElement | null} */ (list.contains(box.ownerDocument.activeElement) ? box.ownerDocument.activeElement : null);
    box.hidden = !lines.length;
    for (const [line, li] of drawn) if (!lines.includes(line)) { li.remove(); drawn.delete(line); }
    lines.forEach((line, i) => {
      let li = drawn.get(line);
      if (!li) drawn.set(line, (li = rowOf(line)));
      if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null);
    });
    // A find that ends while a row has focus can move that row, or take it off the end of the list.
    if (focused && box.ownerDocument.activeElement !== focused) (focused.isConnected ? focused : /** @type {HTMLElement | null} */ (list.lastElementChild?.firstElementChild))?.focus();
  });
  signal.addEventListener('abort', stop, { once: true });
}
