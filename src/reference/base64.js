// Bytes as base64 text and back, for a picture sent as text: a Messages API or MCP image block, a report.
// Here, the lowest folder that makes pictures, so the chat's images (src/agent/images.js, which exports
// these too) and the MCP server's picture tool (src/doors/pictureTool.js) share one copy.

/**
 * Bytes as base64, with no line breaks (the API refuses them). btoa and atob are in browsers and Node 22.
 * @param {Uint8Array} bytes
 */
export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * base64 text back to bytes.
 * @param {string} text
 */
export function fromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
