// Text placed into HTML or SVG markup.

/** Escape &, <, > and " so text is safe inside markup and quoted attributes. */
export function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
