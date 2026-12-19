// Keyboard focus through a move of the element that holds it, for browsers without Element.moveBefore (WebKit 27.2,
// checked 19 December 2026; #638). Solid moves the rows of a keyed list with moveBefore where there is one, which keeps
// focus (src/vendor/solid/web/web.js), and otherwise takes the row out and puts it back, which drops focus to the page.

/**
 * Give proto a moveBefore that puts focus back, where the browser has none. Focus is the only state it keeps: a frame
 * reloads and an animation starts again, as they did.
 * @param {any} proto Element.prototype
 */
export function keepFocusOnMove(proto) {
  if ('moveBefore' in proto) return;
  /** @this {Element} @param {Element} node @param {Node | null} before */
  proto.moveBefore = function moveBefore(node, before) {
    const page = this.ownerDocument, held = /** @type {HTMLElement | null} */ (page.activeElement);
    this.insertBefore(node, before);
    if (held && page.activeElement !== held && node.contains(held)) held.focus({ preventScroll: true });
  };
}
