// The numbers of a designspace that are none, such as 7OO, NaN or no text at all: found as the file is read, and said on
// opening with their places (docs/design/stemma-project-folder.md, 23 December 2026, #917).
//
//   an axis's minimum, default, maximum   the reach of the numbers that are left: its map, or its masters and its other limits
//   an axis's map or list of values       the pair or the value is left out
//   the place of a master or a layer      the axis's default, as for a place the file does not give
//   an instance's place, a rule's limit   kept as written, so a save loses nothing of it
//
// Exports: soundAxis, placeOn, soundPlace, instanceProblems, ruleProblems.

import { elements, firstElement } from '../formats/xml.js';
import { numberOfText } from './unreadable.js';

/** @typedef {import('./openingReport.js').OpeningProblem} OpeningProblem */
/** @typedef {{ raw: string, key: string, name: string, el: any }} Written a place's number on one axis: its text, the attribute that has it, the dimension's name and its element */

/** A number formatNumber (src/formats/xml.js), which multiplies by a million, can write; NaN for any other text. @param {string | undefined} raw */
const read = (raw) => { const v = numberOfText(raw); return Number.isFinite(v * 1e6) ? v : NaN; };

/**
 * The way to an element, as the reader of what a save loses names it (lostItems.js), so that a place explains its line there:
 * each element's name, with its number in the file where the one above has more of that name.
 * @param {any} from @param {any} el @returns {string[]}
 */
function wayTo(from, el) {
  const step = elements(from).find((c) => c.start <= el.start && el.end <= c.end);
  if (!step) return [];
  const same = elements(from, step.name);
  return [step.name, ...(same.length > 1 ? ['place', String(same.indexOf(step) + 1)] : []), ...wayTo(step, el)];
}

/**
 * @param {string} file the designspace @param {string} what whose number it is @param {string | undefined} raw its text
 * @param {string[]} at @param {{ used?: number, left?: string, altered?: boolean, mend?: string }} to the number that stands in, or what was done with it
 * @returns {OpeningProblem}
 */
function problemOf(file, what, raw, at, { used, left = 'it was left out', altered = true, mend = 'Set it again in the Masters pane' }) {
  const was = raw === undefined ? 'was missing' : `was ${raw.trim() === '' ? 'empty' : raw}, which is not a number a font can hold`;
  return {
    file, problem: `${what} ${was}${used === undefined ? `, so ${left}` : `${raw === undefined ? '' : ','} and is now ${used}`}. ${mend}`,
    fix: altered ? 'The next save writes the file as the font is now.' : 'A save keeps it as the file has it until it is changed.', ...(altered && raw !== undefined ? { altered: true } : {}),
    places: [{ kind: 'unread', file, at, ...(raw === undefined ? {} : { was: raw }), ...(used === undefined ? {} : { used }) }],
  };
}

/**
 * What the file has of an axis's numbers, each one a number.
 * @param {string} file @param {string} text the file's @param {any} root its root element @param {any} el an <axis>
 * @param {number[]} places where the masters are on it @param {OpeningProblem[]} problems added to
 * @returns {{ minimum: number, maximum: number, default: number, values?: number[], inner: string }}
 */
export function soundAxis(file, text, root, el, places, problems) {
  const name = el.attrs.name ?? el.attrs.tag, at = wayTo(root, el);
  let from = text.indexOf('>', el.start) + 1, inner = '';
  const inputs = [];
  for (const [i, m] of elements(el, 'map').entries()) {
    const bad = ['input', 'output'].filter((k) => Number.isNaN(read(m.attrs[k])));
    if (!bad.length) { inputs.push(read(m.attrs.input)); continue; }
    inner += text.slice(from, m.start);
    from = m.end;
    for (const k of bad) problems.push(problemOf(file, `the ${name} axis: the ${k} of pair ${i + 1} of its map`, m.attrs[k], [...wayTo(root, m), k], { left: 'the pair was left out' }));
  }
  if (el.children.length) inner += text.slice(from, text.lastIndexOf('</axis>', el.end));
  const { attrs } = el, listed = attrs.values != null && attrs.minimum == null && attrs.maximum == null;
  const values = listed ? attrs.values.trim().split(/\s+/).map(read).filter((/** @type {number} */ v) => !Number.isNaN(v)) : [];
  const given = { minimum: listed ? Math.min(...values) : read(attrs.minimum), maximum: listed ? Math.max(...values) : read(attrs.maximum), default: read(attrs.default) };
  const reach = [...(inputs.length ? inputs : places), ...Object.values(given)].filter(Number.isFinite);
  const end = (/** @type {'minimum' | 'default' | 'maximum'} */ key, /** @type {number} */ used) => {
    if (Number.isFinite(given[key])) return given[key];
    if (!listed || key === 'default') problems.push(problemOf(file, `the ${name} axis: its ${key}`, attrs[key], [...at, key], { used }));
    return used;
  };
  const minimum = end('minimum', reach.length ? Math.min(...reach) : 0), maximum = end('maximum', reach.length ? Math.max(...reach) : minimum);
  const range = { minimum, maximum, default: end('default', minimum), inner };
  if (!listed) return range;
  const lost = attrs.values.trim().split(/\s+/).filter((/** @type {string} */ v) => Number.isNaN(read(v)));
  if (lost.length) problems.push(problemOf(file, `the ${name} axis: its list of values`, attrs.values, [...at, 'values'], { left: `${lost.join(' and ') || 'the empty text'} was left out` }));
  return { ...range, values: values.length ? values : [range.default] };
}

/** The numbers of a <source>'s or an <instance>'s location, by dimension name; a repeated name's last. @param {any} el @returns {Map<string, Written>} */
function writtenPlaces(el) {
  const loc = firstElement(el, 'location'), out = new Map();
  for (const d of loc ? elements(loc, 'dimension') : []) {
    const { attrs } = d, key = attrs.xvalue != null ? 'xvalue' : 'uservalue';
    if (attrs[key] != null) out.set(attrs.name, { raw: attrs[key], key, name: attrs.name, el: d });
  }
  return out;
}

/** The finite place a source gives on an axis, or none. @param {any} el @param {any} axis its element @returns {number[]} */
export const placeOn = (el, axis) => [read(writtenPlaces(el).get(axis.attrs.name)?.raw)].filter(Number.isFinite);

/**
 * A source's location with a number on every axis, the lines about those that were none, and the axes they were on.
 * @param {string} file @param {any} root @param {any} el a <source> @param {{ tag: string, name: string, designDefault: number }[]} axes
 * @returns {{ location: Record<string, number>, unread: OpeningProblem[] }}
 */
export function soundPlace(file, root, el, axes) {
  /** @type {Record<string, number>} */
  const location = {};
  /** @type {OpeningProblem[]} */
  const unread = [];
  const { layer, stylename, name: id, filename } = el.attrs, called = layer ? `the layer ${layer} of ${filename}` : stylename ?? id ?? filename;
  for (const { raw, key, name, el: d } of writtenPlaces(el).values()) {
    const axis = axes.find((a) => a.name === name), v = read(raw), used = Number.isNaN(v) ? axis?.designDefault : v;
    if (used !== undefined) location[axis?.tag ?? name] = used;
    if (Number.isNaN(v)) unread.push(problemOf(file, `${called}: its place on ${name}`, raw, [...wayTo(root, d), key], { used, ...(layer ? { mend: 'Set it in the file and open the font again' } : {}) }));
  }
  return { location, unread };
}

/** The lines about instances whose place is no number; one that follows a master has the master's place. @param {string} file @param {any} root @param {any[]} all the <instance> elements @param {any[]} records what was read of each @returns {OpeningProblem[]} */
export const instanceProblems = (file, root, all, records) => all.flatMap((el, i) => (records[i].linkedMaster || records[i].unsupported ? [] : [...writtenPlaces(el).values()]
  .filter(({ raw }) => Number.isNaN(read(raw)))
  .map(({ raw, key, name, el: d }) => problemOf(file, `the instance ${records[i].styleName}: its place on ${name}`, raw, [...wayTo(root, d), key], { left: 'the instance has no place', altered: false }))));

/** The lines about the limits of the rules' conditions that are no numbers. @param {string} file @param {any} root the designspace @returns {OpeningProblem[]} */
export function ruleProblems(file, root) {
  const all = elements(firstElement(root, 'rules') ?? { children: [] }, 'rule');
  return all.flatMap((rule) => [...elements(rule, 'conditionset').flatMap((set) => elements(set, 'condition')), ...elements(rule, 'condition')]
    .flatMap((c) => ['minimum', 'maximum'].filter((k) => c.attrs[k] != null && Number.isNaN(read(c.attrs[k])))
      .map((k) => problemOf(file, `the rule ${rule.attrs.name ?? all.indexOf(rule) + 1}: the ${k} of its condition on ${c.attrs.name}`, c.attrs[k], [...wayTo(root, c), k], { left: 'the rule cannot be used', altered: false, mend: 'Set it in the file and open the font again' }))));
}
