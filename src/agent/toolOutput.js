// Shared text and number formatting for the session's tools: examples the teaching
// errors quote, and how numbers and step lists print.

export const EXAMPLES = {
  inkTrap: "apply('inkTrap', '$c1', { depth: '0.5stem', shape: 'notch' })",
  cornerComponent: "apply('cornerComponent', 'L / all >> corner[convex]', { source: '_corner.foot', scaleX: 1.5, fit: 'shared' })",
  headComponent: "apply('headComponent', ['arrow/Regular/p1/n2'], { source: '_head.arrow' })",
  roundCorner: "apply('roundCorner', 'n / all >> corner[convex]', { radius: 10 })",
  chamfer: "apply('chamfer', 'n / all >> corner[convex]', { length: '0.25stem' })",
  serif: "apply('serif', 'n / all >> ending', { extend: '0.75stem', thickness: '0.3stem', bracket: '0.4stem' })",
};

export const SERIF_TARGETS = 'Stroke endings: the designer\'s confirmed ending tags (endingTags in anatomy). A glyph with none gets the endings inferred from its outline, and the edit becomes a proposal that tags them too; only the designer can accept it (Confirm, or accept $pN). sides: left or right puts a serif on one side only, as on the top of an n\'s stem.';

/**
 * The teaching error for a glyph name the font does not have (rule C2): the name, the glyphs it
 * could have meant, and the next step. A large family lists the first 40 and says how to see the rest.
 * @param {{ glyphs: Record<string, unknown> }} font
 * @param {string | string[]} names
 */
export function noGlyph(font, names) {
  const all = Object.keys(font.glyphs);
  const shown = all.slice(0, 40).join(', ');
  const more = all.length > 40 ? ` and ${all.length - 40} more; context lists them all` : '';
  return new Error(`No glyph ${[names].flat().join(', ')}. Glyphs: ${shown}${more}`);
}

export function fmtLength(v) {
  if (typeof v === 'number') return `${v} units`;
  if (typeof v === 'string') return v.replace(/^(\d*\.?\d+)\s*stems?$/, '$1 stem').replace(/^(\d*\.?\d+)\s*thinstems?$/, '$1 of the thinnest stem').replace(/^(\d*\.?\d+)\s*%\s*em$/, '$1% of the em');
  if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => `${fmtLength(x)} in ${k}`).join(', ');
  return String(v);
}

/** An edit's kerning preview for a reply: the pair count and each master's changes, as "A W: -40 → -30". */
export function kerningSummary(k, max = 60) {
  const masters = {};
  for (const [name, list] of Object.entries(k.masters)) {
    masters[name] = list.slice(0, max).map((c) => `${c.pair.join(' ')}: ${c.before} → ${c.after}`);
    if (list.length > max) masters[name].push(`… and ${list.length - max} more`);
  }
  return { pairs: k.pairs, masters };
}

export function describeSteps(steps) {
  return steps.map((st) => st.op).join(', ');
}

export function round(rec) {
  if (rec == null) return rec;
  if (typeof rec === 'number') return Math.round(rec * 100) / 100;
  if (Array.isArray(rec)) return rec.map(round);
  if (typeof rec === 'object') return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, round(v)]));
  return rec;
}
