// A short stable hash (FNV-1a) of a skill file's text, so accepting a skill
// proposal can tell the file changed since it was proposed. Its own module, with
// no imports, so the files service can use it without importing the skill checks.

export function textHash(text) {
  if (text == null) return null;
  let h = 0x811c9dc5;
  const t = String(text);
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
