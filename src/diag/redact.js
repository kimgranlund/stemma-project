// Redaction for problem reports (docs/design/problems-and-diagnostics.md).
// Nothing Stemma reports may hold the API key, outline coordinates from tool
// results, or file paths on the person's disk. Capture strips them when an
// error is recorded, and buildReport strips them again from every group it
// includes, so no path into a report skips this file.

const KEY = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /\b(x-api-key|authorization|ANTHROPIC_API_KEY)(\s*[:=]\s*)("?)[^\s",}]+/gi,
];
// Absolute paths on a disk: macOS and Linux home and system folders, Windows drives, file: URLs.
const PATH = /(?:file:\/\/\/?[^\s"'`)\]]+)|(?:\/(?:Users|home|root|private|var|tmp|Volumes|mnt)\/[^\s"'`)\]]+)|(?:\b[A-Za-z]:\\[^\s"'`)\]]+)/g;
const NUM = String.raw`-?\d+(?:\.\d+)?(?:e-?\d+)?`;
// Two or more [x, y] pairs in a row, or two or more {"x":…,"y":…} objects in a row, in text that is not JSON.
const PAIRS = new RegExp(String.raw`\[\s*${NUM}\s*,\s*${NUM}\s*\](?:\s*,\s*\[\s*${NUM}\s*,\s*${NUM}\s*\])+`, 'g');
const XY = new RegExp(String.raw`\{[^{}]*"x"\s*:\s*${NUM}\s*,\s*"y"\s*:\s*${NUM}[^{}]*\}(?:\s*,\s*\{[^{}]*"x"\s*:\s*${NUM}\s*,\s*"y"\s*:\s*${NUM}[^{}]*\})+`, 'g');

/** The key and disk paths out of a string. Outline data stays (see redactResult). */
export function redactText(s) {
  if (typeof s !== 'string') return s;
  let out = s;
  out = out.replace(KEY[0], '[key removed]');
  out = out.replace(KEY[1], (_, name, sep, q) => `${name}${sep}${q}[key removed]`);
  out = out.replace(PATH, '[path]');
  return out;
}

const isPair = (v) => Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number');
const isXY = (v) => v && typeof v === 'object' && !Array.isArray(v) && typeof v.x === 'number' && typeof v.y === 'number';

/** A value with every run of two or more points replaced by "[N points]", and every string redacted. */
export function redactValue(v) {
  if (typeof v === 'string') return redactText(v);
  if (Array.isArray(v)) {
    if (v.length >= 2 && (v.every(isPair) || v.every(isXY))) return `[${v.length} points]`;
    return v.map(redactValue);
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactValue(x)]));
  return v;
}

/**
 * A tool result or error text: the key and paths out, and outline coordinates
 * reduced to counts. Results are usually JSON text (modelTools serialize()), so
 * JSON is parsed and walked; text cut mid-JSON falls back to patterns.
 */
export function redactResult(s) {
  if (typeof s !== 'string') return redactValue(s);
  const t = s.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) {
    try { return JSON.stringify(redactValue(JSON.parse(s))); } catch { /* cut or not JSON: patterns below */ }
  }
  return redactText(s).replace(PAIRS, (m) => `[${(m.match(/\[/g) ?? []).length} points]`).replace(XY, (m) => `[${(m.match(/\{/g) ?? []).length} points]`);
}

/**
 * A command line (a chat call, the script, an ops entry): the key and paths
 * out, and runs of points reduced to "[N points]", so the line no longer
 * replays exactly. Reports use this unless "Include outlines" is ticked, and
 * the GitHub issue text always does.
 */
export function redactOutline(s) {
  if (typeof s !== 'string') return s;
  return redactText(s).replace(PAIRS, (m) => `[${(m.match(/\[/g) ?? []).length} points]`).replace(XY, (m) => `[${(m.match(/\{/g) ?? []).length} points]`);
}
