// The names of keys as the person's keyboard has them: the app writes Mac names (⌘K, Cmd-Z), and where the canvas takes
// Ctrl instead of Cmd they read Ctrl-K and Ctrl-Z, and Option reads Alt. Which of the two it is, is the keymap's to say (src/canvas/keymap.js);
// app.js marks the page with it once, before anything is mounted.
//
//   keyText(text)    the text with its key names
//   labelKeys(root)  the same for the page's own markup: the title and the kbd of each [data-keys]

/** Whether the page is marked as one where Ctrl does what Cmd does on a Mac. */
const ctrlKeys = () => Boolean(globalThis.document?.documentElement.hasAttribute('data-ctrl-keys'));

/** @param {string} text @param {boolean} [ctrl] @returns {string} */
export const keyText = (text, ctrl = ctrlKeys()) => (ctrl ? text.replace('Cmd- or Ctrl-', 'Ctrl-').replace(/⌘/g, 'Ctrl-').replace(/\bCmd\b/g, 'Ctrl').replace(/\bOption\b/g, 'Alt') : text);

/** @param {ParentNode} root */
export function labelKeys(root) {
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('[data-keys]'))) {
    el.title = keyText(el.title);
    for (const k of el.querySelectorAll('kbd')) k.textContent = keyText(k.textContent ?? '');
  }
}
