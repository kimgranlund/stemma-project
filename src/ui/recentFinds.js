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
  const stop = ui.effect(() => ui.recentFinds(), (/** @type {string[]} */ lines) => {
    box.hidden = !lines.length;
    list.replaceChildren(...lines.map((line) => {
      const li = box.ownerDocument.createElement('li');
      li.className = 'pane-row';
      li.innerHTML = '<button type="button" class="row-pick"><code class="row-name"></code></button>';
      const button = /** @type {HTMLButtonElement} */ (li.firstElementChild);
      button.title = line;
      /** @type {HTMLElement} */ (button.firstElementChild).textContent = line;
      button.addEventListener('click', () => fill(line), { signal });
      return li;
    }));
  });
  signal.addEventListener('abort', stop, { once: true });
}
