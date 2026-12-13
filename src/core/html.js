// Text placed into HTML or SVG markup.

/** @type {Record<string, string>} */
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/**
 * Escape &, <, > and " so text is safe inside markup and quoted attributes.
 * @param {unknown} s
 */
export function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ENTITIES[c]);
}
