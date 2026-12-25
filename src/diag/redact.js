// Redaction for problem reports (docs/design/problems-and-diagnostics.md).
// Nothing Stemma reports may hold the API key, outline coordinates from tool
// results, or file paths on the person's disk. Capture strips them when an
// error is recorded, and buildReport strips them again from every group it
// includes, so no path into a report skips this file.

import { SKELETON_NAMES } from '../core/parts.js';

const KEY = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /\b(x-api-key|authorization|ANTHROPIC_API_KEY)(\s*[:=]\s*)("?)[^\s",}]+/gi,
];
// Absolute paths on a disk: macOS and Linux home and system folders, Windows drives, file: URLs.
const PATH = /(?:file:\/\/\/?[^\s"'`)\]]+)|(?:\/(?:Users|home|root|private|var|tmp|Volumes|mnt)\/[^\s"'`)\]]+)|(?:\b[A-Za-z]:\\[^\s"'`)\]]+)/g;
const NUM = String.raw`-?\d+(?:\.\d+)?(?:e[-+]?\d+)?`;
// A coordinate as the agent writes one: a number, a skeleton's expression ("W - stem/2"), or one of either per master
// ({ "Light": 20, "Bold": 55 }). A quote may be escaped, in JSON kept inside a string.
const EXPR = String.raw`(?:[\s\d.+\-*/()]|\b(?:${SKELETON_NAMES.join('|')})\b)+`;
const QUOTE = String.raw`\\*"`;
const VALUE = String.raw`(?:${NUM}|${QUOTE}${EXPR}${QUOTE})`;
const COORD = String.raw`(?:${VALUE}|\{\s*${QUOTE}[^"\\{}]*${QUOTE}\s*:\s*${VALUE}(?:\s*,\s*${QUOTE}[^"\\{}]*${QUOTE}\s*:\s*${VALUE})*\s*\})`;
// [x, y], and [x, y, "o"] for a handle or a smooth node; { "x": …, "y": … } with whatever else it holds.
const PAIR = String.raw`\[\s*${COORD}\s*,\s*${COORD}\s*(?:,\s*${QUOTE}[^"\\\[\]]*${QUOTE}\s*)?\]`;
const POINT = String.raw`\{[^{}]*${QUOTE}x${QUOTE}\s*:\s*${COORD}\s*,\s*${QUOTE}y${QUOTE}\s*:\s*${COORD}[^{}]*\}`;
// Two or more points in a row in text that is not whole JSON, with one that the end of the text cuts.
const run = (/** @type {string} */ point, /** @type {string} */ open) => new RegExp(String.raw`${point}(?:\s*,\s*${point})+(?:\s*,\s*${open}[^\[\]]*$)?`, 'g');
const RUNS = [[run(PAIR, String.raw`\[`), new RegExp(PAIR, 'g')], [run(POINT, String.raw`\{`), new RegExp(POINT, 'g')]];
const EXPRESSION = new RegExp(`^${EXPR}$`);
/** Two glyphs can be named as a skeleton's measures are (H and W), so a run of bare names is a list of pairs, and stays. */
const placed = (/** @type {string} */ text) => /\d|[-+*/]/.test(text);

/** The key and disk paths out of a string. Outline data stays (see redactResult). */
export function redactText(s) {
  if (typeof s !== 'string') return s;
  let out = s;
  out = out.replace(KEY[0], '[key removed]');
  out = out.replace(KEY[1], (_, name, sep, q) => `${name}${sep}${q}[key removed]`);
  out = out.replace(PATH, '[path]');
  return out;
}

/** Every run of points in a text reduced to its count. @param {string} s */
const countPoints = (s) => RUNS.reduce((out, [runs, point]) => out.replace(runs, (m) => (placed(m) ? `[${(m.match(point) ?? []).length} points]` : m)), s);

const isValue = (v) => typeof v === 'number' || (typeof v === 'string' && EXPRESSION.test(v));
const isRecord = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isCoord = (v) => isValue(v) || (isRecord(v) && Object.keys(v).length > 0 && Object.values(v).every(isValue));
const isPair = (v) => Array.isArray(v) && (v.length === 2 || (v.length === 3 && typeof v[2] === 'string')) && isCoord(v[0]) && isCoord(v[1]);
const isXY = (v) => isRecord(v) && isCoord(v.x) && isCoord(v.y);

/** A value with every run of two or more points replaced by "[N points]", and every string redacted. */
export function redactValue(v) {
  if (typeof v === 'string') return redactOutline(v);
  if (Array.isArray(v)) {
    if (v.length >= 2 && (v.every(isPair) || v.every(isXY)) && placed(JSON.stringify(v))) return `[${v.length} points]`;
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
  return countPoints(redactText(s));
}

/**
 * A command line (a chat call, the script, an ops entry): the key and paths
 * out, and runs of points reduced to "[N points]", so the line no longer
 * replays exactly. Reports use this unless "Include outlines" is ticked, and
 * the GitHub issue text always does.
 */
export function redactOutline(s) {
  if (typeof s !== 'string') return s;
  return countPoints(redactText(s));
}
